use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::domain::{CoreError, CoreResult, CustomVoiceId, VoiceProfile, VoiceSource};
use crate::store::audio::AudioProcessor;
use crate::store::paths::{atomic_write_json, TakeOnePaths};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioImportInspection {
    pub normalized_wav_path: String,
    pub duration_ms: i32,
    pub sample_rate: u32,
    pub waveform_peaks: Vec<f32>,
}

#[derive(Debug, Clone, Default)]
pub struct ClonedVoiceOptions {
    pub design_instruct: Option<String>,
    pub frozen_from_design: Option<String>,
    pub trim_start_ms: Option<i32>,
    pub trim_end_ms: Option<i32>,
    pub language: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VoiceBankStore {
    paths: TakeOnePaths,
}

impl VoiceBankStore {
    pub fn new(paths: TakeOnePaths) -> Self {
        Self { paths }
    }

    fn index_file(&self) -> PathBuf {
        self.paths.voices_directory.join("voices.json")
    }

    fn refs_dir(&self) -> PathBuf {
        self.paths.voices_directory.join("refs")
    }

    pub fn list(&self) -> CoreResult<Vec<VoiceProfile>> {
        let path = self.index_file();
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(&path)?;
        let raw_entries: Vec<serde_json::Value> = serde_json::from_str(&raw)?;
        let total = raw_entries.len();
        let kept_entries: Vec<serde_json::Value> = raw_entries
            .into_iter()
            .filter(|entry| {
                !entry
                    .get("source")
                    .and_then(|s| s.as_object())
                    .is_some_and(|obj| obj.contains_key("designed"))
            })
            .collect();
        let stripped = kept_entries.len() != total;
        let voices: Vec<VoiceProfile> =
            serde_json::from_value(serde_json::Value::Array(kept_entries))?;
        if stripped {
            self.save_all(&voices)?;
        }
        Ok(voices)
    }

    fn save_all(&self, voices: &[VoiceProfile]) -> CoreResult<()> {
        fs::create_dir_all(&self.paths.voices_directory)?;
        atomic_write_json(&self.index_file(), &voices)
    }

    pub fn get(&self, id: &str) -> CoreResult<VoiceProfile> {
        self.list()?
            .into_iter()
            .find(|v| v.id == id)
            .ok_or_else(|| CoreError::VoiceNotFound(id.to_string()))
    }

    pub fn resolve_reference_audio(&self, voice: &VoiceProfile) -> Option<PathBuf> {
        match &voice.source {
            VoiceSource::Cloned {
                reference_audio_file,
                ..
            } => {
                let candidate = PathBuf::from(reference_audio_file);
                if candidate.is_absolute() {
                    Some(candidate)
                } else {
                    Some(self.paths.voices_directory.join(reference_audio_file))
                }
            }
            _ => None,
        }
    }

    /// Normalizes any supported audio file (WAV / M4A / MP3 / FLAC / AIFF / MP4) to a clean mono PCM16 WAV,
    /// applying optional millisecond trim bounds `[trim_start_ms, trim_end_ms]`.
    pub fn normalize_to_wav(
        source_audio_path: &Path,
        dest_wav_path: &Path,
        target_sample_rate: u32,
        trim_start_ms: Option<i32>,
        trim_end_ms: Option<i32>,
    ) -> CoreResult<PathBuf> {
        if !source_audio_path.exists() {
            return Err(CoreError::FileNotFound(
                source_audio_path.display().to_string(),
            ));
        }

        let ext = source_audio_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();

        let (raw_samples, raw_sr) = if ext == "wav" {
            AudioProcessor::read_mono_f32(source_audio_path)?
        } else {
            let tmp_decoded = std::env::temp_dir().join(format!(
                "takeone-decode-{}.wav",
                uuid::Uuid::new_v4().simple()
            ));
            Self::transcode_external_to_wav(source_audio_path, &tmp_decoded, target_sample_rate)?;
            let decoded = AudioProcessor::read_mono_f32(&tmp_decoded);
            let _ = fs::remove_file(&tmp_decoded);
            decoded?
        };

        if raw_samples.is_empty() {
            return Err(CoreError::Audio("导入的音频文件为空，没有有效采样".into()));
        }

        let resampled = AudioProcessor::resample_linear(&raw_samples, raw_sr, target_sample_rate);
        let total_frames = resampled.len();

        let start_frame = trim_start_ms
            .map(|ms| ((ms.max(0) as f64 / 1000.0) * target_sample_rate as f64).round() as usize)
            .unwrap_or(0)
            .min(total_frames.saturating_sub(1));

        let end_frame = trim_end_ms
            .map(|ms| ((ms.max(0) as f64 / 1000.0) * target_sample_rate as f64).round() as usize)
            .unwrap_or(total_frames)
            .min(total_frames);

        if end_frame <= start_frame {
            return Err(CoreError::Audio("截取区间无效：结束时间必须大于起始时间".into()));
        }

        let slice = &resampled[start_frame..end_frame];
        AudioProcessor::write_mono_pcm16(slice, target_sample_rate, dest_wav_path)?;
        Ok(dest_wav_path.to_path_buf())
    }

