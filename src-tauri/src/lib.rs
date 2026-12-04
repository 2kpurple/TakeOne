use base64::Engine as _;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{Mutex, RwLock};

use takeone_core::ai::{
    ai_format_import_text as core_ai_format_import_text,
    build_ai_import_prompt as core_build_ai_import_prompt, AiChatClient,
};
use takeone_core::domain::{
    parse_import_text, read_import_text_file, AiProviderSettings, CustomVoiceId, EngineStatus,
    MasteringConfig, ModelDownloadMirror, ModelFamilyParams, PronunciationAnalysis,
    PronunciationAutoRules, PronunciationEntry, PronunciationNormalizer, PronunciationSpan,
    ScriptSegmentDraft, SegmentDirectives, SplitStrategy, StemExportMode, TakeOneSettings,
    TextImportPreview, TextImportWriteMode, VoiceProfile, DEFAULT_SPEAKER_NAME,
};
use takeone_core::engine::{AsrRequest, AudioInferenceClient, EngineLaunchConfig, LocalAudioEngine};
use takeone_core::store::{
    AudioImportInspection, BlockMoveDirection, ClonedVoiceOptions, EnqueueRenderResult, ExportResult,
    InsertSegmentResult, MergeSegmentResult, ModelFamilySpec,
    ModelInventoryEntry, ModelStore, MutationScope, ProjectOrchestrator, ProjectRenderQueueState,
    ProjectStore, ProjectSummary, PromotePronunciationResult, RenderEnqueueMode,
    RenderQueueCoordinator, TakeOnePaths, VoiceAuditionResult, VoiceBankStore,
    VoiceDesignAuditionRequest, VoiceDesignAuditionResult, WorkbenchSnapshot,
};

struct ProjectWatcherState {
    project_id: String,
    dir: PathBuf,
    _watcher: RecommendedWatcher,
}

#[derive(Default)]
struct ProjectWatcherManager {
    current: Mutex<Option<ProjectWatcherState>>,
}

impl ProjectWatcherManager {
    async fn ensure_watching(
        &self,
        app: &AppHandle,
        render_queue: &Arc<RenderQueueCoordinator<LocalAudioEngine>>,
        project_id: &str,
        dir: &Path,
    ) {
        let mut guard = self.current.lock().await;
        if let Some(existing) = guard.as_ref() {
            if existing.project_id == project_id && existing.dir == dir {
                return;
            }
        }

        let watched_id = project_id.to_string();
        let app_clone = app.clone();
        let queue_clone = Arc::clone(render_queue);
        if let Ok(mut watcher) =
            notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if queue_clone.is_project_busy(&watched_id) {
                    return;
                }
                if let Ok(ev) = res {
                    let relevant = ev.paths.iter().any(|p| {
                        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                        name == "script.json" || name == "manifest.json" || name == "project.json"
                    });
                    if relevant {
                        let _ = app_clone.emit("project-files-changed", &watched_id);
                    }
                }
            })
        {
            let _ = watcher.watch(dir, RecursiveMode::NonRecursive);
            *guard = Some(ProjectWatcherState {
                project_id: project_id.to_string(),
                dir: dir.to_path_buf(),
                _watcher: watcher,
            });
        }
    }
}

