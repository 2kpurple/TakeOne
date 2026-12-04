use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use super::error::{CoreError, CoreResult};
use super::models::DEFAULT_SPEAKER_NAME;
use super::script::{ScriptMarkdownRebuilder, ScriptSegmentDraft, SegmentDirectives};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SplitStrategy {
    #[default]
    Smart,
    BySentence,
    PreserveParagraphs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextImportWriteMode {
    #[default]
    Replace,
    Append,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSpeakerSummary {
    pub raw_name: String,
    pub normalized_name: String,
    pub segment_count: usize,
    pub is_existing_in_cast: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextImportPreview {
    pub segments: Vec<ScriptSegmentDraft>,
    pub speakers: Vec<ImportedSpeakerSummary>,
    pub preview_markdown: String,
    pub detected_format: String,
    pub warnings: Vec<String>,
}

pub fn read_import_text_file(path: &Path) -> CoreResult<(String, Option<String>)> {
    let bytes = fs::read(path)?;
    let raw = String::from_utf8(bytes).map_err(|_| CoreError::Validation {
        field: "filePath".into(),
        detail: "文件不是有效的 UTF-8 编码，请先转为 UTF-8 后再导入".into(),
    })?;
    let cleaned = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw).to_string();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    Ok((cleaned, ext))
}

pub fn normalize_speaker_name(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut prev_underscore = false;
    for ch in raw.trim().chars() {
        if ch == '[' || ch == ']' {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_underscore && !out.is_empty() {
                out.push('_');
                prev_underscore = true;
            }
        } else {
            out.push(ch);
            prev_underscore = false;
        }
    }
    let trimmed = out.trim_matches('_');
    let truncated: String = trimmed.chars().take(24).collect();
    if truncated.is_empty() {
        let fb = fallback.trim();
        if fb.is_empty() {
            DEFAULT_SPEAKER_NAME.to_string()
        } else {
            fb.to_string()
        }
    } else {
        truncated
    }
}

pub fn parse_import_text(
    raw_text: &str,
    format_hint: Option<&str>,
    default_speaker: &str,
    existing_speakers: &[String],
    split_strategy: SplitStrategy,
) -> CoreResult<TextImportPreview> {
    let text = raw_text.strip_prefix('\u{FEFF}').unwrap_or(raw_text);
    let fallback = if default_speaker.trim().is_empty() {
        DEFAULT_SPEAKER_NAME.to_string()
    } else {
        default_speaker.trim().to_string()
    };

    let hint = format_hint.map(|s| s.trim().to_ascii_lowercase());
    let (detected_format, raw_segments, mut warnings) =
        if is_ass_input(text, hint.as_deref()) {
            let segs = parse_ass(text, &fallback);
            ("ass".to_string(), segs, Vec::new())
        } else if is_srt_or_vtt_input(text, hint.as_deref()) {
            let (fmt, segs) = parse_srt_or_vtt(text, hint.as_deref(), &fallback);
            (fmt, segs, Vec::new())
        } else {
            let fmt = match hint.as_deref() {
                Some("md") | Some("markdown") => "markdown",
                _ => "text",
            };
            let (segs, warns) = parse_plain_or_markdown(text, &fallback);
            (fmt.to_string(), segs, warns)
        };

    let segments = apply_split_strategy(raw_segments, split_strategy);
    if segments.is_empty() {
        warnings.push("未从导入文本中识别出有效台词段落".to_string());
    }

    let existing_set: HashSet<&str> = existing_speakers.iter().map(|s| s.as_str()).collect();
    let mut speaker_order: Vec<String> = Vec::new();
    let mut speaker_counts: BTreeMap<String, usize> = BTreeMap::new();
    for seg in &segments {
        if !speaker_counts.contains_key(&seg.speaker) {
            speaker_order.push(seg.speaker.clone());
        }
        *speaker_counts.entry(seg.speaker.clone()).or_insert(0) += 1;
    }

    let speakers = speaker_order
        .into_iter()
        .map(|name| {
            let count = speaker_counts.get(&name).copied().unwrap_or(0);
            let is_existing = existing_set.contains(name.as_str());
            ImportedSpeakerSummary {
                raw_name: name.clone(),
                normalized_name: name,
                segment_count: count,
                is_existing_in_cast: is_existing,
            }
        })
        .collect();

    let preview_markdown = ScriptMarkdownRebuilder::rebuild(&segments);

    Ok(TextImportPreview {
        segments,
        speakers,
        preview_markdown,
        detected_format,
        warnings,
    })
}

fn is_ass_input(text: &str, hint: Option<&str>) -> bool {
    if matches!(hint, Some("ass") | Some("ssa")) {
        return true;
    }
    let has_events = text
        .lines()
        .any(|l| l.trim().eq_ignore_ascii_case("[events]"));
    has_events
        && text
            .lines()
            .any(|l| l.trim_start().to_ascii_lowercase().starts_with("dialogue:"))
}

fn subtitle_timestamp_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?m)^(?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3}\s*-->\s*(?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3}").unwrap()
    })
}

