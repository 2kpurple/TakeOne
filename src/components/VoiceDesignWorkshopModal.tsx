import {
  AlertTriangle,
  ArrowRight,
  AudioWaveform,
  Loader2,
  Pause,
  Play,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { analyzePronunciationLocal, isTauriRuntime } from "../api/backend";
import type {
  ModelInventoryEntry,
  PronunciationConfig,
  VoiceDesignAuditionResult,
  VoiceProfile,
} from "../types/takeone";
import {
  createInitialWorkshopState,
  type DesignCandidateTake,
  type VoiceDesignWorkshopDraft,
  voiceDesignWorkshopReducer,
} from "./voiceDesignWorkshopReducer";

export interface VoiceDesignWorkshopModalProps {
  isOpen: boolean;
  initialDraft?: VoiceDesignWorkshopDraft | null;
  models: ModelInventoryEntry[];
  pronunciation: PronunciationConfig;
  isTopmost: boolean;
  auditionPresets: ReadonlyArray<{ label: string; text: string }>;
  onClose: () => void;
  onOpenModelsSettings: () => void;
  onAuditionDesign: (params: {
    instruct: string;
    text: string;
    language?: string | null;
    speed?: number | null;
  }) => Promise<VoiceDesignAuditionResult | undefined>;
  onReadAudioDataUrl: (audioPath: string) => Promise<string>;
  onAddCloned: (params: {
    id: string;
    displayName: string;
    sourceAudioPath: string;
    referenceText: string;
    designInstruct?: string | null;
    language?: string | null;
  }) => Promise<VoiceProfile | undefined>;
  onSavedVoice: (voice: VoiceProfile) => void;
}

const LANGUAGE_OPTIONS = [
  { value: "zh", label: "中文 (zh)" },
  { value: "en", label: "英文 (en)" },
  { value: "ja", label: "日文 (ja)" },
  { value: "ko", label: "韩文 (ko)" },
];

export function VoiceDesignWorkshopModal({
  isOpen,
  initialDraft,
  models,
  pronunciation,
  isTopmost,
  auditionPresets,
  onClose,
  onOpenModelsSettings,
  onAuditionDesign,
  onReadAudioDataUrl,
  onAddCloned,
  onSavedVoice,
}: VoiceDesignWorkshopModalProps) {
  const defaultText = auditionPresets[0]?.text ?? "欢迎回来，今天我们来试听这段全新的定制声音。";
  const [state, dispatch] = useReducer(
    voiceDesignWorkshopReducer,
    undefined,
    () => createInitialWorkshopState(initialDraft ?? undefined, defaultText),
  );

  const sessionSeqRef = useRef(state.sessionSeq);
  sessionSeqRef.current = state.sessionSeq;

  const takeCounterRef = useRef(1);
  const playSeqRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const wasOpenRef = useRef(isOpen);

  const stopPlayback = useCallback(() => {
    playSeqRef.current += 1;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    dispatch({ type: "PLAYBACK_STOPPED" });
  }, []);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      stopPlayback();
      takeCounterRef.current = 1;
      dispatch({
        type: "RESET_SESSION",
        initial: initialDraft ?? undefined,
        defaultText,
      });
    } else if (!isOpen && wasOpenRef.current) {
      stopPlayback();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, initialDraft, defaultText, stopPlayback]);

  useEffect(() => () => stopPlayback(), [stopPlayback]);

  useEffect(() => {
    if (!isOpen || !isTopmost) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      stopPlayback();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isTopmost, stopPlayback, onClose]);

  const hasVoiceDesignModel = useMemo(
    () =>
      models.some(
        (m) => m.family === "qwen3_tts" && m.qwen3Variant === "voiceDesign" && m.isInstalled,
      ),
    [models],
  );

  const hasBaseModel = useMemo(
    () => models.some((m) => m.family === "qwen3_tts" && m.qwen3Variant === "base" && m.isInstalled),
    [models],
  );

  const pronunciationPreview = useMemo(
    () => analyzePronunciationLocal(state.text, pronunciation).spokenText,
    [state.text, pronunciation],
  );

  const selectedTake = useMemo(
    () => state.candidates.find((c) => c.takeId === state.selectedTakeId) ?? null,
    [state.candidates, state.selectedTakeId],
  );

  const startTakePlayback = useCallback(
    async (takeId: string, audioPath: string, durationMs: number, seekFraction?: number) => {
      stopPlayback();
      const seq = ++playSeqRef.current;
      const startFrac = seekFraction !== undefined ? Math.max(0, Math.min(1, seekFraction)) : 0;
      dispatch({ type: "PLAYBACK_STARTED", takeId, progress: startFrac });

      if (isTauriRuntime()) {
        try {
          const dataUrl = await onReadAudioDataUrl(audioPath);
          if (playSeqRef.current !== seq) return;
          const audio = new Audio(dataUrl);
          audio.onloadedmetadata = () => {
            if (startFrac > 0 && audio.duration > 0) {
              audio.currentTime = startFrac * audio.duration;
            }
          };
          audio.ontimeupdate = () => {
            if (playSeqRef.current !== seq) return;
            if (audio.duration > 0) {
              dispatch({
                type: "PLAYBACK_PROGRESS",
                takeId,
                progress: Math.min(1, audio.currentTime / audio.duration),
              });
            }
          };
          audio.onended = () => {
            if (playSeqRef.current !== seq) return;
            dispatch({ type: "PLAYBACK_STOPPED" });
          };
          audioRef.current = audio;
          await audio.play();
          return;
        } catch {
          if (playSeqRef.current !== seq) return;
        }
      }

      const dur = Math.max(600, durationMs);
      const startWall = performance.now() - startFrac * dur;
      timerRef.current = window.setInterval(() => {
        if (playSeqRef.current !== seq) return;
        const frac = Math.min(1, (performance.now() - startWall) / dur);
        dispatch({ type: "PLAYBACK_PROGRESS", takeId, progress: frac });
        if (frac >= 1) {
          stopPlayback();
        }
      }, 60);
    },
    [onReadAudioDataUrl, stopPlayback],
  );

  const toggleTakePlayback = (take: DesignCandidateTake, seekFraction?: number) => {
    const isPlayingThis =
      state.playback.status === "playing" && state.playback.takeId === take.takeId;
    if (isPlayingThis && seekFraction === undefined) {
      stopPlayback();
      return;
    }
    void startTakePlayback(take.takeId, take.audioPath, take.durationMs, seekFraction);
  };

  const handleGenerate = async () => {
    if (!hasVoiceDesignModel || !state.instruct.trim() || !state.text.trim()) return;
    const reqSeq = state.sessionSeq;
    dispatch({ type: "GENERATION_STARTED" });
    try {
      const result = await onAuditionDesign({
        instruct: state.instruct.trim(),
        text: state.text.trim(),
        language: state.language,
        speed: state.speed,
      });
      if (!result) {
        dispatch({
          type: "GENERATION_FAILED",
          sessionSeq: reqSeq,
          message: "生成试听失败，请检查模型状态或引擎日志",
        });
        return;
      }
      const takeId = `design-take-${takeCounterRef.current++}`;
      dispatch({
        type: "GENERATION_SUCCEEDED",
        sessionSeq: reqSeq,
        takeId,
        result,
      });
      if (sessionSeqRef.current === reqSeq) {
        void startTakePlayback(takeId, result.audioPath, result.durationMs);
      }
    } catch (err) {
      dispatch({
        type: "GENERATION_FAILED",
        sessionSeq: reqSeq,
        message: String(err),
      });
    }
  };

  const handleSave = async () => {
    if (!selectedTake || !state.saveName.trim() || state.saving.status === "pending") return;
    dispatch({ type: "SAVE_STARTED" });
    try {
      const id = `design-${Date.now().toString().slice(-6)}`;
      const created = await onAddCloned({
        id,
        displayName: state.saveName.trim(),
        sourceAudioPath: selectedTake.audioPath,
        referenceText: state.referenceText.trim(),
        designInstruct: selectedTake.instruct,
        language: selectedTake.language ?? state.language,
      });
      if (!created) {
        dispatch({
          type: "SAVE_FAILED",
          message: "保存为克隆音色失败，请检查音色名或音频文件",
        });
        return;
      }
      dispatch({ type: "SAVE_SUCCEEDED" });
      stopPlayback();
      onSavedVoice(created);
    } catch (err) {
      dispatch({ type: "SAVE_FAILED", message: String(err) });
    }
  };

  if (!isOpen) return null;

  const isGenerating = state.generation.status === "pending";
  const isSaving = state.saving.status === "pending";

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        stopPlayback();
        onClose();
      }}
      data-testid="voice-design-workshop-modal"
    >
      <div
        className="modal-card workshop-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="workshop-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={15} style={{ color: "var(--accent)" }} />
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 600 }}>音色设计工坊 · VoiceDesign</div>
              <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                用自然语言捏出理想声线，多轮试听对比后将满意样本直接固化入库为克隆音色
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-mini-btn"
            onClick={() => {
              stopPlayback();
              onClose();
            }}
            title="关闭 (Esc)"
          >
            <X size={14} />
          </button>
        </div>

        <div className="workshop-body">
          {!hasVoiceDesignModel && (
            <div className="workshop-notice warning" data-testid="workshop-missing-voicedesign">
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flex: 1 }}>
                <AlertTriangle size={14} style={{ color: "var(--status-amber)", flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>尚未安装 VoiceDesign 设计模型</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2 }}>
                    需要先在「设置 → 模型管理」下载 Qwen3-TTS 1.7B VoiceDesign 权重才能生成试听样本。
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={onOpenModelsSettings}
                data-testid="workshop-goto-models-btn"
              >
                <span>前往模型管理下载</span>
                <ArrowRight size={12} />
              </button>
            </div>
          )}

          {state.generation.status === "error" && (
            <div className="workshop-notice error">{state.generation.message}</div>
          )}
          {state.saving.status === "error" && (
            <div className="workshop-notice error">{state.saving.message}</div>
          )}

          <div className="workshop-section">
            <label className="workshop-label" htmlFor="workshop-instruct">
              音色描述提示词（Instruct）
            </label>
            <textarea
              id="workshop-instruct"
              className="field-input"
              rows={2}
              style={{ fontSize: 13, lineHeight: 1.55, resize: "vertical" }}
              placeholder="例如：温和克制、吐字清晰、略带磁性、语速平稳的中文纪实旁白女声"
              value={state.instruct}
              onChange={(e) => dispatch({ type: "SET_INSTRUCT", instruct: e.target.value })}
              data-testid="workshop-instruct-input"
            />
          </div>

          <div className="workshop-section">
            <div className="card-title-row" style={{ flexWrap: "wrap", gap: 6 }}>
              <label className="workshop-label" htmlFor="workshop-text">
                试听台词
              </label>
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                {auditionPresets.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="filter-pill"
                    style={{ padding: "2px 8px", fontSize: 11 }}
                    onClick={() => dispatch({ type: "SET_TEXT", text: p.text })}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              id="workshop-text"
              className="field-input"
              rows={2}
              style={{ fontSize: 13, lineHeight: 1.55, resize: "vertical" }}
              value={state.text}
              onChange={(e) => dispatch({ type: "SET_TEXT", text: e.target.value })}
              data-testid="workshop-text-input"
            />
            {pronunciationPreview.trim() !== state.text.trim() && (
              <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                读法预览：{pronunciationPreview}
              </div>
            )}
          </div>

          <div className="workshop-controls-row">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="workshop-label">语种</span>
              <select
                className="field-input"
                style={{ width: 120 }}
                value={state.language}
                onChange={(e) => dispatch({ type: "SET_LANGUAGE", language: e.target.value })}
                data-testid="workshop-language-select"
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="workshop-label">试听语速</span>
              <input
                type="range"
                className="param-slider"
                min={0.7}
                max={1.5}
                step={0.05}
                value={state.speed}
                onChange={(e) =>
                  dispatch({ type: "SET_SPEED", speed: Number.parseFloat(e.target.value) || 1.0 })
                }
                data-testid="workshop-speed-input"
              />
              <span className="duration-mono" style={{ minWidth: 40 }}>
                {state.speed.toFixed(2)}x
              </span>
            </div>

            <button
              type="button"
              className="btn-primary"
              style={{ marginLeft: "auto" }}
              disabled={
                !hasVoiceDesignModel || isGenerating || !state.instruct.trim() || !state.text.trim()
              }
              onClick={() => void handleGenerate()}
              data-testid="workshop-generate-btn"
            >
              {isGenerating ? <Loader2 size={13} className="spin" /> : <AudioWaveform size={13} />}
              <span>{isGenerating ? "正在生成试听..." : "生成试听"}</span>
            </button>
          </div>

          <div className="workshop-section">
            <div className="card-title-row">
              <span className="workshop-label">
                本次试听候选 ({state.candidates.length})
              </span>
              {state.candidates.length > 0 && (
                <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                  点击候选行选中后即可固化入库
                </span>
              )}
            </div>

            {state.candidates.length === 0 ? (
              <div className="workshop-candidates-empty" data-testid="workshop-candidates-list">
                尚未生成候选试听。填写上方音色描述并点击「生成试听」，可连续生成多版并排对比。
              </div>
            ) : (
              <div className="workshop-candidates-list" data-testid="workshop-candidates-list">
                {state.candidates.map((take, idx) => {
                  const isSelected = state.selectedTakeId === take.takeId;
                  const isPlaying =
                    state.playback.status === "playing" && state.playback.takeId === take.takeId;
                  const progress =
                    state.playback.status === "playing" && state.playback.takeId === take.takeId
                      ? state.playback.progress
                      : 0;
                  return (
                    <div
                      key={take.takeId}
                      className={`workshop-take-row ${isSelected ? "selected" : ""}`}
                      data-testid={`workshop-take-${idx}`}
                    >
                      <button
                        type="button"
                        className={`circle-play-btn ${isPlaying ? "active" : ""}`}
                        onClick={() => toggleTakePlayback(take)}
                        title={isPlaying ? "暂停" : "播放试听"}
                        data-testid={`workshop-take-play-${idx}`}
                      >
                        {isPlaying ? <Pause size={11} /> : <Play size={11} />}
                      </button>

                      <button
                        type="button"
                        className="workshop-take-main"
                        onClick={() => dispatch({ type: "SELECT_TAKE", takeId: take.takeId })}
                        data-testid={`workshop-take-select-${idx}`}
                      >
                        <div className="workshop-take-meta">
                          <span className="workshop-take-index">候选 #{idx + 1}</span>
                          <span className="take-chip">seed {take.seed}</span>
                          <span className="take-chip">{take.speed.toFixed(2)}x</span>
                          <span className="workshop-take-instruct" title={take.instruct}>
                            {take.instruct}
                          </span>
                        </div>
                        <div className="workshop-take-wave-row">
                          <div className="waveform-bars">
                            {take.waveformPeaks.map((p, pIdx, arr) => (
                              <div
                                key={pIdx}
                                className={`waveform-bar ${
                                  progress > 0 && pIdx / arr.length <= progress ? "played" : ""
                                }`}
                                style={{ height: `${Math.round(Math.max(0.18, p) * 100)}%` }}
                              />
                            ))}
                          </div>
                          <span className="duration-mono">{(take.durationMs / 1000).toFixed(1)}s</span>
                        </div>
                      </button>

                      <button
                        type="button"
                        className="take-delete-btn"
                        onClick={() => {
                          if (isPlaying) stopPlayback();
                          dispatch({ type: "REMOVE_TAKE", takeId: take.takeId });
                        }}
                        title="移除该候选"
                        data-testid={`workshop-take-remove-${idx}`}
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="workshop-save-box">
            <div className="card-title-row">
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>选中样本并保存为克隆音色</span>
              {selectedTake && (
                <span className="pill-badge teal">已选中候选 #{state.candidates.findIndex((c) => c.takeId === selectedTake.takeId) + 1}</span>
              )}
            </div>

            {!hasBaseModel && (
              <div className="workshop-notice info" data-testid="workshop-missing-base-notice">
                <span>
                  入库后使用该音色配音需在「设置 → 模型管理」安装 Base 克隆模型（当前仍可先保存样本入库）。
                </span>
              </div>
            )}

            <div className="workshop-section">
              <label className="workshop-label" htmlFor="workshop-save-name">
                音色名称
              </label>
              <input
                id="workshop-save-name"
                className="field-input"
                placeholder="例如：理性知性旁白女声"
                value={state.saveName}
                onChange={(e) => dispatch({ type: "SET_SAVE_NAME", saveName: e.target.value })}
                data-testid="workshop-save-name-input"
              />
            </div>

            <div className="workshop-section">
              <label className="workshop-label" htmlFor="workshop-save-reftext">
                母带参考文本（已自动填入实际朗读文本，可微调）
              </label>
              <textarea
                id="workshop-save-reftext"
                className="field-input"
                rows={2}
                style={{ fontSize: 12.5, lineHeight: 1.5, resize: "vertical" }}
                value={state.referenceText}
                onChange={(e) =>
                  dispatch({ type: "SET_REFERENCE_TEXT", referenceText: e.target.value })
                }
                disabled={!selectedTake}
                data-testid="workshop-save-reftext-input"
              />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  stopPlayback();
                  onClose();
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!selectedTake || !state.saveName.trim() || isSaving}
                onClick={() => void handleSave()}
                data-testid="workshop-save-btn"
              >
                <Sparkles size={12.5} />
                <span>{isSaving ? "正在固化入库..." : "保存为克隆音色"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
