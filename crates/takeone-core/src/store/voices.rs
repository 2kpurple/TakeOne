use chrono::Utc;
use std::fs;
use std::path::{Path, PathBuf};

use crate::domain::{
    CoreError, CoreResult, CustomVoiceId, VoiceProfile, VoiceScope, VoiceSource,
};
use crate::store::paths::{atomic_write_json, TakeOnePaths};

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
        let voices: Vec<VoiceProfile> = serde_json::from_str(&raw)?;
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
            scope: VoiceScope::Global,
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
        frozen_from_design: Option<String>,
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
        let ext = source_audio_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("wav");
        let rel_path = format!("refs/{}.{}", id, ext);
        let dest_path = self.paths.voices_directory.join(&rel_path);
        fs::copy(source_audio_path, &dest_path)?;

        let now = Utc::now();
        let profile = VoiceProfile {
            id,
            display_name: display_name.trim().to_string(),
            source: VoiceSource::Cloned {
                reference_audio_file: rel_path,
                reference_text: reference_text.trim().to_string(),
                frozen_from_design,
            },
            scope: VoiceScope::Global,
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

    pub fn add_designed(
        &self,
        id: String,
        display_name: String,
        instruct: String,
    ) -> CoreResult<VoiceProfile> {
        let mut voices = self.list()?;
        if voices.iter().any(|v| v.id == id) {
            return Err(CoreError::VoiceAlreadyExists(id));
        }
        let now = Utc::now();
        let profile = VoiceProfile {
            id,
            display_name: display_name.trim().to_string(),
            source: VoiceSource::Designed {
                instruct: instruct.trim().to_string(),
            },
            scope: VoiceScope::Global,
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

    pub fn freeze_designed(
        &self,
        source_id: &str,
        new_id: String,
        display_name: String,
        sample_audio_path: &Path,
        reference_text: String,
    ) -> CoreResult<VoiceProfile> {
        let source = self.get(source_id)?;
        if !matches!(source.source, VoiceSource::Designed { .. }) {
            return Err(CoreError::VoiceNotDesigned(source_id.to_string()));
        }
        self.add_cloned(
            new_id,
            display_name,
            sample_audio_path,
            reference_text,
            Some(source.id),
        )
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
