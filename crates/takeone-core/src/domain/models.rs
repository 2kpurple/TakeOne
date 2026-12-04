use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use super::pronunciation::{ProjectPronunciationConfig, PronunciationConfig};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CustomVoiceId {
    Aiden,
    Dylan,
    Eric,
    OnoAnna,
    Ryan,
    Serena,
    Sohee,
    UncleFu,
    Vivian,
}

impl CustomVoiceId {
    pub fn display_label(&self) -> &'static str {
        match self {
            Self::Aiden => "Aiden",
            Self::Dylan => "Dylan",
            Self::Eric => "Eric",
            Self::OnoAnna => "Ono Anna",
            Self::Ryan => "Ryan",
            Self::Serena => "Serena",
            Self::Sohee => "Sohee",
            Self::UncleFu => "Uncle Fu",
            Self::Vivian => "Vivian",
        }
    }

    pub fn api_name(&self) -> &'static str {
        match self {
            Self::Aiden => "aiden",
            Self::Dylan => "dylan",
            Self::Eric => "eric",
            Self::OnoAnna => "ono_anna",
            Self::Ryan => "ryan",
            Self::Serena => "serena",
            Self::Sohee => "sohee",
            Self::UncleFu => "uncle_fu",
            Self::Vivian => "vivian",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Qwen3TtsVariant {
    Base,
    CustomVoice,
    VoiceDesign,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VoiceSource {
    Cloned {
        #[serde(rename = "referenceAudioFile")]
        reference_audio_file: String,
        #[serde(rename = "referenceText")]
        reference_text: String,
        #[serde(
            rename = "designInstruct",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        design_instruct: Option<String>,
        #[serde(
            rename = "frozenFromDesign",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        frozen_from_design: Option<String>,
    },
    Preset {
        #[serde(rename = "voiceID")]
        voice_id: CustomVoiceId,
        #[serde(rename = "defaultInstruct", default)]
        default_instruct: Option<String>,
    },
}

impl VoiceSource {
    pub fn required_variant(&self) -> Qwen3TtsVariant {
        match self {
            Self::Cloned { .. } => Qwen3TtsVariant::Base,
            Self::Preset { .. } => Qwen3TtsVariant::CustomVoice,
        }
    }

    pub fn is_cloned(&self) -> bool {
        matches!(self, Self::Cloned { .. })
    }

    pub fn effective_instruct(&self, override_instruct: Option<&str>) -> Option<String> {
        let clean_override = override_instruct.map(str::trim).filter(|s| !s.is_empty());
        match self {
            Self::Cloned { .. } => None,
            Self::Preset {
                default_instruct, ..
            } => clean_override.map(String::from).or_else(|| {
                default_instruct
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfile {
    pub id: String,
    pub display_name: String,
    pub source: VoiceSource,
    #[serde(default = "default_speed")]
    pub default_speed: f64,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn default_speed() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastAssignment {
    #[serde(rename = "voiceID")]
    pub voice_id: String,
    #[serde(default)]
    pub speed: Option<f64>,
    #[serde(default)]
    pub instruct: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteringConfig {
    pub enabled: bool,
    pub trim_silence: bool,
    pub fade_ms: i32,
    #[serde(rename = "targetLUFS")]
    pub target_lufs: f64,
}

impl Default for MasteringConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            trim_silence: true,
            fade_ms: 10,
            target_lufs: -16.0,
        }
    }
}

pub const DEFAULT_SPEAKER_NAME: &str = "旁白";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectConfig {
    #[serde(default = "default_schema_version")]
    pub schema_version: i32,
    pub id: String,
    pub name: String,
    #[serde(default = "default_speaker_name")]
    pub default_speaker: String,
    #[serde(default)]
    pub cast: BTreeMap<String, CastAssignment>,
    #[serde(default = "default_pause_ms")]
    pub default_pause_ms: i32,
    #[serde(default)]
    pub mastering: MasteringConfig,
    #[serde(default)]
    pub pronunciation: ProjectPronunciationConfig,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn default_schema_version() -> i32 {
    1
}

fn default_speaker_name() -> String {
    DEFAULT_SPEAKER_NAME.to_string()
}

fn default_pause_ms() -> i32 {
    300
}

impl ProjectConfig {
    pub fn cast_for_speaker(&self, speaker: &str) -> Option<&CastAssignment> {
        self.cast.get(speaker)
    }

    pub fn voice_id_for_speaker(&self, speaker: &str) -> Option<&str> {
        self.cast.get(speaker).map(|c| c.voice_id.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesisMetrics {
    pub wall_ms: f64,
    pub audio_duration_ms: f64,
    pub rtf: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TakeSource {
    RecordedOriginal {
        #[serde(rename = "sourceAudioFile")]
        source_audio_file: String,
        #[serde(rename = "startMs")]
        start_ms: i32,
        #[serde(rename = "endMs")]
        end_ms: i32,
    },
    Synthesized {
        #[serde(rename = "modelID")]
        model_id: String,
        #[serde(rename = "voiceID")]
        voice_id: String,
        seed: u32,
        metrics: SynthesisMetrics,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QcWarning {
    DeadSilence { peak: f64 },
    RunawayDuration {
        #[serde(rename = "actualMs")]
        actual_ms: i32,
        #[serde(rename = "expectedMaxMs")]
        expected_max_ms: i32,
    },
    ExcessiveHeadSilence { ms: i32 },
    ExcessiveTailSilence { ms: i32 },
    LowWordCoverage { ratio: f64 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeRecord {
    pub id: String,
    pub audio_file: String,
    #[serde(default)]
    pub align_file: Option<String>,
    pub duration_ms: i32,
    pub source: TakeSource,
    pub content_fingerprint: String,
    #[serde(default)]
    pub qc_warnings: Vec<QcWarning>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentManifestEntry {
    pub id: String,
    pub content_fingerprint: String,
    #[serde(rename = "selectedTakeID", default)]
    pub selected_take_id: Option<String>,
    #[serde(default)]
    pub takes: Vec<TakeRecord>,
}

impl SegmentManifestEntry {
    pub fn selected_take(&self) -> Option<&TakeRecord> {
        let target = self.selected_take_id.as_deref()?;
        self.takes.iter().find(|t| t.id == target)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: i32,
    #[serde(rename = "projectID")]
    pub project_id: String,
    #[serde(default)]
    pub segments: Vec<SegmentManifestEntry>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "speaker")]
pub enum SegmentSyncState {
    UpToDate,
    Stale,
    Missing,
    UnmappedSpeaker(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignedWord {
    pub word: String,
    pub start_ms: i32,
    pub end_ms: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechSegment {
    pub start_sample: usize,
    pub end_sample: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StemExportMode {
    None,
    PerSegment,
    PerSpeaker,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelDownloadMirror {
    Modelscope,
    Huggingface,
}

impl Default for ModelDownloadMirror {
    fn default() -> Self {
        Self::Modelscope
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFamilyParams {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub request_options: BTreeMap<String, serde_json::Value>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub session_options: BTreeMap<String, serde_json::Value>,
}

impl ModelFamilyParams {
    /// TakeOne's curated recommended defaults for a model family.
    /// Kept separate from raw checkpoint defaults so cloning/studio quality stays consistent.
    pub fn recommended_defaults(family: &str) -> Self {
        let mut request_options = BTreeMap::new();
        let mut session_options = BTreeMap::new();
        if family == "qwen3_tts" {
            request_options.insert("temperature".into(), serde_json::json!(0.85));
            request_options.insert("top_p".into(), serde_json::json!(0.8));
            request_options.insert("top_k".into(), serde_json::json!(20));
            request_options.insert("repetition_penalty".into(), serde_json::json!(1.05));
            session_options.insert("mem_saver".into(), serde_json::json!(true));
            session_options.insert("voice_prompt_cache_slots".into(), serde_json::json!(8));
        }
        Self {
            request_options,
            session_options,
        }
    }

    /// Merge user overrides on top of recommended defaults for the given family.
    pub fn merged_with_defaults(&self, family: &str) -> Self {
        let mut effective = Self::recommended_defaults(family);
        for (k, v) in &self.request_options {
            if !v.is_null() {
                effective.request_options.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in &self.session_options {
            if !v.is_null() {
                effective.session_options.insert(k.clone(), v.clone());
            }
        }
        effective
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderSettings {
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
}

impl AiProviderSettings {
    pub fn is_configured(&self) -> bool {
        !self.base_url.trim().is_empty() && !self.model.trim().is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeOneSettings {
    #[serde(default = "default_schema_version")]
    pub schema_version: i32,
    #[serde(default)]
    pub models_directory_path: Option<String>,
    #[serde(default)]
    pub download_mirror: ModelDownloadMirror,
    #[serde(default)]
    pub pronunciation: PronunciationConfig,
    #[serde(default)]
    pub model_params: BTreeMap<String, ModelFamilyParams>,
    #[serde(default)]
    pub ai: AiProviderSettings,
    #[serde(default)]
    pub theme_accent: Option<String>,
    #[serde(default)]
    pub appearance: Option<String>,
}

impl TakeOneSettings {
    pub fn effective_family_params(&self, family: &str) -> ModelFamilyParams {
        match self.model_params.get(family) {
            Some(user_params) => user_params.merged_with_defaults(family),
            None => ModelFamilyParams::recommended_defaults(family),
        }
    }
}

impl Default for TakeOneSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            models_directory_path: None,
            download_mirror: ModelDownloadMirror::Modelscope,
            pronunciation: PronunciationConfig::default(),
            model_params: BTreeMap::new(),
            ai: AiProviderSettings::default(),
            theme_accent: Some("bear".to_string()),
            appearance: Some("light".to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineBackend {
    Metal,
    Cuda,
    Cpu,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum EngineStatus {
    Stopped,
    Starting { pid: u32 },
    Ready {
        port: u16,
        backend: EngineBackend,
        loaded_model: Option<String>,
    },
    Failed { reason: String },
}

pub fn slug_id(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if ch.is_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}
