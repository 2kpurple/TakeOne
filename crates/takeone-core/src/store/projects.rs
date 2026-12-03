use chrono::{DateTime, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::domain::{
    slug_id, AlignedWord, CastAssignment, CoreError, CoreResult, ExportSegmentTimelineInput,
    MasteringConfig, ProjectConfig, ProjectManifest, PronunciationAnalysis, PronunciationConfig,
    PronunciationNormalizer, PronunciationSpan, QualityChecker,
    ScriptMarkdownRebuilder, ScriptParseWarning, ScriptParser, ScriptSegment, ScriptSegmentDraft,
    SegmentDirectives, SegmentManifestEntry, SegmentSyncState, StemExportMode, SubtitleExporter,
    TakeRecord, TakeSource, VoiceSource,
};
use crate::engine::{AlignRequest, AudioInferenceClient, TtsRequest, TtsVoiceMode};
use crate::store::audio::{AudioProcessor, MasterSegmentInput};
use crate::store::models::ResolvedModelSet;
use crate::store::paths::{atomic_write_bytes, atomic_write_json, ExclusiveFileLock, TakeOnePaths};
use crate::store::voices::VoiceBankStore;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalBookmark {
    pub id: String,
    pub name: String,
    pub path: String,
    pub added_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub directory: String,
    pub is_external_bookmark: bool,
    pub ready_count: usize,
    pub total_count: usize,
    pub qc_warning_count: usize,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentCardDto {
    pub id: String,
    pub index: usize,
    pub section_title: Option<String>,
    pub speaker: Option<String>,
    pub speaker_color_index: usize,
    pub spoken_text: String,
    pub display_text: String,
    pub resolved_tts_text: String,
    pub directives: SegmentDirectives,
    pub resolved_voice_id: Option<String>,
    pub sync_state: SegmentSyncState,
    pub selected_take_id: Option<String>,
    pub takes: Vec<TakeRecord>,
    pub aligned_words: Vec<AlignedWord>,
    pub waveform_peaks: Vec<f32>,
    pub has_qc_warnings: bool,
    pub pronunciation: PronunciationAnalysis,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchSnapshot {
    pub project_directory: String,
    pub config: ProjectConfig,
    pub raw_script: String,
    pub cards: Vec<SegmentCardDto>,
    pub parse_warnings: Vec<ScriptParseWarning>,
    pub unmapped_speakers: Vec<String>,
    pub ready_count: usize,
    pub pending_count: usize,
    pub qc_warning_count: usize,
    pub estimated_total_duration_ms: i32,
    pub master_wav_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub master_wav_path: String,
    pub srt_path: String,
    pub words_json_path: String,
    pub timeline_json_path: String,
    pub stem_paths: Vec<String>,
    pub total_duration_ms: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAuditionResult {
    pub voice_id: String,
    pub text: String,
    pub spoken_text: String,
    pub audio_path: String,
    pub duration_ms: i32,
    pub waveform_peaks: Vec<f32>,
    pub seed: u32,
}

#[derive(Debug, Clone)]
pub struct ProjectStore {
    paths: TakeOnePaths,
}

impl ProjectStore {
    pub fn new(paths: TakeOnePaths) -> Self {
        Self { paths }
    }

    pub fn list_projects(&self, pronunciation: &PronunciationConfig) -> CoreResult<Vec<ProjectSummary>> {
        let mut results = Vec::new();
        let mut seen_dirs = HashSet::new();

        if self.paths.projects_directory.exists() {
            if let Ok(entries) = fs::read_dir(&self.paths.projects_directory) {
                for entry in entries.flatten() {
                    let dir = entry.path();
                    if dir.is_dir() && dir.join("project.json").exists() {
                        if let Ok(summary) = self.build_summary(&dir, false, pronunciation) {
                            seen_dirs.insert(dir.clone());
                            results.push(summary);
                        }
                    }
                }
            }
        }

        for bm in self.load_bookmarks() {
            let dir = PathBuf::from(&bm.path);
            if !seen_dirs.contains(&dir) && dir.join("project.json").exists() {
                if let Ok(summary) = self.build_summary(&dir, true, pronunciation) {
                    seen_dirs.insert(dir);
                    results.push(summary);
                }
            }
        }

        results.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(results)
    }

    pub fn resolve_project_dir(&self, project_id: &str) -> CoreResult<PathBuf> {
        let managed = self.paths.projects_directory.join(project_id);
        if managed.join("project.json").exists() {
            return Ok(managed);
        }
        if let Ok(entries) = fs::read_dir(&self.paths.projects_directory) {
            for entry in entries.flatten() {
                let dir = entry.path();
                if let Ok(cfg) = self.load_config(&dir) {
                    if cfg.id == project_id {
                        return Ok(dir);
                    }
                }
            }
        }
        for bm in self.load_bookmarks() {
            let dir = PathBuf::from(&bm.path);
            if let Ok(cfg) = self.load_config(&dir) {
                if cfg.id == project_id {
                    return Ok(dir);
                }
            }
        }
        Err(CoreError::ProjectNotFound(project_id.to_string()))
    }

    pub fn create_project(
        &self,
        name: &str,
        default_voice_id: &str,
        initial_script: Option<&str>,
        external_dir: Option<&Path>,
    ) -> CoreResult<(ProjectConfig, PathBuf)> {
        self.paths.ensure_directories()?;
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err(CoreError::Validation {
                field: "name".into(),
                detail: "项目名称不能为空".into(),
            });
        }
        let id = slug_id(clean_name, "project");
        let dir = match external_dir {
            Some(ext) => ext.to_path_buf(),
            None => self.paths.projects_directory.join(&id),
        };
        if dir.join("project.json").exists() {
            return Err(CoreError::ProjectAlreadyExists(dir.display().to_string()));
        }

        fs::create_dir_all(&dir)?;
        let now = Utc::now();
        let config = ProjectConfig {
            schema_version: 1,
            id: id.clone(),
            name: clean_name.to_string(),
            default_voice_id: default_voice_id.to_string(),
            cast: BTreeMap::new(),
            private_voices: Vec::new(),
            default_pause_ms: 300,
            mastering: MasteringConfig::default(),
            created_at: now,
            updated_at: now,
        };
        self.save_config(&config, &dir)?;

        let script = initial_script.unwrap_or("");
        atomic_write_bytes(&dir.join("script.md"), script.as_bytes())?;

        let manifest = ProjectManifest {
            schema_version: 1,
            project_id: id.clone(),
            segments: Vec::new(),
            updated_at: now,
        };
        self.save_manifest(&manifest, &dir)?;

        if external_dir.is_some() {
            self.add_bookmark(&config, &dir)?;
        }

        Ok((config, dir))
    }

    pub fn mount_external_project(&self, dir: &Path) -> CoreResult<ProjectConfig> {
        let config = self.load_config(dir)?;
        self.add_bookmark(&config, dir)?;
        Ok(config)
    }

    pub fn unmount_external_project(&self, dir: &Path) -> CoreResult<()> {
        let mut bookmarks = self.load_bookmarks();
        let target = dir.to_string_lossy();
        bookmarks.retain(|b| b.path != target);
        atomic_write_json(&self.paths.bookmarks_file, &bookmarks)
    }

    pub fn load_config(&self, project_dir: &Path) -> CoreResult<ProjectConfig> {
        let path = project_dir.join("project.json");
        if !path.exists() {
            return Err(CoreError::FileNotFound(path.display().to_string()));
        }
        let raw = fs::read_to_string(&path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save_config(&self, config: &ProjectConfig, project_dir: &Path) -> CoreResult<()> {
        let _lock = ExclusiveFileLock::acquire_sync(
            &project_dir.join(".project.lock"),
            Duration::from_secs(10),
        )?;
        atomic_write_json(&project_dir.join("project.json"), config)
    }

    pub fn load_script(&self, project_dir: &Path) -> CoreResult<String> {
        let path = project_dir.join("script.md");
        if !path.exists() {
            return Ok(String::new());
        }
        Ok(fs::read_to_string(&path)?)
    }

    pub fn save_script(&self, script: &str, project_dir: &Path) -> CoreResult<()> {
        atomic_write_bytes(&project_dir.join("script.md"), script.as_bytes())
    }

    pub fn load_manifest(&self, project_dir: &Path, project_id: &str) -> CoreResult<ProjectManifest> {
        let path = project_dir.join("manifest.json");
        if !path.exists() {
            return Ok(ProjectManifest {
                schema_version: 1,
                project_id: project_id.to_string(),
                segments: Vec::new(),
                updated_at: Utc::now(),
            });
        }
        let raw = fs::read_to_string(&path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save_manifest(&self, manifest: &ProjectManifest, project_dir: &Path) -> CoreResult<()> {
        let _lock = ExclusiveFileLock::acquire_sync(
            &project_dir.join(".manifest.lock"),
            Duration::from_secs(10),
        )?;
        atomic_write_json(&project_dir.join("manifest.json"), manifest)
    }

    pub fn load_snapshot(
        &self,
        project_dir: &Path,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.load_config(project_dir)?;
        let raw_script = self.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw_script, pronunciation);
        let manifest = self.load_manifest(project_dir, &config.id)?;

        let manifest_by_id: BTreeMap<&str, &SegmentManifestEntry> = manifest
            .segments
            .iter()
            .map(|e| (e.id.as_str(), e))
            .collect();

        let mut unmapped_set = HashSet::new();
        let mut unmapped_speakers = Vec::new();
        let mut cards = Vec::with_capacity(parsed.segments.len());

        let mut ready_count = 0usize;
        let mut pending_count = 0usize;
        let mut qc_warning_count = 0usize;
        let mut estimated_total_duration_ms = 0i32;

        for (i, seg) in parsed.segments.iter().enumerate() {
            let resolved_voice_id = config
                .voice_id_for_speaker(seg.speaker.as_deref())
                .map(String::from);

            let entry = manifest_by_id.get(seg.id.as_str()).copied();
            let selected_take = entry.and_then(|e| e.selected_take());

            let sync_state = if let (Some(speaker), None) = (&seg.speaker, &resolved_voice_id) {
                if unmapped_set.insert(speaker.clone()) {
                    unmapped_speakers.push(speaker.clone());
                }
                SegmentSyncState::UnmappedSpeaker(speaker.clone())
            } else if let Some(take) = selected_take {
                let voice_matches = match &take.source {
                    TakeSource::Synthesized { voice_id, .. } => {
                        resolved_voice_id.as_deref() == Some(voice_id.as_str())
                    }
                    TakeSource::RecordedOriginal { .. } => true,
                };
                if take.content_fingerprint == seg.content_fingerprint
                    && voice_matches
                    && project_dir.join(&take.audio_file).exists()
                {
                    SegmentSyncState::UpToDate
                } else {
                    SegmentSyncState::Stale
                }
            } else {
                SegmentSyncState::Missing
            };

            match sync_state {
                SegmentSyncState::UpToDate => ready_count += 1,
                _ => pending_count += 1,
            }

            let aligned_words = selected_take
                .and_then(|t| t.align_file.as_deref())
                .and_then(|rel| fs::read_to_string(project_dir.join(rel)).ok())
                .and_then(|raw| serde_json::from_str::<Vec<AlignedWord>>(&raw).ok())
                .unwrap_or_default();

            let waveform_peaks = selected_take
                .map(|t| project_dir.join(&t.audio_file))
                .filter(|p| p.exists())
                .and_then(|p| AudioProcessor::extract_waveform_peaks(&p, 112).ok())
                .unwrap_or_default();

            let has_qc_warnings = selected_take
                .map(|t| !t.qc_warnings.is_empty())
                .unwrap_or(false);
            if has_qc_warnings {
                qc_warning_count += 1;
            }

            if let Some(take) = selected_take {
                estimated_total_duration_ms += take.duration_ms;
                if i + 1 < parsed.segments.len() {
                    estimated_total_duration_ms +=
                        seg.directives.pause_after_ms.unwrap_or(config.default_pause_ms);
                }
            }

            let speaker_color_index = seg
                .speaker
                .as_deref()
                .map(stable_color_index)
                .unwrap_or(0);

            let analysis = PronunciationNormalizer::analyze(&seg.spoken_text, pronunciation);

            cards.push(SegmentCardDto {
                id: seg.id.clone(),
                index: seg.index,
                section_title: seg.section_title.clone(),
                speaker: seg.speaker.clone(),
                speaker_color_index,
                spoken_text: seg.spoken_text.clone(),
                display_text: seg.display_text.clone(),
                resolved_tts_text: seg.resolved_tts_text.clone(),
                directives: seg.directives.clone(),
                resolved_voice_id,
                sync_state,
                selected_take_id: entry.and_then(|e| e.selected_take_id.clone()),
                takes: entry.map(|e| e.takes.clone()).unwrap_or_default(),
                aligned_words,
                waveform_peaks,
                has_qc_warnings,
                pronunciation: analysis,
            });
        }

        let master_path = project_dir.join("export").join("master.wav");
        let master_wav_path = if master_path.exists() {
            Some(master_path.to_string_lossy().into_owned())
        } else {
            None
        };

        Ok(WorkbenchSnapshot {
            project_directory: project_dir.to_string_lossy().into_owned(),
            config,
            raw_script,
            cards,
            parse_warnings: parsed.warnings,
            unmapped_speakers,
            ready_count,
            pending_count,
            qc_warning_count,
            estimated_total_duration_ms,
            master_wav_path,
        })
    }

    fn build_summary(
        &self,
        dir: &Path,
        is_external: bool,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<ProjectSummary> {
        let config = self.load_config(dir)?;
        let raw_script = self.load_script(dir)?;
        let parsed = ScriptParser::parse(&raw_script, pronunciation);
        let manifest = self.load_manifest(dir, &config.id)?;
        let map: BTreeMap<&str, &SegmentManifestEntry> = manifest
            .segments
            .iter()
            .map(|e| (e.id.as_str(), e))
            .collect();

        let mut ready = 0usize;
        let mut qc = 0usize;
        for seg in &parsed.segments {
            if let Some(take) = map.get(seg.id.as_str()).and_then(|e| e.selected_take()) {
                if take.content_fingerprint == seg.content_fingerprint
                    && dir.join(&take.audio_file).exists()
                {
                    ready += 1;
                }
                if !take.qc_warnings.is_empty() {
                    qc += 1;
                }
            }
        }

        Ok(ProjectSummary {
            id: config.id,
            name: config.name,
            directory: dir.to_string_lossy().into_owned(),
            is_external_bookmark: is_external,
            ready_count: ready,
            total_count: parsed.segments.len(),
            qc_warning_count: qc,
            updated_at: config.updated_at,
        })
    }

    fn load_bookmarks(&self) -> Vec<ExternalBookmark> {
        fs::read_to_string(&self.paths.bookmarks_file)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn add_bookmark(&self, config: &ProjectConfig, dir: &Path) -> CoreResult<()> {
        let mut bookmarks = self.load_bookmarks();
        let path_str = dir.to_string_lossy().into_owned();
        bookmarks.retain(|b| b.path != path_str);
        bookmarks.push(ExternalBookmark {
            id: config.id.clone(),
            name: config.name.clone(),
            path: path_str,
            added_at: Utc::now(),
        });
        atomic_write_json(&self.paths.bookmarks_file, &bookmarks)
    }
}

pub struct ProjectOrchestrator {
    paths: TakeOnePaths,
    project_store: ProjectStore,
    voice_store: VoiceBankStore,
}

impl ProjectOrchestrator {
    pub fn new(paths: TakeOnePaths) -> Self {
        let project_store = ProjectStore::new(paths.clone());
        let voice_store = VoiceBankStore::new(paths.clone());
        Self {
            paths,
            project_store,
            voice_store,
        }
    }

    pub fn update_segment(
        &self,
        project_dir: &Path,
        segment_id: &str,
        speaker: Option<String>,
        spoken_text: String,
        directives: SegmentDirectives,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let raw = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw, pronunciation);
        let mut found = false;
        let drafts: Vec<ScriptSegmentDraft> = parsed
            .segments
            .into_iter()
            .map(|seg| {
                if seg.id == segment_id {
                    found = true;
                    ScriptSegmentDraft {
                        section_title: seg.section_title,
                        speaker: speaker.clone().filter(|s| !s.trim().is_empty()),
                        spoken_text: spoken_text.clone(),
                        directives: directives.clone(),
                    }
                } else {
                    ScriptSegmentDraft {
                        section_title: seg.section_title,
                        speaker: seg.speaker,
                        spoken_text: seg.spoken_text,
                        directives: seg.directives,
                    }
                }
            })
            .collect();
        if !found {
            return Err(CoreError::SegmentNotFound(segment_id.to_string()));
        }
        let rebuilt = ScriptMarkdownRebuilder::rebuild(&drafts);
        self.project_store.save_script(&rebuilt, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn add_segment(
        &self,
        project_dir: &Path,
        speaker: Option<String>,
        spoken_text: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let raw = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw, pronunciation);
        let last_section = parsed.segments.last().and_then(|s| s.section_title.clone());
        let mut drafts: Vec<ScriptSegmentDraft> = parsed
            .segments
            .into_iter()
            .map(|seg| ScriptSegmentDraft {
                section_title: seg.section_title,
                speaker: seg.speaker,
                spoken_text: seg.spoken_text,
                directives: seg.directives,
            })
            .collect();
        drafts.push(ScriptSegmentDraft {
            section_title: last_section,
            speaker: speaker.filter(|s| !s.trim().is_empty()),
            spoken_text,
            directives: SegmentDirectives::default(),
        });
        let rebuilt = ScriptMarkdownRebuilder::rebuild(&drafts);
        self.project_store.save_script(&rebuilt, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn delete_segment(
        &self,
        project_dir: &Path,
        segment_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let raw = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw, pronunciation);
        let drafts: Vec<ScriptSegmentDraft> = parsed
            .segments
            .into_iter()
            .filter(|seg| seg.id != segment_id)
            .map(|seg| ScriptSegmentDraft {
                section_title: seg.section_title,
                speaker: seg.speaker,
                spoken_text: seg.spoken_text,
                directives: seg.directives,
            })
            .collect();
        let rebuilt = ScriptMarkdownRebuilder::rebuild(&drafts);
        self.project_store.save_script(&rebuilt, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn apply_inline_override(
        &self,
        project_dir: &Path,
        segment_id: &str,
        span: &PronunciationSpan,
        new_spoken: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let raw = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw, pronunciation);
        let seg = parsed
            .segments
            .iter()
            .find(|s| s.id == segment_id)
            .ok_or_else(|| CoreError::SegmentNotFound(segment_id.to_string()))?;
        let updated_text =
            PronunciationNormalizer::applying_inline_override(&seg.spoken_text, span, new_spoken);
        self.update_segment(
            project_dir,
            segment_id,
            seg.speaker.clone(),
            updated_text,
            seg.directives.clone(),
            pronunciation,
        )
    }

    pub fn remove_inline_override(
        &self,
        project_dir: &Path,
        segment_id: &str,
        span: &PronunciationSpan,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let raw = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw, pronunciation);
        let seg = parsed
            .segments
            .iter()
            .find(|s| s.id == segment_id)
            .ok_or_else(|| CoreError::SegmentNotFound(segment_id.to_string()))?;
        let updated_text = PronunciationNormalizer::removing_inline_override(&seg.spoken_text, span);
        self.update_segment(
            project_dir,
            segment_id,
            seg.speaker.clone(),
            updated_text,
            seg.directives.clone(),
            pronunciation,
        )
    }

    pub fn assign_speaker(
        &self,
        project_dir: &Path,
        speaker: Option<&str>,
        voice_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let mut config = self.project_store.load_config(project_dir)?;
        match speaker {
            Some(name) if !name.trim().is_empty() => {
                config.cast.insert(
                    name.trim().to_string(),
                    CastAssignment {
                        voice_id: voice_id.to_string(),
                        speed: None,
                        instruct: None,
                    },
                );
            }
            _ => {
                config.default_voice_id = voice_id.to_string();
            }
        }
        config.updated_at = Utc::now();
        self.project_store.save_config(&config, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn select_take(
        &self,
        project_dir: &Path,
        segment_id: &str,
        take_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let mut manifest = self.project_store.load_manifest(project_dir, &config.id)?;
        let entry = manifest
            .segments
            .iter_mut()
            .find(|s| s.id == segment_id)
            .ok_or_else(|| CoreError::SegmentNotFound(segment_id.to_string()))?;
        if !entry.takes.iter().any(|t| t.id == take_id) {
            return Err(CoreError::TakeNotFound {
                segment_id: segment_id.to_string(),
                take_id: take_id.to_string(),
            });
        }
        entry.selected_take_id = Some(take_id.to_string());
        manifest.updated_at = Utc::now();
        self.project_store.save_manifest(&manifest, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn delete_take(
        &self,
        project_dir: &Path,
        segment_id: &str,
        take_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let mut manifest = self.project_store.load_manifest(project_dir, &config.id)?;
        let entry = manifest
            .segments
            .iter_mut()
            .find(|s| s.id == segment_id)
            .ok_or_else(|| CoreError::SegmentNotFound(segment_id.to_string()))?;

        let pos = entry
            .takes
            .iter()
            .position(|t| t.id == take_id)
            .ok_or_else(|| CoreError::TakeNotFound {
                segment_id: segment_id.to_string(),
                take_id: take_id.to_string(),
            })?;

        let removed = entry.takes.remove(pos);
        let audio_path = project_dir.join(&removed.audio_file);
        if audio_path.exists() {
            let _ = fs::remove_file(&audio_path);
        }
        if let Some(ref rel_align) = removed.align_file {
            let align_path = project_dir.join(rel_align);
            if align_path.exists() {
                let _ = fs::remove_file(&align_path);
            }
        }

        if entry.selected_take_id.as_deref() == Some(take_id) {
            entry.selected_take_id = entry.takes.last().map(|t| t.id.clone());
        }
        manifest.updated_at = Utc::now();
        self.project_store.save_manifest(&manifest, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    /// Incremental synthesis: skips unchanged segments whose fingerprint matches their selected take.
    pub async fn render_project<C: AudioInferenceClient>(
        &self,
        project_dir: &Path,
        client: &C,
        models: &ResolvedModelSet,
        pronunciation: &PronunciationConfig,
        only_segment_id: Option<&str>,
        force_retake: bool,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let raw_script = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw_script, pronunciation);
        let mut manifest = self.project_store.load_manifest(project_dir, &config.id)?;

        // Guard unmapped speakers before invoking engine
        let mut unmapped = Vec::new();
        for seg in &parsed.segments {
            if let Some(ref sp) = seg.speaker {
                if !config.cast.contains_key(sp) && !unmapped.contains(sp) {
                    unmapped.push(sp.clone());
                }
            }
        }
        if !unmapped.is_empty() {
            return Err(CoreError::UnmappedSpeakers(unmapped.join(", ")));
        }

        for seg in &parsed.segments {
            if let Some(target_id) = only_segment_id {
                if seg.id != target_id {
                    continue;
                }
            }

            let voice_id = config
                .voice_id_for_speaker(seg.speaker.as_deref())
                .ok_or_else(|| CoreError::UnmappedSpeakers(seg.speaker.clone().unwrap_or_default()))?;

            let existing_idx = manifest.segments.iter().position(|e| e.id == seg.id);
            if !force_retake {
                if let Some(idx) = existing_idx {
                    if let Some(take) = manifest.segments[idx].selected_take() {
                        let voice_matches = match &take.source {
                            TakeSource::Synthesized { voice_id: tv, .. } => tv == voice_id,
                            TakeSource::RecordedOriginal { .. } => true,
                        };
                        if take.content_fingerprint == seg.content_fingerprint
                            && voice_matches
                            && project_dir.join(&take.audio_file).exists()
                        {
                            continue;
                        }
                    }
                }
            }

            let voice = config
                .private_voices
                .iter()
                .find(|v| v.id == voice_id)
                .cloned()
                .map(Ok)
                .unwrap_or_else(|| self.voice_store.get(voice_id))?;

            let next_take_num = existing_idx
                .map(|i| {
                    manifest.segments[i]
                        .takes
                        .iter()
                        .filter_map(|t| t.id.strip_prefix("take-").and_then(|n| n.parse::<usize>().ok()))
                        .max()
                        .unwrap_or(0)
                        + 1
                })
                .unwrap_or(1);
            let take_id = format!("take-{:02}", next_take_num);

            let take_record = self
                .synthesize_segment_with_retry(
                    project_dir,
                    seg,
                    &voice,
                    &take_id,
                    client,
                    models,
                )
                .await?;

            if let Some(idx) = existing_idx {
                manifest.segments[idx].content_fingerprint = seg.content_fingerprint.clone();
                manifest.segments[idx].selected_take_id = Some(take_record.id.clone());
                manifest.segments[idx].takes.push(take_record);
            } else {
                manifest.segments.push(SegmentManifestEntry {
                    id: seg.id.clone(),
                    content_fingerprint: seg.content_fingerprint.clone(),
                    selected_take_id: Some(take_record.id.clone()),
                    takes: vec![take_record],
                });
            }
            manifest.updated_at = Utc::now();
            self.project_store.save_manifest(&manifest, project_dir)?;
        }

        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub async fn synthesize_voice_audition<C: AudioInferenceClient>(
        &self,
        voice_id: &str,
        raw_text: &str,
        client: &C,
        models: &ResolvedModelSet,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<VoiceAuditionResult> {
        let voice = self.voice_store.get(voice_id)?;
        let analysis = PronunciationNormalizer::analyze(raw_text, pronunciation);
        let effective_speed = voice.default_speed;
        let (voice_mode, family) =
            self.build_voice_mode(&voice, None, models, effective_speed)?;
        let seed: u32 = rand::rng().random_range(1..1_000_000);

        let audition_dir = self.paths.runtime_directory.join("auditions");
        fs::create_dir_all(&audition_dir)?;
        let audio_path = audition_dir.join(format!("{}-{}.wav", slug_id(voice_id, "voice"), seed));
        let request_options = TakeOnePaths::load_settings(&self.paths.settings_file)
            .effective_family_params(&family)
            .request_options;

        let req = TtsRequest {
            family: family.clone(),
            text: analysis.spoken_text.clone(),
            voice_mode,
            language: voice.language.clone(),
            speed: Some(effective_speed),
            seed: Some(seed),
            request_options,
        };
        let _metrics = client.synthesize(&req, &audio_path).await?;
        if family == "qwen3_tts"
            && !matches!(voice.source, VoiceSource::Cloned { .. })
            && (effective_speed - 1.0).abs() > 0.01
        {
            AudioProcessor::time_stretch_pitch_preserving(
                &audio_path,
                &audio_path,
                effective_speed,
            )?;
        }
        let stats = AudioProcessor::analyze_wav(&audio_path)?;
        let peaks = AudioProcessor::extract_waveform_peaks(&audio_path, 72)?;

        Ok(VoiceAuditionResult {
            voice_id: voice.id,
            text: raw_text.to_string(),
            spoken_text: analysis.spoken_text,
            audio_path: audio_path.to_string_lossy().into_owned(),
            duration_ms: stats.duration_ms,
            waveform_peaks: peaks,
            seed,
        })
    }

    pub fn export_project(
        &self,
        project_dir: &Path,
        stem_mode: StemExportMode,
        override_mastering: Option<MasteringConfig>,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<ExportResult> {
        let mut config = self.project_store.load_config(project_dir)?;
        if let Some(m) = override_mastering {
            config.mastering = m;
            config.updated_at = Utc::now();
            self.project_store.save_config(&config, project_dir)?;
        }

        let raw_script = self.project_store.load_script(project_dir)?;
        let parsed = ScriptParser::parse(&raw_script, pronunciation);
        let manifest = self.project_store.load_manifest(project_dir, &config.id)?;
        let map: BTreeMap<&str, &SegmentManifestEntry> = manifest
            .segments
            .iter()
            .map(|e| (e.id.as_str(), e))
            .collect();

        let mut master_inputs = Vec::new();
        let mut selected_meta = Vec::new();

        for seg in &parsed.segments {
            let take = map
                .get(seg.id.as_str())
                .and_then(|e| e.selected_take())
                .ok_or_else(|| CoreError::MissingSelectedTake(seg.id.clone()))?;
            let wav_path = project_dir.join(&take.audio_file);
            if !wav_path.exists() {
                return Err(CoreError::FileNotFound(wav_path.display().to_string()));
            }
            let pause_after = seg
                .directives
                .pause_after_ms
                .unwrap_or(config.default_pause_ms);
            master_inputs.push(MasterSegmentInput {
                segment_id: seg.id.clone(),
                speaker: seg.speaker.clone(),
                wav_path,
                pause_after_ms: pause_after,
            });
            let words = take
                .align_file
                .as_deref()
                .and_then(|rel| fs::read_to_string(project_dir.join(rel)).ok())
                .and_then(|s| serde_json::from_str::<Vec<AlignedWord>>(&s).ok())
                .unwrap_or_default();
            selected_meta.push((seg, take, pause_after, words));
        }

        let export_dir = project_dir.join("export");
        let concat = AudioProcessor::master_and_concatenate(
            &master_inputs,
            &export_dir,
            &config.mastering,
            stem_mode,
        )?;

        let timeline_inputs: Vec<ExportSegmentTimelineInput> = selected_meta
            .into_iter()
            .zip(concat.timings.iter())
            .map(|((seg, take, pause_after, words), timing)| ExportSegmentTimelineInput {
                segment_id: seg.id.clone(),
                take_id: take.id.clone(),
                speaker: seg.speaker.clone(),
                display_text: seg.display_text.clone(),
                start_ms: timing.start_ms,
                duration_ms: timing.duration_ms,
                head_trim_ms: timing.head_trim_ms,
                pause_after_ms: pause_after,
                aligned_words: words,
            })
            .collect();

        let artifacts = SubtitleExporter::build(&timeline_inputs);
        let srt_path = export_dir.join("captions.srt");
        let words_path = export_dir.join("words.json");
        let timeline_path = export_dir.join("timeline.json");

        atomic_write_bytes(&srt_path, artifacts.srt.as_bytes())?;
        atomic_write_json(&words_path, &artifacts.words)?;
        atomic_write_json(&timeline_path, &artifacts.timeline)?;

        Ok(ExportResult {
            master_wav_path: concat.master_wav_path.to_string_lossy().into_owned(),
            srt_path: srt_path.to_string_lossy().into_owned(),
            words_json_path: words_path.to_string_lossy().into_owned(),
            timeline_json_path: timeline_path.to_string_lossy().into_owned(),
            stem_paths: concat
                .stem_paths
                .into_iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
            total_duration_ms: concat.total_duration_ms,
        })
    }

    async fn synthesize_segment_with_retry<C: AudioInferenceClient>(
        &self,
        project_dir: &Path,
        seg: &ScriptSegment,
        voice: &crate::domain::VoiceProfile,
        take_id: &str,
        client: &C,
        models: &ResolvedModelSet,
    ) -> CoreResult<TakeRecord> {
        let rel_audio = format!("takes/{}/{}.wav", seg.id, take_id);
        let rel_align = format!("takes/{}/{}.align.json", seg.id, take_id);
        let audio_path = project_dir.join(&rel_audio);
        let align_path = project_dir.join(&rel_align);
        let effective_speed = seg.directives.speed.unwrap_or(voice.default_speed);
        let (voice_mode, family) = self.build_voice_mode(
            voice,
            seg.directives.emotion.as_deref(),
            models,
            effective_speed,
        )?;
        let needs_post_stretch = family == "qwen3_tts"
            && !matches!(voice.source, VoiceSource::Cloned { .. })
            && (effective_speed - 1.0).abs() > 0.01;
        let request_options = TakeOnePaths::load_settings(&self.paths.settings_file)
            .effective_family_params(&family)
            .request_options;

        let mut last_record: Option<TakeRecord> = None;

        for attempt in 0..3 {
            let seed: u32 = rand::rng().random_range(1..1_000_000);
            let req = TtsRequest {
                family: family.clone(),
                text: seg.resolved_tts_text.clone(),
                voice_mode: voice_mode.clone(),
                language: voice.language.clone(),
                speed: Some(effective_speed),
                seed: Some(seed),
                request_options: request_options.clone(),
            };
            let metrics = client.synthesize(&req, &audio_path).await?;
            if needs_post_stretch {
                AudioProcessor::time_stretch_pitch_preserving(
                    &audio_path,
                    &audio_path,
                    effective_speed,
                )?;
            }
            let stats = AudioProcessor::analyze_wav(&audio_path)?;

            let mut aligned_words = Vec::new();
            let mut align_file = None;
            if let Some(ref aligner) = models.aligner {
                let align_req = AlignRequest {
                    model_id: aligner.id.clone(),
                    audio_path: audio_path.clone(),
                    text: seg.resolved_tts_text.clone(),
                    language: "Chinese".to_string(),
                };
                if let Ok(words) = client.align(&align_req).await {
                    if !words.is_empty() {
                        let _ = atomic_write_json(&align_path, &words);
                        align_file = Some(rel_align.clone());
                        aligned_words = words;
                    }
                }
            }

            let qc_warnings = QualityChecker::evaluate(
                &seg.resolved_tts_text,
                stats.duration_ms,
                stats.peak,
                stats.head_silence_ms,
                stats.tail_silence_ms,
                &aligned_words,
            );

            let record = TakeRecord {
                id: take_id.to_string(),
                audio_file: rel_audio.clone(),
                align_file,
                duration_ms: stats.duration_ms,
                source: TakeSource::Synthesized {
                    model_id: voice_mode.model_id().to_string(),
                    voice_id: voice.id.clone(),
                    seed,
                    metrics,
                },
                content_fingerprint: seg.content_fingerprint.clone(),
                qc_warnings: qc_warnings.clone(),
                created_at: Utc::now(),
            };

            if !QualityChecker::has_hard_fault(&qc_warnings) || attempt == 2 {
                return Ok(record);
            }
            last_record = Some(record);
        }

        Ok(last_record.expect("at least one attempt ran"))
    }

    fn build_voice_mode(
        &self,
        voice: &crate::domain::VoiceProfile,
        emotion: Option<&str>,
        models: &ResolvedModelSet,
        effective_speed: f64,
    ) -> CoreResult<(TtsVoiceMode, String)> {
        match &voice.source {
            VoiceSource::Cloned {
                reference_text, ..
            } => {
                let model = models
                    .base_tts
                    .clone()
                    .ok_or_else(|| CoreError::Engine("未安装 Qwen3-TTS Base 克隆模型".into()))?;
                let mut ref_path = self
                    .voice_store
                    .resolve_reference_audio(voice)
                    .ok_or_else(|| CoreError::FileNotFound("克隆参考音频缺失".into()))?;
                // Qwen3-TTS has no native `speed` parameter: pace-match cloning by feeding
                // a pitch-preserving time-stretched copy of the reference master audio.
                if model.family == "qwen3_tts" && (effective_speed - 1.0).abs() > 0.01 {
                    ref_path = self.prepare_speed_matched_reference(&ref_path, effective_speed)?;
                }
                Ok((
                    TtsVoiceMode::CloneIcl {
                        model_id: model.id,
                        reference_audio_path: ref_path,
                        reference_text: reference_text.clone(),
                    },
                    model.family,
                ))
            }
            VoiceSource::Preset {
                voice_id,
                default_instruct,
            } => {
                let model = models
                    .custom_voice_tts
                    .clone()
                    .ok_or_else(|| CoreError::Engine("未安装 Qwen3-TTS CustomVoice 预设模型".into()))?;
                let instruct = emotion
                    .map(String::from)
                    .or_else(|| default_instruct.clone());
                Ok((
                    TtsVoiceMode::CustomVoice {
                        model_id: model.id,
                        voice: *voice_id,
                        instruct,
                    },
                    model.family,
                ))
            }
            VoiceSource::Designed { instruct } => {
                let model = models
                    .voice_design_tts
                    .clone()
                    .ok_or_else(|| CoreError::Engine("未安装 Qwen3-TTS VoiceDesign 设计模型".into()))?;
                let merged = match emotion {
                    Some(e) if !e.trim().is_empty() => format!("{}，{}", instruct, e.trim()),
                    _ => instruct.clone(),
                };
                Ok((
                    TtsVoiceMode::VoiceDesign {
                        model_id: model.id,
                        instruct: merged,
                    },
                    model.family,
                ))
            }
        }
    }

    fn prepare_speed_matched_reference(
        &self,
        ref_wav: &Path,
        speed: f64,
    ) -> CoreResult<PathBuf> {
        let clamped = speed.clamp(0.5, 2.0);
        if (clamped - 1.0).abs() <= 0.01 {
            return Ok(ref_wav.to_path_buf());
        }
        let meta = fs::metadata(ref_wav)?;
        let modified_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let speed_x100 = (clamped * 100.0).round() as u32;

        let mut hasher = Sha256::new();
        hasher.update(ref_wav.to_string_lossy().as_bytes());
        hasher.update(b"\n");
        hasher.update(meta.len().to_le_bytes());
        hasher.update(modified_nanos.to_le_bytes());
        hasher.update(speed_x100.to_le_bytes());
        let hash_hex = hex::encode(hasher.finalize());

        let stem = ref_wav
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| slug_id(s, "ref"))
            .unwrap_or_else(|| "ref".to_string());
        let cache_dir = self.paths.runtime_directory.join("stretched-refs");
        fs::create_dir_all(&cache_dir)?;
        let cached_wav = cache_dir.join(format!("{}-{}-x{}.wav", stem, &hash_hex[..12], speed_x100));

        if cached_wav
            .metadata()
            .map(|m| m.len() > 44)
            .unwrap_or(false)
        {
            return Ok(cached_wav);
        }

        AudioProcessor::time_stretch_pitch_preserving(ref_wav, &cached_wav, clamped)
    }
}

fn stable_color_index(name: &str) -> usize {
    let mut hash: u64 = 5381;
    for b in name.bytes() {
        hash = ((hash << 5).wrapping_add(hash)).wrapping_add(b as u64);
    }
    (hash % 8) as usize
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{CustomVoiceId, PronunciationEntry, SynthesisMetrics};
    use crate::engine::{AsrRequest, TranscriptionResult};
    use crate::store::models::ResolvedModel;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    use tempfile::tempdir;

    struct FakeInference {
        synth_calls: AtomicUsize,
        synth_texts: Mutex<Vec<String>>,
        synth_requests: Mutex<Vec<TtsRequest>>,
        silent_first_attempt: bool,
    }

    impl AudioInferenceClient for FakeInference {
        fn synthesize<'a>(
            &'a self,
            request: &'a TtsRequest,
            output_path: &'a Path,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<SynthesisMetrics>> + Send + 'a>> {
            Box::pin(async move {
                let call_idx = self.synth_calls.fetch_add(1, Ordering::SeqCst);
                self.synth_texts.lock().unwrap().push(request.text.clone());
                self.synth_requests.lock().unwrap().push(request.clone());

                let sr = 24_000u32;
                let frames = sr as usize / 2;
                let amp = if self.silent_first_attempt && call_idx == 0 {
                    0.0f32
                } else {
                    0.28f32
                };
                let samples: Vec<f32> = (0..frames)
                    .map(|i| amp * (2.0 * std::f32::consts::PI * 330.0 * i as f32 / sr as f32).sin())
                    .collect();
                AudioProcessor::write_mono_pcm16(&samples, sr, output_path)?;
                Ok(SynthesisMetrics {
                    wall_ms: 15.0,
                    audio_duration_ms: 500.0,
                    rtf: 0.03,
                })
            })
        }

        fn transcribe<'a>(
            &'a self,
            _request: &'a AsrRequest,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<TranscriptionResult>> + Send + 'a>> {
            Box::pin(async move {
                Ok(TranscriptionResult {
                    text: "ok".into(),
                    language: Some("zh".into()),
                    sample_rate: 16_000,
                    words: vec![],
                })
            })
        }

        fn align<'a>(
            &'a self,
            _request: &'a AlignRequest,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<AlignedWord>>> + Send + 'a>> {
            Box::pin(async move {
                Ok(vec![
                    AlignedWord {
                        word: "实测".into(),
                        start_ms: 40,
                        end_ms: 200,
                    },
                    AlignedWord {
                        word: "五点二零".into(),
                        start_ms: 210,
                        end_ms: 460,
                    },
                ])
            })
        }

        fn detect_speech<'a>(
            &'a self,
            _audio_16k_path: &'a Path,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<crate::domain::SpeechSegment>>> + Send + 'a>> {
            Box::pin(async move { Ok(vec![]) })
        }
    }

    #[tokio::test]
    async fn full_lifecycle_incremental_render_retry_retake_export_and_audition_freeze() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let preset = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let designed = voice_store
            .add_designed("warm-doc".into(), "温暖旁白".into(), "沉稳知性中文女声".into())
            .unwrap();

        let mut pron = PronunciationConfig::default();
        pron.entries
            .push(PronunciationEntry::new("Qwen3", "千问三", None));

        let project_store = ProjectStore::new(paths.clone());
        let (_cfg, proj_dir) = project_store
            .create_project(
                "实测项目",
                &preset.id,
                Some("# 开场\n\n实测 [5.20|五点二零] 版本 Qwen3，提升 30%。[停顿 300ms]\n\n第二句保持不变。"),
                None,
            )
            .unwrap();

        let orch = ProjectOrchestrator::new(paths.clone());
        let models = ResolvedModelSet {
            base_tts: Some(ResolvedModel::new("qwen3_tts_base", "qwen3_tts")),
            custom_voice_tts: Some(ResolvedModel::new("qwen3_tts_custom", "qwen3_tts")),
            voice_design_tts: Some(ResolvedModel::new("qwen3_tts_design", "qwen3_tts")),
            asr: Some(ResolvedModel::new("qwen3_asr", "qwen3_asr")),
            aligner: Some(ResolvedModel::new("qwen3_align", "qwen3_forced_aligner")),
        };

        // Attempt 1 returns dead silence -> orchestrator auto-retries with new seed!
        let fake = FakeInference {
            synth_calls: AtomicUsize::new(0),
            synth_texts: Mutex::new(Vec::new()),
            synth_requests: Mutex::new(Vec::new()),
            silent_first_attempt: true,
        };
        let snap1 = orch
            .render_project(&proj_dir, &fake, &models, &pron, None, false)
            .await
            .unwrap();
        assert_eq!(snap1.ready_count, 2);
        assert_eq!(fake.synth_calls.load(Ordering::SeqCst), 3); // 1 dead silence retry + 2 good takes

        // Verify TTS received normalized Chinese text while display_text kept 5.20 and 30%
        let texts = fake.synth_texts.lock().unwrap().clone();
        assert!(texts[0].contains("五点二零"));
        assert!(texts[0].contains("千问三"));
        assert!(texts[0].contains("百分之三十"));

        // Incremental re-render with no edits -> 0 new synth calls!
        let calls_before = fake.synth_calls.load(Ordering::SeqCst);
        let _ = orch
            .render_project(&proj_dir, &fake, &models, &pron, None, false)
            .await
            .unwrap();
        assert_eq!(fake.synth_calls.load(Ordering::SeqCst), calls_before);

        // Retake seg-001 -> preserves take-01 and adds take-02
        let snap_retake = orch
            .render_project(&proj_dir, &fake, &models, &pron, Some("seg-001"), true)
            .await
            .unwrap();
        assert_eq!(snap_retake.cards[0].takes.len(), 2);
        assert_eq!(snap_retake.cards[0].selected_take_id.as_deref(), Some("take-02"));

        // Delete take-02 -> removes audio file from disk and falls back to take-01
        let take2_wav = proj_dir.join(&snap_retake.cards[0].takes[1].audio_file);
        assert!(take2_wav.exists());
        let snap_after_del = orch
            .delete_take(&proj_dir, "seg-001", "take-02", &pron)
            .unwrap();
        assert_eq!(snap_after_del.cards[0].takes.len(), 1);
        assert_eq!(snap_after_del.cards[0].selected_take_id.as_deref(), Some("take-01"));
        assert!(!take2_wav.exists());

        // Export master.wav + captions.srt (preserving display text 5.20 / 30%!)
        let exported = orch
            .export_project(&proj_dir, StemExportMode::PerSegment, None, &pron)
            .unwrap();
        assert!(Path::new(&exported.master_wav_path).exists());
        assert_eq!(exported.stem_paths.len(), 2);
        let srt = fs::read_to_string(&exported.srt_path).unwrap();
        assert!(srt.contains("5.20"));
        assert!(srt.contains("30%"));
        assert!(!srt.contains("[5.20|"));

        // Instant VoiceDesign audition + one-click freeze to Cloned voice
        let audition = orch
            .synthesize_voice_audition(&designed.id, "欢迎实测 5.20 版本。", &fake, &models, &pron)
            .await
            .unwrap();
        assert!(Path::new(&audition.audio_path).exists());
        assert!(audition.spoken_text.contains("五点二零"));

        let frozen = voice_store
            .freeze_designed(
                &designed.id,
                "warm-doc-frozen".into(),
                "温暖旁白 (固化)".into(),
                Path::new(&audition.audio_path),
                audition.text.clone(),
            )
            .unwrap();
        assert!(matches!(frozen.source, VoiceSource::Cloned { .. }));
    }

    #[tokio::test]
    async fn qwen3_cloning_speed_stretches_master_reference_and_caches_it() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        // Create a 1.0s 440Hz master WAV for cloning
        let sr = 24_000u32;
        let master_samples: Vec<f32> = (0..sr as usize)
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / sr as f32).sin())
            .collect();
        let src_master = dir.path().join("master.wav");
        AudioProcessor::write_mono_pcm16(&master_samples, sr, &src_master).unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let cloned = voice_store
            .add_cloned(
                "dafeiyu".into(),
                "大肥鱼".into(),
                &src_master,
                "今天天气真不错，我们一起来测试一下。".into(),
                None,
            )
            .unwrap();
        let orig_ref = voice_store.resolve_reference_audio(&cloned).unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (_cfg, proj_dir) = project_store
            .create_project(
                "语速测试",
                &cloned.id,
                Some("原速测试这一句。\n\n加速测试第一句。[语速 1.25]\n\n加速测试第二句。[语速 1.25]"),
                None,
            )
            .unwrap();

        let orch = ProjectOrchestrator::new(paths.clone());
        let models = ResolvedModelSet {
            base_tts: Some(ResolvedModel::new("qwen3_tts_base", "qwen3_tts")),
            custom_voice_tts: None,
            voice_design_tts: None,
            asr: None,
            aligner: None,
        };
        let fake = FakeInference {
            synth_calls: AtomicUsize::new(0),
            synth_texts: Mutex::new(Vec::new()),
            synth_requests: Mutex::new(Vec::new()),
            silent_first_attempt: false,
        };

        let snap = orch
            .render_project(
                &proj_dir,
                &fake,
                &models,
                &PronunciationConfig::default(),
                None,
                false,
            )
            .await
            .unwrap();
        assert_eq!(snap.ready_count, 3);

        let reqs = fake.synth_requests.lock().unwrap().clone();
        assert_eq!(reqs.len(), 3);
        assert_eq!(reqs[0].family, "qwen3_tts");
        assert_eq!(reqs[1].family, "qwen3_tts");

        let ref0 = match &reqs[0].voice_mode {
            TtsVoiceMode::CloneIcl {
                reference_audio_path,
                ..
            } => reference_audio_path.clone(),
            other => panic!("expected CloneIcl, got {:?}", other),
        };
        let ref1 = match &reqs[1].voice_mode {
            TtsVoiceMode::CloneIcl {
                reference_audio_path,
                ..
            } => reference_audio_path.clone(),
            other => panic!("expected CloneIcl, got {:?}", other),
        };
        let ref2 = match &reqs[2].voice_mode {
            TtsVoiceMode::CloneIcl {
                reference_audio_path,
                ..
            } => reference_audio_path.clone(),
            other => panic!("expected CloneIcl, got {:?}", other),
        };

        // 1.0x uses the original master directly; 1.25x uses a cached pitch-preserving stretched ref
        assert_eq!(ref0, orig_ref);
        assert_ne!(ref1, orig_ref);
        assert!(ref1.to_string_lossy().contains("stretched-refs"));
        assert!(ref1.to_string_lossy().contains("x125"));
        assert_eq!(ref1, ref2, "second 1.25x segment must hit stretched-ref cache");

        // Stretched master duration should be ~800ms (1000ms / 1.25)
        let stretched_stats = AudioProcessor::analyze_wav(&ref1).unwrap();
        assert!(
            (stretched_stats.duration_ms as i64 - 800).abs() <= 60,
            "expected ~800ms stretched ref, got {}ms",
            stretched_stats.duration_ms
        );
    }
}