fn is_srt_or_vtt_input(text: &str, hint: Option<&str>) -> bool {
    if matches!(hint, Some("srt") | Some("vtt")) {
        return true;
    }
    subtitle_timestamp_regex().is_match(text)
}

fn html_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<[^>]*>").unwrap())
}

fn ass_override_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{\\[^}]*\}").unwrap())
}

fn vtt_voice_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<v(?:\.[^\s>]*)?\s+([^>]+)>").unwrap())
}

fn strip_subtitle_markup(line: &str) -> String {
    let no_ass = ass_override_regex().replace_all(line, "");
    let no_html = html_tag_regex().replace_all(&no_ass, "");
    no_html.replace("&nbsp;", " ").trim().to_string()
}

fn parse_ass(text: &str, fallback_speaker: &str) -> Vec<ScriptSegmentDraft> {
    let mut in_events = false;
    let mut format_cols: Vec<String> = Vec::new();
    let mut raw_items: Vec<(Option<String>, String)> = Vec::new();

    for line in text.replace("\r\n", "\n").lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_events = trimmed.eq_ignore_ascii_case("[events]");
            continue;
        }
        if !in_events {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("format:") {
            let rest = &trimmed[7..];
            format_cols = rest
                .split(',')
                .map(|c| c.trim().to_ascii_lowercase())
                .collect();
            continue;
        }
        if lower.starts_with("dialogue:") {
            let rest = trimmed[9..].trim_start();
            let col_count = if format_cols.is_empty() {
                10
            } else {
                format_cols.len()
            };
            let parts: Vec<&str> = rest.splitn(col_count, ',').collect();
            if parts.is_empty() {
                continue;
            }
            let name_idx = format_cols
                .iter()
                .position(|c| c == "name")
                .unwrap_or(4);
            let text_idx = format_cols
                .iter()
                .position(|c| c == "text")
                .unwrap_or(parts.len().saturating_sub(1));
            if text_idx >= parts.len() {
                continue;
            }
            let raw_body = parts[text_idx]
                .replace("\\N", " ")
                .replace("\\n", " ")
                .replace("\\h", " ");
            let cleaned = strip_subtitle_markup(&raw_body);
            if cleaned.is_empty() {
                continue;
            }
            let speaker = parts
                .get(name_idx)
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| normalize_speaker_name(s, fallback_speaker));
            raw_items.push((speaker, cleaned));
        }
    }

    finalize_subtitle_items(raw_items, fallback_speaker)
}

