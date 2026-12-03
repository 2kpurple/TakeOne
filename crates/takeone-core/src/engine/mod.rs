use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

use crate::domain::{
    AlignedWord, CoreError, CoreResult, CustomVoiceId, EngineBackend, EngineStatus,
    ModelFamilyParams, SpeechSegment, SynthesisMetrics,
};
use crate::store::paths::ExclusiveFileLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineLockRecord {
    pub pid: u32,
    pub port: u16,
    pub config_hash: String,
    pub backend: EngineBackend,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfiguredServerModel {
    pub id: String,
    pub family: String,
    pub path: PathBuf,
    pub task: String,
    pub mode: String,
}

#[derive(Debug, Clone)]
pub struct EngineLaunchConfig {
    pub engine_directory: PathBuf,
    pub runtime_directory: PathBuf,
    pub models: Vec<ConfiguredServerModel>,
    pub model_params: BTreeMap<String, ModelFamilyParams>,
    pub max_loaded_models: usize,
    pub idle_unload_ms: u64,
    pub min_free_memory_mb: u64,
    pub busy_timeout_ms: u64,
}

#[derive(Debug, Clone)]
pub enum TtsVoiceMode {
    CustomVoice {
        model_id: String,
        voice: CustomVoiceId,
        instruct: Option<String>,
    },
    VoiceDesign {
        model_id: String,
        instruct: String,
    },
    CloneIcl {
        model_id: String,
        reference_audio_path: PathBuf,
        reference_text: String,
    },
}

impl TtsVoiceMode {
    pub fn model_id(&self) -> &str {
        match self {
            TtsVoiceMode::CustomVoice { model_id, .. }
            | TtsVoiceMode::VoiceDesign { model_id, .. }
            | TtsVoiceMode::CloneIcl { model_id, .. } => model_id,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TtsRequest {
    pub family: String,
    pub text: String,
    pub voice_mode: TtsVoiceMode,
    pub language: Option<String>,
    pub speed: Option<f64>,
    pub seed: Option<u32>,
    pub request_options: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct AsrRequest {
    pub model_id: String,
    pub audio_path: PathBuf,
    pub language: Option<String>,
    pub with_timestamps: bool,
}

#[derive(Debug, Clone)]
pub struct AlignRequest {
    pub model_id: String,
    pub audio_path: PathBuf,
    pub text: String,
    pub language: String,
}

#[derive(Debug, Clone)]
pub struct TranscriptionResult {
    pub text: String,
    pub language: Option<String>,
    pub sample_rate: u32,
    pub words: Vec<AlignedWord>,
}

impl EngineLaunchConfig {
    pub fn server_binary_path(&self) -> PathBuf {
        #[cfg(target_os = "windows")]
        let bin_name = "audiocpp_server.exe";
        #[cfg(not(target_os = "windows"))]
        let bin_name = "audiocpp_server";
        self.engine_directory.join(bin_name)
    }

    pub fn default_backend() -> EngineBackend {
        #[cfg(target_os = "macos")]
        {
            EngineBackend::Metal
        }
        #[cfg(target_os = "windows")]
        {
            // Probe for NVIDIA GPU driver DLL on Windows; fall back cleanly to CPU
            if Path::new(r"C:\Windows\System32\nvcuda.dll").exists() {
                EngineBackend::Cuda
            } else {
                EngineBackend::Cpu
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            EngineBackend::Cpu
        }
    }
}

pub fn generate_server_config_json(
    config: &EngineLaunchConfig,
    backend: EngineBackend,
    port: u16,
) -> CoreResult<(String, String)> {
    let silero_dir = config
        .engine_directory
        .join("assets")
        .join("framework")
        .join("models")
        .join("silero_vad");
    let silero_path = silero_dir.to_string_lossy().into_owned();
    let aligner_path = config
        .models
        .iter()
        .find(|m| m.family == "qwen3_forced_aligner")
        .map(|m| m.path.to_string_lossy().into_owned());

    let mut entries = Vec::new();
    let mut has_silero = false;
    for model in &config.models {
        if model.family == "silero_vad" {
            has_silero = true;
        }
        let mut obj = serde_json::Map::new();
        obj.insert("id".into(), serde_json::json!(model.id));
        obj.insert("path".into(), serde_json::json!(model.path.to_string_lossy()));
        obj.insert("family".into(), serde_json::json!(model.family));
        obj.insert("task".into(), serde_json::json!(model.task));
        obj.insert("mode".into(), serde_json::json!(model.mode));

        if model.family == "qwen3_asr" {
            let mut session_opts = serde_json::Map::new();
            session_opts.insert(
                "qwen3_asr.vad_model_path".into(),
                serde_json::json!(silero_path),
            );
            if let Some(ref ap) = aligner_path {
                session_opts.insert(
                    "qwen3_asr.forced_aligner_path".into(),
                    serde_json::json!(ap),
                );
            }
            obj.insert("session_options".into(), serde_json::Value::Object(session_opts));
        } else {
            let defaults = ModelFamilyParams::recommended_defaults(&model.family);
            let effective = config
                .model_params
                .get(&model.family)
                .map(|p| p.merged_with_defaults(&model.family))
                .unwrap_or_else(|| defaults.clone());

            if !effective.session_options.is_empty() {
                let mut session_opts = serde_json::Map::new();
                for (k, v) in &effective.session_options {
                    if v.is_null() {
                        continue;
                    }
                    let qualified = if k.contains('.') {
                        k.clone()
                    } else {
                        format!("{}.{}", model.family, k)
                    };
                    session_opts.insert(qualified, v.clone());
                }
                if !session_opts.is_empty() {
                    obj.insert("session_options".into(), serde_json::Value::Object(session_opts));
                }
            }

            // Keep static baseline sampling defaults in server.json so audiocpp_server validates them
            // on startup while live per-request option tweaks stay hot-reloadable without changing config_hash.
            if !defaults.request_options.is_empty() {
                let mut default_req = serde_json::Map::new();
                for (k, v) in &defaults.request_options {
                    if !v.is_null() {
                        default_req.insert(k.clone(), v.clone());
                    }
                }
                if !default_req.is_empty() {
                    obj.insert(
                        "default_request_options".into(),
                        serde_json::Value::Object(default_req),
                    );
                }
            }
        }

        entries.push(serde_json::Value::Object(obj));
    }

    if !has_silero {
        entries.push(serde_json::json!({
            "id": "silero_vad",
            "path": silero_path,
            "family": "silero_vad",
            "task": "vad",
            "mode": "offline",
        }));
    }

    let backend_str = match backend {
        EngineBackend::Metal => "metal",
        EngineBackend::Cuda => "cuda",
        EngineBackend::Cpu => "cpu",
    };

    let canonical = serde_json::json!({
        "host": "127.0.0.1",
        "backend": backend_str,
        "lazy_load": true,
        "max_loaded_models": config.max_loaded_models,
        "idle_unload_ms": config.idle_unload_ms,
        "min_free_memory_mb": config.min_free_memory_mb,
        "busy_timeout_ms": config.busy_timeout_ms,
        "models": entries,
    });
    let canonical_bytes = serde_json::to_vec(&canonical)?;
    let config_hash = hex::encode(Sha256::digest(&canonical_bytes));

    let mut full = canonical;
    if let Some(obj) = full.as_object_mut() {
        obj.insert("port".to_string(), serde_json::json!(port));
    }
    let pretty = serde_json::to_string_pretty(&full)?;
    Ok((pretty, config_hash))
}

pub fn build_speech_request_payload(request: &TtsRequest) -> serde_json::Value {
    let mut body: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    let mut options: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    let family = request.family.as_str();

    // Apply user-configured live request options (hot-reloaded without restarting audiocpp_server).
    // Protocol-managed keys are always owned by the adapter below.
    for (k, v) in &request.request_options {
        if v.is_null() {
            continue;
        }
        if matches!(
            k.as_str(),
            "x_vector_only_mode"
                | "voice_id"
                | "speaker"
                | "reference_text"
                | "instruct"
                | "instructions"
                | "seed"
                | "language"
                | "speed"
        ) {
            continue;
        }
        options.insert(k.clone(), v.clone());
    }

    body.insert("model".into(), serde_json::json!(request.voice_mode.model_id()));
    body.insert("input".into(), serde_json::json!(request.text));

    // Qwen3-TTS does not natively accept `speed` (speed is simulated via pitch-preserving master time-stretch).
    // Other TTS families that support `speed` receive it only when != 1.0.
    if family != "qwen3_tts" {
        if let Some(speed) = request.speed {
            if (speed - 1.0).abs() > 0.001 {
                body.insert("speed".into(), serde_json::json!(speed));
            }
        }
    }
    if let Some(seed) = request.seed {
        body.insert("seed".into(), serde_json::json!(seed));
    }
    if let Some(ref lang) = request.language {
        if !lang.trim().is_empty() {
            body.insert("language".into(), serde_json::json!(lang));
        }
    }

    match &request.voice_mode {
        TtsVoiceMode::CustomVoice {
            voice, instruct, ..
        } => {
            body.insert("voice".into(), serde_json::json!(voice.api_name()));
            if let Some(ref inst) = instruct {
                if !inst.trim().is_empty() {
                    body.insert("instructions".into(), serde_json::json!(inst));
                }
            }
        }
        TtsVoiceMode::VoiceDesign { instruct, .. } => {
            body.insert("instructions".into(), serde_json::json!(instruct));
        }
        TtsVoiceMode::CloneIcl {
            reference_audio_path,
            reference_text,
            ..
        } => {
            body.insert(
                "voice_ref".into(),
                serde_json::json!(reference_audio_path.to_string_lossy()),
            );
            let trimmed_ref = reference_text.trim();
            if family == "qwen3_tts" {
                if trimmed_ref.is_empty() {
                    options.insert("x_vector_only_mode".into(), serde_json::json!(true));
                } else {
                    body.insert("reference_text".into(), serde_json::json!(trimmed_ref));
                    options.insert("x_vector_only_mode".into(), serde_json::json!(false));
                }
            } else if !trimmed_ref.is_empty() {
                body.insert("reference_text".into(), serde_json::json!(trimmed_ref));
            }
        }
    }

    if !options.is_empty() {
        body.insert("options".into(), serde_json::json!(options));
    }
    serde_json::json!(body)
}

pub fn allocate_ephemeral_port() -> CoreResult<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    Ok(port)
}

/// Pure trait boundary for local audio inference so store/orchestrator tests run deterministically
/// without spawning real `audiocpp_server` sockets.
pub trait AudioInferenceClient: Send + Sync {
    fn synthesize<'a>(
        &'a self,
        request: &'a TtsRequest,
        output_path: &'a Path,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<SynthesisMetrics>> + Send + 'a>>;

    fn transcribe<'a>(
        &'a self,
        request: &'a AsrRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<TranscriptionResult>> + Send + 'a>>;

    fn align<'a>(
        &'a self,
        request: &'a AlignRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<AlignedWord>>> + Send + 'a>>;

    fn detect_speech<'a>(
        &'a self,
        audio_16k_path: &'a Path,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<SpeechSegment>>> + Send + 'a>>;
}

pub struct LocalAudioEngine {
    http: Client,
    state: Arc<Mutex<EngineRuntimeState>>,
}

struct EngineRuntimeState {
    launch_config: Option<EngineLaunchConfig>,
    status: EngineStatus,
    child: Option<Child>,
    port: Option<u16>,
    backend: EngineBackend,
}

impl Default for LocalAudioEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalAudioEngine {
    pub fn new() -> Self {
        let http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(300))
            .build()
            .expect("reqwest client init");
        Self {
            http,
            state: Arc::new(Mutex::new(EngineRuntimeState {
                launch_config: None,
                status: EngineStatus::Stopped,
                child: None,
                port: None,
                backend: EngineLaunchConfig::default_backend(),
            })),
        }
    }

    pub async fn configure(&self, config: EngineLaunchConfig) {
        let mut guard = self.state.lock().await;
        guard.launch_config = Some(config);
    }

    pub async fn status(&self) -> EngineStatus {
        let guard = self.state.lock().await;
        guard.status.clone()
    }

    pub async fn refresh_status(&self) -> EngineStatus {
        let lock_path = {
            let guard = self.state.lock().await;
            guard
                .launch_config
                .as_ref()
                .map(|c| c.runtime_directory.join("engine.lock.json"))
        };
        if let Some(lock_path) = lock_path {
            if let Ok(raw) = fs::read_to_string(&lock_path) {
                if let Ok(rec) = serde_json::from_str::<EngineLockRecord>(&raw) {
                    if self.check_health(rec.port).await {
                        let status = EngineStatus::Ready {
                            port: rec.port,
                            backend: rec.backend,
                            loaded_model: None,
                        };
                        let mut guard = self.state.lock().await;
                        guard.port = Some(rec.port);
                        guard.backend = rec.backend;
                        guard.status = status.clone();
                        return status;
                    }
                }
            }
        }
        let mut guard = self.state.lock().await;
        guard.status = EngineStatus::Stopped;
        guard.port = None;
        EngineStatus::Stopped
    }

    pub async fn ensure_started(&self) -> CoreResult<u16> {
        let config = {
            let guard = self.state.lock().await;
            guard
                .launch_config
                .clone()
                .ok_or_else(|| CoreError::Engine("Engine launch configuration is not set".into()))?
        };

        fs::create_dir_all(&config.runtime_directory)?;
        let flock_path = config.runtime_directory.join("engine.flock");
        let _lock_guard =
            ExclusiveFileLock::acquire_async(&flock_path, Duration::from_secs(20)).await?;

        let lock_json_path = config.runtime_directory.join("engine.lock.json");
        let preferred_backend = EngineLaunchConfig::default_backend();
        let (_, expected_hash) = generate_server_config_json(&config, preferred_backend, 0)?;
        let fallback_hash = if preferred_backend != EngineBackend::Cpu {
            Some(generate_server_config_json(&config, EngineBackend::Cpu, 0)?.1)
        } else {
            None
        };

        if let Ok(raw) = fs::read_to_string(&lock_json_path) {
            if let Ok(rec) = serde_json::from_str::<EngineLockRecord>(&raw) {
                let matches = rec.config_hash == expected_hash
                    || fallback_hash.as_deref() == Some(rec.config_hash.as_str());
                if matches && self.check_health(rec.port).await {
                    let mut guard = self.state.lock().await;
                    guard.port = Some(rec.port);
                    guard.backend = rec.backend;
                    guard.status = EngineStatus::Ready {
                        port: rec.port,
                        backend: rec.backend,
                        loaded_model: None,
                    };
                    return Ok(rec.port);
                }
                // Config changed or unhealthy: terminate stale server so we never leak a second process
                {
                    let mut guard = self.state.lock().await;
                    if let Some(mut child) = guard.child.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    } else {
                        terminate_pid(rec.pid);
                    }
                    guard.port = None;
                }
                let _ = fs::remove_file(&lock_json_path);
            }
        }

        let bin = config.server_binary_path();
        if !bin.is_file() {
            let reason = format!("未找到本地推理引擎二进制: {}", bin.display());
            let mut guard = self.state.lock().await;
            guard.status = EngineStatus::Failed {
                reason: reason.clone(),
            };
            return Err(CoreError::Engine(reason));
        }

        match self.spawn_with_backend(&config, &bin, preferred_backend).await {
            Ok(port) => Ok(port),
            Err(first_err) if preferred_backend != EngineBackend::Cpu => {
                // Automatic GPU -> CPU fallback if Metal/CUDA initialization fails
                self.spawn_with_backend(&config, &bin, EngineBackend::Cpu)
                    .await
                    .map_err(|cpu_err| {
                        CoreError::Engine(format!(
                            "GPU 启动失败 ({}); 回退 CPU 启动也失败 ({})",
                            first_err, cpu_err
                        ))
                    })
            }
            Err(err) => Err(err),
        }
    }

    async fn spawn_with_backend(
        &self,
        config: &EngineLaunchConfig,
        bin: &Path,
        backend: EngineBackend,
    ) -> CoreResult<u16> {
        let port = allocate_ephemeral_port()?;
        let (server_json, config_hash) = generate_server_config_json(config, backend, port)?;
        let server_json_path = config.runtime_directory.join("server.json");
        fs::write(&server_json_path, server_json)?;

        let log_path = config.runtime_directory.join("audiocpp_server.stderr.log");
        let stderr_file = fs::File::create(&log_path)
            .map(Stdio::from)
            .unwrap_or_else(|_| Stdio::null());

        let mut child = Command::new(bin)
            .current_dir(&config.engine_directory)
            .arg("--config")
            .arg(&server_json_path)
            .arg("--no-ui")
            .stdout(Stdio::null())
            .stderr(stderr_file)
            .spawn()
            .map_err(|e| CoreError::Engine(format!("启动 audiocpp_server 失败: {}", e)))?;

        let pid = child.id();
        {
            let mut guard = self.state.lock().await;
            guard.status = EngineStatus::Starting { pid };
        }

        let deadline = Instant::now() + Duration::from_secs(20);
        let mut healthy = false;
        while Instant::now() < deadline {
            if let Ok(Some(exit)) = child.try_wait() {
                let tail = fs::read_to_string(&log_path)
                    .ok()
                    .map(|s| s.chars().rev().take(240).collect::<String>().chars().rev().collect::<String>())
                    .unwrap_or_default();
                let reason = format!(
                    "audiocpp_server 启动后提前退出 ({}){}",
                    exit,
                    if tail.trim().is_empty() {
                        String::new()
                    } else {
                        format!(": {}", tail.trim())
                    }
                );
                let mut guard = self.state.lock().await;
                guard.status = EngineStatus::Failed {
                    reason: reason.clone(),
                };
                return Err(CoreError::Engine(reason));
            }
            if self.check_health(port).await {
                healthy = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(180)).await;
        }

        if !healthy {
            let _ = child.kill();
            let _ = child.wait();
            let reason = "等待 audiocpp_server /health 超时".to_string();
            let mut guard = self.state.lock().await;
            guard.status = EngineStatus::Failed {
                reason: reason.clone(),
            };
            return Err(CoreError::Engine(reason));
        }

        let lock_record = EngineLockRecord {
            pid,
            port,
            config_hash,
            backend,
        };
        let lock_json_path = config.runtime_directory.join("engine.lock.json");
        fs::write(&lock_json_path, serde_json::to_vec_pretty(&lock_record)?)?;

        {
            let mut guard = self.state.lock().await;
            guard.child = Some(child);
            guard.port = Some(port);
            guard.backend = backend;
            guard.status = EngineStatus::Ready {
                port,
                backend,
                loaded_model: None,
            };
        }

        Ok(port)
    }

    pub async fn unload_all_models(&self) -> CoreResult<()> {
        let port = {
            let guard = self.state.lock().await;
            guard.port
        };
        if let Some(port) = port {
            let url = format!("http://127.0.0.1:{}/v1/tasks/unload_all_models", port);
            let resp = self
                .http
                .post(&url)
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|e| CoreError::Engine(e.to_string()))?;
            if !resp.status().is_success() {
                return Err(CoreError::Engine(format!(
                    "释放显存失败: HTTP {}",
                    resp.status()
                )));
            }
        }
        Ok(())
    }

    pub async fn stop(&self) {
        let mut guard = self.state.lock().await;
        let owned_pid = guard.child.as_ref().map(|c| c.id());
        if let Some(mut child) = guard.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(ref cfg) = guard.launch_config {
            let lock_path = cfg.runtime_directory.join("engine.lock.json");
            if let Ok(raw) = fs::read_to_string(&lock_path) {
                if let Ok(rec) = serde_json::from_str::<EngineLockRecord>(&raw) {
                    if owned_pid.is_none() {
                        terminate_pid(rec.pid);
                    }
                }
            }
            let _ = fs::remove_file(lock_path);
        }
        guard.port = None;
        guard.status = EngineStatus::Stopped;
    }

    async fn check_health(&self, port: u16) -> bool {
        let url = format!("http://127.0.0.1:{}/health", port);
        match self
            .http
            .get(&url)
            .timeout(Duration::from_millis(800))
            .send()
            .await
        {
            Ok(resp) => resp.status().is_success(),
            Err(_) => false,
        }
    }
}

fn terminate_pid(pid: u32) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .arg("-TERM")
            .arg(pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn parse_word_timestamps(val: &serde_json::Value) -> Vec<AlignedWord> {
    let sr = val["sample_rate"].as_f64().unwrap_or(16_000.0);
    let arr = val["words"]
        .as_array()
        .or_else(|| val["word_timestamps"].as_array());
    arr.map(|items| {
        items
            .iter()
            .filter_map(|w| {
                let word = w["word"].as_str()?.to_string();
                let start_ms = if let Some(ms) = w["start_ms"].as_i64() {
                    ms as i32
                } else if let Some(s) = w["start_sample"].as_f64() {
                    ((s / sr) * 1000.0).round() as i32
                } else if let Some(sec) = w["start"].as_f64() {
                    (sec * 1000.0).round() as i32
                } else {
                    0
                };
                let end_ms = if let Some(ms) = w["end_ms"].as_i64() {
                    ms as i32
                } else if let Some(e) = w["end_sample"].as_f64() {
                    ((e / sr) * 1000.0).round() as i32
                } else if let Some(sec) = w["end"].as_f64() {
                    (sec * 1000.0).round() as i32
                } else {
                    start_ms
                };
                Some(AlignedWord {
                    word,
                    start_ms,
                    end_ms,
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

impl AudioInferenceClient for LocalAudioEngine {
    fn synthesize<'a>(
        &'a self,
        request: &'a TtsRequest,
        output_path: &'a Path,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<SynthesisMetrics>> + Send + 'a>> {
        Box::pin(async move {
            let port = self.ensure_started().await?;
            let url = format!("http://127.0.0.1:{}/v1/audio/speech", port);
            let start = Instant::now();
            let body = build_speech_request_payload(request);

            let resp = self
                .http
                .post(&url)
                .json(&body)
                .send()
                .await
                .map_err(|e| CoreError::Engine(format!("TTS 请求失败: {}", e)))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let detail = resp.text().await.unwrap_or_default();
                return Err(CoreError::Engine(format!(
                    "TTS 合成失败 (HTTP {}): {}",
                    status, detail
                )));
            }

            let audio_dur_header = resp
                .headers()
                .get("x-audiocpp-audio-duration-ms")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<f64>().ok());

            let bytes = resp
                .bytes()
                .await
                .map_err(|e| CoreError::Engine(e.to_string()))?;
            if let Some(parent) = output_path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(output_path, &bytes)?;

            let wall_ms = start.elapsed().as_secs_f64() * 1000.0;
            let audio_duration_ms = audio_dur_header.unwrap_or(1000.0);
            let rtf = if audio_duration_ms > 0.0 {
                wall_ms / audio_duration_ms
            } else {
                0.0
            };

            Ok(SynthesisMetrics {
                wall_ms,
                audio_duration_ms,
                rtf,
            })
        })
    }

    fn transcribe<'a>(
        &'a self,
        request: &'a AsrRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<TranscriptionResult>> + Send + 'a>> {
        Box::pin(async move {
            let port = self.ensure_started().await?;
            let url = format!("http://127.0.0.1:{}/v1/audio/transcriptions/details", port);

            let payload = serde_json::json!({
                "model": request.model_id,
                "audio": request.audio_path.to_string_lossy(),
                "language": request.language,
                "options": {
                    "audio_chunk_mode": "vad",
                    "return_timestamps": request.with_timestamps,
                    "preserve_punctuation": true,
                    "clamp_timestamps_to_audio": true,
                }
            });

            let resp = self
                .http
                .post(&url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| CoreError::Engine(format!("ASR 请求失败: {}", e)))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let detail = resp.text().await.unwrap_or_default();
                return Err(CoreError::Engine(format!(
                    "ASR 转写失败 (HTTP {}): {}",
                    status, detail
                )));
            }

            let val: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| CoreError::Engine(e.to_string()))?;
            let text = val["text"].as_str().unwrap_or("").to_string();
            let language = val["language"].as_str().map(String::from);
            let sample_rate = val["sample_rate"].as_u64().unwrap_or(16_000) as u32;
            let words = parse_word_timestamps(&val);

            Ok(TranscriptionResult {
                text,
                language,
                sample_rate,
                words,
            })
        })
    }

    fn align<'a>(
        &'a self,
        request: &'a AlignRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<AlignedWord>>> + Send + 'a>> {
        Box::pin(async move {
            let port = self.ensure_started().await?;
            let url = format!("http://127.0.0.1:{}/v1/tasks/run", port);

            let payload = serde_json::json!({
                "model": request.model_id,
                "request": {
                    "audio": request.audio_path.to_string_lossy(),
                    "text": request.text,
                    "language": request.language,
                }
            });

            let resp = self
                .http
                .post(&url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| CoreError::Engine(format!("ForcedAlign 请求失败: {}", e)))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let detail = resp.text().await.unwrap_or_default();
                return Err(CoreError::Engine(format!(
                    "词级对齐失败 (HTTP {}): {}",
                    status, detail
                )));
            }

            let val: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| CoreError::Engine(e.to_string()))?;
            Ok(parse_word_timestamps(&val))
        })
    }

    fn detect_speech<'a>(
        &'a self,
        audio_16k_path: &'a Path,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<Vec<SpeechSegment>>> + Send + 'a>> {
        Box::pin(async move {
            let port = self.ensure_started().await?;
            let url = format!("http://127.0.0.1:{}/v1/tasks/run", port);
            let payload = serde_json::json!({
                "model": "silero_vad",
                "request": {
                    "audio": audio_16k_path.to_string_lossy(),
                }
            });
            let resp = self
                .http
                .post(&url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| CoreError::Engine(format!("VAD 请求失败: {}", e)))?;

            if !resp.status().is_success() {
                return Err(CoreError::Engine(format!("VAD 失败: HTTP {}", resp.status())));
            }
            let val: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| CoreError::Engine(e.to_string()))?;
            let segments = val["segments"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|s| {
                            Some(SpeechSegment {
                                start_sample: s["start_sample"].as_u64()? as usize,
                                end_sample: s["end_sample"].as_u64()? as usize,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(segments)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_config_hash_is_deterministic_and_port_independent_and_matches_schema() {
        let cfg = EngineLaunchConfig {
            engine_directory: PathBuf::from("/tmp/engine"),
            runtime_directory: PathBuf::from("/tmp/runtime"),
            models: vec![
                ConfiguredServerModel {
                    id: "qwen3_tts_1_7b_base_q8_0".into(),
                    family: "qwen3_tts".into(),
                    path: PathBuf::from("/tmp/models/tts.gguf"),
                    task: "tts".into(),
                    mode: "offline".into(),
                },
                ConfiguredServerModel {
                    id: "qwen3_asr_1_7b_q8_0".into(),
                    family: "qwen3_asr".into(),
                    path: PathBuf::from("/tmp/models/asr.gguf"),
                    task: "asr".into(),
                    mode: "offline".into(),
                },
                ConfiguredServerModel {
                    id: "qwen3_forced_aligner_0_6b_q8_0".into(),
                    family: "qwen3_forced_aligner".into(),
                    path: PathBuf::from("/tmp/models/aligner.gguf"),
                    task: "align".into(),
                    mode: "offline".into(),
                },
            ],
            max_loaded_models: 1,
            model_params: BTreeMap::new(),
            idle_unload_ms: 180_000,
            min_free_memory_mb: 2048,
            busy_timeout_ms: 300_000,
        };

        let (json1, hash1) = generate_server_config_json(&cfg, EngineBackend::Metal, 18080).unwrap();
        let (_json2, hash2) = generate_server_config_json(&cfg, EngineBackend::Metal, 19090).unwrap();
        assert_eq!(hash1, hash2);
        assert!(json1.contains("\"task\": \"tts\""));
        assert!(json1.contains("\"default_request_options\""));
        assert!(json1.contains("\"top_k\": 20"));
        assert!(json1.contains("\"qwen3_tts.mem_saver\": true"));
        assert!(json1.contains("\"qwen3_asr.vad_model_path\""));
        assert!(json1.contains("\"qwen3_asr.forced_aligner_path\""));
        assert!(json1.contains("\"task\": \"vad\""));

        // Request-level param tweaks must NOT invalidate config_hash (hot-reload without server restart)
        let mut cfg_req_tweak = cfg.clone();
        let mut qwen_req = ModelFamilyParams::default();
        qwen_req
            .request_options
            .insert("temperature".into(), serde_json::json!(0.72));
        cfg_req_tweak
            .model_params
            .insert("qwen3_tts".into(), qwen_req);
        let (_, hash_req_tweak) =
            generate_server_config_json(&cfg_req_tweak, EngineBackend::Metal, 18080).unwrap();
        assert_eq!(hash1, hash_req_tweak);

        // Session-level param tweaks MUST invalidate config_hash and emit qualified key
        let mut cfg_sess_tweak = cfg.clone();
        let mut qwen_sess = ModelFamilyParams::default();
        qwen_sess
            .session_options
            .insert("stitch_decode".into(), serde_json::json!(true));
        cfg_sess_tweak
            .model_params
            .insert("qwen3_tts".into(), qwen_sess);
        let (json_sess, hash_sess_tweak) =
            generate_server_config_json(&cfg_sess_tweak, EngineBackend::Metal, 18080).unwrap();
        assert_ne!(hash1, hash_sess_tweak);
        assert!(json_sess.contains("\"qwen3_tts.stitch_decode\": true"));

        let (_, hash_cpu) = generate_server_config_json(&cfg, EngineBackend::Cpu, 18080).unwrap();
        assert_ne!(hash1, hash_cpu);
    }

    #[test]
    fn speech_payload_matches_audiocpp_wire_protocol_and_real_spec() {
        let mut qwen_opts = BTreeMap::new();
        qwen_opts.insert("temperature".into(), serde_json::json!(0.78));
        qwen_opts.insert("top_k".into(), serde_json::json!(15));
        let clone_req = TtsRequest {
            family: "qwen3_tts".into(),
            text: "你好世界".into(),
            voice_mode: TtsVoiceMode::CloneIcl {
                model_id: "qwen3_tts_1_7b_base_q8_0".into(),
                reference_audio_path: PathBuf::from("/tmp/ref.wav"),
                reference_text: "参考文本".into(),
            },
            language: Some("zh".into()),
            speed: Some(1.25),
            seed: Some(42),
            request_options: qwen_opts,
        };
        let payload = build_speech_request_payload(&clone_req);
        assert_eq!(payload["voice_ref"], "/tmp/ref.wav");
        assert_eq!(payload["reference_text"], "参考文本");
        assert_eq!(payload["options"]["x_vector_only_mode"], false);
        assert_eq!(payload["options"]["temperature"], 0.78);
        assert_eq!(payload["options"]["top_k"], 15);
        // Qwen3-TTS omits unsupported `speed`; speed is applied via pitch-preserving master time-stretch
        assert!(payload.get("speed").is_none());
        assert!(payload.get("reference_audio").is_none());

        // Non-Qwen3 family preserves explicit speed and omits Qwen3-specific x_vector_only_mode
        let cosy_req = TtsRequest {
            family: "cosyvoice3".into(),
            text: "你好世界".into(),
            voice_mode: TtsVoiceMode::CloneIcl {
                model_id: "cosyvoice3_0_5b".into(),
                reference_audio_path: PathBuf::from("/tmp/ref.wav"),
                reference_text: "参考文本".into(),
            },
            language: Some("zh".into()),
            speed: Some(1.15),
            seed: None,
            request_options: BTreeMap::new(),
        };
        let cosy_payload = build_speech_request_payload(&cosy_req);
        assert_eq!(cosy_payload["speed"], 1.15);
        assert!(cosy_payload.get("options").is_none());

        // Drift check against actual .engine/macos-arm64/model_specs/qwen3_tts.json when present
        let spec_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../.engine/macos-arm64/model_specs/qwen3_tts.json");
        if spec_path.exists() {
            let spec: serde_json::Value =
                serde_json::from_str(&fs::read_to_string(&spec_path).unwrap()).unwrap();
            let req_names: std::collections::HashSet<&str> = spec["options"]["request"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|o| o["name"].as_str())
                .collect();
            let sess_names: std::collections::HashSet<&str> = spec["options"]["session"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|o| o["name"].as_str())
                .collect();

            let cfg = EngineLaunchConfig {
                engine_directory: PathBuf::from("/tmp/engine"),
                runtime_directory: PathBuf::from("/tmp/runtime"),
                models: vec![ConfiguredServerModel {
                    id: "qwen3_tts_1_7b_base_q8_0".into(),
                    family: "qwen3_tts".into(),
                    path: PathBuf::from("/tmp/models/tts.gguf"),
                    task: "tts".into(),
                    mode: "offline".into(),
                }],
                model_params: BTreeMap::new(),
                max_loaded_models: 1,
                idle_unload_ms: 180_000,
                min_free_memory_mb: 0,
                busy_timeout_ms: 300_000,
            };
            let (server_json, _) = generate_server_config_json(&cfg, EngineBackend::Metal, 18080).unwrap();
            let parsed_server: serde_json::Value = serde_json::from_str(&server_json).unwrap();
            let qwen_entry = parsed_server["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["family"] == "qwen3_tts")
                .unwrap();

            for key in qwen_entry["default_request_options"].as_object().unwrap().keys() {
                assert!(req_names.contains(key.as_str()), "unknown qwen3_tts request option: {}", key);
            }
            for key in qwen_entry["session_options"].as_object().unwrap().keys() {
                let bare = key.strip_prefix("qwen3_tts.").unwrap_or(key);
                assert!(sess_names.contains(bare), "unknown qwen3_tts session option: {}", key);
            }
            for key in payload["options"].as_object().unwrap().keys() {
                assert!(req_names.contains(key.as_str()), "unknown qwen3_tts payload option: {}", key);
            }
        }
    }
}
