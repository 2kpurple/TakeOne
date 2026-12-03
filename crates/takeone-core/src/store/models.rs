use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::domain::{
    CoreError, CoreResult, ModelDownloadMirror, ModelFamilyParams, Qwen3TtsVariant,
};
use crate::engine::ConfiguredServerModel;
use crate::store::paths::TakeOnePaths;

/// Active model families surfaced in TakeOne's model manager.
/// Adding a new TTS family here automatically enables its family card, package list,
/// and spec-driven parameter panel.
pub const ENABLED_MODEL_FAMILIES: &[&str] = &[
    "qwen3_tts",
    "qwen3_asr",
    "qwen3_forced_aligner",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOptionSpec {
    pub name: String,
    pub scope: String,      // "request" | "session"
    pub value_type: String, // "float" | "int" | "bool" | "enum" | "string"
    pub description: String,
    pub default_value: Option<serde_json::Value>,
    pub recommended_value: Option<serde_json::Value>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<String>,
    pub is_core: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelParamPreset {
    pub id: String,
    pub label: String,
    pub description: String,
    pub request_options: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFamilySpec {
    pub family: String,
    pub display_name: String,
    pub subtitle: String,
    pub category: String, // "tts" | "asr" | "speech_analysis" | "vad"
    pub supports_param_panel: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub presets: Vec<ModelParamPreset>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<ModelOptionSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInventoryEntry {
    pub family: String,
    pub package_id: String,
    pub display_name: String,
    pub format: String,
    pub precision: String,
    pub is_default: bool,
    pub qwen3_variant: Option<Qwen3TtsVariant>,
    pub is_installed: bool,
    pub size_bytes: Option<u64>,
    pub download_file: Option<String>,
    pub hf_repo: Option<String>,
    pub ms_repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_directory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strip_prefix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModel {
    pub id: String,
    pub family: String,
}

impl ResolvedModel {
    pub fn new(id: impl Into<String>, family: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            family: family.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelSet {
    pub base_tts: Option<ResolvedModel>,
    pub custom_voice_tts: Option<ResolvedModel>,
    pub voice_design_tts: Option<ResolvedModel>,
    pub asr: Option<ResolvedModel>,
    pub aligner: Option<ResolvedModel>,
}

#[derive(Debug, Clone)]
pub struct ModelStore {
    paths: TakeOnePaths,
}

impl ModelStore {
    pub fn new(paths: TakeOnePaths) -> Self {
        Self { paths }
    }

    pub fn scan_inventory(&self) -> Vec<ModelInventoryEntry> {
        let mut entries = Vec::new();
        let specs_dir = self.paths.engine_directory.join("model_specs");

        if let Ok(read_dir) = fs::read_dir(&specs_dir) {
            let mut spec_files: Vec<PathBuf> = read_dir
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
                .collect();
            spec_files.sort();

            for spec_path in spec_files {
                let Ok(raw) = fs::read_to_string(&spec_path) else {
                    continue;
                };
                let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                    continue;
                };
                let family = val["family"]
                    .as_str()
                    .or_else(|| val["id"].as_str())
                    .unwrap_or("")
                    .to_string();
                if !ENABLED_MODEL_FAMILIES.contains(&family.as_str()) {
                    continue;
                }

                let default_repo = val["package_defaults"]["download"]["repo"]
                    .as_str()
                    .map(String::from);
                let default_rev = val["package_defaults"]["download"]["revision"]
                    .as_str()
                    .map(String::from);
                let server_mode = val["modes"]
                    .as_array()
                    .and_then(|arr| {
                        if arr.iter().any(|m| m.as_str() == Some("offline")) {
                            Some("offline".to_string())
                        } else {
                            arr.first().and_then(|m| m.as_str()).map(String::from)
                        }
                    })
                    .unwrap_or_else(|| "offline".to_string());

                let packages = val["packages"]
                    .as_array()
                    .or_else(|| val["models"].as_array());
                let Some(packages) = packages else {
                    continue;
                };

                for pkg in packages {
                    let Some(pkg_id) = pkg["id"].as_str() else {
                        continue;
                    };
                    let display_name = pkg["display_name"]
                        .as_str()
                        .or_else(|| pkg["name"].as_str())
                        .unwrap_or(pkg_id)
                        .to_string();
                    let format = pkg["format"].as_str().unwrap_or("gguf").to_string();
                    let precision = pkg["precision"].as_str().unwrap_or("q8_0").to_string();
                    let is_default = pkg["is_default"].as_bool().unwrap_or(false)
                        || pkg["default"].as_bool().unwrap_or(false);
                    let qwen3_variant = Self::infer_qwen3_variant(&family, pkg_id);

                    // Real audio.cpp model_specs store `files` as an array of strings (with optional object fallback)
                    let files: Vec<String> = pkg["files"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|f| {
                                    f.as_str()
                                        .or_else(|| f["path"].as_str())
                                        .or_else(|| f["filename"].as_str())
                                        .map(String::from)
                                })
                                .collect()
                        })
                        .unwrap_or_default();

                    let target_directory = pkg["target_directory"].as_str().map(String::from);
                    let strip_prefix = pkg["strip_prefix"].as_str().map(String::from);

                    // Real specs use package_defaults.download.repo / pkg.download.repo
                    let shared_repo = pkg["download"]["repo"]
                        .as_str()
                        .map(String::from)
                        .or_else(|| default_repo.clone());
                    let revision = pkg["download"]["revision"]
                        .as_str()
                        .map(String::from)
                        .or_else(|| default_rev.clone())
                        .or_else(|| Some("main".to_string()));

                    let hf_repo = pkg["sources"]["huggingface"]["repo"]
                        .as_str()
                        .or_else(|| pkg["huggingface_repo"].as_str())
                        .map(String::from)
                        .or_else(|| shared_repo.clone());
                    let ms_repo = pkg["sources"]["modelscope"]["repo"]
                        .as_str()
                        .or_else(|| pkg["modelscope_repo"].as_str())
                        .map(String::from)
                        .or_else(|| shared_repo.clone());

                    let (is_installed, size_bytes, installed_path) = self.inspect_package_installation(
                        &family,
                        pkg_id,
                        &files,
                        target_directory.as_deref(),
                        strip_prefix.as_deref(),
                    );

                    entries.push(ModelInventoryEntry {
                        family: family.clone(),
                        package_id: pkg_id.to_string(),
                        display_name,
                        format,
                        precision,
                        is_default,
                        qwen3_variant,
                        is_installed,
                        size_bytes,
                        download_file: files.first().cloned(),
                        hf_repo,
                        ms_repo,
                        revision,
                        files,
                        target_directory,
                        strip_prefix,
                        installed_path: installed_path.map(|p| p.to_string_lossy().into_owned()),
                        server_mode: Some(server_mode.clone()),
                    });
                }
            }
        }

        // Always include built-in Silero VAD entry
        let silero_dir = self
            .paths
            .engine_directory
            .join("assets")
            .join("framework")
            .join("models")
            .join("silero_vad");
        let (silero_ok, silero_size) = Self::inspect_installed_dir(&silero_dir);
        entries.push(ModelInventoryEntry {
            family: "silero_vad".to_string(),
            package_id: "silero_vad".to_string(),
            display_name: "Silero VAD (内置 16kHz 端点检测)".to_string(),
            format: "onnx".to_string(),
            precision: "fp32".to_string(),
            is_default: true,
            qwen3_variant: None,
            is_installed: silero_ok,
            size_bytes: silero_size,
            download_file: None,
            hf_repo: None,
            ms_repo: None,
            revision: None,
            files: Vec::new(),
            target_directory: None,
            strip_prefix: None,
            installed_path: silero_ok.then(|| silero_dir.to_string_lossy().into_owned()),
            server_mode: Some("offline".to_string()),
        });

        entries
    }

    /// Scans `model_specs/*.json` and returns ordered family cards with spec-driven tunable options.
    /// Only TTS families (`category == "tts"`) expose the interactive parameter panel.
    pub fn scan_family_specs(&self) -> Vec<ModelFamilySpec> {
        let specs_dir = self.paths.engine_directory.join("model_specs");
        let mut by_family: BTreeMap<String, serde_json::Value> = BTreeMap::new();

        if let Ok(read_dir) = fs::read_dir(&specs_dir) {
            for entry in read_dir.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                let Ok(raw) = fs::read_to_string(&path) else {
                    continue;
                };
                let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                    continue;
                };
                let family = val["family"]
                    .as_str()
                    .or_else(|| val["id"].as_str())
                    .unwrap_or("")
                    .to_string();
                if ENABLED_MODEL_FAMILIES.contains(&family.as_str()) {
                    by_family.insert(family, val);
                }
            }
        }

        let mut families = Vec::new();
        for &fam in ENABLED_MODEL_FAMILIES {
            let spec_val = by_family.get(fam);
            let (default_title, default_subtitle, default_category) = Self::family_metadata_fallback(fam);
            let display_name = spec_val
                .and_then(|v| v["display_name"].as_str())
                .unwrap_or(default_title)
                .to_string();
            let category = spec_val
                .and_then(|v| v["category"].as_str())
                .unwrap_or(default_category)
                .to_string();
            let subtitle = if !default_subtitle.is_empty() {
                default_subtitle.to_string()
            } else {
                spec_val
                    .and_then(|v| v["description"].as_str())
                    .unwrap_or("")
                    .to_string()
            };

            let options = if category == "tts" {
                spec_val
                    .map(|v| Self::parse_tts_options(fam, v))
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            let presets = if category == "tts" {
                Self::presets_for_family(fam)
            } else {
                Vec::new()
            };
            let supports_param_panel = category == "tts" && !options.is_empty();

            families.push(ModelFamilySpec {
                family: fam.to_string(),
                display_name,
                subtitle,
                category,
                supports_param_panel,
                presets,
                options,
            });
        }

        families.push(ModelFamilySpec {
            family: "silero_vad".to_string(),
            display_name: "Silero VAD".to_string(),
            subtitle: "内置 16kHz 语音端点检测，自动切分导入录音段落".to_string(),
            category: "vad".to_string(),
            supports_param_panel: false,
            presets: Vec::new(),
            options: Vec::new(),
        });

        families
    }

    fn family_metadata_fallback(family: &str) -> (&'static str, &'static str, &'static str) {
        match family {
            "qwen3_tts" => (
                "Qwen3-TTS",
                "本地语音合成模型（Base 克隆 / CustomVoice 预设 / VoiceDesign 设计）",
                "tts",
            ),
            "qwen3_asr" => (
                "Qwen3-ASR",
                "离线语音识别，用于音视频导入转写与克隆参考文本提取",
                "asr",
            ),
            "qwen3_forced_aligner" => (
                "Qwen3-ForcedAligner",
                "词级强制对齐，驱动字幕毫秒级时间戳与漏字质检",
                "speech_analysis",
            ),
            _ => ("TTS Model", "", "tts"),
        }
    }

    fn presets_for_family(family: &str) -> Vec<ModelParamPreset> {
        if family != "qwen3_tts" {
            return Vec::new();
        }
        let mk = |t: f64, p: f64, k: i64, r: f64| {
            let mut m = BTreeMap::new();
            m.insert("temperature".into(), serde_json::json!(t));
            m.insert("top_p".into(), serde_json::json!(p));
            m.insert("top_k".into(), serde_json::json!(k));
            m.insert("repetition_penalty".into(), serde_json::json!(r));
            m
        };
        vec![
            ModelParamPreset {
                id: "stable_clone".into(),
                label: "稳态克隆（推荐）".into(),
                description: "最贴近母带音色，显著抑制跑偏与漂移".into(),
                request_options: mk(0.85, 0.8, 20, 1.05),
            },
            ModelParamPreset {
                id: "expressive".into(),
                label: "自然表现力".into(),
                description: "语调起伏更活跃，适合轻松口播与对话".into(),
                request_options: mk(0.9, 0.9, 40, 1.05),
            },
            ModelParamPreset {
                id: "strict_lock".into(),
                label: "极稳锁音".into(),
                description: "极低方差与高一致性，适合短句与解说".into(),
                request_options: mk(0.75, 0.75, 15, 1.08),
            },
        ]
    }

    fn parse_tts_options(family: &str, spec: &serde_json::Value) -> Vec<ModelOptionSpec> {
        const IGNORED_REQUEST_OPTIONS: &[&str] = &[
            "voice_id",
            "speaker",
            "reference_text",
            "instruct",
            "instructions",
            "seed",
            "language",
            "speed",
            "x_vector_only_mode",
            "stream_chunk_policy",
            "stream_frames_per_event",
            "voice_ref",
            "reference_audio",
        ];
        const CORE_REQUEST_OPTIONS: &[&str] = &[
            "temperature",
            "top_p",
            "top_k",
            "repetition_penalty",
            "cfg_scale",
            "guidance_scale",
            "nfe_steps",
        ];
        const IGNORED_SESSION_OPTIONS: &[&str] = &[
            "lora",
            "lora_scale",
            "exec_plan",
            "stream_decoder",
            "talker_kv_cache_alignment",
            "packed_projections",
            "kv_cache_write",
            "kv_cache_type",
            "weight_type",
        ];
        const CORE_SESSION_OPTIONS: &[&str] = &["mem_saver"];

        let recommended = ModelFamilyParams::recommended_defaults(family);
        let mut out = Vec::new();

        for (scope, arr_opt) in [
            ("request", spec["options"]["request"].as_array()),
            ("session", spec["options"]["session"].as_array()),
        ] {
            let Some(arr) = arr_opt else { continue };
            for item in arr {
                let Some(name) = item["name"].as_str() else {
                    continue;
                };
                let Some(vtype) = item["type"].as_str() else {
                    continue;
                };
                if !matches!(vtype, "float" | "int" | "bool" | "enum" | "string") {
                    continue;
                }
                if scope == "request" && IGNORED_REQUEST_OPTIONS.contains(&name) {
                    continue;
                }
                if scope == "session"
                    && (IGNORED_SESSION_OPTIONS.contains(&name)
                        || name.ends_with("_arena_mb")
                        || name.ends_with("_context_mb")
                        || name.ends_with("_weight_type")
                        || name.ends_with("_path"))
                {
                    continue;
                }
                let values: Vec<String> = item["values"]
                    .as_array()
                    .map(|vs| {
                        vs.iter()
                            .filter_map(|v| v.as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                if vtype == "enum" && values.is_empty() {
                    // Skip symbolic preset enums without concrete choice lists
                    continue;
                }

                let default_value = item.get("default").cloned().filter(|v| !v.is_null());
                let recommended_value = if scope == "request" {
                    recommended
                        .request_options
                        .get(name)
                        .cloned()
                        .or_else(|| default_value.clone())
                } else {
                    recommended
                        .session_options
                        .get(name)
                        .cloned()
                        .or_else(|| default_value.clone())
                };
                let is_core = if scope == "request" {
                    CORE_REQUEST_OPTIONS.contains(&name)
                } else {
                    CORE_SESSION_OPTIONS.contains(&name)
                };

                out.push(ModelOptionSpec {
                    name: name.to_string(),
                    scope: scope.to_string(),
                    value_type: vtype.to_string(),
                    description: item["description"].as_str().unwrap_or("").to_string(),
                    default_value,
                    recommended_value,
                    min: item["min"].as_f64(),
                    max: item["max"].as_f64(),
                    values,
                    is_core,
                });
            }
        }

        // Order core options in a predictable ergonomic order
        let core_rank = |opt: &ModelOptionSpec| -> usize {
            match opt.name.as_str() {
                "temperature" => 1,
                "top_p" => 2,
                "top_k" => 3,
                "repetition_penalty" => 4,
                "mem_saver" => 5,
                _ if opt.is_core => 10,
                _ if opt.scope == "request" => 20,
                _ => 30,
            }
        };
        out.sort_by_key(core_rank);
        out
    }

    pub fn configured_server_models(&self) -> Vec<ConfiguredServerModel> {
        self.scan_inventory()
            .into_iter()
            .filter(|e| e.is_installed && e.family != "silero_vad" && e.format.eq_ignore_ascii_case("gguf"))
            .filter_map(|e| {
                let path = e.installed_path.as_deref().map(PathBuf::from)?;
                let task = Self::server_task(&e.family, e.qwen3_variant).to_string();
                let mode = e.server_mode.unwrap_or_else(|| "offline".to_string());
                Some(ConfiguredServerModel {
                    id: e.package_id,
                    family: e.family,
                    path,
                    task,
                    mode,
                })
            })
            .collect()
    }

    pub fn resolve_installed_models(&self) -> ResolvedModelSet {
        let inventory = self.scan_inventory();
        let pick = |family: &str, variant: Option<Qwen3TtsVariant>| -> Option<ResolvedModel> {
            let matching: Vec<&ModelInventoryEntry> = inventory
                .iter()
                .filter(|e| e.is_installed && e.family == family && e.qwen3_variant == variant)
                .collect();
            matching
                .iter()
                .find(|e| e.is_default)
                .or_else(|| matching.first())
                .map(|e| ResolvedModel::new(e.package_id.clone(), e.family.clone()))
        };

        ResolvedModelSet {
            base_tts: pick("qwen3_tts", Some(Qwen3TtsVariant::Base)),
            custom_voice_tts: pick("qwen3_tts", Some(Qwen3TtsVariant::CustomVoice)),
            voice_design_tts: pick("qwen3_tts", Some(Qwen3TtsVariant::VoiceDesign)),
            asr: pick("qwen3_asr", None),
            aligner: pick("qwen3_forced_aligner", None),
        }
    }

    pub fn destination_path_for_file(
        &self,
        family: &str,
        package_id: &str,
        file: &str,
        target_directory: Option<&str>,
        strip_prefix: Option<&str>,
    ) -> PathBuf {
        if let Some(dir) = target_directory {
            let clean_dir = dir.trim_matches('/');
            let mut relative = file.trim_start_matches('/');
            if let Some(prefix) = strip_prefix {
                let clean_prefix = prefix.trim_matches('/');
                if !clean_prefix.is_empty() {
                    let with_slash = format!("{}/", clean_prefix);
                    if let Some(stripped) = relative.strip_prefix(&with_slash) {
                        relative = stripped;
                    }
                }
            }
            if clean_dir.is_empty() || clean_dir == "." {
                return self.paths.models_directory.join(relative);
            }
            return self.paths.models_directory.join(clean_dir).join(relative);
        }

        let file_name = Path::new(file)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("model.gguf");
        self.paths
            .models_directory
            .join(family)
            .join(package_id)
            .join(file_name)
    }

    pub fn download_url_for_file(
        entry: &ModelInventoryEntry,
        file: &str,
        mirror: ModelDownloadMirror,
    ) -> CoreResult<String> {
        let rev = entry
            .revision
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("main");
        let clean_file = file.trim_start_matches('/');
        match mirror {
            ModelDownloadMirror::Modelscope => {
                let repo = entry
                    .ms_repo
                    .as_deref()
                    .or(entry.hf_repo.as_deref())
                    .ok_or_else(|| CoreError::Network("缺少 ModelScope 仓库配置".into()))?;
                Ok(format!(
                    "https://modelscope.cn/models/{}/resolve/{}/{}",
                    repo.trim_matches('/'),
                    rev,
                    clean_file
                ))
            }
            ModelDownloadMirror::Huggingface => {
                let repo = entry
                    .hf_repo
                    .as_deref()
                    .ok_or_else(|| CoreError::Network("缺少 HuggingFace 仓库配置".into()))?;
                Ok(format!(
                    "https://huggingface.co/{}/resolve/{}/{}",
                    repo.trim_matches('/'),
                    rev,
                    clean_file
                ))
            }
        }
    }

    /// User-Agent sent when downloading model weights from mirrors (ModelScope LFS CDN
    /// rejects requests without a User-Agent with HTTP 403).
    const DOWNLOAD_USER_AGENT: &'static str = concat!("TakeOne/", env!("CARGO_PKG_VERSION"));

    /// Builds the HTTP client used for model weight downloads.
    fn build_download_client() -> CoreResult<Client> {
        Client::builder()
            .user_agent(Self::DOWNLOAD_USER_AGENT)
            .build()
            .map_err(|e| CoreError::Network(e.to_string()))
    }

    /// Downloads a single file from `url` to `dest_path` using `.part` staging and HTTP Range resume.
    async fn download_url_to_path<F>(
        client: &Client,
        url: &str,
        dest_path: &Path,
        on_progress: &mut F,
    ) -> CoreResult<()>
    where
        F: FnMut(u64, Option<u64>),
    {
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let part_path = PathBuf::from(format!("{}.part", dest_path.display()));
        let existing = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

        let mut req = client.get(url);
        if existing > 0 {
            req = req.header("Range", format!("bytes={}-", existing));
        }

        let mut resp = req
            .send()
            .await
            .map_err(|e| CoreError::Network(e.to_string()))?;

        // Handle HTTP 416 Range Not Satisfiable by restarting from byte 0
        if resp.status().as_u16() == 416 && existing > 0 {
            let _ = fs::remove_file(&part_path);
            resp = client
                .get(url)
                .send()
                .await
                .map_err(|e| CoreError::Network(e.to_string()))?;
        }

        if !resp.status().is_success() {
            return Err(CoreError::Network(format!(
                "下载失败 HTTP {} ({})",
                resp.status(),
                url
            )));
        }

        let is_partial = resp.status().as_u16() == 206;
        let base_offset = if is_partial { existing } else { 0 };
        let total = resp.content_length().map(|len| len + base_offset);

        let mut out = if is_partial {
            OpenOptions::new().create(true).append(true).open(&part_path)?
        } else {
            fs::File::create(&part_path)?
        };

        let mut downloaded = base_offset;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| CoreError::Network(e.to_string()))?;
            out.write_all(&chunk)?;
            downloaded += chunk.len() as u64;
            on_progress(downloaded, total);
        }
        out.flush()?;
        drop(out);

        fs::rename(&part_path, dest_path)?;
        Ok(())
    }

    pub async fn download_model<F>(
        &self,
        entry: &ModelInventoryEntry,
        mirror: ModelDownloadMirror,
        mut on_progress: F,
    ) -> CoreResult<PathBuf>
    where
        F: FnMut(u64, Option<u64>),
    {
        let files: Vec<String> = if !entry.files.is_empty() {
            entry.files.clone()
        } else if let Some(ref f) = entry.download_file {
            vec![f.clone()]
        } else {
            return Err(CoreError::Network("该模型缺少下载文件元数据".into()));
        };

        let client = Self::build_download_client()?;
        let mut primary_dest: Option<PathBuf> = None;

        for file in &files {
            let dest_path = self.destination_path_for_file(
                &entry.family,
                &entry.package_id,
                file,
                entry.target_directory.as_deref(),
                entry.strip_prefix.as_deref(),
            );
            if primary_dest.is_none()
                || dest_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.eq_ignore_ascii_case("gguf"))
                    .unwrap_or(false)
            {
                primary_dest = Some(dest_path.clone());
            }

            if let Ok(meta) = fs::metadata(&dest_path) {
                if meta.is_file() && meta.len() > 0 {
                    on_progress(meta.len(), Some(meta.len()));
                    continue;
                }
            }

            let url = Self::download_url_for_file(entry, file, mirror)?;
            Self::download_url_to_path(&client, &url, &dest_path, &mut on_progress).await?;
        }

        primary_dest.ok_or_else(|| CoreError::Network("模型文件列表为空".into()))
    }

    /// Safely deletes locally installed weights for a non-builtin model package inside `models_directory`.
    pub fn delete_model(&self, entry: &ModelInventoryEntry) -> CoreResult<()> {
        if entry.family == "silero_vad" {
            return Err(CoreError::Validation {
                field: "family".into(),
                detail: "内置 Silero VAD 不支持删除".into(),
            });
        }
        let root = self
            .paths
            .models_directory
            .canonicalize()
            .unwrap_or_else(|_| self.paths.models_directory.clone());

        let mut candidate_dirs: Vec<PathBuf> = Vec::new();
        for rel in &entry.files {
            let dest = self.destination_path_for_file(
                &entry.family,
                &entry.package_id,
                rel,
                entry.target_directory.as_deref(),
                entry.strip_prefix.as_deref(),
            );
            if dest.exists() {
                if let Some(parent) = dest.parent() {
                    candidate_dirs.push(parent.to_path_buf());
                }
                let _ = fs::remove_file(&dest);
            }
            let part = PathBuf::from(format!("{}.part", dest.display()));
            if part.exists() {
                let _ = fs::remove_file(&part);
            }
        }

        // Remove empty parent subdirectories strictly inside models_directory
        for dir in candidate_dirs {
            if let Ok(canon) = dir.canonicalize() {
                if canon != root && canon.starts_with(&root) {
                    let is_empty = fs::read_dir(&canon)
                        .map(|mut rd| rd.next().is_none())
                        .unwrap_or(false);
                    if is_empty {
                        let _ = fs::remove_dir(&canon);
                    }
                }
            }
        }

        // Fallback legacy layout `<models>/<family>/<package_id>`
        let legacy_dir = self
            .paths
            .models_directory
            .join(&entry.family)
            .join(&entry.package_id);
        if legacy_dir.exists() {
            let _ = fs::remove_dir_all(&legacy_dir);
        }

        Ok(())
    }

    fn inspect_package_installation(
        &self,
        family: &str,
        package_id: &str,
        files: &[String],
        target_directory: Option<&str>,
        strip_prefix: Option<&str>,
    ) -> (bool, Option<u64>, Option<PathBuf>) {
        if !files.is_empty() {
            let resolved: Vec<PathBuf> = files
                .iter()
                .map(|f| {
                    self.destination_path_for_file(family, package_id, f, target_directory, strip_prefix)
                })
                .collect();
            let mut total = 0u64;
            let mut all_present = true;
            for p in &resolved {
                match fs::metadata(p) {
                    Ok(meta) if meta.is_file() && meta.len() > 0 => total += meta.len(),
                    _ => {
                        all_present = false;
                        break;
                    }
                }
            }
            if all_present {
                let primary = resolved
                    .iter()
                    .find(|p| {
                        p.extension()
                            .and_then(|s| s.to_str())
                            .map(|s| s.eq_ignore_ascii_case("gguf"))
                            .unwrap_or(false)
                    })
                    .cloned()
                    .or_else(|| resolved.first().cloned());
                return (true, Some(total), primary);
            }
        }

        // Fallback legacy layout `<models>/<family>/<package_id>/*.gguf`
        let legacy_dir = self.paths.models_directory.join(family).join(package_id);
        let (ok, size) = Self::inspect_installed_dir(&legacy_dir);
        if ok {
            let gguf = fs::read_dir(&legacy_dir).ok().and_then(|rd| {
                rd.flatten()
                    .map(|e| e.path())
                    .find(|p| p.extension().and_then(|s| s.to_str()) == Some("gguf"))
            });
            return (true, size, gguf.or(Some(legacy_dir)));
        }
        (false, None, None)
    }

    fn server_task(family: &str, variant: Option<Qwen3TtsVariant>) -> &'static str {
        match family {
            "qwen3_tts" => match variant {
                Some(Qwen3TtsVariant::VoiceDesign) => "vdes",
                _ => "tts",
            },
            "qwen3_asr" => "asr",
            "qwen3_forced_aligner" => "align",
            _ => "tts",
        }
    }

    fn infer_qwen3_variant(family: &str, pkg_id: &str) -> Option<Qwen3TtsVariant> {
        if family != "qwen3_tts" {
            return None;
        }
        let lower = pkg_id.to_lowercase();
        if lower.contains("voicedesign") || lower.contains("voice_design") {
            Some(Qwen3TtsVariant::VoiceDesign)
        } else if lower.contains("customvoice") || lower.contains("custom_voice") {
            Some(Qwen3TtsVariant::CustomVoice)
        } else {
            Some(Qwen3TtsVariant::Base)
        }
    }

    fn inspect_installed_dir(dir: &Path) -> (bool, Option<u64>) {
        if !dir.exists() {
            return (false, None);
        }
        let mut total = 0u64;
        let mut has_weight = false;
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                    if name.ends_with(".part") || name.starts_with('.') {
                        continue;
                    }
                    if let Ok(meta) = entry.metadata() {
                        if meta.len() > 0 {
                            total += meta.len();
                            has_weight = true;
                        }
                    }
                }
            }
        }
        (has_weight, if has_weight { Some(total) } else { None })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_audiocpp_model_spec_schema_and_resolves_gguf_paths() {
        let root = std::env::temp_dir().join(format!("takeone-models-test-{}", uuid::Uuid::new_v4()));
        let paths = TakeOnePaths::isolated(&root);
        let specs = paths.engine_directory.join("model_specs");
        fs::create_dir_all(&specs).unwrap();

        fs::write(
            specs.join("qwen3_tts.json"),
            r#"{
              "family": "qwen3_tts",
              "modes": ["offline", "streaming"],
              "package_defaults": {
                "download": {
                  "kind": "huggingface_snapshot",
                  "repo": "audio-cpp/audio.cpp-gguf",
                  "revision": "main"
                }
              },
              "packages": [
                {
                  "id": "qwen3_tts_1_7b_base_q8_0",
                  "display_name": "Qwen3 TTS Base Q8_0",
                  "default": true,
                  "format": "gguf",
                  "precision": "q8_0",
                  "target_directory": "Qwen3-TTS-12Hz-1.7B-Base-GGUF",
                  "files": [
                    "Qwen3-TTS-12Hz-1.7B-Base-GGUF/qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf"
                  ],
                  "strip_prefix": "Qwen3-TTS-12Hz-1.7B-Base-GGUF"
                },
                {
                  "id": "qwen3_tts_1_7b_voicedesign_q8_0",
                  "display_name": "Qwen3 TTS VoiceDesign Q8_0",
                  "format": "gguf",
                  "precision": "q8_0",
                  "target_directory": "Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF",
                  "files": [
                    "Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF/qwen3-tts-12hz-1.7b-voicedesign-q8_0.gguf"
                  ],
                  "strip_prefix": "Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF"
                }
              ]
            }"#,
        )
        .unwrap();

        let store = ModelStore::new(paths.clone());
        let inv = store.scan_inventory();
        let base = inv
            .iter()
            .find(|e| e.package_id == "qwen3_tts_1_7b_base_q8_0")
            .unwrap();
        assert!(!base.is_installed);
        assert_eq!(base.hf_repo.as_deref(), Some("audio-cpp/audio.cpp-gguf"));
        assert_eq!(base.ms_repo.as_deref(), Some("audio-cpp/audio.cpp-gguf"));
        assert_eq!(
            ModelStore::download_url_for_file(
                base,
                base.download_file.as_deref().unwrap(),
                ModelDownloadMirror::Modelscope
            )
            .unwrap(),
            "https://modelscope.cn/models/audio-cpp/audio.cpp-gguf/resolve/main/Qwen3-TTS-12Hz-1.7B-Base-GGUF/qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf"
        );

        // Place actual GGUF files at expected target_directory locations
        let gguf_base = paths
            .models_directory
            .join("Qwen3-TTS-12Hz-1.7B-Base-GGUF/qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf");
        let gguf_vd = paths
            .models_directory
            .join("Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF/qwen3-tts-12hz-1.7b-voicedesign-q8_0.gguf");
        fs::create_dir_all(gguf_base.parent().unwrap()).unwrap();
        fs::create_dir_all(gguf_vd.parent().unwrap()).unwrap();
        fs::write(&gguf_base, b"GGUF_FAKE").unwrap();
        fs::write(&gguf_vd, b"GGUF_FAKE_VD").unwrap();

        let configured = store.configured_server_models();
        assert_eq!(configured.len(), 2);
        let cfg_base = configured
            .iter()
            .find(|m| m.id == "qwen3_tts_1_7b_base_q8_0")
            .unwrap();
        assert_eq!(cfg_base.path, gguf_base);
        assert_eq!(cfg_base.task, "tts");
        assert_eq!(cfg_base.mode, "offline");

        let cfg_vd = configured
            .iter()
            .find(|m| m.id == "qwen3_tts_1_7b_voicedesign_q8_0")
            .unwrap();
        assert_eq!(cfg_vd.task, "vdes");

        // Deleting a model removes its GGUF weight and empty parent folder safely
        let inv_before = store.scan_inventory();
        let vd_entry = inv_before
            .iter()
            .find(|e| e.package_id == "qwen3_tts_1_7b_voicedesign_q8_0")
            .unwrap();
        assert!(vd_entry.is_installed);
        store.delete_model(vd_entry).unwrap();
        assert!(!gguf_vd.exists());
        assert!(gguf_base.exists());
        let inv_after = store.scan_inventory();
        assert!(!inv_after
            .iter()
            .find(|e| e.package_id == "qwen3_tts_1_7b_voicedesign_q8_0")
            .unwrap()
            .is_installed);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scans_real_family_specs_with_tts_core_and_advanced_options() {
        let engine_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.engine/macos-arm64");
        if !engine_dir.join("model_specs/qwen3_tts.json").exists() {
            return;
        }
        let root = std::env::temp_dir().join(format!("takeone-specs-{}", uuid::Uuid::new_v4()));
        let mut paths = TakeOnePaths::isolated(&root);
        paths.engine_directory = engine_dir;

        let store = ModelStore::new(paths);
        let families = store.scan_family_specs();
        let qwen_tts = families.iter().find(|f| f.family == "qwen3_tts").unwrap();
        assert!(qwen_tts.supports_param_panel);
        assert_eq!(qwen_tts.presets.len(), 3);

        let core_names: Vec<&str> = qwen_tts
            .options
            .iter()
            .filter(|o| o.is_core)
            .map(|o| o.name.as_str())
            .collect();
        assert!(core_names.contains(&"temperature"));
        assert!(core_names.contains(&"top_p"));
        assert!(core_names.contains(&"top_k"));
        assert!(core_names.contains(&"repetition_penalty"));
        assert!(core_names.contains(&"mem_saver"));

        let cache_slots = qwen_tts
            .options
            .iter()
            .find(|o| o.name == "voice_prompt_cache_slots")
            .unwrap();
        assert_eq!(cache_slots.default_value, Some(serde_json::json!(8)));
        assert_eq!(cache_slots.recommended_value, Some(serde_json::json!(8)));

        // Internal protocol fields must never leak into user-configurable options
        for forbidden in ["voice_id", "reference_text", "instruct", "seed", "x_vector_only_mode"] {
            assert!(
                !qwen_tts.options.iter().any(|o| o.name == forbidden),
                "internal option {} leaked into UI spec",
                forbidden
            );
        }

        // Non-TTS families remain system-managed
        let asr = families.iter().find(|f| f.family == "qwen3_asr").unwrap();
        assert!(!asr.supports_param_panel);
        assert!(asr.options.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn download_client_sends_user_agent_across_redirects() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let first_line = req.lines().next().unwrap_or("");
                let has_ua = req.lines().any(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower.starts_with("user-agent:")
                        && lower.contains(&ModelStore::DOWNLOAD_USER_AGENT.to_ascii_lowercase())
                });

                if first_line.starts_with("GET /resolve ") {
                    let resp = format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://{}/cdn\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        addr
                    );
                    socket.write_all(resp.as_bytes()).await.unwrap();
                } else if first_line.starts_with("GET /cdn ") && has_ua {
                    let body = b"GGUF_PAYLOAD";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    socket.write_all(resp.as_bytes()).await.unwrap();
                    socket.write_all(body).await.unwrap();
                } else {
                    let resp = "HTTP/1.1 403 Forbidden\r\nX-Tengine-Error: denied by UA ACL = blacklist\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    socket.write_all(resp.as_bytes()).await.unwrap();
                }
            }
        });

        let temp = tempfile::tempdir().unwrap();
        let dest = temp.path().join("model.gguf");
        let client = ModelStore::build_download_client().unwrap();
        let url = format!("http://{}/resolve", addr);
        let mut last_progress = (0u64, None);

        ModelStore::download_url_to_path(&client, &url, &dest, &mut |done, total| {
            last_progress = (done, total);
        })
        .await
        .unwrap();

        server.await.unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"GGUF_PAYLOAD");
        assert_eq!(last_progress, (12, Some(12)));
    }
}