fn parse_srt_or_vtt(
    text: &str,
    hint: Option<&str>,
    fallback_speaker: &str,
) -> (String, Vec<ScriptSegmentDraft>) {
    let normalized = text.replace("\r\n", "\n");
    let is_vtt = hint == Some("vtt")
        || normalized
            .trim_start()
            .to_ascii_uppercase()
            .starts_with("WEBVTT");
    let mut raw_items: Vec<(Option<String>, String)> = Vec::new();
    let ts_re = subtitle_timestamp_regex();

    for block in normalized.split("\n\n") {
        let lines: Vec<&str> = block.lines().collect();
        let Some(ts_idx) = lines.iter().position(|l| ts_re.is_match(l.trim())) else {
            continue;
        };
        let content_lines = &lines[ts_idx + 1..];
        if content_lines.is_empty() {
            continue;
        }
        let joined_raw = content_lines.join(" ");
        let speaker = vtt_voice_regex()
            .captures(&joined_raw)
            .and_then(|c| c.get(1))
            .map(|m| normalize_speaker_name(m.as_str(), fallback_speaker));

        let mut body_parts = Vec::new();
        for l in content_lines {
            let cleaned = strip_subtitle_markup(l);
            if !cleaned.is_empty() {
                body_parts.push(cleaned);
            }
        }
        let body = join_cjk_aware(&body_parts);
        if !body.is_empty() {
            raw_items.push((speaker, body));
        }
    }

    let fmt = if is_vtt { "vtt" } else { "srt" };
    (fmt.to_string(), finalize_subtitle_items(raw_items, fallback_speaker))
}

fn finalize_subtitle_items(
    raw_items: Vec<(Option<String>, String)>,
    fallback_speaker: &str,
) -> Vec<ScriptSegmentDraft> {
    let distinct: HashSet<&str> = raw_items
        .iter()
        .filter_map(|(sp, _)| sp.as_deref())
        .collect();
    let use_speakers = distinct.len() >= 2;
    raw_items
        .into_iter()
        .map(|(sp, spoken_text)| ScriptSegmentDraft {
            section_title: None,
            speaker: if use_speakers {
                sp.unwrap_or_else(|| fallback_speaker.to_string())
            } else {
                fallback_speaker.to_string()
            },
            spoken_text,
            directives: SegmentDirectives::default(),
        })
        .collect()
}

fn join_cjk_aware(parts: &[String]) -> String {
    let mut out = String::new();
    for part in parts {
        if out.is_empty() {
            out.push_str(part);
            continue;
        }
        let last = out.chars().last().unwrap_or(' ');
        let first = part.chars().next().unwrap_or(' ');
        if is_cjk_or_cjk_punct(last) || is_cjk_or_cjk_punct(first) {
            out.push_str(part);
        } else {
            out.push(' ');
            out.push_str(part);
        }
    }
    out
}

fn is_cjk_or_cjk_punct(c: char) -> bool {
    ('\u{4E00}'..='\u{9FFF}').contains(&c)
        || matches!(
            c,
            '，' | '。' | '！' | '？' | '、' | '；' | '：' | '…' | '”' | '’' | '」' | '』' | '）'
        )
}

fn md_image_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").unwrap())
}

fn md_link_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[([^\]]+)\]\([^)]+\)").unwrap())
}

fn md_hr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:-{3,}|\*{3,}|_{3,})$").unwrap())
}

fn clean_markdown_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() || md_hr_regex().is_match(trimmed) {
        return None;
    }
    let without_img = md_image_regex().replace_all(trimmed, "");
    let without_links = md_link_regex().replace_all(&without_img, "$1");
    let mut s = without_links.trim().to_string();
    while s.starts_with('>') {
        s = s[1..].trim_start().to_string();
    }
    if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
        s = rest.trim_start().to_string();
    }
    s = s.replace("**", "").replace("__", "").replace('`', "");
    // Strip single markdown emphasis `*text*` conservatively when not a math expression.
    if s.starts_with('*') && s.ends_with('*') && s.len() >= 2 {
        s = s[1..s.len() - 1].to_string();
    }
    let cleaned = s.trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn native_speaker_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\[@([^\[\]\n]{1,32})\]\s*(.+)$").unwrap())
}

fn colon_speaker_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([^：:\[\]\n]{1,24})[：:]\s*(.+)$").unwrap())
}

