import { listen } from "@tauri-apps/api/event";
import { Plus, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { backend, isTauriRuntime } from "./api/backend";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { VoiceBank } from "./components/VoiceBank";
import { Workbench } from "./components/Workbench";
import type {
  AppearanceMode,
  BootstrapPayload,
  ThemeAccent,
  VoiceAuditionResult,
  WorkbenchSnapshot,
} from "./types/takeone";

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [activeSection, setActiveSection] = useState<"projects" | "voiceBank">("projects");
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [accent, setAccent] = useState<ThemeAccent>("bear");
  const [appearance, setAppearance] = useState<AppearanceMode>("light");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<"engine" | "pronunciation">("engine");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectScript, setNewProjectScript] = useState(
    "# 开场\n[@旁白] 欢迎来到本期视频，今天我们来实测 TakeOne 本地配音工作台。\n",
  );
  const [isRendering, setIsRendering] = useState(false);
  const [renderingSegId, setRenderingSegId] = useState<string | null>(null);
  const [auditionsByVoice, setAuditionsByVoice] = useState<Record<string, VoiceAuditionResult>>({});
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const runSafe = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      setErrorMessage(null);
      return await fn();
    } catch (err) {
      setErrorMessage(String(err));
      return undefined;
    }
  }, []);

  const loadAll = useCallback(async (preferredProjectId?: string) => {
    try {
      const data = await backend.getBootstrapState();
      setBootstrap(data);
      const savedAccent = data.settings.themeAccent === "things" ? "things" : "bear";
      const savedAppearance = data.settings.appearance === "dark" ? "dark" : "light";
      setAccent(savedAccent);
      setAppearance(savedAppearance);

      const targetId =
        preferredProjectId && data.projects.some((p) => p.id === preferredProjectId)
          ? preferredProjectId
          : data.projects[0]?.id ?? null;

      setSelectedProjectId(targetId);
      if (targetId) {
        const snap = await backend.loadProjectSnapshot(targetId);
        setSnapshot(snap);
      } else {
        setSnapshot(null);
      }
    } catch (err) {
      setErrorMessage(String(err));
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Sync theme, accent, and macOS Tauri vibrancy glass mode attributes onto <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = appearance;
    root.dataset.accent = accent;
    root.dataset.tauri = isTauriRuntime() && bootstrap?.platform === "macos" ? "true" : "false";
  }, [accent, appearance, bootstrap?.platform]);

  // Listen to native Rust file watcher & model download progress events when running in Tauri
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlistenFiles: (() => void) | null = null;
    let unlistenProgress: (() => void) | null = null;
    void listen("project-files-changed", () => {
      if (selectedProjectId) {
        void backend.loadProjectSnapshot(selectedProjectId).then(setSnapshot).catch(() => {});
      }
    }).then((fn) => {
      unlistenFiles = fn;
    });
    void listen<{ packageId: string; downloadedBytes: number; totalBytes?: number | null }>(
      "model-download-progress",
      (ev) => {
        const { packageId, downloadedBytes, totalBytes } = ev.payload;
        const pct =
          totalBytes && totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0;
        setDownloadProgress((prev) => ({ ...prev, [packageId]: pct }));
      },
    ).then((fn) => {
      unlistenProgress = fn;
    });
    return () => {
      unlistenFiles?.();
      unlistenProgress?.();
    };
  }, [selectedProjectId]);

  const refreshProjectsList = useCallback(async () => {
    const data = await backend.getBootstrapState();
    setBootstrap(data);
  }, []);

  const handleSelectProject = useCallback(async (id: string) => {
    setActiveSection("projects");
    setSelectedProjectId(id);
    setNoticeMessage(null);
    try {
      const snap = await backend.loadProjectSnapshot(id);
      setSnapshot(snap);
    } catch (err) {
      setErrorMessage(String(err));
    }
  }, []);

  const handleChangeAccent = useCallback((next: ThemeAccent) => {
    setAccent(next);
    void backend.setThemePreferences(next, undefined).catch(() => {});
  }, []);

  const handleToggleAppearance = useCallback(() => {
    setAppearance((prev) => {
      const next: AppearanceMode = prev === "light" ? "dark" : "light";
      void backend.setThemePreferences(undefined, next).catch(() => {});
      return next;
    });
  }, []);

  const handleRender = useCallback(
    async (onlySegmentId: string | null, forceRetake: boolean) => {
      if (!selectedProjectId) return;
      setIsRendering(true);
      setRenderingSegId(onlySegmentId);
      setErrorMessage(null);
      setNoticeMessage(null);
      try {
        const snap = await backend.renderProject(selectedProjectId, onlySegmentId, forceRetake);
        setSnapshot(snap);
        await refreshProjectsList();
        if (snap.skippedUnmappedSpeakers && snap.skippedUnmappedSpeakers.length > 0) {
          setNoticeMessage(
            `已跳过未绑定音色的角色：${snap.skippedUnmappedSpeakers.join("、")}`,
          );
        }
      } catch (err) {
        setErrorMessage(String(err));
      } finally {
        setIsRendering(false);
        setRenderingSegId(null);
      }
    },
    [selectedProjectId, refreshProjectsList],
  );

  // Global desktop shortcuts: ⌘, (settings), ⌘⇧L (dark/light), ⌥⌘I (inspector), ⌘N (new project), ⌘R (refresh), ⌘⇧R (incremental render)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key === ",") {
        e.preventDefault();
        setSettingsInitialTab("engine");
        setSettingsOpen(true);
      } else if (e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        handleToggleAppearance();
      } else if (e.altKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setInspectorOpen((v) => !v);
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        setNewProjectOpen(true);
      } else if (e.key.toLowerCase() === "r" && e.shiftKey) {
        e.preventDefault();
        void handleRender(null, false);
      } else if (e.key.toLowerCase() === "r" && !e.shiftKey) {
        e.preventDefault();
        void loadAll(selectedProjectId ?? undefined);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleToggleAppearance, handleRender, loadAll, selectedProjectId]);

  if (!bootstrap) {
    return (
      <div className="app-shell" style={{ alignItems: "center", justifyContent: "center" }}>
        <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>正在载入 TakeOne 工作台...</span>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        projects={bootstrap.projects}
        activeSection={activeSection}
        selectedProjectId={selectedProjectId}
        voiceCount={bootstrap.voices.length}
        engineStatus={bootstrap.engineStatus}
        onSelectProject={(id) => void handleSelectProject(id)}
        onSelectVoiceBank={() => setActiveSection("voiceBank")}
        onNewProject={() => setNewProjectOpen(true)}
        onMountExternal={async () => {
          const dir = await backend.pickDirectory("选择外部 TakeOne 项目目录");
          if (!dir) return;
          try {
            const snap = await backend.mountExternalProject(dir);
            await refreshProjectsList();
            setActiveSection("projects");
            setSelectedProjectId(snap.config.id);
            setSnapshot(snap);
          } catch (err) {
            setErrorMessage(String(err));
          }
        }}
        onOpenSettings={() => {
          setSettingsInitialTab("engine");
          setSettingsOpen(true);
        }}
      />

      <main className="main-surface">
        {errorMessage && (
          <div className="error-banner" data-testid="error-banner">
            <span>{errorMessage}</span>
            <button className="icon-mini-btn" onClick={() => setErrorMessage(null)}>
              <X size={13} />
            </button>
          </div>
        )}

        {noticeMessage && (
          <div className="notice-banner" data-testid="notice-banner">
            <span>{noticeMessage}</span>
            <button className="icon-mini-btn" onClick={() => setNoticeMessage(null)}>
              <X size={13} />
            </button>
          </div>
        )}

        {activeSection === "voiceBank" ? (
          <VoiceBank
            voices={bootstrap.voices}
            pronunciation={bootstrap.settings.pronunciation}
            accent={accent}
            appearance={appearance}
            auditionsByVoice={auditionsByVoice}
            onChangeAccent={handleChangeAccent}
            onToggleAppearance={handleToggleAppearance}
            onAudition={async (voiceId, text) => {
              const res = await runSafe(() => backend.synthesizeVoiceAudition(voiceId, text));
              if (res) {
                setAuditionsByVoice((prev) => ({ ...prev, [voiceId]: res }));
              }
              return res;
            }}
            onReadAudioDataUrl={(audioPath) => backend.readAudioDataUrl(audioPath)}
            onFreezeDesigned={async (params) => {
              await runSafe(async () => {
                await backend.freezeDesignedVoice(params);
                await refreshProjectsList();
              });
            }}
            onAddPreset={async (params) => {
              await runSafe(async () => {
                await backend.addPresetVoice(params);
                await refreshProjectsList();
              });
            }}
            onAddCloned={async (params) => {
              const created = await runSafe(async () => {
                const v = await backend.addClonedVoice(params);
                await refreshProjectsList();
                return v;
              });
              return created;
            }}
            onPickAudioFile={() => backend.pickAudioFile("选择用于克隆的人声母带音频")}
            onInspectAudioFile={(audioPath) => backend.inspectAudioFile(audioPath)}
            onInspectVoiceReference={(voiceId) => backend.inspectVoiceReference(voiceId)}
            onTranscribeAudioFile={(audioPath, trimStartMs, trimEndMs) =>
              backend.transcribeAudioFile(audioPath, trimStartMs, trimEndMs)
            }
            onAddDesigned={async (params) => {
              await runSafe(async () => {
                await backend.addDesignedVoice(params);
                await refreshProjectsList();
              });
            }}
            onDeleteVoice={async (voiceId) => {
              await runSafe(async () => {
                await backend.deleteVoice(voiceId);
                await refreshProjectsList();
                if (selectedProjectId) {
                  const snap = await backend.loadProjectSnapshot(selectedProjectId);
                  setSnapshot(snap);
                }
              });
            }}
          />
        ) : snapshot ? (
          <Workbench
            snapshot={snapshot}
            voices={bootstrap.voices}
            globalAutoRules={bootstrap.settings.pronunciation.autoRules}
            accent={accent}
            appearance={appearance}
            inspectorOpen={inspectorOpen}
            isRendering={isRendering}
            renderingSegId={renderingSegId}
            onChangeAccent={handleChangeAccent}
            onToggleAppearance={handleToggleAppearance}
            onToggleInspector={() => setInspectorOpen((v) => !v)}
            onSaveRawScript={async (raw) => {
              const snap = await runSafe(() => backend.saveRawScript(snapshot.config.id, raw));
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onUpdateSegment={async (params) => {
              const snap = await runSafe(() =>
                backend.updateSegment({ projectId: snapshot.config.id, ...params }),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onAddSegment={async (speaker, spokenText) => {
              const snap = await runSafe(() =>
                backend.addSegment(snapshot.config.id, speaker, spokenText),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onDeleteSegment={async (segmentId) => {
              const snap = await runSafe(() =>
                backend.deleteSegment(snapshot.config.id, segmentId),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onUpsertCastAssignment={async (params) => {
              const snap = await runSafe(() =>
                backend.upsertCastAssignment({ projectId: snapshot.config.id, ...params }),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
              return Boolean(snap);
            }}
            onRenameSpeaker={async (oldSpeaker, newSpeaker) => {
              const snap = await runSafe(() =>
                backend.renameSpeaker({ projectId: snapshot.config.id, oldSpeaker, newSpeaker }),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
              return Boolean(snap);
            }}
            onDeleteSpeaker={async (speaker) => {
              const snap = await runSafe(() =>
                backend.deleteSpeaker(snapshot.config.id, speaker),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
              return Boolean(snap);
            }}
            onSelectTake={async (segmentId, takeId) => {
              const snap = await backend.selectTake(snapshot.config.id, segmentId, takeId);
              setSnapshot(snap);
              await refreshProjectsList();
            }}
            onDeleteTake={async (segmentId, takeId) => {
              const snap = await runSafe(() => backend.deleteTake(snapshot.config.id, segmentId, takeId));
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onApplyInlineOverride={async (segmentId, span, newSpoken) => {
              const snap = await runSafe(() =>
                backend.applyInlineOverride(snapshot.config.id, segmentId, span, newSpoken),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onApplyInlineOverrideRange={async (segmentId, displayCharStart, displayCharEnd, newSpoken) => {
              const snap = await runSafe(() =>
                backend.applyInlineOverrideRange(
                  snapshot.config.id,
                  segmentId,
                  displayCharStart,
                  displayCharEnd,
                  newSpoken,
                ),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onRemoveInlineOverride={async (segmentId, span) => {
              const snap = await runSafe(() =>
                backend.removeInlineOverride(snapshot.config.id, segmentId, span),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onAddProjectPronunciationEntry={async (term, spoken, note) => {
              const snap = await runSafe(() =>
                backend.addProjectPronunciationEntry(snapshot.config.id, term, spoken, note),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onDeleteProjectPronunciationEntry={async (entryId) => {
              const snap = await runSafe(() =>
                backend.deleteProjectPronunciationEntry(snapshot.config.id, entryId),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onUpdateProjectPronunciationRules={async (autoRulesOverride) => {
              const snap = await runSafe(() =>
                backend.updateProjectPronunciationRules(snapshot.config.id, autoRulesOverride),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onPromoteProjectPronunciationEntry={async (entryId) => {
              const res = await runSafe(() =>
                backend.promoteProjectPronunciationEntry(snapshot.config.id, entryId),
              );
              if (res) {
                setBootstrap((prev) => (prev ? { ...prev, settings: res.settings } : prev));
                setSnapshot(res.snapshot);
                await refreshProjectsList();
              }
            }}
            onAddGlobalPronunciation={async (term, spoken) => {
              const updatedSettings = await runSafe(() => backend.addPronunciationEntry(term, spoken));
              if (!updatedSettings) return;
              setBootstrap((prev) => (prev ? { ...prev, settings: updatedSettings } : prev));
              const snap = await backend.loadProjectSnapshot(snapshot.config.id);
              setSnapshot(snap);
              await refreshProjectsList();
            }}
            onRender={handleRender}
            onExport={(stemMode, mastering) => backend.exportProject(snapshot.config.id, stemMode, mastering)}
            onReadAudioDataUrl={(audioPath) => backend.readAudioDataUrl(audioPath)}
            onRevealPath={(path) => backend.revealPath(path)}
          />
        ) : (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>欢迎使用 TakeOne</div>
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>新建一个配音项目开始本地配音工作流</div>
            <button className="btn-primary" onClick={() => setNewProjectOpen(true)}>
              <Plus size={13} /> 新建配音项目
            </button>
          </div>
        )}
      </main>

      {settingsOpen && (
        <SettingsModal
          initialTab={settingsInitialTab}
          settings={bootstrap.settings}
          engineStatus={bootstrap.engineStatus}
          models={bootstrap.models}
          modelFamilies={bootstrap.modelFamilies}
          modelsDirectory={bootstrap.modelsDirectory}
          accent={accent}
          appearance={appearance}
          downloadProgress={downloadProgress}
          onClose={() => setSettingsOpen(false)}
          onChangeAccent={handleChangeAccent}
          onToggleAppearance={handleToggleAppearance}
          onRefreshEngine={async () => {
            const st = await backend.refreshEngineStatus();
            setBootstrap((prev) => (prev ? { ...prev, engineStatus: st } : prev));
          }}
          onUnloadModels={async () => {
            await backend.unloadAllModels();
            const st = await backend.refreshEngineStatus();
            setBootstrap((prev) => (prev ? { ...prev, engineStatus: st } : prev));
          }}
          onStopEngine={async () => {
            const st = await backend.stopEngine();
            setBootstrap((prev) => (prev ? { ...prev, engineStatus: st } : prev));
          }}
          onRestartEngine={async () => {
            const st = await runSafe(() => backend.restartEngine());
            if (st) {
              setBootstrap((prev) => (prev ? { ...prev, engineStatus: st } : prev));
            }
            return Boolean(st);
          }}
          onUpdateModelFamilyParams={async (family, params) => {
            const res = await runSafe(() => backend.updateModelFamilyParams(family, params));
            if (res) {
              setBootstrap((prev) => (prev ? { ...prev, settings: res.settings } : prev));
            }
            return res;
          }}
          onResetModelFamilyParams={async (family) => {
            const res = await runSafe(() => backend.resetModelFamilyParams(family));
            if (res) {
              setBootstrap((prev) => (prev ? { ...prev, settings: res.settings } : prev));
            }
            return res;
          }}
          onChangeMirror={async (mirror) => {
            const updated = await backend.setDownloadMirror(mirror);
            setBootstrap((prev) => (prev ? { ...prev, settings: updated } : prev));
          }}
          onPickModelsDir={async () => {
            const dir = await backend.pickDirectory("选择本地模型存储目录");
            if (!dir) return;
            const next = await backend.setModelsDirectory(dir);
            setBootstrap(next);
          }}
          onRevealModelsDir={() => void backend.revealPath(bootstrap.modelsDirectory)}
          onRevealPath={(p) => void backend.revealPath(p)}
          onDownloadModel={async (family, packageId) => {
            setDownloadProgress((prev) => ({ ...prev, [packageId]: 1 }));
            try {
              const models = await runSafe(() => backend.downloadModel(family, packageId));
              if (models) {
                setBootstrap((prev) => (prev ? { ...prev, models } : prev));
              }
            } finally {
              setDownloadProgress((prev) => {
                const next = { ...prev };
                delete next[packageId];
                return next;
              });
            }
          }}
          onDeleteModel={async (family, packageId) => {
            const models = await runSafe(() => backend.deleteModel(family, packageId));
            if (models) {
              setBootstrap((prev) => (prev ? { ...prev, models } : prev));
            }
          }}
          onUpdateRules={async (rules) => {
            const updated = await backend.updatePronunciationRules(rules);
            setBootstrap((prev) => (prev ? { ...prev, settings: updated } : prev));
            if (selectedProjectId) {
              const snap = await backend.loadProjectSnapshot(selectedProjectId);
              setSnapshot(snap);
            }
          }}
          onAddEntry={async (term, spoken, note) => {
            const updated = await backend.addPronunciationEntry(term, spoken, note);
            setBootstrap((prev) => (prev ? { ...prev, settings: updated } : prev));
            if (selectedProjectId) {
              const snap = await backend.loadProjectSnapshot(selectedProjectId);
              setSnapshot(snap);
            }
          }}
          onDeleteEntry={async (id) => {
            const updated = await backend.deletePronunciationEntry(id);
            setBootstrap((prev) => (prev ? { ...prev, settings: updated } : prev));
            if (selectedProjectId) {
              const snap = await backend.loadProjectSnapshot(selectedProjectId);
              setSnapshot(snap);
            }
          }}
        />
      )}

      {newProjectOpen && (
        <div className="modal-backdrop" onClick={() => setNewProjectOpen(false)} data-testid="new-project-modal">
          <div className="modal-card" style={{ width: 460, padding: 18, gap: 12 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title-row">
              <span style={{ fontSize: 14.5 }}>新建配音项目</span>
              <button className="icon-mini-btn" onClick={() => setNewProjectOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <input
              className="field-input"
              placeholder="项目名称（如 第 15 期 · 产品评测）"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              autoFocus
              data-testid="new-project-name-input"
            />
            <textarea
              className="field-input"
              rows={5}
              style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, lineHeight: 1.6 }}
              value={newProjectScript}
              onChange={(e) => setNewProjectScript(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn-secondary" onClick={() => setNewProjectOpen(false)}>
                取消
              </button>
              <button
                className="btn-primary"
                disabled={!newProjectName.trim()}
                onClick={async () => {
                  const snap = await runSafe(() =>
                    backend.createProject({
                      name: newProjectName.trim(),
                      defaultVoiceId: bootstrap.voices[0]?.id ?? "serena-studio",
                      initialScript: newProjectScript,
                    }),
                  );
                  if (!snap) return;
                  await refreshProjectsList();
                  setActiveSection("projects");
                  setSelectedProjectId(snap.config.id);
                  setSnapshot(snap);
                  setNewProjectName("");
                  setNewProjectOpen(false);
                }}
                data-testid="new-project-submit-btn"
              >
                创建项目
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