struct AppRuntime {
    paths: Arc<RwLock<TakeOnePaths>>,
    engine: Arc<LocalAudioEngine>,
    render_queue: Arc<RenderQueueCoordinator<LocalAudioEngine>>,
    watcher: ProjectWatcherManager,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BootstrapPayload {
    projects: Vec<ProjectSummary>,
    voices: Vec<VoiceProfile>,
    settings: TakeOneSettings,
    engine_status: EngineStatus,
    models: Vec<ModelInventoryEntry>,
    model_families: Vec<ModelFamilySpec>,
    models_directory: String,
    is_custom_models_directory: bool,
    platform: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelParamsUpdateResult {
    settings: TakeOneSettings,
    requires_engine_restart: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgressEvent {
    package_id: String,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
}

fn map_err(err: impl std::fmt::Display) -> String {
    err.to_string()
}

async fn resolve_project_context(
    state: &State<'_, AppRuntime>,
    project_id: &str,
) -> Result<(TakeOnePaths, TakeOneSettings, PathBuf, String), String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let store = ProjectStore::new(paths.clone());
    let dir = store.resolve_project_dir(project_id).map_err(map_err)?;
    let canonical_id = store
        .load_config(&dir)
        .map(|c| c.id)
        .unwrap_or_else(|_| project_id.to_string());
    Ok((paths, settings, dir, canonical_id))
}

async fn configure_engine_for_paths(paths: &TakeOnePaths, engine: &LocalAudioEngine) {
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let model_store = ModelStore::new(paths.clone());
    let launch_cfg = EngineLaunchConfig {
        engine_directory: paths.engine_directory.clone(),
        runtime_directory: paths.runtime_directory.clone(),
        models: model_store.configured_server_models(),
        model_params: settings.model_params,
        max_loaded_models: 1,
        idle_unload_ms: 180_000,
        // Keep 0 (audiocpp_server default) so macOS reclaimable file cache does not trigger false 503 insufficient_memory
        min_free_memory_mb: 0,
        busy_timeout_ms: 300_000,
    };
    engine.configure(launch_cfg).await;
}

#[tauri::command]
async fn get_bootstrap_state(state: State<'_, AppRuntime>) -> Result<BootstrapPayload, String> {
    let paths = state.paths.read().await.clone();
    let _ = paths.ensure_directories();
    configure_engine_for_paths(&paths, &state.engine).await;

    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let project_store = ProjectStore::new(paths.clone());
    let voice_store = VoiceBankStore::new(paths.clone());
    let model_store = ModelStore::new(paths.clone());

    let projects = project_store
        .list_projects(&settings.pronunciation)
        .map_err(map_err)?;
    let voices = voice_store.list().map_err(map_err)?;
    let models = model_store.scan_inventory();
    let model_families = model_store.scan_family_specs();
    let engine_status = state.engine.refresh_status().await;

    Ok(BootstrapPayload {
        projects,
        voices,
        settings,
        engine_status,
        models,
        model_families,
        models_directory: paths.models_directory.to_string_lossy().into_owned(),
        is_custom_models_directory: paths.is_custom_models_directory(),
        platform: std::env::consts::OS.to_string(),
    })
}

#[tauri::command]
async fn load_project_snapshot(
    app: AppHandle,
    state: State<'_, AppRuntime>,
    project_id: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    let store = ProjectStore::new(paths);
    let snap = store
        .load_snapshot(&dir, &settings.pronunciation)
        .map_err(map_err)?;

    state
        .watcher
        .ensure_watching(&app, &state.render_queue, &canonical_id, &dir)
        .await;

    Ok(snap)
}

#[tauri::command]
async fn create_project(
    state: State<'_, AppRuntime>,
    name: String,
    default_voice_id: String,
    initial_script: Option<String>,
    external_directory: Option<String>,
) -> Result<WorkbenchSnapshot, String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let store = ProjectStore::new(paths);
    let ext = external_directory
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    let (_cfg, dir) = store
        .create_project(&name, &default_voice_id, initial_script.as_deref(), ext.as_deref())
        .map_err(map_err)?;
    store
        .load_snapshot(&dir, &settings.pronunciation)
        .map_err(map_err)
}

#[tauri::command]
async fn mount_external_project(
    state: State<'_, AppRuntime>,
    directory: String,
) -> Result<WorkbenchSnapshot, String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let store = ProjectStore::new(paths);
    let dir = PathBuf::from(&directory);
    let _cfg = store.mount_external_project(&dir).map_err(map_err)?;
    store
        .load_snapshot(&dir, &settings.pronunciation)
        .map_err(map_err)
}

#[tauri::command]
async fn unmount_external_project(
    state: State<'_, AppRuntime>,
    directory: String,
) -> Result<(), String> {
    let paths = state.paths.read().await.clone();
    let store = ProjectStore::new(paths);
    store
        .unmount_external_project(Path::new(&directory))
        .map_err(map_err)
}

#[tauri::command]
async fn save_raw_script(
    state: State<'_, AppRuntime>,
    project_id: String,
    raw_script: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            let store = ProjectStore::new(paths);
            store.save_script_markdown(&raw_script, &dir, &settings.pronunciation)?;
            store.load_snapshot(&dir, &settings.pronunciation)
        })
        .await
        .map_err(map_err)
}

async fn resolve_import_input(
    raw_text: Option<String>,
    file_path: Option<String>,
) -> Result<(String, Option<String>), String> {
    if let Some(path) = file_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        return read_import_text_file(Path::new(&path)).map_err(map_err);
    }
    let text = raw_text.unwrap_or_default();
    if text.trim().is_empty() {
        return Err("请粘贴文本或选择要导入的文件".into());
    }
    Ok((text, None))
}

async fn resolve_project_speakers(
    state: &State<'_, AppRuntime>,
    project_id: Option<&str>,
) -> Result<(String, Vec<String>), String> {
    let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((
            DEFAULT_SPEAKER_NAME.to_string(),
            vec![DEFAULT_SPEAKER_NAME.to_string()],
        ));
    };
    let (paths, _, dir, _) = resolve_project_context(state, pid).await?;
    let config = ProjectStore::new(paths).load_config(&dir).map_err(map_err)?;
    let mut speakers: Vec<String> = config.cast.keys().cloned().collect();
    if !speakers.iter().any(|s| s == &config.default_speaker) {
        speakers.insert(0, config.default_speaker.clone());
    }
    Ok((config.default_speaker, speakers))
}