    fn transcode_external_to_wav(
        source: &Path,
        dest_wav: &Path,
        sample_rate: u32,
    ) -> CoreResult<()> {
        #[cfg(target_os = "macos")]
        {
            let format_arg = format!("LEI16@{}", sample_rate);
            let status = Command::new("/usr/bin/afconvert")
                .args(["-f", "WAVE", "-d", &format_arg, "-c", "1"])
                .arg(source)
                .arg(dest_wav)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            if let Ok(st) = status {
                if st.success() && dest_wav.exists() {
                    return Ok(());
                }
            }
        }

        let sr_str = sample_rate.to_string();
        let status = Command::new("ffmpeg")
            .args(["-y", "-i"])
            .arg(source)
            .args(["-ac", "1", "-ar", &sr_str, "-c:a", "pcm_s16le"])
            .arg(dest_wav)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        match status {
            Ok(st) if st.success() && dest_wav.exists() => Ok(()),
            _ => Err(CoreError::Audio(format!(
                "无法解码音频格式 ({})，请转换为 WAV / M4A / MP3 或确保已安装 ffmpeg",
                source.display()
            ))),
        }
    }

    pub fn inspect_import_audio(&self, source_audio_path: &Path) -> CoreResult<AudioImportInspection> {
        let preview_dir = self.paths.runtime_directory.join("import-previews");
        fs::create_dir_all(&preview_dir)?;

        let mut hasher = Sha256::new();
        hasher.update(source_audio_path.to_string_lossy().as_bytes());
        if let Ok(meta) = fs::metadata(source_audio_path) {
            hasher.update(meta.len().to_le_bytes());
        }
        let hash = hex::encode(hasher.finalize());
        let preview_wav = preview_dir.join(format!("{}.wav", &hash[..16]));

        Self::normalize_to_wav(source_audio_path, &preview_wav, 24_000, None, None)?;
        let analysis = AudioProcessor::analyze_wav(&preview_wav)?;
        let peaks = AudioProcessor::extract_waveform_peaks(&preview_wav, 72)?;

        Ok(AudioImportInspection {
            normalized_wav_path: preview_wav.to_string_lossy().into_owned(),
            duration_ms: analysis.duration_ms,
            sample_rate: analysis.sample_rate,
            waveform_peaks: peaks,
        })
    }

    pub fn add_preset(
        &self,
        id: String,
        display_name: String,
        preset: CustomVoiceId,
        default_instruct: Option<String>,
    ) -> CoreResult<VoiceProfile> {
        let mut voices = self.list()?;
        if voices.iter().any(|v| v.id == id) {
            return Err(CoreError::VoiceAlreadyExists(id));
        }
        let now = Utc::now();
        let profile = VoiceProfile {
            id,
            display_name: display_name.trim().to_string(),
            source: VoiceSource::Preset {
                voice_id: preset,
                default_instruct: default_instruct
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
            },
            default_speed: 1.0,
            language: Some("zh".to_string()),
            notes: None,
            created_at: now,
            updated_at: now,
        };
        voices.push(profile.clone());
        self.save_all(&voices)?;
        Ok(profile)
    }

    pub fn add_cloned(
        &self,
        id: String,
        display_name: String,
        source_audio_path: &Path,
        reference_text: String,
        options: ClonedVoiceOptions,
    ) -> CoreResult<VoiceProfile> {
        if !source_audio_path.exists() {
            return Err(CoreError::FileNotFound(
                source_audio_path.display().to_string(),
            ));
        }
        let mut voices = self.list()?;
        if voices.iter().any(|v| v.id == id) {
            return Err(CoreError::VoiceAlreadyExists(id));
        }

        fs::create_dir_all(self.refs_dir())?;
        let rel_path = format!("refs/{}.wav", id);
        let dest_path = self.paths.voices_directory.join(&rel_path);
        Self::normalize_to_wav(
            source_audio_path,
            &dest_path,
            24_000,
            options.trim_start_ms,
            options.trim_end_ms,
        )?;

        let design_instruct = options
            .design_instruct
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let frozen_from_design = options
            .frozen_from_design
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let language = options
            .language
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| Some("zh".to_string()));

