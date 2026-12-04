use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

use super::error::{CoreError, CoreResult};
use super::models::DEFAULT_SPEAKER_NAME;
use super::pronunciation::{
    EffectivePronunciationConfig, PronunciationConfig, PronunciationNormalizer,
};

pub fn validate_speaker_name(raw: &str) -> CoreResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::Validation {
            field: "speaker".into(),
            detail: "角色名不能为空".into(),
        });
    }
    if trimmed.chars().count() > 24 {
        return Err(CoreError::Validation {
            field: "speaker".into(),
            detail: "角色名不能超过 24 个字符".into(),
        });
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c == '[' || c == ']') {
        return Err(CoreError::Validation {
            field: "speaker".into(),
            detail: "角色名不能包含空白或方括号".into(),
        });
    }
    Ok(trimmed.to_string())
}

pub fn compute_synthesis_fingerprint(
    resolved_tts_text: &str,
    voice_id: &str,
    effective_speed: f64,
    effective_instruct: Option<&str>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update("v2\n");
    hasher.update(voice_id);
    hasher.update("\n");
    hasher.update(resolved_tts_text);
    hasher.update("\n");
    hasher.update(format!("speed={:.4}", effective_speed));
    hasher.update("\n");
    if let Some(inst) = effective_instruct.map(str::trim).filter(|s| !s.is_empty()) {
        hasher.update(format!("instruct={}", inst));
    }
    hex::encode(hasher.finalize())
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentDirectives {
    #[serde(default)]
    pub pause_after_ms: Option<i32>,
    #[serde(default)]
    pub speed: Option<f64>,
    #[serde(default)]
    pub emotion: Option<String>,
}

impl SegmentDirectives {
    pub fn is_empty(&self) -> bool {
        self.pause_after_ms.is_none() && self.speed.is_none() && self.emotion.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptSegment {
    pub id: String,
    pub index: usize,
    #[serde(default)]
    pub section_title: Option<String>,
    pub speaker: String,
    pub raw_markdown: String,
    pub spoken_text: String,
    pub display_text: String,
    pub resolved_tts_text: String,
    pub directives: SegmentDirectives,
    pub content_fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ScriptParseWarning {
    InvalidDirective {
        line: usize,
        raw_tag: String,
        reason: String,
    },
    EmptySegmentAfterStrippingDirectives {
        line: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedScript {
    pub segments: Vec<ScriptSegment>,
    pub warnings: Vec<ScriptParseWarning>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptSegmentDraft {
    #[serde(default)]
    pub section_title: Option<String>,
    pub speaker: String,
    pub spoken_text: String,
    #[serde(default)]
    pub directives: SegmentDirectives,
}

fn default_script_schema_version() -> u32 {
    1
}

fn default_next_segment_seq() -> u64 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptSegmentRecord {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_title: Option<String>,
    pub speaker: String,
    pub spoken_text: String,
    #[serde(default)]
    pub directives: SegmentDirectives,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ScriptBlock {
    Heading { id: String, title: String },
    Segment(ScriptSegmentRecord),
}

impl ScriptBlock {
    pub fn id(&self) -> &str {
        match self {
            Self::Heading { id, .. } => id,
            Self::Segment(rec) => &rec.id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptDocument {
    #[serde(default = "default_script_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_next_segment_seq")]
    pub next_heading_seq: u64,
    #[serde(default = "default_next_segment_seq")]
    pub next_segment_seq: u64,
    #[serde(default)]
    pub blocks: Vec<ScriptBlock>,
}

impl Default for ScriptDocument {
    fn default() -> Self {
        Self {
            schema_version: 1,
            next_heading_seq: 1,
            next_segment_seq: 1,
            blocks: Vec::new(),
        }
    }
}

impl ScriptDocument {
    pub fn allocate_heading_id(&mut self) -> String {
        let max_existing = self
            .blocks
            .iter()
            .filter_map(|b| match b {
                ScriptBlock::Heading { id, .. } => id.strip_prefix("sec-")?.parse::<u64>().ok(),
                _ => None,
            })
            .max()
            .unwrap_or(0);
        let seq = self.next_heading_seq.max(max_existing + 1);
        self.next_heading_seq = seq + 1;
        format!("sec-{:03}", seq)
    }

    pub fn allocate_segment_id(&mut self) -> String {
        let max_existing = self
            .blocks
            .iter()
            .filter_map(|b| match b {
                ScriptBlock::Segment(s) => s.id.strip_prefix("seg-")?.parse::<u64>().ok(),
                _ => None,
            })
            .max()
            .unwrap_or(0);
        let seq = self.next_segment_seq.max(max_existing + 1);
        self.next_segment_seq = seq + 1;
        format!("seg-{:03}", seq)
    }

    pub fn segment_records(&self) -> Vec<&ScriptSegmentRecord> {
        self.blocks
            .iter()
            .filter_map(|b| match b {
                ScriptBlock::Segment(s) => Some(s),
                _ => None,
            })
            .collect()
    }

    pub fn find_segment_mut(&mut self, segment_id: &str) -> Option<&mut ScriptSegmentRecord> {
        self.blocks.iter_mut().find_map(|b| match b {
            ScriptBlock::Segment(s) if s.id == segment_id => Some(s),
            _ => None,
        })
    }

    pub fn to_parsed_script(
        &self,
        default_speaker: &str,
        pronunciation: &EffectivePronunciationConfig,
    ) -> ParsedScript {
        let fallback = {
            let trimmed = default_speaker.trim();
            if trimmed.is_empty() {
                DEFAULT_SPEAKER_NAME
            } else {
                trimmed
            }
        };
        let mut segments = Vec::new();
        let mut current_section: Option<String> = None;

        for block in &self.blocks {
            match block {
                ScriptBlock::Heading { title, .. } => {
                    let t = title.trim();
                    current_section = if t.is_empty() {
                        None
                    } else {
                        Some(t.to_string())
                    };
                }
                ScriptBlock::Segment(record) => {
                    let index = segments.len();
                    let speaker = {
                        let trimmed = record.speaker.trim();
                        if trimmed.is_empty() {
                            fallback.to_string()
                        } else {
                            trimmed.to_string()
                        }
                    };
                    let spoken_text = record.spoken_text.trim().to_string();
                    let analysis =
                        PronunciationNormalizer::analyze_effective(&spoken_text, pronunciation);
                    let fingerprint = ScriptParser::compute_fingerprint(
                        &speaker,
                        &analysis.spoken_text,
                        &record.directives,
                    );
                    let section_title = current_section.clone().or_else(|| record.section_title.clone());
                    let draft = ScriptSegmentDraft {
                        section_title: section_title.clone(),
                        speaker: speaker.clone(),
                        spoken_text: spoken_text.clone(),
                        directives: record.directives.clone(),
                    };
                    let raw_markdown = ScriptMarkdownRebuilder::rebuild_segment_line(&draft);
                    segments.push(ScriptSegment {
                        id: record.id.clone(),
                        index,
                        section_title,
                        speaker,
                        raw_markdown,
                        spoken_text,
                        display_text: analysis.display_text,
                        resolved_tts_text: analysis.spoken_text,
                        directives: record.directives.clone(),
                        content_fingerprint: fingerprint,
                    });
                }
            }
        }
        ParsedScript {
            segments,
            warnings: Vec::new(),
        }
    }

    pub fn to_markdown(&self) -> String {
        let mut lines: Vec<String> = Vec::new();
        for block in &self.blocks {
            match block {
                ScriptBlock::Heading { title, .. } => {
                    let t = title.trim();
                    if !t.is_empty() {
                        lines.push(format!("# {}", t));
                    }
                }
                ScriptBlock::Segment(r) => {
                    lines.push(ScriptMarkdownRebuilder::rebuild_segment_line(
                        &ScriptSegmentDraft {
                            section_title: None,
                            speaker: r.speaker.clone(),
                            spoken_text: r.spoken_text.clone(),
                            directives: r.directives.clone(),
                        },
                    ));
                }
            }
        }
        if lines.is_empty() {
            String::new()
        } else {
            format!("{}\n", lines.join("\n\n"))
        }
    }

    pub fn from_markdown(
        markdown: &str,
        default_speaker: &str,
        pronunciation: &EffectivePronunciationConfig,
        existing: Option<&ScriptDocument>,
    ) -> (Self, Vec<ScriptParseWarning>) {
        let parsed = ScriptParser::parse_effective(markdown, default_speaker, pronunciation);
        let existing_segs: Vec<&ScriptSegmentRecord> = existing
            .map(|d| d.segment_records())
            .unwrap_or_default();
        let mut doc = ScriptDocument {
            schema_version: 1,
            next_heading_seq: existing.map(|d| d.next_heading_seq).unwrap_or(1),
            next_segment_seq: existing.map(|d| d.next_segment_seq).unwrap_or(1),
            blocks: Vec::new(),
        };
        let mut last_section: Option<String> = None;
        for (idx, seg) in parsed.segments.into_iter().enumerate() {
            if let Some(ref sec) = seg.section_title {
                if last_section.as_deref() != Some(sec.as_str()) {
                    let hid = doc.allocate_heading_id();
                    doc.blocks.push(ScriptBlock::Heading {
                        id: hid,
                        title: sec.clone(),
                    });
                    last_section = Some(sec.clone());
                }
            }
            let id = existing_segs
                .get(idx)
                .map(|rec| rec.id.clone())
                .unwrap_or_else(|| doc.allocate_segment_id());
            doc.blocks.push(ScriptBlock::Segment(ScriptSegmentRecord {
                id,
                section_title: None,
                speaker: seg.speaker,
                spoken_text: seg.spoken_text,
                directives: seg.directives,
            }));
        }
        (doc, parsed.warnings)
    }
}

fn bracket_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[([^\]]+)\]").unwrap())
}

fn speaker_prefix_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?s)^\[@([^\s\[\]]{1,24})\]\s*(.+)$").unwrap())
}

pub struct ScriptParser;

impl ScriptParser {
    pub fn parse(
        markdown: &str,
        default_speaker: &str,
        pronunciation: &PronunciationConfig,
    ) -> ParsedScript {
        let effective = EffectivePronunciationConfig::from(pronunciation);
        Self::parse_effective(markdown, default_speaker, &effective)
    }

    pub fn parse_effective(
        markdown: &str,
        default_speaker: &str,
        pronunciation: &EffectivePronunciationConfig,
    ) -> ParsedScript {
        let mut segments = Vec::new();
        let mut warnings = Vec::new();
        let mut current_section: Option<String> = None;
        let fallback_speaker = {
            let trimmed = default_speaker.trim();
            if trimmed.is_empty() {
                DEFAULT_SPEAKER_NAME
            } else {
                trimmed
            }
        };

        let normalized = markdown.replace("\r\n", "\n");
        let lines: Vec<&str> = normalized.split('\n').collect();

        let mut block_lines: Vec<(usize, &str)> = Vec::new();

        let flush_block = |block: &mut Vec<(usize, &str)>,
                           section: &Option<String>,
                           segments: &mut Vec<ScriptSegment>,
                           warnings: &mut Vec<ScriptParseWarning>| {
            if block.is_empty() {
                return;
            }
            let start_line = block[0].0;
            let raw_markdown = block
                .iter()
                .map(|(_, l)| l.trim())
                .collect::<Vec<_>>()
                .join("\n");
            block.clear();

            let (speaker, body) = Self::extract_speaker(&raw_markdown, fallback_speaker);
            let (cleaned_body, directives) =
                Self::extract_directives(&body, start_line, warnings);
            let spoken_text = cleaned_body.trim().to_string();
            if spoken_text.is_empty() {
                warnings.push(ScriptParseWarning::EmptySegmentAfterStrippingDirectives {
                    line: start_line,
                });
                return;
            }

            let analysis = PronunciationNormalizer::analyze_effective(&spoken_text, pronunciation);
            let index = segments.len();
            let id = format!("seg-{:03}", index + 1);
            let fingerprint = Self::compute_fingerprint(
                &speaker,
                &analysis.spoken_text,
                &directives,
            );

            segments.push(ScriptSegment {
                id,
                index,
                section_title: section.clone(),
                speaker,
                raw_markdown,
                spoken_text,
                display_text: analysis.display_text,
                resolved_tts_text: analysis.spoken_text,
                directives,
                content_fingerprint: fingerprint,
            });
        };

        for (idx, line) in lines.iter().enumerate() {
            let line_no = idx + 1;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                flush_block(&mut block_lines, &current_section, &mut segments, &mut warnings);
                continue;
            }
            if trimmed.starts_with('#') {
                flush_block(&mut block_lines, &current_section, &mut segments, &mut warnings);
                let title = trimmed.trim_start_matches('#').trim();
                if !title.is_empty() {
                    current_section = Some(title.to_string());
                }
                continue;
            }
            block_lines.push((line_no, trimmed));
        }
        flush_block(&mut block_lines, &current_section, &mut segments, &mut warnings);

        ParsedScript { segments, warnings }
    }

    pub fn compute_fingerprint(
        speaker: &str,
        resolved_tts_text: &str,
        directives: &SegmentDirectives,
    ) -> String {
        let mut hasher = Sha256::new();
        hasher.update(speaker);
        hasher.update("\n");
        hasher.update(resolved_tts_text);
        hasher.update("\n");
        if let Some(s) = directives.speed {
            hasher.update(format!("speed={:.4}", s));
        }
        hasher.update("\n");
        if let Some(ref e) = directives.emotion {
            hasher.update(format!("emotion={}", e));
        }
        hex::encode(hasher.finalize())
    }

    fn extract_speaker(raw: &str, default_speaker: &str) -> (String, String) {
        if let Some(rest) = raw.strip_prefix(r"\[@") {
            return (default_speaker.to_string(), format!("[@{}", rest));
        }
        if let Some(caps) = speaker_prefix_regex().captures(raw) {
            let candidate = caps.get(1).unwrap().as_str();
            let rest = caps.get(2).unwrap().as_str().trim();
            return (candidate.to_string(), rest.to_string());
        }
        (default_speaker.to_string(), raw.to_string())
    }

    fn extract_directives(
        body: &str,
        line_no: usize,
        warnings: &mut Vec<ScriptParseWarning>,
    ) -> (String, SegmentDirectives) {
        let mut directives = SegmentDirectives::default();
        let mut out = String::with_capacity(body.len());
        let mut cursor = 0usize;

        for caps in bracket_regex().captures_iter(body) {
            let full = caps.get(0).unwrap();
            let inner = caps.get(1).unwrap().as_str().trim();

            // Preserve inline `[original|spoken]` pronunciation overrides verbatim.
            if inner.contains('|') {
                continue;
            }

            if let Some(parsed) = Self::parse_directive(inner) {
                out.push_str(&body[cursor..full.start()]);
                cursor = full.end();
                match parsed {
                    Ok(DirectiveValue::Pause(ms)) => directives.pause_after_ms = Some(ms),
                    Ok(DirectiveValue::Speed(s)) => directives.speed = Some(s),
                    Ok(DirectiveValue::Emotion(e)) => directives.emotion = Some(e),
                    Err(reason) => warnings.push(ScriptParseWarning::InvalidDirective {
                        line: line_no,
                        raw_tag: full.as_str().to_string(),
                        reason,
                    }),
                }
            }
        }

        out.push_str(&body[cursor..]);
        (out.trim().to_string(), directives)
    }

    fn parse_directive(inner: &str) -> Option<Result<DirectiveValue, String>> {
        let mut parts = inner.splitn(2, |c: char| c.is_whitespace() || c == ':' || c == '：');
        let key = parts.next()?.trim().to_lowercase();
        let val = parts.next().unwrap_or("").trim();

        match key.as_str() {
            "停顿" | "pause" => {
                if val.is_empty() {
                    return Some(Err("停顿标记缺少时长值".to_string()));
                }
                let lower = val.to_lowercase();
                if let Some(ms_str) = lower.strip_suffix("ms") {
                    match ms_str.trim().parse::<i32>() {
                        Ok(ms) if ms >= 0 => Some(Ok(DirectiveValue::Pause(ms))),
                        _ => Some(Err(format!("无效停顿毫秒值: {}", val))),
                    }
                } else if let Some(s_str) = lower.strip_suffix('s') {
                    match s_str.trim().parse::<f64>() {
                        Ok(s) if s.is_finite() && s >= 0.0 => {
                            Some(Ok(DirectiveValue::Pause((s * 1000.0).round() as i32)))
                        }
                        _ => Some(Err(format!("无效停顿秒值: {}", val))),
                    }
                } else {
                    match lower.parse::<i32>() {
                        Ok(ms) if ms >= 0 => Some(Ok(DirectiveValue::Pause(ms))),
                        _ => Some(Err(format!("无效停顿值: {}", val))),
                    }
                }
            }
            "语速" | "speed" => {
                let cleaned = val.trim_end_matches(|c| c == 'x' || c == 'X');
                match cleaned.parse::<f64>() {
                    Ok(s) if s.is_finite() && s > 0.0 => Some(Ok(DirectiveValue::Speed(s))),
                    _ => Some(Err(format!("语速必须为正数: {}", val))),
                }
            }
            "情绪" | "语气" | "emotion" => {
                if val.is_empty() {
                    Some(Err("情绪标记不能为空".to_string()))
                } else {
                    Some(Ok(DirectiveValue::Emotion(val.to_string())))
                }
            }
            _ => None,
        }
    }
}

enum DirectiveValue {
    Pause(i32),
    Speed(f64),
    Emotion(String),
}

pub struct ScriptMarkdownRebuilder;

impl ScriptMarkdownRebuilder {
    pub fn rebuild_segment_line(draft: &ScriptSegmentDraft) -> String {
        let speaker = draft.speaker.trim();
        let speaker_tag = if speaker.is_empty() {
            DEFAULT_SPEAKER_NAME
        } else {
            speaker
        };
        let mut line = format!("[@{}] {}", speaker_tag, draft.spoken_text.trim());

        if let Some(pause) = draft.directives.pause_after_ms {
            line.push_str(&format!(" [停顿 {}ms]", pause));
        }
        if let Some(speed) = draft.directives.speed {
            line.push_str(&format!(" [语速 {:.2}]", speed));
        }
        if let Some(ref emotion) = draft.directives.emotion {
            let trimmed = emotion.trim();
            if !trimmed.is_empty() {
                line.push_str(&format!(" [情绪 {}]", trimmed));
            }
        }
        line
    }

    pub fn rebuild(drafts: &[ScriptSegmentDraft]) -> String {
        let mut blocks: Vec<String> = Vec::new();
        let mut last_section: Option<&str> = None;

        for draft in drafts {
            if let Some(ref sec) = draft.section_title {
                if last_section != Some(sec.as_str()) {
                    blocks.push(format!("# {}", sec.trim()));
                    last_section = Some(sec.as_str());
                }
            }

            blocks.push(Self::rebuild_segment_line(draft));
        }

        if blocks.is_empty() {
            String::new()
        } else {
            format!("{}\n", blocks.join("\n\n"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_headings_bracket_speakers_directives_and_inline_pronunciation() {
        let md = "# 开场\n\n[@主持人] 欢迎实测 [5.20|五点二零] 版本。[停顿 400ms] [语速 1.08] [情绪 沉稳]\n\n[@嘉宾] 太赞了。";
        let parsed = ScriptParser::parse(md, "旁白", &PronunciationConfig::default());
        assert!(parsed.warnings.is_empty());
        assert_eq!(parsed.segments.len(), 2);

        let s0 = &parsed.segments[0];
        assert_eq!(s0.section_title.as_deref(), Some("开场"));
        assert_eq!(s0.speaker, "主持人");
        assert_eq!(s0.display_text, "欢迎实测 5.20 版本。");
        assert_eq!(s0.resolved_tts_text, "欢迎实测五点二零版本。");
        assert_eq!(s0.directives.pause_after_ms, Some(400));
        assert_eq!(s0.directives.speed, Some(1.08));
        assert_eq!(s0.directives.emotion.as_deref(), Some("沉稳"));
        assert_eq!(parsed.segments[1].speaker, "嘉宾");
    }

    #[test]
    fn parses_multiline_speaker_plain_text_escape_and_ignores_false_positives() {
        let md = "\
[@主持人] 第一行台词
第二行台词

普通旁白段落直接贴入。

\\[@字面标签] 保留方括号文本。

@takeone 欢迎关注 hi@takeone.app

12:30 准时开播

注意：冒号不再误判为角色";
        let parsed = ScriptParser::parse(md, "旁白", &PronunciationConfig::default());
        assert!(parsed.warnings.is_empty());
        assert_eq!(parsed.segments.len(), 6);

        assert_eq!(parsed.segments[0].speaker, "主持人");
        assert_eq!(parsed.segments[0].spoken_text, "第一行台词\n第二行台词");

        assert_eq!(parsed.segments[1].speaker, "旁白");
        assert_eq!(parsed.segments[1].spoken_text, "普通旁白段落直接贴入。");

        assert_eq!(parsed.segments[2].speaker, "旁白");
        assert_eq!(parsed.segments[2].spoken_text, "[@字面标签] 保留方括号文本。");

        assert_eq!(parsed.segments[3].speaker, "旁白");
        assert_eq!(parsed.segments[3].spoken_text, "@takeone 欢迎关注 hi@takeone.app");

        assert_eq!(parsed.segments[4].speaker, "旁白");
        assert_eq!(parsed.segments[4].spoken_text, "12:30 准时开播");

        assert_eq!(parsed.segments[5].speaker, "旁白");
        assert_eq!(parsed.segments[5].spoken_text, "注意：冒号不再误判为角色");
    }

    #[test]
    fn fingerprint_excludes_pause_and_changes_on_pronunciation() {
        let p_enabled = ScriptParser::parse("实测 5.20 版本。[停顿 200ms]", "旁白", &PronunciationConfig::default());
        let p_longer_pause = ScriptParser::parse("实测 5.20 版本。[停顿 900ms]", "旁白", &PronunciationConfig::default());
        let p_disabled = ScriptParser::parse("实测 5.20 版本。", "旁白", &PronunciationConfig::disabled());
        assert_eq!(
            p_enabled.segments[0].content_fingerprint,
            p_longer_pause.segments[0].content_fingerprint
        );
        assert_ne!(
            p_enabled.segments[0].content_fingerprint,
            p_disabled.segments[0].content_fingerprint
        );
    }

    #[test]
    fn rebuilder_emits_bracket_prefix_and_roundtrips_cleanly() {
        let drafts = vec![
            ScriptSegmentDraft {
                section_title: Some("第一章".into()),
                speaker: "主持人".into(),
                spoken_text: "你好 [5.20|五点二零]".into(),
                directives: SegmentDirectives {
                    pause_after_ms: Some(350),
                    speed: Some(1.05),
                    emotion: Some("轻松".into()),
                },
            },
            ScriptSegmentDraft {
                section_title: Some("第一章".into()),
                speaker: "旁白".into(),
                spoken_text: "[@字面] 继续看第二句。".into(),
                directives: SegmentDirectives::default(),
            },
        ];
        let rebuilt = ScriptMarkdownRebuilder::rebuild(&drafts);
        assert!(rebuilt.contains("[@主持人] 你好 [5.20|五点二零]"));
        assert!(rebuilt.contains("[@旁白] [@字面] 继续看第二句。"));

        let reparsed = ScriptParser::parse(&rebuilt, "旁白", &PronunciationConfig::default());
        assert_eq!(reparsed.segments.len(), 2);
        assert_eq!(reparsed.segments[0].speaker, "主持人");
        assert_eq!(reparsed.segments[0].display_text, "你好 5.20");
        assert_eq!(reparsed.segments[0].directives.pause_after_ms, Some(350));
        assert_eq!(reparsed.segments[1].speaker, "旁白");
        assert_eq!(reparsed.segments[1].spoken_text, "[@字面] 继续看第二句。");
    }
}
