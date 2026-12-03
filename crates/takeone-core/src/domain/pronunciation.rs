use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationAutoRules {
    #[serde(default = "default_true")]
    pub decimals: bool,
    #[serde(default = "default_true")]
    pub percentages: bool,
    #[serde(default = "default_true")]
    pub versions: bool,
    #[serde(default = "default_true")]
    pub years: bool,
}

fn default_true() -> bool {
    true
}

impl Default for PronunciationAutoRules {
    fn default() -> Self {
        Self {
            decimals: true,
            percentages: true,
            versions: true,
            years: true,
        }
    }
}

impl PronunciationAutoRules {
    pub fn all_disabled() -> Self {
        Self {
            decimals: false,
            percentages: false,
            versions: false,
            years: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationEntry {
    pub id: String,
    pub term: String,
    pub spoken: String,
    #[serde(default)]
    pub note: Option<String>,
}

impl PronunciationEntry {
    pub fn new(term: impl Into<String>, spoken: impl Into<String>, note: Option<String>) -> Self {
        let clean_note = note
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty());
        Self {
            id: Uuid::new_v4().to_string(),
            term: term.into().trim().to_string(),
            spoken: spoken.into().trim().to_string(),
            note: clean_note,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationConfig {
    #[serde(default)]
    pub auto_rules: PronunciationAutoRules,
    #[serde(default)]
    pub entries: Vec<PronunciationEntry>,
}

impl Default for PronunciationConfig {
    fn default() -> Self {
        Self {
            auto_rules: PronunciationAutoRules::default(),
            entries: Vec::new(),
        }
    }
}

impl PronunciationConfig {
    pub fn disabled() -> Self {
        Self {
            auto_rules: PronunciationAutoRules::all_disabled(),
            entries: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PronunciationSpanSource {
    Plain,
    InlineOverride,
    Dictionary,
    AutoRule,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationSpan {
    pub id: usize,
    pub display: String,
    pub spoken: String,
    pub source: PronunciationSpanSource,
    #[serde(default)]
    pub rule_name: Option<String>,
    pub raw_byte_start: usize,
    pub raw_byte_end: usize,
    pub display_char_start: usize,
    pub display_char_end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationAnalysis {
    pub spans: Vec<PronunciationSpan>,
    pub display_text: String,
    pub spoken_text: String,
}

impl PronunciationAnalysis {
    pub fn annotations(&self) -> Vec<&PronunciationSpan> {
        self.spans
            .iter()
            .filter(|s| s.source != PronunciationSpanSource::Plain)
            .collect()
    }
}

const CN_DIGITS: [&str; 10] = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

fn inline_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[([^\]|]+)\|([^\]]+)\]").unwrap())
}

fn version_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\bv\d+(?:\.\d+)+\b").unwrap())
}

fn percent_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\d+(?:\.\d+)?%").unwrap())
}

fn year_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(?:19|20)\d{2}\s*年").unwrap())
}

fn decimal_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b\d+\.\d+\b").unwrap())
}

pub struct PronunciationNormalizer;

impl PronunciationNormalizer {
    pub fn strip_inline_overrides(raw_text: &str) -> String {
        inline_regex().replace_all(raw_text, "$1").into_owned()
    }

    pub fn analyze(raw_text: &str, config: &PronunciationConfig) -> PronunciationAnalysis {
        let mut spans = Vec::new();
        let mut next_id = 0usize;
        let mut display_char_cursor = 0usize;
        let mut cursor = 0usize;

        for caps in inline_regex().captures_iter(raw_text) {
            let full = caps.get(0).unwrap();
            if full.start() > cursor {
                let plain_slice = &raw_text[cursor..full.start()];
                Self::emit_plain_with_rules(
                    plain_slice,
                    cursor,
                    config,
                    &mut spans,
                    &mut next_id,
                    &mut display_char_cursor,
                );
            }
            let display = caps.get(1).unwrap().as_str().to_string();
            let spoken = caps.get(2).unwrap().as_str().to_string();
            let char_len = display.chars().count();
            spans.push(PronunciationSpan {
                id: next_id,
                display,
                spoken,
                source: PronunciationSpanSource::InlineOverride,
                rule_name: Some("行内指定".to_string()),
                raw_byte_start: full.start(),
                raw_byte_end: full.end(),
                display_char_start: display_char_cursor,
                display_char_end: display_char_cursor + char_len,
            });
            next_id += 1;
            display_char_cursor += char_len;
            cursor = full.end();
        }

        if cursor < raw_text.len() {
            Self::emit_plain_with_rules(
                &raw_text[cursor..],
                cursor,
                config,
                &mut spans,
                &mut next_id,
                &mut display_char_cursor,
            );
        }

        let display_text = spans.iter().map(|s| s.display.as_str()).collect::<String>();
        let raw_spoken = spans.iter().map(|s| s.spoken.as_str()).collect::<String>();
        let spoken_text = collapse_cjk_spaces(&raw_spoken);

        PronunciationAnalysis {
            spans,
            display_text,
            spoken_text,
        }
    }

    pub fn applying_inline_override(
        raw_text: &str,
        span: &PronunciationSpan,
        new_spoken: &str,
    ) -> String {
        let clean = new_spoken.trim();
        if clean.is_empty()
            || span.raw_byte_start > span.raw_byte_end
            || span.raw_byte_end > raw_text.len()
        {
            return raw_text.to_string();
        }
        let replacement = format!("[{}|{}]", span.display, clean);
        let mut out = String::with_capacity(raw_text.len() + replacement.len());
        out.push_str(&raw_text[..span.raw_byte_start]);
        out.push_str(&replacement);
        out.push_str(&raw_text[span.raw_byte_end..]);
        out
    }

    pub fn removing_inline_override(raw_text: &str, span: &PronunciationSpan) -> String {
        if span.source != PronunciationSpanSource::InlineOverride
            || span.raw_byte_start > span.raw_byte_end
            || span.raw_byte_end > raw_text.len()
        {
            return raw_text.to_string();
        }
        let mut out = String::with_capacity(raw_text.len());
        out.push_str(&raw_text[..span.raw_byte_start]);
        out.push_str(&span.display);
        out.push_str(&raw_text[span.raw_byte_end..]);
        out
    }

    fn emit_plain_with_rules(
        slice: &str,
        base_offset: usize,
        config: &PronunciationConfig,
        spans: &mut Vec<PronunciationSpan>,
        next_id: &mut usize,
        display_char_cursor: &mut usize,
    ) {
        struct Candidate {
            start: usize,
            end: usize,
            spoken: String,
            source: PronunciationSpanSource,
            rule_name: String,
            priority: u8,
        }

        let mut candidates: Vec<Candidate> = Vec::new();

        // Priority 1: Global dictionary entries (longest terms matched first)
        let mut sorted_entries: Vec<&PronunciationEntry> = config
            .entries
            .iter()
            .filter(|e| !e.term.is_empty() && !e.spoken.is_empty())
            .collect();
        sorted_entries.sort_by(|a, b| b.term.len().cmp(&a.term.len()));

        for entry in sorted_entries {
            for (idx, _) in slice.match_indices(&entry.term) {
                candidates.push(Candidate {
                    start: idx,
                    end: idx + entry.term.len(),
                    spoken: entry.spoken.clone(),
                    source: PronunciationSpanSource::Dictionary,
                    rule_name: entry.note.clone().unwrap_or_else(|| "全局词典".to_string()),
                    priority: 1,
                });
            }
        }

        // Priority 2: Auto-rules
        if config.auto_rules.versions {
            for m in version_regex().find_iter(slice) {
                candidates.push(Candidate {
                    start: m.start(),
                    end: m.end(),
                    spoken: format_version_cn(m.as_str()),
                    source: PronunciationSpanSource::AutoRule,
                    rule_name: "版本号".to_string(),
                    priority: 2,
                });
            }
        }
        if config.auto_rules.percentages {
            for m in percent_regex().find_iter(slice) {
                candidates.push(Candidate {
                    start: m.start(),
                    end: m.end(),
                    spoken: format_percentage_cn(m.as_str()),
                    source: PronunciationSpanSource::AutoRule,
                    rule_name: "百分比".to_string(),
                    priority: 3,
                });
            }
        }
        if config.auto_rules.years {
            for m in year_regex().find_iter(slice) {
                let matched = m.as_str();
                let digits: String = matched.chars().take_while(|c| c.is_ascii_digit()).collect();
                let digit_end = m.start() + digits.len();
                candidates.push(Candidate {
                    start: m.start(),
                    end: digit_end,
                    spoken: digits_to_cn(&digits),
                    source: PronunciationSpanSource::AutoRule,
                    rule_name: "年份".to_string(),
                    priority: 4,
                });
            }
        }
        if config.auto_rules.decimals {
            for m in decimal_regex().find_iter(slice) {
                candidates.push(Candidate {
                    start: m.start(),
                    end: m.end(),
                    spoken: format_decimal_cn(m.as_str()),
                    source: PronunciationSpanSource::AutoRule,
                    rule_name: "小数".to_string(),
                    priority: 5,
                });
            }
        }

        // Resolve non-overlapping candidates greedily: earliest start, then higher priority, then longer span
        candidates.sort_by(|a, b| {
            a.start
                .cmp(&b.start)
                .then(a.priority.cmp(&b.priority))
                .then((b.end - b.start).cmp(&(a.end - a.start)))
        });

        let mut accepted: Vec<Candidate> = Vec::new();
        let mut occupied_end = 0usize;
        for cand in candidates {
            if cand.start >= occupied_end && cand.end > cand.start {
                occupied_end = cand.end;
                accepted.push(cand);
            }
        }

        let mut pos = 0usize;
        for cand in accepted {
            if cand.start > pos {
                let text = &slice[pos..cand.start];
                let char_len = text.chars().count();
                spans.push(PronunciationSpan {
                    id: *next_id,
                    display: text.to_string(),
                    spoken: text.to_string(),
                    source: PronunciationSpanSource::Plain,
                    rule_name: None,
                    raw_byte_start: base_offset + pos,
                    raw_byte_end: base_offset + cand.start,
                    display_char_start: *display_char_cursor,
                    display_char_end: *display_char_cursor + char_len,
                });
                *next_id += 1;
                *display_char_cursor += char_len;
            }
            let display = &slice[cand.start..cand.end];
            let char_len = display.chars().count();
            spans.push(PronunciationSpan {
                id: *next_id,
                display: display.to_string(),
                spoken: cand.spoken,
                source: cand.source,
                rule_name: Some(cand.rule_name),
                raw_byte_start: base_offset + cand.start,
                raw_byte_end: base_offset + cand.end,
                display_char_start: *display_char_cursor,
                display_char_end: *display_char_cursor + char_len,
            });
            *next_id += 1;
            *display_char_cursor += char_len;
            pos = cand.end;
        }

        if pos < slice.len() {
            let text = &slice[pos..];
            let char_len = text.chars().count();
            spans.push(PronunciationSpan {
                id: *next_id,
                display: text.to_string(),
                spoken: text.to_string(),
                source: PronunciationSpanSource::Plain,
                rule_name: None,
                raw_byte_start: base_offset + pos,
                raw_byte_end: base_offset + slice.len(),
                display_char_start: *display_char_cursor,
                display_char_end: *display_char_cursor + char_len,
            });
            *next_id += 1;
            *display_char_cursor += char_len;
        }
    }
}

fn digits_to_cn(digits: &str) -> String {
    digits
        .chars()
        .map(|c| {
            c.to_digit(10)
                .map(|d| CN_DIGITS[d as usize])
                .unwrap_or("")
        })
        .collect()
}

fn integer_to_cn(n: u64) -> String {
    if n == 0 {
        return "零".to_string();
    }
    if n >= 10_000 {
        return digits_to_cn(&n.to_string());
    }
    let units = ["", "十", "百", "千"];
    let digits: Vec<usize> = n
        .to_string()
        .chars()
        .filter_map(|c| c.to_digit(10).map(|d| d as usize))
        .collect();
    let len = digits.len();
    let mut out = String::new();
    let mut zero_pending = false;

    for (i, &d) in digits.iter().enumerate() {
        let place = len - 1 - i;
        if d == 0 {
            if !out.is_empty() {
                zero_pending = true;
            }
        } else {
            if zero_pending {
                out.push('零');
                zero_pending = false;
            }
            if !(place == 1 && d == 1 && out.is_empty()) {
                out.push_str(CN_DIGITS[d]);
            }
            out.push_str(units[place]);
        }
    }
    out
}

fn format_decimal_cn(raw: &str) -> String {
    let mut parts = raw.split('.');
    let int_part = parts.next().unwrap_or("0");
    let frac_part = parts.next().unwrap_or("");
    let int_cn = int_part
        .parse::<u64>()
        .map(integer_to_cn)
        .unwrap_or_else(|_| digits_to_cn(int_part));
    format!("{}点{}", int_cn, digits_to_cn(frac_part))
}

fn format_percentage_cn(raw: &str) -> String {
    let body = raw.trim_end_matches('%');
    let num_cn = if body.contains('.') {
        format_decimal_cn(body)
    } else {
        body.parse::<u64>()
            .map(integer_to_cn)
            .unwrap_or_else(|_| digits_to_cn(body))
    };
    format!("百分之{}", num_cn)
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3000..=0x303F | 0xFF00..=0xFFEF
    )
}

/// Removes stray ASCII spaces between two CJK characters in TTS spoken text
/// (e.g. `本地 五点二零 版本` -> `本地五点二零版本`) so Chinese prosody and voice cloning stay stable.
fn collapse_cjk_spaces(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == ' ' {
            let mut j = i;
            while j < chars.len() && chars[j] == ' ' {
                j += 1;
            }
            let prev_cjk = i > 0 && is_cjk_char(chars[i - 1]);
            let next_cjk = j < chars.len() && is_cjk_char(chars[j]);
            if prev_cjk && next_cjk {
                i = j;
                continue;
            }
            for k in i..j {
                out.push(chars[k]);
            }
            i = j;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

fn format_version_cn(raw: &str) -> String {
    let trimmed = raw.trim_start_matches(|c| c == 'v' || c == 'V');
    let parts: Vec<String> = trimmed
        .split('.')
        .map(|seg| {
            seg.parse::<u64>()
                .map(integer_to_cn)
                .unwrap_or_else(|_| digits_to_cn(seg))
        })
        .collect();
    format!("v {}", parts.join("点"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_chinese_numbers_and_preserves_display() {
        let mut config = PronunciationConfig::default();
        config
            .entries
            .push(PronunciationEntry::new("Qwen3", "千问三", Some("模型".into())));

        let raw = "2026 年实测 [5.20|五点二零] 版本 Qwen3，v2.5.1 速度提升 30%，参考值 3.14。";
        let analysis = PronunciationNormalizer::analyze(raw, &config);

        assert_eq!(
            analysis.display_text,
            "2026 年实测 5.20 版本 Qwen3，v2.5.1 速度提升 30%，参考值 3.14。"
        );
        assert_eq!(
            analysis.spoken_text,
            "二零二六年实测五点二零版本千问三，v 二点五点一速度提升百分之三十，参考值三点一四。"
        );
        assert_eq!(analysis.annotations().len(), 6);
    }

    #[test]
    fn inline_override_apply_and_remove_roundtrip() {
        let config = PronunciationConfig::default();
        let raw = "今天实测 5.20 版本";
        let a1 = PronunciationNormalizer::analyze(raw, &config);
        let span = a1.annotations()[0];
        assert_eq!(span.display, "5.20");
        assert_eq!(span.spoken, "五点二零");

        let overridden = PronunciationNormalizer::applying_inline_override(raw, span, "五点二十");
        assert_eq!(overridden, "今天实测 [5.20|五点二十] 版本");

        let a2 = PronunciationNormalizer::analyze(&overridden, &config);
        let span2 = a2.annotations()[0];
        assert_eq!(span2.source, PronunciationSpanSource::InlineOverride);
        assert_eq!(span2.spoken, "五点二十");

        let reverted = PronunciationNormalizer::removing_inline_override(&overridden, span2);
        assert_eq!(reverted, raw);
    }
}