#[tauri::command]
async fn test_ai_connection(settings: AiProviderSettings) -> Result<String, String> {
    let client = AiChatClient::new(settings).map_err(map_err)?;
    client.test_connection().await.map_err(map_err)
}

#[tauri::command]
async fn update_ai_settings(
    state: State<'_, AppRuntime>,
    ai: AiProviderSettings,
) -> Result<TakeOneSettings, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    settings.ai = AiProviderSettings {
        base_url: ai.base_url.trim().to_string(),
        api_key: ai.api_key.trim().to_string(),
        model: ai.model.trim().to_string(),
    };
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
    Ok(settings)
}

#[tauri::command]
async fn preview_text_import(
    state: State<'_, AppRuntime>,
    project_id: Option<String>,
    raw_text: Option<String>,
    file_path: Option<String>,
    split_strategy: Option<SplitStrategy>,
) -> Result<TextImportPreview, String> {
    let (text, ext) = resolve_import_input(raw_text, file_path).await?;
    let (default_speaker, existing_speakers) =
        resolve_project_speakers(&state, project_id.as_deref()).await?;
    parse_import_text(
        &text,
        ext.as_deref(),
        &default_speaker,
        &existing_speakers,
        split_strategy.unwrap_or_default(),
    )
    .map_err(map_err)
}

#[tauri::command]
async fn ai_format_import_text(
    state: State<'_, AppRuntime>,
    project_id: Option<String>,
    raw_text: Option<String>,
    file_path: Option<String>,
    split_strategy: Option<SplitStrategy>,
) -> Result<TextImportPreview, String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let client = AiChatClient::new(settings.ai).map_err(map_err)?;
    let (text, _) = resolve_import_input(raw_text, file_path).await?;
    let (default_speaker, existing_speakers) =
        resolve_project_speakers(&state, project_id.as_deref()).await?;
    core_ai_format_import_text(
        &client,
        &text,
        &default_speaker,
        &existing_speakers,
        split_strategy.unwrap_or_default(),
    )
    .await
    .map_err(map_err)
}

#[tauri::command]
async fn apply_text_import(
    state: State<'_, AppRuntime>,
    project_id: String,
    segments: Vec<ScriptSegmentDraft>,
    speaker_mappings: HashMap<String, String>,
    write_mode: TextImportWriteMode,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).apply_text_import(
                &dir,
                segments,
                speaker_mappings,
                write_mode,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn create_project_from_import(
    app: AppHandle,
    state: State<'_, AppRuntime>,
    name: String,
    default_voice_id: String,
    segments: Vec<ScriptSegmentDraft>,
    speaker_mappings: HashMap<String, String>,
    external_directory: Option<String>,
) -> Result<WorkbenchSnapshot, String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let store = ProjectStore::new(paths.clone());
    let ext = external_directory
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let (cfg, dir) = store
        .create_project(&name, &default_voice_id, None, ext.as_deref())
        .map_err(map_err)?;
    let snap = ProjectOrchestrator::new(paths)
        .apply_text_import(
            &dir,
            segments,
            speaker_mappings,
            TextImportWriteMode::Replace,
            &settings.pronunciation,
        )
        .map_err(map_err)?;
    state
        .watcher
        .ensure_watching(&app, &state.render_queue, &cfg.id, &dir)
        .await;
    Ok(snap)
}

#[tauri::command]
async fn build_ai_import_prompt(
    state: State<'_, AppRuntime>,
    project_id: Option<String>,
) -> Result<String, String> {
    let (default_speaker, existing_speakers) =
        resolve_project_speakers(&state, project_id.as_deref()).await?;
    Ok(core_build_ai_import_prompt(
        &existing_speakers,
        &default_speaker,
    ))
}