fn parse_plain_or_markdown(
    text: &str,
    fallback_speaker: &str,
) -> (Vec<ScriptSegmentDraft>, Vec<String>) {
    let normalized = text.replace("\r\n", "\n");
    let mut current_section: Option<String> = None;

    #[derive(Clone)]
    enum LineKind {
        Native(String, String),
        Colon(String, String),
        Plain(String),
    }

    let mut entries: Vec<(Option<String>, LineKind)> = Vec::new();
    let mut has_blank_break = false;
    let mut prev_was_blank = false;

    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            if !entries.is_empty() {
                has_blank_break = true;
                prev_was_blank = true;
            }
            continue;
        }
        if trimmed.starts_with('#') {
            let title = trimmed.trim_start_matches('#').trim();
            if !title.is_empty() {
                current_section = Some(title.to_string());
            }
            prev_was_blank = true;
            continue;
        }

        // Preserve native `[@speaker] text` before markdown stripping.
        if let Some(caps) = native_speaker_regex().captures(trimmed) {
            let sp = normalize_speaker_name(caps.get(1).unwrap().as_str(), fallback_speaker);
            if let Some(body) = clean_markdown_line(caps.get(2).unwrap().as_str()) {
                entries.push((current_section.clone(), LineKind::Native(sp, body)));
                prev_was_blank = false;
            }
            continue;
        }

        let Some(cleaned) = clean_markdown_line(trimmed) else {
            continue;
        };

        if let Some(caps) = colon_speaker_regex().captures(&cleaned) {
            let sp_raw = caps.get(1).unwrap().as_str().trim();
            let body = caps.get(2).unwrap().as_str().trim();
            // Avoid matching timestamps like `10:30` or URLs `https://`.
            let looks_like_time_or_url = sp_raw.chars().all(|c| c.is_ascii_digit())
                || sp_raw.eq_ignore_ascii_case("http")
                || sp_raw.eq_ignore_ascii_case("https");
            if !looks_like_time_or_url && !body.is_empty() {
                let sp = normalize_speaker_name(sp_raw, fallback_speaker);
                entries.push((current_section.clone(), LineKind::Colon(sp, body.to_string())));
                prev_was_blank = false;
                continue;
            }
        }

        let _ = prev_was_blank;
        entries.push((current_section.clone(), LineKind::Plain(cleaned)));
    }

    let colon_speakers: HashSet<&str> = entries
        .iter()
        .filter_map(|(_, k)| match k {
            LineKind::Colon(sp, _) => Some(sp.as_str()),
            _ => None,
        })
        .collect();
    let colon_count = entries
        .iter()
        .filter(|(_, k)| matches!(k, LineKind::Colon(_, _)))
        .count();
    let use_colon_speakers =
        colon_speakers.len() >= 2 && colon_count * 2 >= entries.len().max(1);

    let mut segments: Vec<ScriptSegmentDraft> = Vec::new();
    if use_colon_speakers {
        for (section, kind) in entries {
            match kind {
                LineKind::Native(sp, body) | LineKind::Colon(sp, body) => {
                    segments.push(ScriptSegmentDraft {
                        section_title: section,
                        speaker: sp,
                        spoken_text: body,
                        directives: SegmentDirectives::default(),
                    });
                }
                LineKind::Plain(body) => {
                    if let Some(last) = segments.last_mut() {
                        if last.section_title == section {
                            last.spoken_text =
                                join_cjk_aware(&[last.spoken_text.clone(), body]);
                            continue;
                        }
                    }
                    segments.push(ScriptSegmentDraft {
                        section_title: section,
                        speaker: fallback_speaker.to_string(),
                        spoken_text: body,
                        directives: SegmentDirectives::default(),
                    });
                }
            }
        }
    } else if has_blank_break {
        // Group plain lines by blank lines / headings, while keeping `[@speaker]` lines standalone.
        let mut cur_section: Option<String> = None;
        let mut buf: Vec<String> = Vec::new();
        let flush_buf = |section: &Option<String>,
                         buf: &mut Vec<String>,
                         out: &mut Vec<ScriptSegmentDraft>| {
            if buf.is_empty() {
                return;
            }
            out.push(ScriptSegmentDraft {
                section_title: section.clone(),
                speaker: fallback_speaker.to_string(),
                spoken_text: join_cjk_aware(buf),
                directives: SegmentDirectives::default(),
            });
            buf.clear();
        };

        // Re-walk normalized lines to respect exact blank-line paragraph boundaries.
        for raw_line in normalized.lines() {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() {
                flush_buf(&cur_section, &mut buf, &mut segments);
                continue;
            }
            if trimmed.starts_with('#') {
                flush_buf(&cur_section, &mut buf, &mut segments);
                let title = trimmed.trim_start_matches('#').trim();
                if !title.is_empty() {
                    cur_section = Some(title.to_string());
                }
                continue;
            }
            if let Some(caps) = native_speaker_regex().captures(trimmed) {
                flush_buf(&cur_section, &mut buf, &mut segments);
                let sp = normalize_speaker_name(caps.get(1).unwrap().as_str(), fallback_speaker);
                if let Some(body) = clean_markdown_line(caps.get(2).unwrap().as_str()) {
                    segments.push(ScriptSegmentDraft {
                        section_title: cur_section.clone(),
                        speaker: sp,
                        spoken_text: body,
                        directives: SegmentDirectives::default(),
                    });
                }
                continue;
            }
            if let Some(cleaned) = clean_markdown_line(trimmed) {
                buf.push(cleaned);
            }
        }
        flush_buf(&cur_section, &mut buf, &mut segments);
    } else {
        // No blank lines: each line becomes a segment.
        for (section, kind) in entries {
            let (speaker, text) = match kind {
                LineKind::Native(sp, body) => (sp, body),
                LineKind::Colon(sp, body) => (fallback_speaker.to_string(), format!("{}：{}", sp, body)),
                LineKind::Plain(body) => (fallback_speaker.to_string(), body),
            };
            segments.push(ScriptSegmentDraft {
                section_title: section,
                speaker,
                spoken_text: text,
                directives: SegmentDirectives::default(),
            });
        }
    }

    (segments, Vec::new())
}

