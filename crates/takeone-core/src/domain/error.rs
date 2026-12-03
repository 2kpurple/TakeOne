use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("Invalid {field}: {detail}")]
    Validation { field: String, detail: String },

    #[error("File not found: {0}")]
    FileNotFound(String),

    #[error("Project not found: {0}")]
    ProjectNotFound(String),

    #[error("Project already exists at {0}")]
    ProjectAlreadyExists(String),

    #[error("Voice not found: {0}")]
    VoiceNotFound(String),

    #[error("Voice already exists: {0}")]
    VoiceAlreadyExists(String),

    #[error("Voice '{0}' is not a VoiceDesign profile and cannot be frozen")]
    VoiceNotDesigned(String),

    #[error("Segment not found: {0}")]
    SegmentNotFound(String),

    #[error("Take '{take_id}' not found on segment '{segment_id}'")]
    TakeNotFound { segment_id: String, take_id: String },

    #[error("Unmapped speaker(s): {0}")]
    UnmappedSpeakers(String),

    #[error("Missing selected take for segment '{0}'")]
    MissingSelectedTake(String),

    #[error("Empty export segments")]
    EmptyExportSegments,

    #[error("Audio processing error: {0}")]
    Audio(String),

    #[error("Engine error: {0}")]
    Engine(String),

    #[error("Network / download error: {0}")]
    Network(String),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
}

pub type CoreResult<T> = Result<T, CoreError>;