        let now = Utc::now();
        let profile = VoiceProfile {
            id,
            display_name: display_name.trim().to_string(),
            source: VoiceSource::Cloned {
                reference_audio_file: rel_path,
                reference_text: reference_text.trim().to_string(),
                design_instruct,
                frozen_from_design,
            },
            default_speed: 1.0,
            language,
            notes: None,
            created_at: now,
            updated_at: now,
        };
        voices.push(profile.clone());
        self.save_all(&voices)?;
        Ok(profile)
    }

    pub fn delete(&self, id: &str) -> CoreResult<()> {
        let mut voices = self.list()?;
        let Some(pos) = voices.iter().position(|v| v.id == id) else {
            return Err(CoreError::VoiceNotFound(id.to_string()));
        };
        let removed = voices.remove(pos);
        if let Some(ref_path) = self.resolve_reference_audio(&removed) {
            let _ = fs::remove_file(ref_path);
        }
        self.save_all(&voices)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn imports_master_wav_with_trim_and_normalizes_to_24k_mono() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let master_path = dir.path().join("master.wav");
        let sr = 16_000u32;
        let samples: Vec<f32> = (0..(sr * 4))
            .map(|i| (2.0 * std::f32::consts::PI * 330.0 * (i as f32 / sr as f32)).sin() * 0.4)
            .collect();
        AudioProcessor::write_mono_pcm16(&samples, sr, &master_path).unwrap();

        let store = VoiceBankStore::new(paths.clone());
        let inspection = store.inspect_import_audio(&master_path).unwrap();
        assert!((inspection.duration_ms - 4000).abs() <= 40);
        assert_eq!(inspection.sample_rate, 24_000);
        assert_eq!(inspection.waveform_peaks.len(), 72);

        let voice = store
            .add_cloned(
                "host-master".into(),
                "主理人母带".into(),
                &master_path,
                "欢迎来到今天的节目".into(),
                ClonedVoiceOptions {
                    trim_start_ms: Some(500),
                    trim_end_ms: Some(2500),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(voice.id, "host-master");
        assert_eq!(voice.default_speed, 1.0);
        let ref_wav = store.resolve_reference_audio(&voice).unwrap();
        assert!(ref_wav.exists());
        let ref_stats = AudioProcessor::analyze_wav(&ref_wav).unwrap();
        assert_eq!(ref_stats.sample_rate, 24_000);
        assert!((ref_stats.duration_ms - 2000).abs() <= 40);
    }

    #[test]
    fn list_auto_cleans_legacy_designed_entries_idempotently_and_rejects_corrupt_json() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let store = VoiceBankStore::new(paths.clone());
        let voices_path = paths.voices_directory.join("voices.json");
        let now = "2026-01-01T00:00:00Z";
        let legacy_json = serde_json::json!([
            {
                "id": "serena",
                "displayName": "Serena",
                "source": { "preset": { "voiceID": "serena" } },
                "defaultSpeed": 1.0,
                "language": "zh",
                "createdAt": now,
                "updatedAt": now
            },
            {
                "id": "legacy-designed",
                "displayName": "旧设计音色",
                "source": { "designed": { "instruct": "沉稳低沉男声" } },
                "defaultSpeed": 1.0,
                "language": "zh",
                "createdAt": now,
                "updatedAt": now
            },
            {
                "id": "host-cloned",
                "displayName": "主理人",
                "source": {
                    "cloned": {
                        "referenceAudioFile": "refs/host-cloned.wav",
                        "referenceText": "大家好",
                        "frozenFromDesign": "legacy-designed"
                    }
                },
                "defaultSpeed": 1.0,
                "language": "zh",
                "createdAt": now,
                "updatedAt": now
            }
        ]);
        fs::write(&voices_path, serde_json::to_string_pretty(&legacy_json).unwrap()).unwrap();

        let first = store.list().unwrap();
        let ids: Vec<&str> = first.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(ids, vec!["serena", "host-cloned"]);

        let rewritten_raw = fs::read_to_string(&voices_path).unwrap();
        assert!(!rewritten_raw.contains("\"id\": \"legacy-designed\""));
        assert!(!rewritten_raw.contains("\"designed\""));
        assert!(rewritten_raw.contains("\"frozenFromDesign\": \"legacy-designed\""));

        let second = store.list().unwrap();
        assert_eq!(first, second);

        fs::write(&voices_path, "{ not valid json").unwrap();
        assert!(matches!(store.list(), Err(CoreError::Json(_))));
    }
}
