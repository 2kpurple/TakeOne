use chrono::{DateTime, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::domain::{
    compute_synthesis_fingerprint, slug_id, validate_speaker_name, AlignedWord, CastAssignment,
    CoreError, CoreResult, ExportSegmentTimelineInput, MasteringConfig, ProjectConfig,
    ProjectManifest, ProjectPronunciationConfig, PronunciationAnalysis, PronunciationAutoRules,
    PronunciationConfig, PronunciationEntry, PronunciationNormalizer, PronunciationSpan,
    QualityChecker, ScriptBlock, ScriptDocument, ScriptParseWarning, ScriptSegment,
    ScriptSegmentDraft, ScriptSegmentRecord, SegmentDirectives, SegmentManifestEntry,
    SegmentSyncState, StemExportMode, SubtitleExporter, TakeOneSettings, TakeRecord, TakeSource,
    TextImportWriteMode, VoiceProfile, VoiceSource, DEFAULT_SPEAKER_NAME,
};
use crate::engine::{AlignRequest, AudioInferenceClient, TtsRequest, TtsVoiceMode};
use crate::store::audio::{AudioProcessor, MasterSegmentInput, WavAnalysis};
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
    pub speaker: String,
    pub speaker_color_index: usize,
    pub spoken_text: String,
    pub display_text: String,
    pub resolved_tts_text: String,
    pub directives: SegmentDirectives,
    pub resolved_voice_id: Option<String>,
    pub effective_speed: Option<f64>,
    pub resolved_voice_is_cloned: bool,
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
    #[serde(default)]
    pub blocks: Vec<ScriptBlock>,
    pub cards: Vec<SegmentCardDto>,
    pub parse_warnings: Vec<ScriptParseWarning>,
    pub unmapped_speakers: Vec<String>,
    #[serde(default)]
    pub skipped_unmapped_speakers: Vec<String>,
    pub ready_count: usize,
    pub pending_count: usize,
    pub qc_warning_count: usize,
    pub estimated_total_duration_ms: i32,
    pub master_wav_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertSegmentResult {
    pub snapshot: WorkbenchSnapshot,
    pub inserted_segment_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockMoveDirection {
    Up,
    Down,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeSegmentResult {
    pub snapshot: WorkbenchSnapshot,
    pub target_segment_id: String,
    pub cursor_offset: usize,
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
pub struct AuditionAudio {
    pub text: String,
    pub spoken_text: String,
    pub audio_path: String,
    pub duration_ms: i32,
    pub waveform_peaks: Vec<f32>,
    pub seed: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAuditionResult {
    pub voice_id: String,
    #[serde(flatten)]
    pub audio: AuditionAudio,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDesignAuditionResult {
    pub instruct: String,
    pub language: Option<String>,
    pub speed: f64,
    #[serde(flatten)]
    pub audio: AuditionAudio,
}

#[derive(Debug, Clone, Copy)]
pub struct VoiceDesignAuditionRequest<'a> {
    pub instruct: &'a str,
    pub raw_text: &'a str,
    pub language: Option<&'a str>,
    pub speed: Option<f64>,
}

struct AuditionSynthesisSpec<'a> {
    file_prefix: &'a str,
    raw_text: &'a str,
    family: String,
    voice_mode: TtsVoiceMode,
    language: Option<String>,
    effective_speed: f64,
    apply_post_stretch: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromotePronunciationResult {
    pub settings: TakeOneSettings,
    pub snapshot: WorkbenchSnapshot,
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
        let voices_by_id = self.load_voices_map();

        if self.paths.projects_directory.exists() {
            if let Ok(entries) = fs::read_dir(&self.paths.projects_directory) {
                for entry in entries.flatten() {
                    let dir = entry.path();
                    if dir.is_dir() && dir.join("project.json").exists() {
                        if let Ok(summary) =
                            self.build_summary(&dir, false, pronunciation, &voices_by_id)
                        {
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
                if let Ok(summary) = self.build_summary(&dir, true, pronunciation, &voices_by_id) {
                    seen_dirs.insert(dir);
                    results.push(summary);
                }
            }
        }

        results.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(results)
    }

    fn load_voices_map(&self) -> BTreeMap<String, VoiceProfile> {
        VoiceBankStore::new(self.paths.clone())
            .list()
            .unwrap_or_default()
            .into_iter()
            .map(|v| (v.id.clone(), v))
            .collect()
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
        let default_speaker = DEFAULT_SPEAKER_NAME.to_string();
        let mut cast = BTreeMap::new();
        let clean_voice_id = default_voice_id.trim();
        if !clean_voice_id.is_empty() {
            cast.insert(
                default_speaker.clone(),
                CastAssignment {
                    voice_id: clean_voice_id.to_string(),
                    speed: None,
                    instruct: None,
                },
            );
        }
        let config = ProjectConfig {
            schema_version: 1,
            id: id.clone(),
            name: clean_name.to_string(),
            default_speaker,
            cast,
            default_pause_ms: 300,
            mastering: MasteringConfig::default(),
            pronunciation: ProjectPronunciationConfig::default(),
            created_at: now,
            updated_at: now,
        };
        self.save_config(&config, &dir)?;

        const DEFAULT_INITIAL_SCRIPT: &str =
            "# 开场\n[@旁白] 欢迎来到本期视频，今天我们来实测 TakeOne 本地配音工作台。\n";
        let script = match initial_script {
            Some(s) if !s.trim().is_empty() => s,
            _ => DEFAULT_INITIAL_SCRIPT,
        };
        let effective_pron = crate::domain::EffectivePronunciationConfig::from(
            &PronunciationConfig::default(),
        );
        let (doc, _) = ScriptDocument::from_markdown(
            script,
            &config.default_speaker,
            &effective_pron,
            None,
        );
        atomic_write_json(&dir.join("script.json"), &doc)?;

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

    pub fn load_script_doc(&self, project_dir: &Path) -> CoreResult<ScriptDocument> {
        let path = project_dir.join("script.json");
        if !path.exists() {
            return Ok(ScriptDocument::default());
        }
        let raw = fs::read_to_string(&path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save_script_doc(&self, doc: &ScriptDocument, project_dir: &Path) -> CoreResult<()> {
        atomic_write_json(&project_dir.join("script.json"), doc)
    }

    pub fn save_script_markdown(
        &self,
        markdown: &str,
        project_dir: &Path,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<()> {
        let config = self.load_config(project_dir)?;
        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let existing = self.load_script_doc(project_dir).ok();
        let (doc, _) = ScriptDocument::from_markdown(
            markdown,
            &config.default_speaker,
            &effective_pron,
            existing.as_ref(),
        );
        self.save_script_doc(&doc, project_dir)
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
        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let script_doc = self.load_script_doc(project_dir)?;
        let raw_script = script_doc.to_markdown();
        let parsed = script_doc.to_parsed_script(&config.default_speaker, &effective_pron);
        let manifest = self.load_manifest(project_dir, &config.id)?;
        let voices_by_id = self.load_voices_map();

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
            let resolved = resolve_segment_voice(&config, &voices_by_id, seg);
            let entry = manifest_by_id.get(seg.id.as_str()).copied();
            let selected_take = entry.and_then(|e| e.selected_take());

            let sync_state =
                evaluate_segment_sync_state(project_dir, seg, resolved.as_ref(), selected_take);
            if matches!(sync_state, SegmentSyncState::UnmappedSpeaker(_))
                && unmapped_set.insert(seg.speaker.clone())
            {
                unmapped_speakers.push(seg.speaker.clone());
            }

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

            let speaker_color_index = stable_color_index(&seg.speaker);
            let analysis =
                PronunciationNormalizer::analyze_effective(&seg.spoken_text, &effective_pron);
            let resolved_voice_id = resolved.as_ref().map(|r| r.voice.id.clone());
            let effective_speed = resolved.as_ref().map(|r| r.effective_speed);
            let resolved_voice_is_cloned = resolved
                .as_ref()
                .map(|r| r.voice.source.is_cloned())
                .unwrap_or(false);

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
                effective_speed,
                resolved_voice_is_cloned,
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
            blocks: script_doc.blocks,
            cards,
            parse_warnings: parsed.warnings,
            unmapped_speakers,
            skipped_unmapped_speakers: Vec::new(),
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
        voices_by_id: &BTreeMap<String, VoiceProfile>,
    ) -> CoreResult<ProjectSummary> {
        let config = self.load_config(dir)?;
        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let script_doc = self.load_script_doc(dir)?;
        let parsed = script_doc.to_parsed_script(&config.default_speaker, &effective_pron);
        let manifest = self.load_manifest(dir, &config.id)?;
        let map: BTreeMap<&str, &SegmentManifestEntry> = manifest
            .segments
            .iter()
            .map(|e| (e.id.as_str(), e))
            .collect();

        let mut ready = 0usize;
        let mut qc = 0usize;
        for seg in &parsed.segments {
            let resolved = resolve_segment_voice(&config, voices_by_id, seg);
            let selected_take = map.get(seg.id.as_str()).and_then(|e| e.selected_take());
            if evaluate_segment_sync_state(dir, seg, resolved.as_ref(), selected_take)
                == SegmentSyncState::UpToDate
            {
                ready += 1;
            }
            if selected_take.map(|t| !t.qc_warnings.is_empty()).unwrap_or(false) {
                qc += 1;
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
        speaker: String,
        spoken_text: String,
        directives: SegmentDirectives,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let resolved_speaker = if speaker.trim().is_empty() {
            config.default_speaker.clone()
        } else {
            validate_speaker_name(&speaker)?
        };
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let Some(seg) = doc.find_segment_mut(segment_id) else {
            return Err(CoreError::SegmentNotFound(segment_id.to_string()));
        };
        seg.speaker = resolved_speaker;
        seg.spoken_text = spoken_text;
        seg.directives = directives;
        self.project_store.save_script_doc(&doc, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn add_segment(
        &self,
        project_dir: &Path,
        speaker: String,
        spoken_text: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let resolved_speaker = if speaker.trim().is_empty() {
            config.default_speaker.clone()
        } else {
            validate_speaker_name(&speaker)?
        };
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let id = doc.allocate_segment_id();
        doc.blocks.push(ScriptBlock::Segment(ScriptSegmentRecord {
            id,
            section_title: None,
            speaker: resolved_speaker,
            spoken_text,
            directives: SegmentDirectives::default(),
        }));
        self.project_store.save_script_doc(&doc, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn insert_or_split_segment(
        &self,
        project_dir: &Path,
        after_segment_id: &str,
        updated_current_text: Option<String>,
        speaker: String,
        new_spoken_text: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<InsertSegmentResult> {
        let config = self.project_store.load_config(project_dir)?;
        let resolved_speaker = if speaker.trim().is_empty() {
            config.default_speaker.clone()
        } else {
            validate_speaker_name(&speaker)?
        };
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let idx = doc
            .blocks
            .iter()
            .position(|b| matches!(b, ScriptBlock::Segment(s) if s.id == after_segment_id))
            .ok_or_else(|| CoreError::SegmentNotFound(after_segment_id.to_string()))?;

        if let Some(updated) = updated_current_text {
            if let ScriptBlock::Segment(ref mut seg) = doc.blocks[idx] {
                seg.spoken_text = updated;
            }
        }
        let new_id = doc.allocate_segment_id();
        doc.blocks.insert(
            idx + 1,
            ScriptBlock::Segment(ScriptSegmentRecord {
                id: new_id.clone(),
                section_title: None,
                speaker: resolved_speaker,
                spoken_text: new_spoken_text,
                directives: SegmentDirectives::default(),
            }),
        );
        self.project_store.save_script_doc(&doc, project_dir)?;
        let snapshot = self.project_store.load_snapshot(project_dir, pronunciation)?;
        Ok(InsertSegmentResult {
            snapshot,
            inserted_segment_id: new_id,
        })
    }

    pub fn insert_segment_after_block(
        &self,
        project_dir: &Path,
        after_block_id: &str,
        speaker: String,
        spoken_text: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<InsertSegmentResult> {
        let config = self.project_store.load_config(project_dir)?;
        let resolved_speaker = if speaker.trim().is_empty() {
            config.default_speaker.clone()
        } else {
            validate_speaker_name(&speaker)?
        };
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let idx = doc
            .blocks
            .iter()
            .position(|b| b.id() == after_block_id)
            .ok_or_else(|| CoreError::SegmentNotFound(after_block_id.to_string()))?;
        let new_id = doc.allocate_segment_id();
        doc.blocks.insert(
            idx + 1,
            ScriptBlock::Segment(ScriptSegmentRecord {
                id: new_id.clone(),
                section_title: None,
                speaker: resolved_speaker,
                spoken_text,
                directives: SegmentDirectives::default(),
            }),
        );
        self.project_store.save_script_doc(&doc, project_dir)?;
        let snapshot = self.project_store.load_snapshot(project_dir, pronunciation)?;
        Ok(InsertSegmentResult {
            snapshot,
            inserted_segment_id: new_id,
        })
    }

    pub fn delete_segment(
        &self,
        project_dir: &Path,
        segment_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        doc.blocks
            .retain(|b| !matches!(b, ScriptBlock::Segment(s) if s.id == segment_id));
        self.project_store.save_script_doc(&doc, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn add_heading(
        &self,
        project_dir: &Path,
        title: String,
        after_block_id: Option<&str>,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<InsertSegmentResult> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let hid = doc.allocate_heading_id();
        let heading = ScriptBlock::Heading {
            id: hid.clone(),
            title: title.trim().to_string(),
        };
        match after_block_id {
            Some(target) => {
                if let Some(idx) = doc.blocks.iter().position(|b| b.id() == target) {
                    doc.blocks.insert(idx + 1, heading);
                } else {
                    doc.blocks.push(heading);
                }
            }
            None => doc.blocks.push(heading),
        }
        self.project_store.save_script_doc(&doc, project_dir)?;
        let snapshot = self.project_store.load_snapshot(project_dir, pronunciation)?;
        Ok(InsertSegmentResult {
            snapshot,
            inserted_segment_id: hid,
        })
    }

    pub fn update_heading(
        &self,
        project_dir: &Path,
        heading_id: &str,
        title: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let mut found = false;
        for b in &mut doc.blocks {
            if let ScriptBlock::Heading { id, title: t } = b {
                if id == heading_id {
                    *t = title.trim().to_string();
                    found = true;
                    break;
                }
            }
        }
        if !found {
            return Err(CoreError::SegmentNotFound(heading_id.to_string()));
        }
        self.project_store.save_script_doc(&doc, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn delete_heading(
        &self,
        project_dir: &Path,
        heading_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        doc.blocks
            .retain(|b| !matches!(b, ScriptBlock::Heading { id, .. } if id == heading_id));
        self.project_store.save_script_doc(&doc, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn move_block(
        &self,
        project_dir: &Path,
        block_id: &str,
        direction: BlockMoveDirection,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let idx = doc
            .blocks
            .iter()
            .position(|b| b.id() == block_id)
            .ok_or_else(|| CoreError::SegmentNotFound(block_id.to_string()))?;
        match direction {
            BlockMoveDirection::Up => {
                if idx > 0 {
                    doc.blocks.swap(idx, idx - 1);
                }
            }
            BlockMoveDirection::Down => {
                if idx + 1 < doc.blocks.len() {
                    doc.blocks.swap(idx, idx + 1);
                }
            }
        }
        self.project_store.save_script_doc(&doc, project_dir)?;
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn merge_segment_with_previous(
        &self,
        project_dir: &Path,
        segment_id: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<MergeSegmentResult> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let idx = doc
            .blocks
            .iter()
            .position(|b| matches!(b, ScriptBlock::Segment(s) if s.id == segment_id))
            .ok_or_else(|| CoreError::SegmentNotFound(segment_id.to_string()))?;
        if idx == 0 {
            return Err(CoreError::Validation {
                field: "segmentId".into(),
                detail: "第一段无法向上合并".into(),
            });
        }
        let cur_text = match &doc.blocks[idx] {
            ScriptBlock::Segment(s) => s.spoken_text.clone(),
            _ => unreachable!(),
        };
        let (target_id, cursor_offset) = match &mut doc.blocks[idx - 1] {
            ScriptBlock::Segment(prev) => {
                let offset = prev.spoken_text.chars().count();
                if !cur_text.is_empty() {
                    prev.spoken_text.push_str(&cur_text);
                }
                (prev.id.clone(), offset)
            }
            ScriptBlock::Heading { .. } => {
                return Err(CoreError::Validation {
                    field: "segmentId".into(),
                    detail: "上一块为章节标题，无法合并".into(),
                });
            }
        };
        doc.blocks.remove(idx);
        self.project_store.save_script_doc(&doc, project_dir)?;
        let snapshot = self.project_store.load_snapshot(project_dir, pronunciation)?;
        Ok(MergeSegmentResult {
            snapshot,
            target_segment_id: target_id,
            cursor_offset,
        })
    }

    pub fn convert_segment_to_heading(
        &self,
        project_dir: &Path,
        segment_id: &str,
        title: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<InsertSegmentResult> {
        let _config = self.project_store.load_config(project_dir)?;
        let mut doc = self.project_store.load_script_doc(project_dir)?;
        let idx = doc
            .blocks
            .iter()
            .position(|b| matches!(b, ScriptBlock::Segment(s) if s.id == segment_id))
            .ok_or_else(|| CoreError::SegmentNotFound(segment_id.to_string()))?;
        let hid = doc.allocate_heading_id();
        doc.blocks[idx] = ScriptBlock::Heading {
            id: hid.clone(),
            title: title.trim().to_string(),
        };
        self.project_store.save_script_doc(&doc, project_dir)?;
        let snapshot = self.project_store.load_snapshot(project_dir, pronunciation)?;
        Ok(InsertSegmentResult {
            snapshot,
            inserted_segment_id: hid,
        })
    }

    pub fn apply_inline_override(
        &self,
        project_dir: &Path,
        segment_id: &str,
        span: &PronunciationSpan,
        new_spoken: &str,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let doc = self.project_store.load_script_doc(project_dir)?;
        let parsed = doc.to_parsed_script(&config.default_speaker, &effective_pron);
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

    pub fn apply_inline_override_range(
        &self,
        project_dir: &Path,
        segment_id: &str,
        display_char_start: usize,
        display_char_end: usize,
        new_spoken: &str,
        global_pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let config = self.project_store.load_config(project_dir)?;
            let effective_pron = global_pronunciation.resolve_with_project(&config.pronunciation);
            let mut doc = self.project_store.load_script_doc(project_dir)?;
            let Some(seg) = doc.find_segment_mut(segment_id) else {
                return Err(CoreError::SegmentNotFound(segment_id.to_string()));
            };
            let analysis =
                PronunciationNormalizer::analyze_effective(&seg.spoken_text, &effective_pron);
            let updated_text = PronunciationNormalizer::applying_inline_override_range(
                &seg.spoken_text,
                &analysis,
                display_char_start,
                display_char_end,
                new_spoken,
            )
            .ok_or_else(|| CoreError::Validation {
                field: "selection".into(),
                detail: "选区范围或读法无效".into(),
            })?;
            seg.spoken_text = updated_text;
            self.project_store.save_script_doc(&doc, project_dir)?;
        }
        self.project_store
            .load_snapshot(project_dir, global_pronunciation)
    }

    pub fn remove_inline_override(
        &self,
        project_dir: &Path,
        segment_id: &str,
        span: &PronunciationSpan,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let config = self.project_store.load_config(project_dir)?;
        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let doc = self.project_store.load_script_doc(project_dir)?;
        let parsed = doc.to_parsed_script(&config.default_speaker, &effective_pron);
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

    pub fn add_project_pronunciation_entry(
        &self,
        project_dir: &Path,
        term: String,
        spoken: String,
        note: Option<String>,
        global_pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let clean_term = term.trim().to_string();
        let clean_spoken = spoken.trim().to_string();
        if clean_term.is_empty() || clean_spoken.is_empty() {
            return Err(CoreError::Validation {
                field: "pronunciation".into(),
                detail: "原文与读法均不能为空".into(),
            });
        }
        let clean_note = note
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty());

        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            if let Some(existing) = config
                .pronunciation
                .entries
                .iter_mut()
                .find(|e| e.term.trim() == clean_term)
            {
                existing.term = clean_term;
                existing.spoken = clean_spoken;
                existing.note = clean_note;
            } else {
                config.pronunciation.entries.push(PronunciationEntry::new(
                    clean_term,
                    clean_spoken,
                    clean_note,
                ));
            }
            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
        }

        self.project_store
            .load_snapshot(project_dir, global_pronunciation)
    }

    pub fn delete_project_pronunciation_entry(
        &self,
        project_dir: &Path,
        entry_id: &str,
        global_pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            config.pronunciation.entries.retain(|e| e.id != entry_id);
            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
        }

        self.project_store
            .load_snapshot(project_dir, global_pronunciation)
    }

    pub fn update_project_pronunciation_rules(
        &self,
        project_dir: &Path,
        auto_rules_override: Option<PronunciationAutoRules>,
        global_pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            config.pronunciation.auto_rules_override = auto_rules_override;
            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
        }

        self.project_store
            .load_snapshot(project_dir, global_pronunciation)
    }

    pub fn promote_project_pronunciation_entry(
        &self,
        project_dir: &Path,
        entry_id: &str,
    ) -> CoreResult<PromotePronunciationResult> {
        let settings = {
            let _project_lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            let pos = config
                .pronunciation
                .entries
                .iter()
                .position(|e| e.id == entry_id)
                .ok_or_else(|| CoreError::Validation {
                    field: "entryId".into(),
                    detail: format!("项目词典词条 {} 不存在", entry_id),
                })?;
            let entry = config.pronunciation.entries.remove(pos);

            // Persist settings.json before removing from project.json so a write failure cannot drop the entry.
            let settings = {
                let settings_lock_path = self
                    .paths
                    .settings_file
                    .parent()
                    .unwrap_or_else(|| Path::new("."))
                    .join(".settings.lock");
                let _settings_lock = ExclusiveFileLock::acquire_sync(
                    &settings_lock_path,
                    Duration::from_secs(10),
                )?;
                let mut settings = TakeOnePaths::load_settings(&self.paths.settings_file);
                let clean_term = entry.term.trim().to_string();
                let clean_spoken = entry.spoken.trim().to_string();
                let clean_note = entry
                    .note
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty());
                if let Some(existing) = settings
                    .pronunciation
                    .entries
                    .iter_mut()
                    .find(|e| e.term.trim() == clean_term)
                {
                    existing.term = clean_term;
                    existing.spoken = clean_spoken;
                    existing.note = clean_note;
                } else {
                    settings.pronunciation.entries.push(PronunciationEntry {
                        id: entry.id,
                        term: clean_term,
                        spoken: clean_spoken,
                        note: clean_note,
                    });
                }
                atomic_write_json(&self.paths.settings_file, &settings)?;
                settings
            };

            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
            settings
        };

        let snapshot = self
            .project_store
            .load_snapshot(project_dir, &settings.pronunciation)?;
        Ok(PromotePronunciationResult { settings, snapshot })
    }

    pub fn upsert_cast_assignment(
        &self,
        project_dir: &Path,
        speaker: String,
        voice_id: String,
        speed: Option<f64>,
        instruct: Option<String>,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let clean_speaker = validate_speaker_name(&speaker)?;
        let clean_voice_id = voice_id.trim();
        if clean_voice_id.is_empty() {
            return Err(CoreError::Validation {
                field: "voiceId".into(),
                detail: "请选择全局音色".into(),
            });
        }
        let _voice = self.voice_store.get(clean_voice_id)?;
        if let Some(s) = speed {
            if !s.is_finite() || s <= 0.0 {
                return Err(CoreError::Validation {
                    field: "speed".into(),
                    detail: "角色语速必须为正数".into(),
                });
            }
        }
        let clean_instruct = instruct
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            config.cast.insert(
                clean_speaker,
                CastAssignment {
                    voice_id: clean_voice_id.to_string(),
                    speed,
                    instruct: clean_instruct,
                },
            );
            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
        }
        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn rename_speaker(
        &self,
        project_dir: &Path,
        old_speaker: String,
        new_speaker: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let clean_old = old_speaker.trim();
        if clean_old.is_empty() {
            return Err(CoreError::Validation {
                field: "oldSpeaker".into(),
                detail: "原角色名不能为空".into(),
            });
        }
        let clean_new = validate_speaker_name(&new_speaker)?;
        if clean_old == clean_new {
            return Err(CoreError::Validation {
                field: "newSpeaker".into(),
                detail: "新角色名不能与原角色名相同".into(),
            });
        }

        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            let mut doc = self.project_store.load_script_doc(project_dir)?;

            if config.cast.contains_key(&clean_new)
                || doc.segment_records().iter().any(|s| s.speaker == clean_new)
            {
                return Err(CoreError::Validation {
                    field: "newSpeaker".into(),
                    detail: format!("角色 @{} 已存在", clean_new),
                });
            }

            let exists = config.cast.contains_key(clean_old)
                || config.default_speaker == clean_old
                || doc.segment_records().iter().any(|s| s.speaker == clean_old);
            if !exists {
                return Err(CoreError::Validation {
                    field: "oldSpeaker".into(),
                    detail: format!("角色 @{} 不存在", clean_old),
                });
            }

            if let Some(entry) = config.cast.remove(clean_old) {
                config.cast.insert(clean_new.clone(), entry);
            }
            if config.default_speaker == clean_old {
                config.default_speaker = clean_new.clone();
            }

            let mut script_changed = false;
            for block in &mut doc.blocks {
                if let ScriptBlock::Segment(seg) = block {
                    if seg.speaker == clean_old {
                        seg.speaker = clean_new.clone();
                        script_changed = true;
                    }
                }
            }
            if script_changed {
                self.project_store.save_script_doc(&doc, project_dir)?;
            }

            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
        }

        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn delete_speaker(
        &self,
        project_dir: &Path,
        speaker: String,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        let clean_speaker = speaker.trim();
        if clean_speaker.is_empty() {
            return Err(CoreError::Validation {
                field: "speaker".into(),
                detail: "角色名不能为空".into(),
            });
        }

        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            if clean_speaker == config.default_speaker {
                return Err(CoreError::Validation {
                    field: "speaker".into(),
                    detail: "默认角色不可删除".into(),
                });
            }
            let doc = self.project_store.load_script_doc(project_dir)?;
            if doc.segment_records().iter().any(|s| s.speaker == clean_speaker) {
                return Err(CoreError::Validation {
                    field: "speaker".into(),
                    detail: format!("角色 @{} 仍在剧本中使用，无法删除", clean_speaker),
                });
            }
            config.cast.remove(clean_speaker);
            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
        }

        self.project_store.load_snapshot(project_dir, pronunciation)
    }

    pub fn apply_text_import(
        &self,
        project_dir: &Path,
        segments: Vec<ScriptSegmentDraft>,
        speaker_mappings: HashMap<String, String>,
        write_mode: TextImportWriteMode,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<WorkbenchSnapshot> {
        if segments.is_empty() {
            return Err(CoreError::Validation {
                field: "segments".into(),
                detail: "导入段落不能为空".into(),
            });
        }

        {
            let _lock = ExclusiveFileLock::acquire_sync(
                &project_dir.join(".project.lock"),
                Duration::from_secs(10),
            )?;
            let mut config = self.project_store.load_config(project_dir)?;
            let mut doc = match write_mode {
                TextImportWriteMode::Replace => ScriptDocument::default(),
                TextImportWriteMode::Append => self.project_store.load_script_doc(project_dir)?,
            };

            let fallback_voice_id = config
                .cast
                .get(&config.default_speaker)
                .map(|c| c.voice_id.clone())
                .or_else(|| config.cast.values().next().map(|c| c.voice_id.clone()))
                .or_else(|| {
                    self.voice_store
                        .list()
                        .ok()
                        .and_then(|vs| vs.into_iter().next().map(|v| v.id))
                });

            let mut last_section: Option<String> = doc
                .blocks
                .iter()
                .rev()
                .find_map(|b| match b {
                    ScriptBlock::Heading { title, .. } => Some(title.clone()),
                    _ => None,
                });

            for draft in segments {
                let raw_speaker = draft.speaker.trim();
                let mapped_name = speaker_mappings
                    .get(raw_speaker)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(raw_speaker);
                let speaker = if mapped_name.is_empty() {
                    config.default_speaker.clone()
                } else {
                    validate_speaker_name(mapped_name)?
                };
                let spoken_text = draft.spoken_text.trim().to_string();
                if spoken_text.is_empty() {
                    continue;
                }

                if !config.cast.contains_key(&speaker) {
                    if let Some(ref vid) = fallback_voice_id {
                        config.cast.insert(
                            speaker.clone(),
                            CastAssignment {
                                voice_id: vid.clone(),
                                speed: None,
                                instruct: None,
                            },
                        );
                    }
                }

                if let Some(sec) = draft.section_title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if last_section.as_deref() != Some(sec) {
                        let hid = doc.allocate_heading_id();
                        doc.blocks.push(ScriptBlock::Heading {
                            id: hid,
                            title: sec.to_string(),
                        });
                        last_section = Some(sec.to_string());
                    }
                }

                let id = doc.allocate_segment_id();
                doc.blocks.push(ScriptBlock::Segment(ScriptSegmentRecord {
                    id,
                    section_title: None,
                    speaker,
                    spoken_text,
                    directives: draft.directives,
                }));
            }

            if doc.segment_records().is_empty() {
                return Err(CoreError::Validation {
                    field: "segments".into(),
                    detail: "导入文本中不包含有效台词".into(),
                });
            }

            config.updated_at = Utc::now();
            atomic_write_json(&project_dir.join("project.json"), &config)?;
            self.project_store.save_script_doc(&doc, project_dir)?;
        }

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

    /// Plans pending render tasks grouped by `(checkpoint_key, speaker)` buckets.
    pub fn plan_render_tasks(
        &self,
        project_dir: &Path,
        models: &ResolvedModelSet,
        pronunciation: &PronunciationConfig,
        only_segment_id: Option<&str>,
        force_retake: bool,
    ) -> CoreResult<RenderPlan> {
        let config = self.project_store.load_config(project_dir)?;
        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let script_doc = self.project_store.load_script_doc(project_dir)?;
        let parsed = script_doc.to_parsed_script(&config.default_speaker, &effective_pron);
        let manifest = self.project_store.load_manifest(project_dir, &config.id)?;
        let voices_by_id: BTreeMap<String, VoiceProfile> = self
            .voice_store
            .list()
            .unwrap_or_default()
            .into_iter()
            .map(|v| (v.id.clone(), v))
            .collect();

        let mut skipped_unmapped_speakers = Vec::new();
        let mut skipped_set = HashSet::new();
        let mut pending: Vec<PlannedRenderTask> = Vec::new();

        if let Some(target_id) = only_segment_id {
            let seg = parsed
                .segments
                .iter()
                .find(|s| s.id == target_id)
                .ok_or_else(|| CoreError::SegmentNotFound(target_id.to_string()))?;
            let resolved = resolve_segment_voice(&config, &voices_by_id, seg)
                .ok_or_else(|| CoreError::UnmappedSpeakers(seg.speaker.clone()))?;
            let selected_take = manifest
                .segments
                .iter()
                .find(|e| e.id == seg.id)
                .and_then(|e| e.selected_take());
            let sync_state =
                evaluate_segment_sync_state(project_dir, seg, Some(&resolved), selected_take);
            if force_retake || sync_state != SegmentSyncState::UpToDate {
                let checkpoint_key = checkpoint_group_key(&resolved.voice.source, models);
                pending.push(PlannedRenderTask {
                    project_id: config.id.clone(),
                    project_name: config.name.clone(),
                    project_dir: project_dir.to_path_buf(),
                    seg: seg.clone(),
                    checkpoint_key,
                    resolved,
                });
            }
        } else {
            for seg in &parsed.segments {
                let Some(resolved) = resolve_segment_voice(&config, &voices_by_id, seg) else {
                    if skipped_set.insert(seg.speaker.clone()) {
                        skipped_unmapped_speakers.push(seg.speaker.clone());
                    }
                    continue;
                };
                let selected_take = manifest
                    .segments
                    .iter()
                    .find(|e| e.id == seg.id)
                    .and_then(|e| e.selected_take());
                let sync_state =
                    evaluate_segment_sync_state(project_dir, seg, Some(&resolved), selected_take);
                if force_retake || sync_state != SegmentSyncState::UpToDate {
                    let checkpoint_key = checkpoint_group_key(&resolved.voice.source, models);
                    pending.push(PlannedRenderTask {
                        project_id: config.id.clone(),
                        project_name: config.name.clone(),
                        project_dir: project_dir.to_path_buf(),
                        seg: seg.clone(),
                        checkpoint_key,
                        resolved,
                    });
                }
            }
        }

        let mut checkpoint_order: Vec<String> = Vec::new();
        let mut checkpoint_speakers: HashMap<String, Vec<String>> = HashMap::new();
        let mut buckets: HashMap<(String, String), Vec<PlannedRenderTask>> = HashMap::new();
        for task in pending {
            let ck = task.checkpoint_key.clone();
            if !checkpoint_speakers.contains_key(&ck) {
                checkpoint_order.push(ck.clone());
                checkpoint_speakers.insert(ck.clone(), Vec::new());
            }
            let speakers = checkpoint_speakers.get_mut(&ck).unwrap();
            if !speakers.contains(&task.seg.speaker) {
                speakers.push(task.seg.speaker.clone());
            }
            buckets
                .entry((ck, task.seg.speaker.clone()))
                .or_default()
                .push(task);
        }

        let mut ordered_tasks = Vec::new();
        for ck in checkpoint_order {
            let speakers = checkpoint_speakers.remove(&ck).unwrap_or_default();
            for sp in speakers {
                if let Some(tasks) = buckets.remove(&(ck.clone(), sp)) {
                    ordered_tasks.extend(tasks);
                }
            }
        }

        Ok(RenderPlan {
            project_id: config.id,
            project_name: config.name,
            project_dir: project_dir.to_path_buf(),
            tasks: ordered_tasks,
            skipped_unmapped_speakers,
        })
    }

    pub async fn synthesize_one_task<C: AudioInferenceClient>(
        &self,
        task: &PlannedRenderTask,
        client: &C,
        models: &ResolvedModelSet,
    ) -> CoreResult<(TakeRecord, PendingAlignmentTask)> {
        let take_id = {
            let manifest = self
                .project_store
                .load_manifest(&task.project_dir, &task.project_id)?;
            let next_take_num = manifest
                .segments
                .iter()
                .find(|e| e.id == task.seg.id)
                .map(|entry| {
                    entry
                        .takes
                        .iter()
                        .filter_map(|t| {
                            t.id.strip_prefix("take-").and_then(|n| n.parse::<usize>().ok())
                        })
                        .max()
                        .unwrap_or(0)
                        + 1
                })
                .unwrap_or(1);
            format!("take-{:02}", next_take_num)
        };

        let (take_record, stats) = self
            .synthesize_segment_tts_with_retry(
                &task.project_dir,
                &task.seg,
                &task.resolved,
                &take_id,
                client,
                models,
            )
            .await?;

        let rel_align = format!("takes/{}/{}.align.json", task.seg.id, take_id);
        let align_task = PendingAlignmentTask {
            project_dir: task.project_dir.clone(),
            segment_id: task.seg.id.clone(),
            take_id: take_record.id.clone(),
            audio_path: task.project_dir.join(&take_record.audio_file),
            rel_align: rel_align.clone(),
            align_path: task.project_dir.join(&rel_align),
            resolved_tts_text: task.seg.resolved_tts_text.clone(),
            language: aligner_language_for_voice(task.resolved.voice.language.as_deref()),
            stats,
        };

        let mut manifest = self
            .project_store
            .load_manifest(&task.project_dir, &task.project_id)?;
        if let Some(entry) = manifest.segments.iter_mut().find(|e| e.id == task.seg.id) {
            entry.content_fingerprint = task.resolved.synthesis_fingerprint.clone();
            entry.selected_take_id = Some(take_record.id.clone());
            entry.takes.push(take_record.clone());
        } else {
            manifest.segments.push(SegmentManifestEntry {
                id: task.seg.id.clone(),
                content_fingerprint: task.resolved.synthesis_fingerprint.clone(),
                selected_take_id: Some(take_record.id.clone()),
                takes: vec![take_record.clone()],
            });
        }
        manifest.updated_at = Utc::now();
        self.project_store
            .save_manifest(&manifest, &task.project_dir)?;

        Ok((take_record, align_task))
    }

    pub async fn align_one_task<C: AudioInferenceClient>(
        &self,
        project_dir: &Path,
        item: &PendingAlignmentTask,
        client: &C,
        models: &ResolvedModelSet,
    ) -> CoreResult<bool> {
        let Some(ref aligner) = models.aligner else {
            return Ok(false);
        };
        let align_req = AlignRequest {
            model_id: aligner.id.clone(),
            audio_path: item.audio_path.clone(),
            text: item.resolved_tts_text.clone(),
            language: item.language.clone(),
        };
        let Ok(words) = client.align(&align_req).await else {
            return Ok(false);
        };
        if words.is_empty() || atomic_write_json(&item.align_path, &words).is_err() {
            return Ok(false);
        }

        let qc_warnings = QualityChecker::evaluate(
            &item.resolved_tts_text,
            item.stats.duration_ms,
            item.stats.peak,
            item.stats.head_silence_ms,
            item.stats.tail_silence_ms,
            &words,
        );
        let config = self.project_store.load_config(project_dir)?;
        let mut manifest = self.project_store.load_manifest(project_dir, &config.id)?;
        let mut updated = false;
        if let Some(entry) = manifest.segments.iter_mut().find(|e| e.id == item.segment_id) {
            if let Some(take) = entry.takes.iter_mut().find(|t| t.id == item.take_id) {
                take.align_file = Some(item.rel_align.clone());
                take.qc_warnings = qc_warnings;
                updated = true;
            }
        }
        if updated {
            manifest.updated_at = Utc::now();
            self.project_store.save_manifest(&manifest, project_dir)?;
        }
        Ok(updated)
    }

    /// Incremental synthesis with per-segment unmapped guard and two-phase batched execution.
    pub async fn render_project<C: AudioInferenceClient>(
        &self,
        project_dir: &Path,
        client: &C,
        models: &ResolvedModelSet,
        pronunciation: &PronunciationConfig,
        only_segment_id: Option<&str>,
        force_retake: bool,
    ) -> CoreResult<WorkbenchSnapshot> {
        let plan = self.plan_render_tasks(
            project_dir,
            models,
            pronunciation,
            only_segment_id,
            force_retake,
        )?;
        let mut pending_alignments = Vec::with_capacity(plan.tasks.len());

        for task in &plan.tasks {
            let (_, align_item) = self.synthesize_one_task(task, client, models).await?;
            pending_alignments.push(align_item);
        }
        for item in &pending_alignments {
            let _ = self.align_one_task(project_dir, item, client, models).await?;
        }

        let mut snapshot = self.project_store.load_snapshot(project_dir, pronunciation)?;
        snapshot.skipped_unmapped_speakers = plan.skipped_unmapped_speakers;
        Ok(snapshot)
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
        let effective_speed = voice.default_speed;
        let effective_instruct = voice.source.effective_instruct(None);
        let (voice_mode, family) = self.build_voice_mode(
            &voice,
            effective_instruct.as_deref(),
            models,
            effective_speed,
        )?;
        let apply_post_stretch = family == "qwen3_tts"
            && !voice.source.is_cloned()
            && (effective_speed - 1.0).abs() > 0.01;
        let audio = self
            .synthesize_audition_audio(
                AuditionSynthesisSpec {
                    file_prefix: &slug_id(voice_id, "voice"),
                    raw_text,
                    family,
                    voice_mode,
                    language: voice.language.clone(),
                    effective_speed,
                    apply_post_stretch,
                },
                client,
                pronunciation,
            )
            .await?;

        Ok(VoiceAuditionResult {
            voice_id: voice.id,
            audio,
        })
    }

    pub async fn audition_voice_design<C: AudioInferenceClient>(
        &self,
        request: VoiceDesignAuditionRequest<'_>,
        client: &C,
        models: &ResolvedModelSet,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<VoiceDesignAuditionResult> {
        let clean_instruct = request.instruct.trim();
        if clean_instruct.is_empty() {
            return Err(CoreError::Validation {
                field: "instruct".into(),
                detail: "音色描述不能为空".into(),
            });
        }
        let clean_text = request.raw_text.trim();
        if clean_text.is_empty() {
            return Err(CoreError::Validation {
                field: "text".into(),
                detail: "试听文本不能为空".into(),
            });
        }
        let model = models
            .voice_design_tts
            .clone()
            .ok_or_else(|| CoreError::Engine("未安装 Qwen3-TTS VoiceDesign 设计模型".into()))?;
        let clean_language = request
            .language
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let effective_speed = request
            .speed
            .filter(|s| s.is_finite())
            .unwrap_or(1.0)
            .clamp(0.5, 2.0);
        let apply_post_stretch =
            model.family == "qwen3_tts" && (effective_speed - 1.0).abs() > 0.01;
        let voice_mode = TtsVoiceMode::VoiceDesign {
            model_id: model.id,
            instruct: clean_instruct.to_string(),
        };
        let file_prefix = format!("voice-design-{}", uuid::Uuid::new_v4().simple());
        let audio = self
            .synthesize_audition_audio(
                AuditionSynthesisSpec {
                    file_prefix: &file_prefix,
                    raw_text: clean_text,
                    family: model.family,
                    voice_mode,
                    language: clean_language.clone(),
                    effective_speed,
                    apply_post_stretch,
                },
                client,
                pronunciation,
            )
            .await?;

        Ok(VoiceDesignAuditionResult {
            instruct: clean_instruct.to_string(),
            language: clean_language,
            speed: effective_speed,
            audio,
        })
    }

    async fn synthesize_audition_audio<C: AudioInferenceClient>(
        &self,
        spec: AuditionSynthesisSpec<'_>,
        client: &C,
        pronunciation: &PronunciationConfig,
    ) -> CoreResult<AuditionAudio> {
        let analysis = PronunciationNormalizer::analyze(spec.raw_text, pronunciation);
        let seed: u32 = rand::rng().random_range(1..1_000_000);

        let audition_dir = self.paths.runtime_directory.join("auditions");
        fs::create_dir_all(&audition_dir)?;
        let audio_path = audition_dir.join(format!("{}-{}.wav", spec.file_prefix, seed));
        let request_options = TakeOnePaths::load_settings(&self.paths.settings_file)
            .effective_family_params(&spec.family)
            .request_options;

        let req = TtsRequest {
            family: spec.family,
            text: analysis.spoken_text.clone(),
            voice_mode: spec.voice_mode,
            language: spec.language,
            speed: Some(spec.effective_speed),
            seed: Some(seed),
            request_options,
        };
        let _metrics = client.synthesize(&req, &audio_path).await?;
        if spec.apply_post_stretch {
            AudioProcessor::time_stretch_pitch_preserving(
                &audio_path,
                &audio_path,
                spec.effective_speed,
            )?;
        }
        let stats = AudioProcessor::analyze_wav(&audio_path)?;
        let peaks = AudioProcessor::extract_waveform_peaks(&audio_path, 72)?;

        Ok(AuditionAudio {
            text: spec.raw_text.to_string(),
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

        let effective_pron = pronunciation.resolve_with_project(&config.pronunciation);
        let script_doc = self.project_store.load_script_doc(project_dir)?;
        let parsed = script_doc.to_parsed_script(&config.default_speaker, &effective_pron);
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

    async fn synthesize_segment_tts_with_retry<C: AudioInferenceClient>(
        &self,
        project_dir: &Path,
        seg: &ScriptSegment,
        resolved: &ResolvedSegmentVoice,
        take_id: &str,
        client: &C,
        models: &ResolvedModelSet,
    ) -> CoreResult<(TakeRecord, WavAnalysis)> {
        let rel_audio = format!("takes/{}/{}.wav", seg.id, take_id);
        let audio_path = project_dir.join(&rel_audio);
        let voice = &resolved.voice;
        let effective_speed = resolved.effective_speed;
        let (voice_mode, family) = self.build_voice_mode(
            voice,
            resolved.effective_instruct.as_deref(),
            models,
            effective_speed,
        )?;
        let needs_post_stretch = family == "qwen3_tts"
            && !voice.source.is_cloned()
            && (effective_speed - 1.0).abs() > 0.01;
        let request_options = TakeOnePaths::load_settings(&self.paths.settings_file)
            .effective_family_params(&family)
            .request_options;

        let mut last_result: Option<(TakeRecord, WavAnalysis)> = None;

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
            let qc_warnings = QualityChecker::evaluate(
                &seg.resolved_tts_text,
                stats.duration_ms,
                stats.peak,
                stats.head_silence_ms,
                stats.tail_silence_ms,
                &[],
            );

            let record = TakeRecord {
                id: take_id.to_string(),
                audio_file: rel_audio.clone(),
                align_file: None,
                duration_ms: stats.duration_ms,
                source: TakeSource::Synthesized {
                    model_id: voice_mode.model_id().to_string(),
                    voice_id: voice.id.clone(),
                    seed,
                    metrics,
                },
                content_fingerprint: resolved.synthesis_fingerprint.clone(),
                qc_warnings: qc_warnings.clone(),
                created_at: Utc::now(),
            };

            if !QualityChecker::has_hard_fault(&qc_warnings) || attempt == 2 {
                return Ok((record, stats));
            }
            last_result = Some((record, stats));
        }

        Ok(last_result.expect("at least one attempt ran"))
    }

    fn build_voice_mode(
        &self,
        voice: &VoiceProfile,
        effective_instruct: Option<&str>,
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
            VoiceSource::Preset { voice_id, .. } => {
                let model = models
                    .custom_voice_tts
                    .clone()
                    .ok_or_else(|| CoreError::Engine("未安装 Qwen3-TTS CustomVoice 预设模型".into()))?;
                Ok((
                    TtsVoiceMode::CustomVoice {
                        model_id: model.id,
                        voice: *voice_id,
                        instruct: effective_instruct.map(String::from),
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

#[derive(Debug, Clone)]
pub(crate) struct ResolvedSegmentVoice {
    pub(crate) voice: VoiceProfile,
    pub(crate) effective_speed: f64,
    pub(crate) effective_instruct: Option<String>,
    pub(crate) synthesis_fingerprint: String,
}

#[derive(Debug, Clone)]
pub struct PlannedRenderTask {
    pub project_id: String,
    pub project_name: String,
    pub project_dir: PathBuf,
    pub seg: ScriptSegment,
    pub checkpoint_key: String,
    pub(crate) resolved: ResolvedSegmentVoice,
}

#[derive(Debug, Clone)]
pub struct RenderPlan {
    pub project_id: String,
    pub project_name: String,
    pub project_dir: PathBuf,
    pub tasks: Vec<PlannedRenderTask>,
    pub skipped_unmapped_speakers: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct PendingAlignmentTask {
    pub project_dir: PathBuf,
    pub segment_id: String,
    pub take_id: String,
    pub audio_path: PathBuf,
    pub rel_align: String,
    pub align_path: PathBuf,
    pub resolved_tts_text: String,
    pub language: String,
    pub stats: WavAnalysis,
}

fn resolve_segment_voice(
    config: &ProjectConfig,
    voices_by_id: &BTreeMap<String, VoiceProfile>,
    seg: &ScriptSegment,
) -> Option<ResolvedSegmentVoice> {
    let cast = config.cast_for_speaker(&seg.speaker)?;
    let voice = voices_by_id.get(&cast.voice_id)?.clone();
    let effective_speed = seg
        .directives
        .speed
        .or(cast.speed)
        .unwrap_or(voice.default_speed);
    let override_instruct = seg
        .directives
        .emotion
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            cast.instruct
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
    let effective_instruct = voice.source.effective_instruct(override_instruct);
    let synthesis_fingerprint = compute_synthesis_fingerprint(
        &seg.resolved_tts_text,
        &voice.id,
        effective_speed,
        effective_instruct.as_deref(),
    );
    Some(ResolvedSegmentVoice {
        voice,
        effective_speed,
        effective_instruct,
        synthesis_fingerprint,
    })
}

fn evaluate_segment_sync_state(
    project_dir: &Path,
    seg: &ScriptSegment,
    resolved: Option<&ResolvedSegmentVoice>,
    selected_take: Option<&TakeRecord>,
) -> SegmentSyncState {
    let Some(resolved) = resolved else {
        return SegmentSyncState::UnmappedSpeaker(seg.speaker.clone());
    };
    let Some(take) = selected_take else {
        return SegmentSyncState::Missing;
    };
    let voice_matches = match &take.source {
        TakeSource::Synthesized { voice_id, .. } => voice_id == &resolved.voice.id,
        TakeSource::RecordedOriginal { .. } => true,
    };
    if take.content_fingerprint == resolved.synthesis_fingerprint
        && voice_matches
        && project_dir.join(&take.audio_file).exists()
    {
        SegmentSyncState::UpToDate
    } else {
        SegmentSyncState::Stale
    }
}

fn checkpoint_group_key(source: &VoiceSource, models: &ResolvedModelSet) -> String {
    match source {
        VoiceSource::Cloned { .. } => models
            .base_tts
            .as_ref()
            .map(|m| m.id.clone())
            .unwrap_or_else(|| "base_tts".to_string()),
        VoiceSource::Preset { .. } => models
            .custom_voice_tts
            .as_ref()
            .map(|m| m.id.clone())
            .unwrap_or_else(|| "custom_voice_tts".to_string()),
    }
}

pub fn aligner_language_for_voice(language: Option<&str>) -> String {
    let raw = language.unwrap_or("").trim().to_ascii_lowercase();
    let base = raw.split(['-', '_']).next().unwrap_or("");
    match base {
        "zh" | "chinese" | "cmn" => "Chinese",
        "yue" | "cantonese" => "Cantonese",
        "en" | "english" => "English",
        "ja" | "jp" | "japanese" => "Japanese",
        "ko" | "kr" | "korean" => "Korean",
        "de" | "german" => "German",
        "fr" | "french" => "French",
        "ru" | "russian" => "Russian",
        "pt" | "portuguese" => "Portuguese",
        "es" | "spanish" => "Spanish",
        "it" | "italian" => "Italian",
        _ => "Chinese",
    }
    .to_string()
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
    use crate::store::voices::ClonedVoiceOptions;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    use tempfile::tempdir;

    struct FakeInference {
        synth_calls: AtomicUsize,
        synth_texts: Mutex<Vec<String>>,
        synth_requests: Mutex<Vec<TtsRequest>>,
        align_requests: Mutex<Vec<AlignRequest>>,
        call_log: Mutex<Vec<String>>,
        silent_first_attempt: bool,
    }

    impl FakeInference {
        fn new(silent_first_attempt: bool) -> Self {
            Self {
                synth_calls: AtomicUsize::new(0),
                synth_texts: Mutex::new(Vec::new()),
                synth_requests: Mutex::new(Vec::new()),
                align_requests: Mutex::new(Vec::new()),
                call_log: Mutex::new(Vec::new()),
                silent_first_attempt,
            }
        }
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
                self.call_log.lock().unwrap().push(format!(
                    "tts:{}:{}",
                    request.voice_mode.model_id(),
                    request.text
                ));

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
            request: &'a AlignRequest,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<AlignedWord>>> + Send + 'a>> {
            Box::pin(async move {
                self.align_requests.lock().unwrap().push(request.clone());
                self.call_log.lock().unwrap().push(format!(
                    "align:{}:{}",
                    request.language, request.text
                ));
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
    async fn full_lifecycle_incremental_render_retry_retake_export_and_design_workshop() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let preset = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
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

        let fake = FakeInference::new(true);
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

        let words_json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&exported.words_json_path).unwrap()).unwrap();
        let first_word = &words_json.as_array().unwrap()[0];
        assert_eq!(first_word["segmentId"], "seg-001");
        assert_eq!(first_word["speaker"], "旁白");

        let models_without_design = ResolvedModelSet {
            voice_design_tts: None,
            ..models.clone()
        };
        let missing_err = orch
            .audition_voice_design(
                VoiceDesignAuditionRequest {
                    instruct: "沉稳知性中文女声",
                    raw_text: "欢迎实测 5.20 版本。",
                    language: Some("zh"),
                    speed: None,
                },
                &fake,
                &models_without_design,
                &pron,
            )
            .await
            .unwrap_err();
        assert!(matches!(missing_err, CoreError::Engine(_)));

        let blank_err = orch
            .audition_voice_design(
                VoiceDesignAuditionRequest {
                    instruct: "   ",
                    raw_text: "欢迎实测",
                    language: None,
                    speed: None,
                },
                &fake,
                &models,
                &pron,
            )
            .await
            .unwrap_err();
        assert!(matches!(blank_err, CoreError::Validation { field, .. } if field == "instruct"));

        let voices_before = voice_store.list().unwrap().len();
        let audition = orch
            .audition_voice_design(
                VoiceDesignAuditionRequest {
                    instruct: "  沉稳知性中文女声  ",
                    raw_text: "欢迎实测 5.20 版本。",
                    language: Some("zh"),
                    speed: Some(1.25),
                },
                &fake,
                &models,
                &pron,
            )
            .await
            .unwrap();
        assert_eq!(audition.instruct, "沉稳知性中文女声");
        assert_eq!(audition.language.as_deref(), Some("zh"));
        assert!((audition.speed - 1.25).abs() < 1e-6);
        assert!(Path::new(&audition.audio.audio_path).exists());
        assert!(audition.audio.spoken_text.contains("五点二零"));
        assert!(
            (audition.audio.duration_ms - 400).abs() <= 40,
            "expected ~400ms after 1.25x stretch of 500ms audio, got {}ms",
            audition.audio.duration_ms
        );
        assert_eq!(voice_store.list().unwrap().len(), voices_before);

        let saved = voice_store
            .add_cloned(
                "warm-doc-cloned".into(),
                "温暖旁白".into(),
                Path::new(&audition.audio.audio_path),
                audition.audio.text.clone(),
                ClonedVoiceOptions {
                    design_instruct: Some(audition.instruct.clone()),
                    language: audition.language.clone(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(saved.default_speed, 1.0);
        assert_eq!(saved.source.effective_instruct(Some("额外情绪")), None);
        match &saved.source {
            VoiceSource::Cloned {
                design_instruct,
                frozen_from_design,
                ..
            } => {
                assert_eq!(design_instruct.as_deref(), Some("沉稳知性中文女声"));
                assert_eq!(frozen_from_design, &None);
            }
            other => panic!("expected Cloned, got {:?}", other),
        }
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
                ClonedVoiceOptions::default(),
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
        let fake = FakeInference::new(false);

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

        let stretched_stats = AudioProcessor::analyze_wav(&ref1).unwrap();
        assert!(
            (stretched_stats.duration_ms as i64 - 800).abs() <= 60,
            "expected ~800ms stretched ref, got {}ms",
            stretched_stats.duration_ms
        );
    }

    #[tokio::test]
    async fn cast_crud_rename_preserves_takes_and_delete_enforces_guards() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let ryan = voice_store
            .add_preset("ryan".into(), "Ryan".into(), CustomVoiceId::Ryan, None)
            .unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (cfg, proj_dir) = project_store
            .create_project("角色管理测试", &serena.id, None, None)
            .unwrap();
        assert_eq!(cfg.default_speaker, "旁白");
        assert_eq!(cfg.voice_id_for_speaker("旁白"), Some(serena.id.as_str()));

        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();

        let snap = orch
            .add_segment(&proj_dir, "嘉宾".into(), "大家好，我是嘉宾。".into(), &pron)
            .unwrap();
        assert_eq!(snap.unmapped_speakers, vec!["嘉宾".to_string()]);
        assert_eq!(
            snap.cards[1].sync_state,
            SegmentSyncState::UnmappedSpeaker("嘉宾".into())
        );

        let snap = orch
            .upsert_cast_assignment(
                &proj_dir,
                "嘉宾".into(),
                ryan.id.clone(),
                Some(1.12),
                Some("热情".into()),
                &pron,
            )
            .unwrap();
        assert!(snap.unmapped_speakers.is_empty());
        assert_eq!(snap.cards[1].effective_speed, Some(1.12));

        let models = ResolvedModelSet {
            base_tts: None,
            custom_voice_tts: Some(ResolvedModel::new("qwen3_tts_custom", "qwen3_tts")),
            voice_design_tts: None,
            asr: None,
            aligner: None,
        };
        let fake = FakeInference::new(false);
        let rendered = orch
            .render_project(&proj_dir, &fake, &models, &pron, None, false)
            .await
            .unwrap();
        assert_eq!(rendered.ready_count, 2);

        let renamed = orch
            .rename_speaker(&proj_dir, "嘉宾".into(), "老王".into(), &pron)
            .unwrap();
        assert_eq!(renamed.cards[1].speaker, "老王");
        assert_eq!(renamed.cards[1].sync_state, SegmentSyncState::UpToDate);
        assert_eq!(renamed.ready_count, 2);
        assert!(renamed.config.cast.contains_key("老王"));
        assert!(!renamed.config.cast.contains_key("嘉宾"));
        assert!(renamed.raw_script.contains("[@老王]"));

        assert!(orch
            .delete_speaker(&proj_dir, "旁白".into(), &pron)
            .is_err());
        assert!(orch
            .delete_speaker(&proj_dir, "老王".into(), &pron)
            .is_err());

        let _ = orch
            .upsert_cast_assignment(&proj_dir, "临时角色".into(), ryan.id.clone(), None, None, &pron)
            .unwrap();
        let after_delete = orch
            .delete_speaker(&proj_dir, "临时角色".into(), &pron)
            .unwrap();
        assert!(!after_delete.config.cast.contains_key("临时角色"));
    }

    #[tokio::test]
    async fn three_tier_override_priority_and_fingerprint_invalidation_rules() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let sr = 24_000u32;
        let samples: Vec<f32> = (0..sr as usize)
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * 330.0 * i as f32 / sr as f32).sin())
            .collect();
        let src_master = dir.path().join("clone_ref.wav");
        AudioProcessor::write_mono_pcm16(&samples, sr, &src_master).unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let preset = voice_store
            .add_preset(
                "serena".into(),
                "Serena".into(),
                CustomVoiceId::Serena,
                Some("温和".into()),
            )
            .unwrap();
        let cloned = voice_store
            .add_cloned(
                "host".into(),
                "克隆主理人".into(),
                &src_master,
                "参考文本".into(),
                ClonedVoiceOptions {
                    design_instruct: Some("沉稳低沉".into()),
                    ..Default::default()
                },
            )
            .unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (_, proj_dir) = project_store
            .create_project(
                "优先级测试",
                &preset.id,
                Some(
                    "[@旁白] 第一句。[停顿 200ms]\n\n\
                     [@旁白] 第二句。[语速 1.20][情绪 慷慨激昂]\n\n\
                     [@克隆] 第三句。[情绪 开心]",
                ),
                None,
            )
            .unwrap();

        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();
        let _ = orch
            .upsert_cast_assignment(
                &proj_dir,
                "旁白".into(),
                preset.id.clone(),
                Some(1.08),
                Some("明快".into()),
                &pron,
            )
            .unwrap();
        let _ = orch
            .upsert_cast_assignment(
                &proj_dir,
                "克隆".into(),
                cloned.id.clone(),
                Some(1.05),
                Some("情绪会被忽略".into()),
                &pron,
            )
            .unwrap();

        let models = ResolvedModelSet {
            base_tts: Some(ResolvedModel::new("qwen3_tts_base", "qwen3_tts")),
            custom_voice_tts: Some(ResolvedModel::new("qwen3_tts_custom", "qwen3_tts")),
            voice_design_tts: None,
            asr: None,
            aligner: None,
        };
        let fake = FakeInference::new(false);
        let snap = orch
            .render_project(&proj_dir, &fake, &models, &pron, None, false)
            .await
            .unwrap();
        assert_eq!(snap.ready_count, 3);
        assert_eq!(snap.cards[0].effective_speed, Some(1.08));
        assert_eq!(snap.cards[1].effective_speed, Some(1.20));
        assert_eq!(snap.cards[2].effective_speed, Some(1.05));
        assert!(snap.cards[2].resolved_voice_is_cloned);

        let reqs = fake.synth_requests.lock().unwrap().clone();
        let custom_instructs: Vec<Option<String>> = reqs
            .iter()
            .filter_map(|r| match &r.voice_mode {
                TtsVoiceMode::CustomVoice { instruct, .. } => Some(instruct.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(
            custom_instructs,
            vec![Some("明快".to_string()), Some("慷慨激昂".to_string())]
        );

        let after_pause = orch
            .update_segment(
                &proj_dir,
                "seg-001",
                "旁白".into(),
                "第一句。".into(),
                SegmentDirectives {
                    pause_after_ms: Some(900),
                    speed: None,
                    emotion: None,
                },
                &pron,
            )
            .unwrap();
        assert_eq!(after_pause.cards[0].sync_state, SegmentSyncState::UpToDate);

        let after_clone_emotion = orch
            .update_segment(
                &proj_dir,
                "seg-003",
                "克隆".into(),
                "第三句。".into(),
                SegmentDirectives {
                    pause_after_ms: None,
                    speed: None,
                    emotion: Some("愤怒".into()),
                },
                &pron,
            )
            .unwrap();
        assert_eq!(
            after_clone_emotion.cards[2].sync_state,
            SegmentSyncState::UpToDate
        );

        let after_cast_speed = orch
            .upsert_cast_assignment(
                &proj_dir,
                "旁白".into(),
                preset.id.clone(),
                Some(1.15),
                Some("明快".into()),
                &pron,
            )
            .unwrap();
        assert_eq!(after_cast_speed.cards[0].sync_state, SegmentSyncState::Stale);
    }

    #[tokio::test]
    async fn per_segment_unmapped_guard_skips_unmapped_in_full_render_and_syncs_summary() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (_, proj_dir) = project_store
            .create_project(
                "拦截测试",
                &serena.id,
                Some("[@旁白] 已绑定台词。\n\n[@未知嘉宾] 未绑定台词。\n\n[@旁白] 第二句已绑定。"),
                None,
            )
            .unwrap();

        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();
        let models = ResolvedModelSet {
            base_tts: None,
            custom_voice_tts: Some(ResolvedModel::new("qwen3_tts_custom", "qwen3_tts")),
            voice_design_tts: None,
            asr: None,
            aligner: None,
        };
        let fake = FakeInference::new(false);

        let single_ok = orch
            .render_project(&proj_dir, &fake, &models, &pron, Some("seg-001"), false)
            .await
            .unwrap();
        assert_eq!(single_ok.ready_count, 1);
        assert_eq!(single_ok.cards[0].sync_state, SegmentSyncState::UpToDate);
        assert!(single_ok.skipped_unmapped_speakers.is_empty());

        let single_err = orch
            .render_project(&proj_dir, &fake, &models, &pron, Some("seg-002"), false)
            .await
            .unwrap_err();
        assert!(matches!(single_err, CoreError::UnmappedSpeakers(s) if s == "未知嘉宾"));

        let full = orch
            .render_project(&proj_dir, &fake, &models, &pron, None, false)
            .await
            .unwrap();
        assert_eq!(full.ready_count, 2);
        assert_eq!(full.pending_count, 1);
        assert_eq!(full.skipped_unmapped_speakers, vec!["未知嘉宾".to_string()]);
        assert_eq!(fake.synth_calls.load(Ordering::SeqCst), 2);

        let summaries = project_store.list_projects(&pron).unwrap();
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].ready_count, full.ready_count);
        assert_eq!(summaries[0].total_count, 3);
    }

    #[tokio::test]
    async fn two_phase_render_groups_by_checkpoint_and_speaker_then_aligns_with_voice_language() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let sr = 24_000u32;
        let samples: Vec<f32> = (0..sr as usize)
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * 330.0 * i as f32 / sr as f32).sin())
            .collect();
        let src_master = dir.path().join("en_ref.wav");
        AudioProcessor::write_mono_pcm16(&samples, sr, &src_master).unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let mut voices = Vec::new();
        let zh_preset = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let mut en_cloned = voice_store
            .add_cloned(
                "en-clone".into(),
                "English Host".into(),
                &src_master,
                "Hello world.".into(),
                ClonedVoiceOptions {
                    language: Some("en".to_string()),
                    ..Default::default()
                },
            )
            .unwrap();
        en_cloned.language = Some("en".to_string());
        let mut ja_preset = voice_store
            .add_preset(
                "ja-preset".into(),
                "Japanese Narrator".into(),
                CustomVoiceId::OnoAnna,
                None,
            )
            .unwrap();
        ja_preset.language = Some("ja".to_string());
        voices.push(zh_preset.clone());
        voices.push(en_cloned.clone());
        voices.push(ja_preset.clone());
        atomic_write_json(&paths.voices_directory.join("voices.json"), &voices).unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (_, proj_dir) = project_store
            .create_project(
                "两阶段分组测试",
                &zh_preset.id,
                Some(
                    "[@旁白] 中文一\n\n\
                     [@英文] 英文一\n\n\
                     [@日文] 日文一\n\n\
                     [@旁白] 中文二\n\n\
                     [@英文] 英文二",
                ),
                None,
            )
            .unwrap();

        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();
        let _ = orch
            .upsert_cast_assignment(&proj_dir, "英文".into(), en_cloned.id.clone(), None, None, &pron)
            .unwrap();
        let _ = orch
            .upsert_cast_assignment(&proj_dir, "日文".into(), ja_preset.id.clone(), None, None, &pron)
            .unwrap();

        let models = ResolvedModelSet {
            base_tts: Some(ResolvedModel::new("qwen3_tts_base", "qwen3_tts")),
            custom_voice_tts: Some(ResolvedModel::new("qwen3_tts_custom", "qwen3_tts")),
            voice_design_tts: None,
            asr: None,
            aligner: Some(ResolvedModel::new("qwen3_align", "qwen3_forced_aligner")),
        };
        let fake = FakeInference::new(false);
        let snap = orch
            .render_project(&proj_dir, &fake, &models, &pron, None, false)
            .await
            .unwrap();
        assert_eq!(snap.ready_count, 5);

        let log = fake.call_log.lock().unwrap().clone();
        assert_eq!(log.len(), 10);
        let first_align_idx = log.iter().position(|e| e.starts_with("align:")).unwrap();
        assert_eq!(first_align_idx, 5, "all TTS calls must complete before any align call");
        assert!(log[..5].iter().all(|e| e.starts_with("tts:")));
        assert!(log[5..].iter().all(|e| e.starts_with("align:")));

        assert_eq!(
            &log[..5],
            &[
                "tts:qwen3_tts_custom:中文一".to_string(),
                "tts:qwen3_tts_custom:中文二".to_string(),
                "tts:qwen3_tts_custom:日文一".to_string(),
                "tts:qwen3_tts_base:英文一".to_string(),
                "tts:qwen3_tts_base:英文二".to_string(),
            ]
        );
        assert_eq!(
            &log[5..],
            &[
                "align:Chinese:中文一".to_string(),
                "align:Chinese:中文二".to_string(),
                "align:Japanese:日文一".to_string(),
                "align:English:英文一".to_string(),
                "align:English:英文二".to_string(),
            ]
        );
    }

    #[tokio::test]
    async fn project_pronunciation_crud_override_promote_and_range_inline_override() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();

        let mut initial_settings = TakeOneSettings::default();
        initial_settings
            .pronunciation
            .entries
            .push(PronunciationEntry::new("Qwen3", "旧千问三", Some("全局".into())));
        TakeOnePaths::save_settings(&initial_settings, &paths.settings_file).unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (_, proj_dir) = project_store
            .create_project(
                "项目读音测试",
                &serena.id,
                Some("[@旁白] 这是一个重要问题，实测 Qwen3 与 3.14 版本。"),
                None,
            )
            .unwrap();

        let orch = ProjectOrchestrator::new(paths.clone());
        let global_pron = initial_settings.pronunciation.clone();

        let snap1 = orch
            .add_project_pronunciation_entry(
                &proj_dir,
                " Qwen3 ".into(),
                "通义千问".into(),
                Some("初版".into()),
                &global_pron,
            )
            .unwrap();
        assert_eq!(snap1.config.pronunciation.entries.len(), 1);
        let qwen_id = snap1.config.pronunciation.entries[0].id.clone();

        let snap2 = orch
            .add_project_pronunciation_entry(
                &proj_dir,
                "Qwen3".into(),
                "通义千问三".into(),
                Some("更新".into()),
                &global_pron,
            )
            .unwrap();
        assert_eq!(snap2.config.pronunciation.entries.len(), 1);
        assert_eq!(snap2.config.pronunciation.entries[0].id, qwen_id);
        assert_eq!(snap2.config.pronunciation.entries[0].spoken, "通义千问三");
        assert!(snap2.cards[0].resolved_tts_text.contains("通义千问三"));
        assert!(snap2.cards[0].resolved_tts_text.contains("三点一四"));
        assert!(snap2.cards[0].pronunciation.spans.iter().any(|s| {
            s.display == "Qwen3" && s.source == crate::domain::PronunciationSpanSource::ProjectDictionary
        }));

        let snap_no_dec = orch
            .update_project_pronunciation_rules(
                &proj_dir,
                Some(PronunciationAutoRules {
                    decimals: false,
                    percentages: true,
                    versions: true,
                    years: true,
                }),
                &global_pron,
            )
            .unwrap();
        assert!(snap_no_dec.cards[0].resolved_tts_text.contains("3.14"));
        assert!(!snap_no_dec.cards[0].resolved_tts_text.contains("三点一四"));

        let snap_extra = orch
            .add_project_pronunciation_entry(
                &proj_dir,
                "TakeOne".into(),
                "泰克万".into(),
                None,
                &global_pron,
            )
            .unwrap();
        let takeone_id = snap_extra
            .config
            .pronunciation
            .entries
            .iter()
            .find(|e| e.term == "TakeOne")
            .unwrap()
            .id
            .clone();
        let snap_after_del = orch
            .delete_project_pronunciation_entry(&proj_dir, &takeone_id, &global_pron)
            .unwrap();
        assert_eq!(snap_after_del.config.pronunciation.entries.len(), 1);

        let models = ResolvedModelSet {
            base_tts: None,
            custom_voice_tts: Some(ResolvedModel::new("qwen3_tts_custom", "qwen3_tts")),
            voice_design_tts: None,
            asr: None,
            aligner: None,
        };
        let fake = FakeInference::new(false);
        let rendered = orch
            .render_project(&proj_dir, &fake, &models, &global_pron, None, false)
            .await
            .unwrap();
        assert_eq!(rendered.cards[0].sync_state, SegmentSyncState::UpToDate);
        let tts_before_promote = rendered.cards[0].resolved_tts_text.clone();

        let promoted = orch
            .promote_project_pronunciation_entry(&proj_dir, &qwen_id)
            .unwrap();
        assert!(promoted.snapshot.config.pronunciation.entries.is_empty());
        assert_eq!(promoted.settings.pronunciation.entries.len(), 1);
        assert_eq!(promoted.settings.pronunciation.entries[0].term, "Qwen3");
        assert_eq!(promoted.settings.pronunciation.entries[0].spoken, "通义千问三");
        assert_eq!(promoted.snapshot.cards[0].resolved_tts_text, tts_before_promote);
        assert_eq!(promoted.snapshot.cards[0].sync_state, SegmentSyncState::UpToDate);
        assert!(promoted.snapshot.cards[0].pronunciation.spans.iter().any(|s| {
            s.display == "Qwen3" && s.source == crate::domain::PronunciationSpanSource::Dictionary
        }));

        let reloaded_settings = TakeOnePaths::load_settings(&paths.settings_file);
        assert_eq!(reloaded_settings.pronunciation.entries.len(), 1);
        assert_eq!(reloaded_settings.pronunciation.entries[0].spoken, "通义千问三");

        let after_range = orch
            .apply_inline_override_range(
                &proj_dir,
                "seg-001",
                4,
                5,
                "虫",
                &reloaded_settings.pronunciation,
            )
            .unwrap();
        assert!(after_range.raw_script.contains("这是一个[重|虫]要问题"));
        assert!(after_range.cards[0].resolved_tts_text.contains("这是一个虫要问题"));
        assert_eq!(after_range.cards[0].sync_state, SegmentSyncState::Stale);
    }

    #[test]
    fn apply_text_import_replace_append_and_speaker_mapping() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let store = ProjectStore::new(paths.clone());
        let (_, proj_dir) = store
            .create_project("导入测试", &serena.id, None, None)
            .unwrap();
        let orch = ProjectOrchestrator::new(paths);
        let pron = PronunciationConfig::default();

        let preview = crate::domain::parse_import_text(
            "# 第一章\n\n张三：你好。\n李四：很高兴认识你。\n",
            Some("txt"),
            "旁白",
            &["旁白".to_string()],
            crate::domain::SplitStrategy::Smart,
        )
        .unwrap();

        let mut mappings = HashMap::new();
        mappings.insert("李四".to_string(), "旁白".to_string());

        let replaced = orch
            .apply_text_import(
                &proj_dir,
                preview.segments.clone(),
                mappings,
                TextImportWriteMode::Replace,
                &pron,
            )
            .unwrap();
        assert_eq!(replaced.cards.len(), 2);
        assert_eq!(replaced.cards[0].id, "seg-001");
        assert_eq!(replaced.cards[0].speaker, "张三");
        assert_eq!(replaced.cards[1].speaker, "旁白");
        assert_eq!(replaced.config.cast["张三"].voice_id, serena.id);

        let appended = orch
            .apply_text_import(
                &proj_dir,
                vec![ScriptSegmentDraft {
                    section_title: None,
                    speaker: "王五".to_string(),
                    spoken_text: "我也来了。".to_string(),
                    directives: SegmentDirectives::default(),
                }],
                HashMap::new(),
                TextImportWriteMode::Append,
                &pron,
            )
            .unwrap();
        assert_eq!(appended.cards.len(), 3);
        assert_eq!(appended.cards[0].id, "seg-001");
        assert_eq!(appended.cards[2].id, "seg-003");
        assert_eq!(appended.cards[2].speaker, "王五");
        assert_eq!(appended.config.cast["王五"].voice_id, serena.id);
    }

    #[test]
    fn insert_or_split_segment_preserves_ids_and_inserts_in_place() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let store = ProjectStore::new(paths.clone());
        let (_, proj_dir) = store
            .create_project("拆段测试", &serena.id, Some("[@旁白] 第一句。\n\n[@旁白] 第三句。\n"), None)
            .unwrap();
        let orch = ProjectOrchestrator::new(paths);
        let pron = PronunciationConfig::default();

        let split = orch
            .insert_or_split_segment(
                &proj_dir,
                "seg-001",
                Some("第一句前半，".into()),
                "旁白".into(),
                "第一句后半。".into(),
                &pron,
            )
            .unwrap();
        assert_eq!(split.inserted_segment_id, "seg-003");
        assert_eq!(split.snapshot.cards.len(), 3);
        assert_eq!(split.snapshot.cards[0].id, "seg-001");
        assert_eq!(split.snapshot.cards[0].spoken_text, "第一句前半，");
        assert_eq!(split.snapshot.cards[1].id, "seg-003");
        assert_eq!(split.snapshot.cards[1].spoken_text, "第一句后半。");
        assert_eq!(split.snapshot.cards[2].id, "seg-002");
    }
}