#[tauri::command]
async fn update_segment(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    speaker: String,
    spoken_text: String,
    directives: SegmentDirectives,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    let scope = MutationScope::SegmentContent {
        segment_id: segment_id.clone(),
    };
    state
        .render_queue
        .run_guarded(&canonical_id, scope, move || {
            ProjectOrchestrator::new(paths).update_segment(
                &dir,
                &segment_id,
                speaker,
                spoken_text,
                directives,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn add_segment(
    state: State<'_, AppRuntime>,
    project_id: String,
    speaker: String,
    spoken_text: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).add_segment(
                &dir,
                speaker,
                spoken_text,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn insert_or_split_segment(
    state: State<'_, AppRuntime>,
    project_id: String,
    after_segment_id: String,
    updated_current_text: Option<String>,
    speaker: String,
    new_spoken_text: String,
) -> Result<InsertSegmentResult, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).insert_or_split_segment(
                &dir,
                &after_segment_id,
                updated_current_text,
                speaker,
                new_spoken_text,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn delete_segment(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).delete_segment(
                &dir,
                &segment_id,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn insert_segment_after_block(
    state: State<'_, AppRuntime>,
    project_id: String,
    after_block_id: String,
    speaker: String,
    spoken_text: String,
) -> Result<InsertSegmentResult, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).insert_segment_after_block(
                &dir,
                &after_block_id,
                speaker,
                spoken_text,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn add_heading(
    state: State<'_, AppRuntime>,
    project_id: String,
    title: String,
    after_block_id: Option<String>,
) -> Result<InsertSegmentResult, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).add_heading(
                &dir,
                title,
                after_block_id.as_deref(),
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn update_heading(
    state: State<'_, AppRuntime>,
    project_id: String,
    heading_id: String,
    title: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).update_heading(
                &dir,
                &heading_id,
                title,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn delete_heading(
    state: State<'_, AppRuntime>,
    project_id: String,
    heading_id: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).delete_heading(
                &dir,
                &heading_id,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn move_block(
    state: State<'_, AppRuntime>,
    project_id: String,
    block_id: String,
    direction: BlockMoveDirection,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).move_block(
                &dir,
                &block_id,
                direction,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn merge_segment_with_previous(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
) -> Result<MergeSegmentResult, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).merge_segment_with_previous(
                &dir,
                &segment_id,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn convert_segment_to_heading(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    title: String,
) -> Result<InsertSegmentResult, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).convert_segment_to_heading(
                &dir,
                &segment_id,
                title,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn upsert_cast_assignment(
    state: State<'_, AppRuntime>,
    project_id: String,
    speaker: String,
    voice_id: String,
    speed: Option<f64>,
    instruct: Option<String>,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).upsert_cast_assignment(
                &dir,
                speaker,
                voice_id,
                speed,
                instruct,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn rename_speaker(
    state: State<'_, AppRuntime>,
    project_id: String,
    old_speaker: String,
    new_speaker: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).rename_speaker(
                &dir,
                old_speaker,
                new_speaker,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn delete_speaker(
    state: State<'_, AppRuntime>,
    project_id: String,
    speaker: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).delete_speaker(
                &dir,
                speaker,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn select_take(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    take_id: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).select_take(
                &dir,
                &segment_id,
                &take_id,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn delete_take(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    take_id: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).delete_take(
                &dir,
                &segment_id,
                &take_id,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn apply_inline_override(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    span: PronunciationSpan,
    new_spoken: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    let scope = MutationScope::SegmentContent {
        segment_id: segment_id.clone(),
    };
    state
        .render_queue
        .run_guarded(&canonical_id, scope, move || {
            ProjectOrchestrator::new(paths).apply_inline_override(
                &dir,
                &segment_id,
                &span,
                &new_spoken,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn apply_inline_override_range(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    display_char_start: usize,
    display_char_end: usize,
    new_spoken: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    let scope = MutationScope::SegmentContent {
        segment_id: segment_id.clone(),
    };
    state
        .render_queue
        .run_guarded(&canonical_id, scope, move || {
            ProjectOrchestrator::new(paths).apply_inline_override_range(
                &dir,
                &segment_id,
                display_char_start,
                display_char_end,
                &new_spoken,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn remove_inline_override(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
    span: PronunciationSpan,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    let scope = MutationScope::SegmentContent {
        segment_id: segment_id.clone(),
    };
    state
        .render_queue
        .run_guarded(&canonical_id, scope, move || {
            ProjectOrchestrator::new(paths).remove_inline_override(
                &dir,
                &segment_id,
                &span,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn add_project_pronunciation_entry(
    state: State<'_, AppRuntime>,
    project_id: String,
    term: String,
    spoken: String,
    note: Option<String>,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).add_project_pronunciation_entry(
                &dir,
                term,
                spoken,
                note,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn delete_project_pronunciation_entry(
    state: State<'_, AppRuntime>,
    project_id: String,
    entry_id: String,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).delete_project_pronunciation_entry(
                &dir,
                &entry_id,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn update_project_pronunciation_rules(
    state: State<'_, AppRuntime>,
    project_id: String,
    auto_rules_override: Option<PronunciationAutoRules>,
) -> Result<WorkbenchSnapshot, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).update_project_pronunciation_rules(
                &dir,
                auto_rules_override,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn promote_project_pronunciation_entry(
    state: State<'_, AppRuntime>,
    project_id: String,
    entry_id: String,
) -> Result<PromotePronunciationResult, String> {
    let (paths, _settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).promote_project_pronunciation_entry(&dir, &entry_id)
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn enqueue_render(
    state: State<'_, AppRuntime>,
    project_id: String,
    mode: RenderEnqueueMode,
) -> Result<EnqueueRenderResult, String> {
    let (paths, _settings, dir, _canonical_id) = resolve_project_context(&state, &project_id).await?;
    configure_engine_for_paths(&paths, &state.engine).await;
    state
        .render_queue
        .enqueue(&dir, mode)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn cancel_queued_segment(
    state: State<'_, AppRuntime>,
    project_id: String,
    segment_id: String,
) -> Result<ProjectRenderQueueState, String> {
    let (_paths, _settings, _dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .cancel_queued_segment(&canonical_id, &segment_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn stop_render_queue(
    state: State<'_, AppRuntime>,
    project_id: String,
) -> Result<ProjectRenderQueueState, String> {
    let (_paths, _settings, _dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .stop_project(&canonical_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn get_render_queue_state(
    state: State<'_, AppRuntime>,
    project_id: String,
) -> Result<ProjectRenderQueueState, String> {
    let (_paths, _settings, _dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    Ok(state.render_queue.get_project_state(&canonical_id).await)
}

#[tauri::command]
async fn export_project(
    state: State<'_, AppRuntime>,
    project_id: String,
    stem_mode: StemExportMode,
    mastering: Option<MasteringConfig>,
) -> Result<ExportResult, String> {
    let (paths, settings, dir, canonical_id) = resolve_project_context(&state, &project_id).await?;
    state
        .render_queue
        .run_guarded(&canonical_id, MutationScope::ProjectStructural, move || {
            ProjectOrchestrator::new(paths).export_project(
                &dir,
                stem_mode,
                mastering,
                &settings.pronunciation,
            )
        })
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn add_preset_voice(
    state: State<'_, AppRuntime>,
    id: String,
    display_name: String,
    preset: CustomVoiceId,
    default_instruct: Option<String>,
) -> Result<VoiceProfile, String> {
    let paths = state.paths.read().await.clone();
    VoiceBankStore::new(paths)
        .add_preset(id, display_name, preset, default_instruct)
        .map_err(map_err)
}

#[tauri::command]
async fn add_cloned_voice(
    state: State<'_, AppRuntime>,
    id: String,
    display_name: String,
    source_audio_path: String,
    reference_text: String,
    trim_start_ms: Option<i32>,
    trim_end_ms: Option<i32>,
    design_instruct: Option<String>,
    language: Option<String>,
) -> Result<VoiceProfile, String> {
    let paths = state.paths.read().await.clone();
    VoiceBankStore::new(paths)
        .add_cloned(
            id,
            display_name,
            Path::new(&source_audio_path),
            reference_text,
            ClonedVoiceOptions {
                design_instruct,
                frozen_from_design: None,
                trim_start_ms,
                trim_end_ms,
                language,
            },
        )
        .map_err(map_err)
}

#[tauri::command]
async fn inspect_audio_file(
    state: State<'_, AppRuntime>,
    audio_path: String,
) -> Result<AudioImportInspection, String> {
    let paths = state.paths.read().await.clone();
    VoiceBankStore::new(paths)
        .inspect_import_audio(Path::new(&audio_path))
        .map_err(map_err)
}

#[tauri::command]
async fn inspect_voice_reference(
    state: State<'_, AppRuntime>,
    voice_id: String,
) -> Result<AudioImportInspection, String> {
    let paths = state.paths.read().await.clone();
    let store = VoiceBankStore::new(paths);
    let voice = store.get(&voice_id).map_err(map_err)?;
    let ref_path = store
        .resolve_reference_audio(&voice)
        .ok_or_else(|| format!("音色 {} 没有参考母带音频", voice_id))?;
    if !ref_path.exists() {
        return Err(format!("参考母带文件不存在: {}", ref_path.display()));
    }
    let analysis = takeone_core::store::AudioProcessor::analyze_wav(&ref_path).map_err(map_err)?;
    let peaks = takeone_core::store::AudioProcessor::extract_waveform_peaks(&ref_path, 72)
        .map_err(map_err)?;
    Ok(AudioImportInspection {
        normalized_wav_path: ref_path.to_string_lossy().into_owned(),
        duration_ms: analysis.duration_ms,
        sample_rate: analysis.sample_rate,
        waveform_peaks: peaks,
    })
}

#[tauri::command]
async fn transcribe_audio_file(
    state: State<'_, AppRuntime>,
    audio_path: String,
    trim_start_ms: Option<i32>,
    trim_end_ms: Option<i32>,
) -> Result<String, String> {
    let paths = state.paths.read().await.clone();
    configure_engine_for_paths(&paths, &state.engine).await;
    let models = ModelStore::new(paths.clone()).resolve_installed_models();
    let asr_model = models
        .asr
        .ok_or_else(|| "尚未安装 Qwen3-ASR 离线语音识别模型，请先在设置中下载".to_string())?;

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_wav = paths.runtime_directory.join(format!("asr-ref-{}.wav", stamp));
    VoiceBankStore::normalize_to_wav(
        Path::new(&audio_path),
        &tmp_wav,
        16_000,
        trim_start_ms,
        trim_end_ms,
    )
    .map_err(map_err)?;

    let req = AsrRequest {
        model_id: asr_model.id,
        audio_path: tmp_wav.clone(),
        language: Some("zh".to_string()),
        with_timestamps: false,
    };
    let result = state.engine.transcribe(&req).await;
    let _ = fs::remove_file(&tmp_wav);
    result.map(|r| r.text.trim().to_string()).map_err(map_err)
}

#[tauri::command]
async fn audition_voice_design(
    state: State<'_, AppRuntime>,
    instruct: String,
    text: String,
    language: Option<String>,
    speed: Option<f64>,
) -> Result<VoiceDesignAuditionResult, String> {
    let paths = state.paths.read().await.clone();
    configure_engine_for_paths(&paths, &state.engine).await;
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let models = ModelStore::new(paths.clone()).resolve_installed_models();
    let orch = ProjectOrchestrator::new(paths);
    orch.audition_voice_design(
        VoiceDesignAuditionRequest {
            instruct: &instruct,
            raw_text: &text,
            language: language.as_deref(),
            speed,
        },
        state.engine.as_ref(),
        &models,
        &settings.pronunciation,
    )
    .await
    .map_err(map_err)
}

#[tauri::command]
async fn delete_voice(state: State<'_, AppRuntime>, voice_id: String) -> Result<(), String> {
    let paths = state.paths.read().await.clone();
    VoiceBankStore::new(paths)
        .delete(&voice_id)
        .map_err(map_err)
}

#[tauri::command]
async fn synthesize_voice_audition(
    state: State<'_, AppRuntime>,
    voice_id: String,
    text: String,
) -> Result<VoiceAuditionResult, String> {
    let paths = state.paths.read().await.clone();
    configure_engine_for_paths(&paths, &state.engine).await;
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let models = ModelStore::new(paths.clone()).resolve_installed_models();
    let orch = ProjectOrchestrator::new(paths);
    orch.synthesize_voice_audition(
        &voice_id,
        &text,
        state.engine.as_ref(),
        &models,
        &settings.pronunciation,
    )
    .await
    .map_err(map_err)
}

#[tauri::command]
async fn update_pronunciation_rules(
    state: State<'_, AppRuntime>,
    auto_rules: PronunciationAutoRules,
) -> Result<TakeOneSettings, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    settings.pronunciation.auto_rules = auto_rules;
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
    Ok(settings)
}

#[tauri::command]
async fn add_pronunciation_entry(
    state: State<'_, AppRuntime>,
    term: String,
    spoken: String,
    note: Option<String>,
) -> Result<TakeOneSettings, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    let clean_term = term.trim().to_string();
    let clean_spoken = spoken.trim().to_string();
    if clean_term.is_empty() || clean_spoken.is_empty() {
        return Err("原文与读法均不能为空".into());
    }
    if let Some(existing) = settings
        .pronunciation
        .entries
        .iter_mut()
        .find(|e| e.term == clean_term)
    {
        existing.spoken = clean_spoken;
        existing.note = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    } else {
        settings
            .pronunciation
            .entries
            .push(PronunciationEntry::new(clean_term, clean_spoken, note));
    }
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
    Ok(settings)
}

#[tauri::command]
async fn delete_pronunciation_entry(
    state: State<'_, AppRuntime>,
    entry_id: String,
) -> Result<TakeOneSettings, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    settings.pronunciation.entries.retain(|e| e.id != entry_id);
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
    Ok(settings)
}

#[tauri::command]
async fn analyze_pronunciation(
    state: State<'_, AppRuntime>,
    text: String,
) -> Result<PronunciationAnalysis, String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    Ok(PronunciationNormalizer::analyze(&text, &settings.pronunciation))
}

#[tauri::command]
async fn set_theme_preferences(
    state: State<'_, AppRuntime>,
    accent: Option<String>,
    appearance: Option<String>,
) -> Result<TakeOneSettings, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    if let Some(a) = accent {
        settings.theme_accent = Some(a);
    }
    if let Some(ap) = appearance {
        settings.appearance = Some(ap);
    }
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
    Ok(settings)
}

#[tauri::command]
async fn set_download_mirror(
    state: State<'_, AppRuntime>,
    mirror: ModelDownloadMirror,
) -> Result<TakeOneSettings, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    settings.download_mirror = mirror;
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
    Ok(settings)
}

#[tauri::command]
async fn set_models_directory(
    state: State<'_, AppRuntime>,
    directory: Option<String>,
) -> Result<BootstrapPayload, String> {
    {
        let mut paths = state.paths.write().await;
        let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
        settings.models_directory_path = directory.filter(|s| !s.trim().is_empty());
        TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;
        paths.models_directory = settings
            .models_directory_path
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| paths.default_models_directory.clone());
    }
    get_bootstrap_state(state).await
}

#[tauri::command]
async fn refresh_engine_status(state: State<'_, AppRuntime>) -> Result<EngineStatus, String> {
    let paths = state.paths.read().await.clone();
    configure_engine_for_paths(&paths, &state.engine).await;
    Ok(state.engine.refresh_status().await)
}

#[tauri::command]
async fn unload_all_models(state: State<'_, AppRuntime>) -> Result<(), String> {
    state.engine.unload_all_models().await.map_err(map_err)
}

#[tauri::command]
async fn stop_engine(state: State<'_, AppRuntime>) -> Result<EngineStatus, String> {
    state.engine.stop().await;
    Ok(EngineStatus::Stopped)
}

#[tauri::command]
async fn restart_engine(state: State<'_, AppRuntime>) -> Result<EngineStatus, String> {
    let paths = state.paths.read().await.clone();
    state.engine.stop().await;
    configure_engine_for_paths(&paths, &state.engine).await;
    state.engine.ensure_started().await.map_err(map_err)?;
    Ok(state.engine.refresh_status().await)
}

#[tauri::command]
async fn update_model_family_params(
    state: State<'_, AppRuntime>,
    family: String,
    params: ModelFamilyParams,
) -> Result<ModelParamsUpdateResult, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    let prev_session = settings.effective_family_params(&family).session_options;
    settings.model_params.insert(family.clone(), params);
    let next_session = settings.effective_family_params(&family).session_options;
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;

    configure_engine_for_paths(&paths, &state.engine).await;
    let status = state.engine.refresh_status().await;
    let requires_engine_restart =
        prev_session != next_session && matches!(status, EngineStatus::Ready { .. });

    Ok(ModelParamsUpdateResult {
        settings,
        requires_engine_restart,
    })
}

#[tauri::command]
async fn reset_model_family_params(
    state: State<'_, AppRuntime>,
    family: String,
) -> Result<ModelParamsUpdateResult, String> {
    let paths = state.paths.read().await.clone();
    let mut settings = TakeOnePaths::load_settings(&paths.settings_file);
    let prev_session = settings.effective_family_params(&family).session_options;
    settings.model_params.remove(&family);
    let next_session = settings.effective_family_params(&family).session_options;
    TakeOnePaths::save_settings(&settings, &paths.settings_file).map_err(map_err)?;

    configure_engine_for_paths(&paths, &state.engine).await;
    let status = state.engine.refresh_status().await;
    let requires_engine_restart =
        prev_session != next_session && matches!(status, EngineStatus::Ready { .. });

    Ok(ModelParamsUpdateResult {
        settings,
        requires_engine_restart,
    })
}

#[tauri::command]
async fn download_model(
    app: AppHandle,
    state: State<'_, AppRuntime>,
    family: String,
    package_id: String,
) -> Result<Vec<ModelInventoryEntry>, String> {
    let paths = state.paths.read().await.clone();
    let settings = TakeOnePaths::load_settings(&paths.settings_file);
    let model_store = ModelStore::new(paths);
    let inventory = model_store.scan_inventory();
    let entry = inventory
        .into_iter()
        .find(|e| e.family == family && e.package_id == package_id)
        .ok_or_else(|| format!("未找到模型包 {}/{}", family, package_id))?;

    let pkg_id_clone = package_id.clone();
    let app_clone = app.clone();
    let mut last_pct: Option<u64> = None;
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
    model_store
        .download_model(&entry, settings.download_mirror, move |downloaded, total| {
            let pct = total
                .filter(|&t| t > 0)
                .map(|t| (downloaded.saturating_mul(100) / t).min(100));
            let completed = total.map(|t| downloaded >= t).unwrap_or(false);
            let pct_changed = pct.is_some() && pct != last_pct;
            let elapsed_enough = last_emit.elapsed() >= std::time::Duration::from_millis(120);
            if completed || pct_changed || elapsed_enough {
                last_pct = pct;
                last_emit = std::time::Instant::now();
                let _ = app_clone.emit(
                    "model-download-progress",
                    DownloadProgressEvent {
                        package_id: pkg_id_clone.clone(),
                        downloaded_bytes: downloaded,
                        total_bytes: total,
                    },
                );
            }
        })
        .await
        .map_err(map_err)?;

    Ok(model_store.scan_inventory())
}

#[tauri::command]
async fn delete_model(
    state: State<'_, AppRuntime>,
    family: String,
    package_id: String,
) -> Result<Vec<ModelInventoryEntry>, String> {
    let paths = state.paths.read().await.clone();
    let model_store = ModelStore::new(paths.clone());
    let inventory = model_store.scan_inventory();
    let entry = inventory
        .into_iter()
        .find(|e| e.family == family && e.package_id == package_id)
        .ok_or_else(|| format!("未找到模型包 {}/{}", family, package_id))?;

    model_store.delete_model(&entry).map_err(map_err)?;
    configure_engine_for_paths(&paths, &state.engine).await;
    Ok(model_store.scan_inventory())
}

#[tauri::command]
async fn read_audio_data_url(audio_path: String) -> Result<String, String> {
    let bytes = fs::read(&audio_path).map_err(map_err)?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:audio/wav;base64,{}", b64))
}

#[tauri::command]
async fn reveal_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let open_target = if target.exists() {
        target
    } else if let Some(parent) = target.parent() {
        parent.to_path_buf()
    } else {
        target
    };
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg("-R")
            .arg(&open_target)
            .spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", open_target.display()))
            .spawn();
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct UnusedPlaceholder {
    _ok: bool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = Arc::new(RwLock::new(TakeOnePaths::resolve()));
    let engine = Arc::new(LocalAudioEngine::new());
    let render_queue = Arc::new(RenderQueueCoordinator::new(
        Arc::clone(&paths),
        Arc::clone(&engine),
    ));
    let runtime = AppRuntime {
        paths,
        engine,
        render_queue,
        watcher: ProjectWatcherManager::default(),
    };

    tauri::Builder::default()
        .manage(runtime)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let state = app.state::<AppRuntime>();
            let mut rx = state.render_queue.subscribe_events();
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = app_handle.emit("render-queue-event", &ev);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                {
                    let _ = window_vibrancy::apply_vibrancy(
                        &window,
                        window_vibrancy::NSVisualEffectMaterial::Sidebar,
                        None,
                        None,
                    );
                }
                #[cfg(target_os = "windows")]
                {
                    let _ = window_vibrancy::apply_mica(&window, None);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            load_project_snapshot,
            create_project,
            mount_external_project,
            unmount_external_project,
            save_raw_script,
            test_ai_connection,
            update_ai_settings,
            preview_text_import,
            ai_format_import_text,
            apply_text_import,
            create_project_from_import,
            build_ai_import_prompt,
            update_segment,
            add_segment,
            insert_or_split_segment,
            insert_segment_after_block,
            delete_segment,
            add_heading,
            update_heading,
            delete_heading,
            move_block,
            merge_segment_with_previous,
            convert_segment_to_heading,
            upsert_cast_assignment,
            rename_speaker,
            delete_speaker,
            select_take,
            delete_take,
            apply_inline_override,
            apply_inline_override_range,
            remove_inline_override,
            add_project_pronunciation_entry,
            delete_project_pronunciation_entry,
            update_project_pronunciation_rules,
            promote_project_pronunciation_entry,
            enqueue_render,
            cancel_queued_segment,
            stop_render_queue,
            get_render_queue_state,
            export_project,
            add_preset_voice,
            add_cloned_voice,
            inspect_audio_file,
            inspect_voice_reference,
            transcribe_audio_file,
            audition_voice_design,
            delete_voice,
            synthesize_voice_audition,
            update_pronunciation_rules,
            add_pronunciation_entry,
            delete_pronunciation_entry,
            analyze_pronunciation,
            set_theme_preferences,
            set_download_mirror,
            set_models_directory,
            refresh_engine_status,
            unload_all_models,
            stop_engine,
            restart_engine,
            update_model_family_params,
            reset_model_family_params,
            download_model,
            delete_model,
            read_audio_data_url,
            reveal_path,
        ])
        .build(tauri::generate_context!())
        .expect("error while building TakeOne Tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app_handle.state::<AppRuntime>();
                tauri::async_runtime::block_on(state.engine.stop());
            }
        });
}
