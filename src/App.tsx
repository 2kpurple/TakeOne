import { listen } from "@tauri-apps/api/event";
import { FileUp, Plus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { backend, isTauriRuntime } from "./api/backend";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { TextImportModal } from "./components/TextImportModal";
import { VoiceBank } from "./components/VoiceBank";
import { Workbench } from "./components/Workbench";
import { renderQueueReducer, type RenderQueueMap } from "./state/renderQueueReducer";
import type {
  AppearanceMode,
  BootstrapPayload,
  RenderEnqueueMode,
  SettingsTab,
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
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("engine");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectScript, setNewProjectScript] = useState(
    "# 开场\n[@旁白] 欢迎来到本期视频，今天我们来实测 TakeOne 本地配音工作台。\n",
  );
  const [textImportState, setTextImportState] = useState<{
    mode: "create" | "workbench";
    initialFilePath?: string | null;
  } | null>(null);
  const [queueByProject, dispatchQueue] = useReducer(
    renderQueueReducer,
    undefined,
    (): RenderQueueMap => new Map(),
  );
  const selectedProjectIdRef = useRef<string | null>(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;
  const queueByProjectRef = useRef<RenderQueueMap>(queueByProject);
  queueByProjectRef.current = queueByProject;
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
        const [snap, queueState] = await Promise.all([
          backend.loadProjectSnapshot(targetId),
          backend.getRenderQueueState(targetId),
        ]);
        setSnapshot(snap);
        dispatchQueue({ type: "QUEUE_UPDATED", state: queueState });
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

  const refreshProjectsList = useCallback(async () => {
    const data = await backend.getBootstrapState();
    setBootstrap(data);
  }, []);

  // Listen to native Rust file watcher & model download progress events when running in Tauri
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlistenFiles: (() => void) | null = null;
    let unlistenProgress: (() => void) | null = null;
    void listen("project-files-changed", () => {
      if (cancelled) return;
      const pid = selectedProjectIdRef.current;
      if (pid) {
        void backend
          .loadProjectSnapshot(pid)
          .then((snap) => {
            if (!cancelled && selectedProjectIdRef.current === pid) {
              setSnapshot(snap);
            }
          })
          .catch(() => {});
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenFiles = fn;
    });
    void listen<{ packageId: string; downloadedBytes: number; totalBytes?: number | null }>(
      "model-download-progress",
      (ev) => {
        if (cancelled) return;
        const { packageId, downloadedBytes, totalBytes } = ev.payload;
        const pct =
          totalBytes && totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0;
        setDownloadProgress((prev) => ({ ...prev, [packageId]: pct }));
      },
    ).then((fn) => {
      if (cancelled) fn();
      else unlistenProgress = fn;
    });
    return () => {
      cancelled = true;
      unlistenFiles?.();
      unlistenProgress?.();
    };
  }, []);

  useEffect(() => {
    return backend.subscribeRenderEvents((ev) => {
      if (ev.type === "queueUpdated") {
        dispatchQueue({ type: "QUEUE_UPDATED", state: ev.state });
      } else if (ev.type === "snapshotUpdated") {
        if (ev.projectID === selectedProjectIdRef.current) {
          const currentQueue = queueByProjectRef.current.get(ev.projectID);
          if (!currentQueue || ev.generation >= currentQueue.generation) {
            setSnapshot(ev.snapshot);
          }
        }
      } else if (ev.type === "runCompleted") {
        dispatchQueue({
          type: "RUN_COMPLETED",
          projectID: ev.projectID,
          generation: ev.generation,
          error: ev.error,
        });
        void refreshProjectsList().catch(() => {});
        if (ev.projectID === selectedProjectIdRef.current) {
          if (ev.error) {
            setErrorMessage(ev.error);
          } else if (ev.skippedUnmappedSpeakers.length > 0) {
            setNoticeMessage(
              `已跳过未绑定音色的角色：${ev.skippedUnmappedSpeakers.join("、")}`,
            );
          }
        }
      }
    });
  }, [refreshProjectsList]);

  const handleSelectProject = useCallback(async (id: string) => {
    setActiveSection("projects");
    setSelectedProjectId(id);
    setNoticeMessage(null);
    try {
      const [snap, queueState] = await Promise.all([
        backend.loadProjectSnapshot(id),
        backend.getRenderQueueState(id),
      ]);
      setSnapshot(snap);
      dispatchQueue({ type: "QUEUE_UPDATED", state: queueState });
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
      setErrorMessage(null);
      setNoticeMessage(null);
      try {
        const mode: RenderEnqueueMode = onlySegmentId
          ? { mode: "singleSegment", segmentId: onlySegmentId, forceRetake }
          : { mode: "batchIncremental" };
        const res = await backend.enqueueRender(selectedProjectId, mode);
        dispatchQueue({ type: "QUEUE_UPDATED", state: res.queue });
        if (res.enqueuedSegmentIds.length === 0 && res.skippedUnmappedSpeakers.length > 0) {
          setNoticeMessage(
            `已跳过未绑定音色的角色：${res.skippedUnmappedSpeakers.join("、")}`,
          );
        }
      } catch (err) {
        setErrorMessage(String(err));
      }
    },
    [selectedProjectId],
  );

  const handleCancelQueuedSegment = useCallback(
    async (segmentId: string) => {
      if (!selectedProjectId) return;
      try {
        const nextQueue = await backend.cancelQueuedSegment(selectedProjectId, segmentId);
        dispatchQueue({ type: "QUEUE_UPDATED", state: nextQueue });
      } catch (err) {
        setErrorMessage(String(err));
      }
    },
    [selectedProjectId],
  );

  const handleStopRenderQueue = useCallback(async () => {
    if (!selectedProjectId) return;
    try {
      const nextQueue = await backend.stopRenderQueue(selectedProjectId);
      dispatchQueue({ type: "QUEUE_UPDATED", state: nextQueue });
    } catch (err) {
      setErrorMessage(String(err));
    }
  }, [selectedProjectId]);

  const hasAlignerModel = useMemo(
    () => bootstrap?.models.some((m) => m.family === "qwen3_forced_aligner" && m.isInstalled) ?? false,
    [bootstrap?.models],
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
            models={bootstrap.models}
            pronunciation={bootstrap.settings.pronunciation}
            settingsOpen={settingsOpen}
            auditionsByVoice={auditionsByVoice}
            onOpenModelsSettings={() => {
              setSettingsInitialTab("models");
              setSettingsOpen(true);
            }}
            onAudition={async (voiceId, text) => {
              const res = await runSafe(() => backend.synthesizeVoiceAudition(voiceId, text));
              if (res) {
                setAuditionsByVoice((prev) => ({ ...prev, [voiceId]: res }));
              }
              return res;
            }}
            onAuditionDesign={(params) => runSafe(() => backend.auditionVoiceDesign(params))}
            onReadAudioDataUrl={(audioPath) => backend.readAudioDataUrl(audioPath)}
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
            inspectorOpen={inspectorOpen}
            projectQueue={selectedProjectId ? queueByProject.get(selectedProjectId) : undefined}
            hasAlignerModel={hasAlignerModel}
            onToggleInspector={() => setInspectorOpen((v) => !v)}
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
            onInsertOrSplitSegment={async (params) => {
              const res = await runSafe(() =>
                backend.insertOrSplitSegment({ projectId: snapshot.config.id, ...params }),
              );
              if (!res) return null;
              setSnapshot(res.snapshot);
              await refreshProjectsList();
              return res.insertedSegmentId;
            }}
            onInsertSegmentAfterBlock={async (params) => {
              const res = await runSafe(() =>
                backend.insertSegmentAfterBlock({ projectId: snapshot.config.id, ...params }),
              );
              if (!res) return null;
              setSnapshot(res.snapshot);
              await refreshProjectsList();
              return res.insertedSegmentId;
            }}
            onAddHeading={async (title, afterBlockId) => {
              const res = await runSafe(() =>
                backend.addHeading({ projectId: snapshot.config.id, title, afterBlockId }),
              );
              if (!res) return null;
              setSnapshot(res.snapshot);
              await refreshProjectsList();
              return res.insertedSegmentId;
            }}
            onUpdateHeading={async (headingId, title) => {
              const snap = await runSafe(() =>
                backend.updateHeading({ projectId: snapshot.config.id, headingId, title }),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onDeleteHeading={async (headingId) => {
              const snap = await runSafe(() =>
                backend.deleteHeading(snapshot.config.id, headingId),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onMoveBlock={async (blockId, direction) => {
              const snap = await runSafe(() =>
                backend.moveBlock({ projectId: snapshot.config.id, blockId, direction }),
              );
              if (snap) {
                setSnapshot(snap);
                await refreshProjectsList();
              }
            }}
            onMergeSegmentWithPrevious={async (segmentId) => {
              const res = await runSafe(() =>
                backend.mergeSegmentWithPrevious(snapshot.config.id, segmentId),
              );
              if (!res) return null;
              setSnapshot(res.snapshot);
              await refreshProjectsList();
              return { targetSegmentId: res.targetSegmentId, cursorOffset: res.cursorOffset };
            }}
            onConvertSegmentToHeading={async (segmentId, title) => {
              const res = await runSafe(() =>
                backend.convertSegmentToHeading({ projectId: snapshot.config.id, segmentId, title }),
              );
              if (!res) return null;
              setSnapshot(res.snapshot);
              await refreshProjectsList();
              return res.insertedSegmentId;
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
            onCancelQueuedSegment={handleCancelQueuedSegment}
            onStopRenderQueue={handleStopRenderQueue}
            onExport={(stemMode, mastering) => backend.exportProject(snapshot.config.id, stemMode, mastering)}
            onReadAudioDataUrl={(audioPath) => backend.readAudioDataUrl(audioPath)}
            onRevealPath={(path) => backend.revealPath(path)}
            onOpenTextImport={(initialFilePath) =>
              setTextImportState({ mode: "workbench", initialFilePath })
            }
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
          onUpdateAiSettings={async (ai) => {
            const updated = await backend.updateAiSettings(ai);
            setBootstrap((prev) => (prev ? { ...prev, settings: updated } : prev));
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
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setNewProjectOpen(false);
                  setTextImportState({ mode: "create", initialFilePath: null });
                }}
                data-testid="new-project-import-btn"
              >
                <FileUp size={13} />
                <span>从文本/字幕导入…</span>
              </button>
              <div style={{ display: "flex", gap: 8 }}>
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
        </div>
      )}

      {textImportState && (
        <TextImportModal
          mode={textImportState.mode}
          projectId={textImportState.mode === "workbench" ? snapshot?.config.id : undefined}
          existingSpeakers={
            textImportState.mode === "workbench" && snapshot
              ? Array.from(
                  new Set([
                    snapshot.config.defaultSpeaker,
                    ...Object.keys(snapshot.config.cast),
                  ]),
                )
              : []
          }
          hasExistingSegments={
            textImportState.mode === "workbench" && Boolean(snapshot && snapshot.cards.length > 0)
          }
          voices={bootstrap.voices}
          settings={bootstrap.settings}
          initialFilePath={textImportState.initialFilePath}
          onClose={() => setTextImportState(null)}
          onOpenAiSettings={() => {
            setTextImportState(null);
            setSettingsInitialTab("ai");
            setSettingsOpen(true);
          }}
          onApplied={async (snap) => {
            setActiveSection("projects");
            setSelectedProjectId(snap.config.id);
            setSnapshot(snap);
            await refreshProjectsList();
          }}
        />
      )}
    </div>
  );
}

export default App;