fn sentence_split_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"[。！？!?…]+[”’」』）)》】"']*"#).unwrap())
}

fn split_by_sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut last = 0usize;
    for m in sentence_split_regex().find_iter(text) {
        let piece = text[last..m.end()].trim();
        if !piece.is_empty() {
            out.push(piece.to_string());
        }
        last = m.end();
    }
    let tail = text[last..].trim();
    if !tail.is_empty() {
        out.push(tail.to_string());
    }
    if out.is_empty() && !text.trim().is_empty() {
        out.push(text.trim().to_string());
    }
    out
}

fn apply_split_strategy(
    segments: Vec<ScriptSegmentDraft>,
    strategy: SplitStrategy,
) -> Vec<ScriptSegmentDraft> {
    const SMART_SPLIT_THRESHOLD_CHARS: usize = 100;
    let mut out = Vec::new();
    for seg in segments {
        let should_split = match strategy {
            SplitStrategy::PreserveParagraphs => false,
            SplitStrategy::BySentence => true,
            SplitStrategy::Smart => seg.spoken_text.chars().count() > SMART_SPLIT_THRESHOLD_CHARS,
        };
        if !should_split {
            out.push(seg);
            continue;
        }
        let parts = split_by_sentences(&seg.spoken_text);
        for part in parts {
            out.push(ScriptSegmentDraft {
                section_title: seg.section_title.clone(),
                speaker: seg.speaker.clone(),
                spoken_text: part,
                directives: seg.directives.clone(),
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_colon_dialogue_only_when_threshold_met() {
        let script = "张三：你好，今天天气真好。\n李四：是啊，一起去散步吧。\n没前缀的续行。\n";
        let preview = parse_import_text(
            script,
            Some("txt"),
            "旁白",
            &["旁白".to_string()],
            SplitStrategy::PreserveParagraphs,
        )
        .unwrap();
        assert_eq!(preview.segments.len(), 2);
        assert_eq!(preview.segments[0].speaker, "张三");
        assert_eq!(preview.segments[1].speaker, "李四");
        assert!(preview.segments[1].spoken_text.contains("没前缀的续行。"));

        let article = "第一段正文。\n注意：这里有一个冒号，但只是普通提示。\n第三段正文。\n";
        let article_preview = parse_import_text(
            article,
            Some("txt"),
            "旁白",
            &["旁白".to_string()],
            SplitStrategy::PreserveParagraphs,
        )
        .unwrap();
        assert!(article_preview
            .segments
            .iter()
            .all(|s| s.speaker == "旁白"));
    }

    #[test]
    fn cleans_markdown_noise_and_normalizes_speakers() {
        let md = "# 第一章\n\n**重点**请看[参考文档](https://example.com)。\n\n![封面](cover.png)\n\n---\n\n[@John Doe] Hello!";
        let preview = parse_import_text(
            md,
            Some("md"),
            "旁白",
            &["旁白".to_string()],
            SplitStrategy::PreserveParagraphs,
        )
        .unwrap();
        assert_eq!(preview.detected_format, "markdown");
        assert_eq!(preview.segments.len(), 2);
        assert_eq!(preview.segments[0].section_title.as_deref(), Some("第一章"));
        assert_eq!(preview.segments[0].spoken_text, "重点请看参考文档。");
        assert_eq!(preview.segments[1].speaker, "John_Doe");
    }

    #[test]
    fn parses_srt_and_vtt_and_ass_subtitles() {
        let srt = "1\n00:00:01,000 --> 00:00:03,000\n<b>你好</b>世界\n\n2\n00:00:04,000 --> 00:00:06,000\n第二句。\n";
        let srt_prev = parse_import_text(srt, Some("srt"), "旁白", &[], SplitStrategy::Smart).unwrap();
        assert_eq!(srt_prev.detected_format, "srt");
        assert_eq!(srt_prev.segments.len(), 2);
        assert_eq!(srt_prev.segments[0].spoken_text, "你好世界");

        let vtt = "WEBVTT\n\n00:01.000 --> 00:03.000\n<v 小明>早上好\n\n00:04.000 --> 00:06.000\n<v 小红>早啊\n";
        let vtt_prev = parse_import_text(vtt, Some("vtt"), "旁白", &[], SplitStrategy::Smart).unwrap();
        assert_eq!(vtt_prev.detected_format, "vtt");
        assert_eq!(vtt_prev.segments[0].speaker, "小明");
        assert_eq!(vtt_prev.segments[1].speaker, "小红");

        let ass = "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,张三,0,0,0,,{\\an8}你好\\N世界\nDialogue: 0,0:00:04.00,0:00:06.00,Default,李四,0,0,0,,再见\n";
        let ass_prev = parse_import_text(ass, Some("ass"), "旁白", &[], SplitStrategy::Smart).unwrap();
        assert_eq!(ass_prev.detected_format, "ass");
        assert_eq!(ass_prev.segments[0].speaker, "张三");
        assert_eq!(ass_prev.segments[0].spoken_text, "你好 世界");
        assert_eq!(ass_prev.segments[1].speaker, "李四");
    }

    #[test]
    fn smart_split_breaks_long_paragraphs_only() {
        let long = format!("{}。{}！", "这是一段很长的测试文本".repeat(8), "第二句也很长".repeat(6));
        let prev = parse_import_text(&long, None, "旁白", &[], SplitStrategy::Smart).unwrap();
        assert_eq!(prev.segments.len(), 2);

        let short = "第一句。第二句！";
        let short_prev = parse_import_text(short, None, "旁白", &[], SplitStrategy::Smart).unwrap();
        assert_eq!(short_prev.segments.len(), 1);
    }
}
