use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::domain::{CoreError, CoreResult, ModelDownloadMirror, Qwen3TtsVariant};
use crate::engine::ConfiguredServerModel;
use crate::store::paths::TakeOnePaths;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelSet {
    pub base_tts: Option<String>,
    pub custom_voice_tts: Option<String>,
    pub voice_design_tts: Option<String>,
    pub asr: Option<String>,
    pub aligner: Option<String>,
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
                if !matches!(
                    family.as_str(),
                    "qwen3_tts" | "qwen3_asr" | "qwen3_forced_aligner"
                ) {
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
        let pick = |family: &str, variant: Option<Qwen3TtsVariant>| -> Option<String> {
            let matching: Vec<&ModelInventoryEntry> = inventory
                .iter()
                .filter(|e| e.is_installed && e.family == family && e.qwen3_variant == variant)
                .collect();
            matching
                .iter()
                .find(|e| e.is_default)
                .or_else(|| matching.first())
                .map(|e| e.package_id.clone())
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

        let client = Client::new();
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
            if let Some(parent) = dest_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let part_path = PathBuf::from(format!("{}.part", dest_path.display()));
            let existing = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

            let mut req = client.get(&url);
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
                    .get(&url)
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

            fs::rename(&part_path, &dest_path)?;
        }

        primary_dest.ok_or_else(|| CoreError::Network("模型文件列表为空".into()))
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

        let _ = fs::remove_dir_all(&root);
    }
}
