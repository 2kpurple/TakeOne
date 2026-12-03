use fs2::FileExt;
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::domain::{CoreError, CoreResult, TakeOneSettings};

/// RAII exclusive advisory file lock (`flock` / `LockFileEx`) that automatically unlocks on Drop.
pub struct ExclusiveFileLock {
    file: File,
}

impl ExclusiveFileLock {
    pub fn acquire_sync(lock_path: &Path, timeout: Duration) -> CoreResult<Self> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(lock_path)?;
        let deadline = Instant::now() + timeout;
        loop {
            match file.try_lock_exclusive() {
                Ok(()) => return Ok(Self { file }),
                Err(_) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(e) => {
                    return Err(CoreError::Io(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        format!("获取文件锁超时 ({}): {}", lock_path.display(), e),
                    )));
                }
            }
        }
    }

    pub async fn acquire_async(lock_path: &Path, timeout: Duration) -> CoreResult<Self> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(lock_path)?;
        let deadline = Instant::now() + timeout;
        loop {
            match file.try_lock_exclusive() {
                Ok(()) => return Ok(Self { file }),
                Err(_) if Instant::now() < deadline => {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
                Err(e) => {
                    return Err(CoreError::Io(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        format!("获取文件锁超时 ({}): {}", lock_path.display(), e),
                    )));
                }
            }
        }
    }
}

impl Drop for ExclusiveFileLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

#[derive(Debug, Clone)]
pub struct TakeOnePaths {
    pub projects_directory: PathBuf,
    pub app_support_directory: PathBuf,
    pub default_models_directory: PathBuf,
    pub models_directory: PathBuf,
    pub voices_directory: PathBuf,
    pub runtime_directory: PathBuf,
    pub bookmarks_file: PathBuf,
    pub settings_file: PathBuf,
    pub engine_directory: PathBuf,
}

impl TakeOnePaths {
    pub fn resolve() -> Self {
        let env_dir = |key: &str| -> Option<PathBuf> {
            std::env::var(key)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .map(|s| expand_tilde(&s))
        };

        // Keep multi-GB models out of Windows Roaming AppData by using data_local_dir on Windows,
        // while preserving ~/Library/Application Support/TakeOne on macOS.
        let default_app_support = {
            #[cfg(target_os = "windows")]
            {
                dirs::data_local_dir()
                    .or_else(dirs::data_dir)
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("TakeOne")
            }
            #[cfg(not(target_os = "windows"))]
            {
                dirs::data_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("TakeOne")
            }
        };
        let app_support = env_dir("TAKEONE_HOME").unwrap_or(default_app_support);

        // Preserve ~/TakeOne/Projects on macOS/Linux for 100% compatibility with existing CLI/Swift projects.
        let default_projects_dir = dirs::home_dir()
            .map(|h| h.join("TakeOne").join("Projects"))
            .or_else(|| dirs::document_dir().map(|d| d.join("TakeOne").join("Projects")))
            .unwrap_or_else(|| app_support.join("projects"));
        let projects_dir = env_dir("TAKEONE_PROJECTS_DIR").unwrap_or(default_projects_dir);

        let default_models_dir = app_support.join("models");
        let settings_file = app_support.join("settings.json");
        let settings = Self::load_settings(&settings_file);

        let models_dir = env_dir("TAKEONE_MODELS_DIR")
            .or_else(|| {
                settings
                    .models_directory_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(expand_tilde)
            })
            .unwrap_or_else(|| default_models_dir.clone());

        let engine_dir = Self::discover_engine_directory(&app_support);

        Self {
            projects_directory: projects_dir,
            voices_directory: app_support.join("voices"),
            runtime_directory: app_support.join("runtime"),
            bookmarks_file: app_support.join("bookmarks.json"),
            settings_file,
            default_models_directory: default_models_dir,
            models_directory: models_dir,
            app_support_directory: app_support,
            engine_directory: engine_dir,
        }
    }

    pub fn isolated(root: &Path) -> Self {
        let app_support = root.join("app-support");
        let models_dir = app_support.join("models");
        Self {
            projects_directory: root.join("projects"),
            voices_directory: app_support.join("voices"),
            runtime_directory: app_support.join("runtime"),
            bookmarks_file: app_support.join("bookmarks.json"),
            settings_file: app_support.join("settings.json"),
            default_models_directory: models_dir.clone(),
            models_directory: models_dir,
            app_support_directory: app_support,
            engine_directory: root.join("engine"),
        }
    }

    pub fn is_custom_models_directory(&self) -> bool {
        self.models_directory != self.default_models_directory
    }

    pub fn ensure_directories(&self) -> CoreResult<()> {
        fs::create_dir_all(&self.projects_directory)?;
        fs::create_dir_all(&self.app_support_directory)?;
        fs::create_dir_all(&self.models_directory)?;
        fs::create_dir_all(&self.voices_directory)?;
        fs::create_dir_all(&self.runtime_directory)?;
        Ok(())
    }

    pub fn load_settings(path: &Path) -> TakeOneSettings {
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<TakeOneSettings>(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_settings(settings: &TakeOneSettings, path: &Path) -> CoreResult<()> {
        let lock_path = path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(".settings.lock");
        let _lock = ExclusiveFileLock::acquire_sync(&lock_path, Duration::from_secs(10))?;
        atomic_write_json(path, settings)
    }

    fn discover_engine_directory(app_support: &Path) -> PathBuf {
        if let Ok(env_dir) = std::env::var("TAKEONE_ENGINE_DIR") {
            let trimmed = env_dir.trim();
            if !trimmed.is_empty() {
                return expand_tilde(trimmed);
            }
        }

        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        let platform_subdir = "macos-arm64";
        #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
        let platform_subdir = "macos-x64";
        #[cfg(target_os = "windows")]
        let platform_subdir = "windows-x64";
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let platform_subdir = "linux-x64";

        #[cfg(target_os = "windows")]
        let bin_name = "audiocpp_server.exe";
        #[cfg(not(target_os = "windows"))]
        let bin_name = "audiocpp_server";

        let mut candidates = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("engines").join(platform_subdir));
                if let Some(contents) = dir.parent() {
                    candidates.push(contents.join("Resources").join("engines").join(platform_subdir));
                }
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join(".engine").join(platform_subdir));
            if let Some(parent) = cwd.parent() {
                candidates.push(parent.join(".engine").join(platform_subdir));
                if let Some(grand) = parent.parent() {
                    candidates.push(grand.join(".engine").join(platform_subdir));
                }
            }
        }
        candidates.push(app_support.join("engines").join(platform_subdir));

        // Prefer a directory that actually contains the server binary
        for candidate in &candidates {
            if candidate.join(bin_name).is_file() {
                return candidate.clone();
            }
        }
        for candidate in &candidates {
            if candidate.join("model_specs").is_dir() {
                return candidate.clone();
            }
        }
        app_support.join("engines").join(platform_subdir)
    }
}

fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> CoreResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

pub fn atomic_write_json<T: serde::Serialize>(path: &Path, value: &T) -> CoreResult<()> {
    let bytes = serde_json::to_vec_pretty(value)?;
    atomic_write_bytes(path, &bytes)
}
