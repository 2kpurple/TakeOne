use serde::{Deserialize, Serialize};

use super::models::{AlignedWord, QcWarning};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSegmentTimelineInput {
    pub segment_id: String,
    pub take_id: String,
    pub speaker: String,
    pub display_text: String,
    pub start_ms: i32,
    pub duration_ms: i32,
    pub head_trim_ms: i32,
    pub pause_after_ms: i32,
    pub aligned_words: Vec<AlignedWord>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineSegmentEntry {
    pub segment_id: String,
    pub take_id: String,
    pub speaker: String,
    pub text: String,
    pub start_ms: i32,
    pub end_ms: i32,
    pub pause_after_ms: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportWordEntry {
    pub segment_id: String,
    pub speaker: String,
    pub word: String,
    pub start_ms: u32,
    pub end_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedArtifacts {
    pub srt: String,
    pub words: Vec<ExportWordEntry>,
    pub timeline: Vec<TimelineSegmentEntry>,
}

pub struct SubtitleExporter;

impl SubtitleExporter {
    pub fn build(entries: &[ExportSegmentTimelineInput]) -> ExportedArtifacts {
        let mut srt_blocks = Vec::with_capacity(entries.len());
        let mut all_words = Vec::new();
        let mut timeline = Vec::with_capacity(entries.len());

        for (idx, item) in entries.iter().enumerate() {
            let end_ms = item.start_ms + item.duration_ms;
            srt_blocks.push(format!(
                "{}\n{} --> {}\n{}",
                idx + 1,
                Self::format_srt_timestamp(item.start_ms),
                Self::format_srt_timestamp(end_ms),
                item.display_text
            ));

            timeline.push(TimelineSegmentEntry {
                segment_id: item.segment_id.clone(),
                take_id: item.take_id.clone(),
                speaker: item.speaker.clone(),
                text: item.display_text.clone(),
                start_ms: item.start_ms,
                end_ms,
                pause_after_ms: item.pause_after_ms,
            });

            for w in &item.aligned_words {
                let shifted_start = (w.start_ms - item.head_trim_ms).max(0) + item.start_ms;
                let shifted_end = (w.end_ms - item.head_trim_ms)
                    .max((w.start_ms - item.head_trim_ms).max(0) + 1)
                    .min(item.duration_ms.max(1))
                    + item.start_ms;
                all_words.push(ExportWordEntry {
                    segment_id: item.segment_id.clone(),
                    speaker: item.speaker.clone(),
                    word: w.word.clone(),
                    start_ms: shifted_start.max(0) as u32,
                    end_ms: shifted_end.max(0) as u32,
                });
            }
        }

        ExportedArtifacts {
            srt: if srt_blocks.is_empty() {
                String::new()
            } else {
                format!("{}\n", srt_blocks.join("\n\n"))
            },
            words: all_words,
            timeline,
        }
    }

    pub fn format_srt_timestamp(ms: i32) -> String {
        let clamped = ms.max(0);
        let hours = clamped / 3_600_000;
        let minutes = (clamped % 3_600_000) / 60_000;
        let seconds = (clamped % 60_000) / 1_000;
        let millis = clamped % 1_000;
        format!("{:02}:{:02}:{:02},{:03}", hours, minutes, seconds, millis)
    }
}

pub struct QualityChecker;

impl QualityChecker {
    pub fn evaluate(
        expected_spoken_text: &str,
        duration_ms: i32,
        peak: f64,
        head_silence_ms: i32,
        tail_silence_ms: i32,
        aligned_words: &[AlignedWord],
    ) -> Vec<QcWarning> {
        let mut warnings = Vec::new();

        if peak < 0.002 {
            warnings.push(QcWarning::DeadSilence { peak });
        }

        let char_count = expected_spoken_text
            .chars()
            .filter(|c| !c.is_whitespace())
            .count() as i32;
        let expected_max_ms = (char_count * 750).max(6_000);
        if duration_ms > expected_max_ms {
            warnings.push(QcWarning::RunawayDuration {
                actual_ms: duration_ms,
                expected_max_ms,
            });
        }

        if head_silence_ms > 700 {
            warnings.push(QcWarning::ExcessiveHeadSilence {
                ms: head_silence_ms,
            });
        }
        if tail_silence_ms > 700 {
            warnings.push(QcWarning::ExcessiveTailSilence {
                ms: tail_silence_ms,
            });
        }

        if !aligned_words.is_empty() && char_count > 3 {
            let aligned_chars: usize = aligned_words
                .iter()
                .map(|w| w.word.chars().filter(|c| !c.is_whitespace()).count())
                .sum();
            let ratio = (aligned_chars as f64 / char_count as f64).min(1.0);
            if ratio < 0.80 {
                warnings.push(QcWarning::LowWordCoverage { ratio });
            }
        }

        warnings
    }

    pub fn has_hard_fault(warnings: &[QcWarning]) -> bool {
        warnings.iter().any(|w| {
            matches!(
                w,
                QcWarning::DeadSilence { .. } | QcWarning::RunawayDuration { .. }
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subtitle_exporter_preserves_display_text_and_shifts_words() {
        let out = SubtitleExporter::build(&[ExportSegmentTimelineInput {
            segment_id: "seg-001".into(),
            take_id: "take-01".into(),
            speaker: "主持人".into(),
            display_text: "今天实测 5.20 版本，提升 30%。".into(),
            start_ms: 1_000,
            duration_ms: 2_500,
            head_trim_ms: 200,
            pause_after_ms: 400,
            aligned_words: vec![AlignedWord {
                word: "五点二零".into(),
                start_ms: 500,
                end_ms: 1_100,
            }],
        }]);

        assert!(out.srt.contains("00:00:01,000 --> 00:00:03,500"));
        assert!(out.srt.contains("5.20"));
        assert!(out.srt.contains("30%"));
        assert_eq!(out.words[0].segment_id, "seg-001");
        assert_eq!(out.words[0].speaker, "主持人");
        assert_eq!(out.words[0].start_ms, 1_300);
        assert_eq!(out.words[0].end_ms, 1_900);
        let serialized = serde_json::to_value(&out.words[0]).unwrap();
        assert_eq!(serialized["segmentId"], "seg-001");
        assert_eq!(serialized["speaker"], "主持人");
        assert_eq!(serialized["startMs"], 1_300);
        assert_eq!(serialized["endMs"], 1_900);
    }

    #[test]
    fn quality_checker_flags_dead_silence_and_low_coverage() {
        let warnings = QualityChecker::evaluate(
            "这是一段测试台词用来验证词覆盖率检测。",
            2_000,
            0.0001,
            100,
            850,
            &[AlignedWord {
                word: "这是".into(),
                start_ms: 0,
                end_ms: 200,
            }],
        );
        assert!(QualityChecker::has_hard_fault(&warnings));
        assert!(warnings
            .iter()
            .any(|w| matches!(w, QcWarning::ExcessiveTailSilence { ms: 850 })));
        assert!(warnings
            .iter()
            .any(|w| matches!(w, QcWarning::LowWordCoverage { .. })));
    }
}
