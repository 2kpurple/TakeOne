import { AudioWaveform, Mic, Moon, Pause, Play, Plus, Snowflake, Sparkles, Sun, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { analyzePronunciationLocal, isTauriRuntime } from "../api/backend";
import type {
  AppearanceMode,
  CustomVoiceId,
  PronunciationConfig,
  ThemeAccent,
  VoiceAuditionResult,
  VoiceProfile,
} from "../types/takeone";

interface VoiceBankProps {
  voices: VoiceProfile[];
  pronunciation: PronunciationConfig;
  accent: ThemeAccent;
  appearance: AppearanceMode;
  auditionsByVoice: Record<string, VoiceAuditionResult>;
  onChangeAccent: (a: ThemeAccent) => void;
  onToggleAppearance: () => void;
  onAudition: (voiceId: string, text: string) => Promise<void>;
  onReadAudioDataUrl: (audioPath: string) => Promise<string>;
  onFreezeDesigned: (params: {
    sourceId: string;
    newId: string;
    displayName: string;
    sampleAudioPath: string;
    referenceText: string;
  }) => Promise<void>;
  onAddPreset: (params: { id: string; displayName: string; preset: CustomVoiceId; defaultInstruct?: string }) => Promise<void>;
  onAddDesigned: (params: { id: string; displayName: string; instruct: string }) => Promise<void>;
  onDeleteVoice: (voiceId: string) => Promise<void>;
}

const AUDITION_PRESETS = [
  { label: "数字实测", text: "欢迎回来，今天我们来实测本地 5.20 版本语音引擎，推理速度提升了 30%，而且完全离线运行。" },
  { label: "中英混排", text: "TakeOne 基于 Qwen3-TTS 与 ForcedAligner，修改任意一句台词即可增量重录并自动对齐字幕。" },
  { label: "口播开场", text: "大家好，这期视频我们不聊虚的，直接上手看真实工作流里最省时间的三件事。" },
];

function voiceMeta(voice: VoiceProfile): { category: "cloned" | "designed" | "preset"; tag: string; model: string; summary: string } {
  if ("cloned" in voice.source) {
    return {
      category: "cloned",
      tag: voice.source.cloned.frozenFromDesign ? "已固化" : "克隆",
      model: voice.source.cloned.frozenFromDesign
        ? `Qwen3-TTS Base · 固化自 ${voice.source.cloned.frozenFromDesign}`
        : "Qwen3-TTS Base · 零样本参考音频克隆",
      summary: `参考文本：${voice.source.cloned.referenceText}`,
    };
  }
  if ("designed" in voice.source) {
    return {
      category: "designed",
      tag: "设计",
      model: "Qwen3-TTS VoiceDesign · 自然语言提示词驱动",
      summary: voice.source.designed.instruct,
    };
  }
  return {
    category: "preset",
    tag: voice.source.preset.voiceID,
    model: `Qwen3-TTS CustomVoice · 内置预设 ${voice.source.preset.voiceID}`,
    summary: voice.source.preset.defaultInstruct || "Qwen3-TTS CustomVoice 原生内置音色",
  };
}

export function VoiceBank({
  voices,
  pronunciation,
  accent,
  appearance,
  auditionsByVoice,
  onChangeAccent,
  onToggleAppearance,
  onAudition,
  onReadAudioDataUrl,
  onFreezeDesigned,
  onAddPreset,
  onAddDesigned,
  onDeleteVoice,
}: VoiceBankProps) {
  const [selectedId, setSelectedId] = useState<string>(voices[0]?.id ?? "");
  const [auditionText, setAuditionText] = useState(AUDITION_PRESETS[0].text);
  const [isAuditioning, setIsAuditioning] = useState(false);
  const [isPlayingAudition, setIsPlayingAudition] = useState(false);
  const [auditionProgress, setAuditionProgress] = useState(0);
  const auditionAudioRef = useRef<HTMLAudioElement | null>(null);
  const auditionTimerRef = useRef<number | null>(null);
  const [addModal, setAddModal] = useState<"preset" | "designed" | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftInstruct, setDraftInstruct] = useState("");
  const [draftPreset, setDraftPreset] = useState<CustomVoiceId>("serena");

  const stopAuditionPlayback = () => {
    if (auditionTimerRef.current !== null) {
      window.clearInterval(auditionTimerRef.current);
      auditionTimerRef.current = null;
    }
    if (auditionAudioRef.current) {
      auditionAudioRef.current.pause();
      auditionAudioRef.current = null;
    }
    setIsPlayingAudition(false);
  };

  useEffect(() => {
    stopAuditionPlayback();
    setAuditionProgress(0);
  }, [selectedId]);

  useEffect(() => () => stopAuditionPlayback(), []);

  const toggleAuditionPlay = async (res: VoiceAuditionResult) => {
    if (isPlayingAudition) {
      stopAuditionPlayback();
      return;
    }
    setIsPlayingAudition(true);
    setAuditionProgress(0);

    if (isTauriRuntime()) {
      try {
        const dataUrl = await onReadAudioDataUrl(res.audioPath);
        const audio = new Audio(dataUrl);
        audio.ontimeupdate = () => {
          if (audio.duration > 0) {
            setAuditionProgress(Math.min(1, audio.currentTime / audio.duration));
          }
        };
        audio.onended = () => {
          setIsPlayingAudition(false);
          setAuditionProgress(1);
        };
        auditionAudioRef.current = audio;
        await audio.play();
        return;
      } catch {
        // Fallback to timer if WAV cannot be played in browser fixture mode
      }
    }

    const start = performance.now();
    const dur = Math.max(600, res.durationMs);
    auditionTimerRef.current = window.setInterval(() => {
      const frac = Math.min(1, (performance.now() - start) / dur);
      setAuditionProgress(frac);
      if (frac >= 1) {
        stopAuditionPlayback();
      }
    }, 60);
  };

  const selected = voices.find((v) => v.id === selectedId) ?? voices[0] ?? null;
  const audition = selected ? auditionsByVoice[selected.id] : undefined;
  const ttsPreview = analyzePronunciationLocal(auditionText, pronunciation).spokenText;

  const grouped = {
    cloned: voices.filter((v) => "cloned" in v.source),
    designed: voices.filter((v) => "designed" in v.source),
    preset: voices.filter((v) => "preset" in v.source),
  };

  const renderGroup = (title: string, sub: string, items: VoiceProfile[]) => {
    if (items.length === 0) return null;
    return (
      <div style={{ marginBottom: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", padding: "0 6px 6px", fontSize: 11.5, color: "var(--text-secondary)" }}>
          <span>
            <strong>{title}</strong> <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-tertiary)" }}>{sub}</span>
          </span>
          <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-tertiary)" }}>{items.length}</span>
        </div>
        {items.map((v) => {
          const meta = voiceMeta(v);
          const isSel = selected?.id === v.id;
          const color = meta.category === "cloned" ? "var(--status-teal)" : meta.category === "designed" ? "var(--accent)" : "#2272E5";
          return (
            <button
              key={v.id}
              className={`voice-list-card ${isSel ? "selected" : ""}`}
              onClick={() => setSelectedId(v.id)}
              data-testid={`voice-item-${v.id}`}
            >
              <span className="monogram" style={{ background: `color-mix(in srgb, ${color} 18%, transparent)`, color }}>
                {v.displayName.slice(0, 1).toUpperCase()}
              </span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontSize: 13.5, fontWeight: isSel ? 600 : 500 }}>{v.displayName}</span>
                  <span className="pill-badge muted">{meta.tag}</span>
                </span>
                <span style={{ display: "block", fontSize: 11.5, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                  {meta.summary}
                </span>
              </span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-tertiary)" }}>
                {v.defaultSpeed.toFixed(1)}x
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }} data-testid="voicebank-view">
      <div className="topbar" data-tauri-drag-region>
        <div className="topbar-title-group">
          <div className="topbar-title">全局音色库</div>
          <div className="topbar-subtitle">{voices.length} 个可用音色 · 支持即时试音与一键固化</div>
        </div>
        <div className="topbar-actions">
          <button className="btn-secondary" onClick={() => setAddModal("preset")}>
            <Plus size={12} /> 预设音色
          </button>
          <button className="btn-primary" onClick={() => setAddModal("designed")}>
            <Sparkles size={12} /> 设计音色
          </button>
          <div className="accent-swatch-pill">
            <button className={`accent-dot-btn ${accent === "bear" ? "active" : ""}`} onClick={() => onChangeAccent("bear")} title="Bear 朱红">
              <span className="accent-dot" style={{ background: appearance === "dark" ? "#EE645B" : "#D6453D" }} />
            </button>
            <button className={`accent-dot-btn ${accent === "things" ? "active" : ""}`} onClick={() => onChangeAccent("things")} title="Things 蔚蓝">
              <span className="accent-dot" style={{ background: appearance === "dark" ? "#4E93FF" : "#2272E5" }} />
            </button>
          </div>
          <button className="btn-icon" onClick={onToggleAppearance} title="切换浅色 / 深色">
            {appearance === "dark" ? <Sun size={13} /> : <Moon size={13} />}
          </button>
        </div>
      </div>

      <div className="voicebank-body">
        <div className="voicebank-list">
          {renderGroup("克隆音色", "Base", grouped.cloned)}
          {renderGroup("设计音色", "VoiceDesign", grouped.designed)}
          {renderGroup("预设音色", "CustomVoice", grouped.preset)}
        </div>

        <div className="voicebank-studio">
          {selected && (() => {
            const meta = voiceMeta(selected);
            const isDesigned = meta.category === "designed";
            return (
              <div style={{ maxWidth: 680, display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="inspector-card" style={{ padding: 18 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span className="monogram" style={{ width: 44, height: 44, fontSize: 17, background: "var(--accent-soft)", color: "var(--accent)" }}>
                      {selected.displayName.slice(0, 1).toUpperCase()}
                    </span>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 17, fontWeight: 600 }}>{selected.displayName}</span>
                        <span className="take-chip">{selected.id}</span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 3 }}>{meta.model}</div>
                    </div>
                    <button className="btn-icon" onClick={() => onDeleteVoice(selected.id)} title="删除音色">
                      <Trash2 size={13} />
                    </button>
                  </div>

                  <div className="tts-quote-block">
                    <div className="tts-quote-bar" />
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55 }}>{meta.summary}</div>
                  </div>
                </div>

                <div className="inspector-card" style={{ padding: 18 }}>
                  <div className="card-title-row">
                    <span style={{ fontSize: 13.5 }}>即时试音台</span>
                    <div style={{ display: "flex", gap: 6 }}>
                      {AUDITION_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          className="filter-pill"
                          style={{ padding: "3px 9px", fontSize: 11 }}
                          onClick={() => setAuditionText(p.text)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <textarea
                    className="field-input"
                    rows={3}
                    style={{ fontSize: 14, lineHeight: 1.6, resize: "vertical" }}
                    value={auditionText}
                    onChange={(e) => setAuditionText(e.target.value)}
                    data-testid="voicebank-audition-input"
                  />

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ flex: 1, minWidth: 0, fontSize: 11, color: "var(--text-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      读法预览：{ttsPreview}
                    </div>
                    <button
                      className="btn-primary"
                      disabled={isAuditioning || !auditionText.trim()}
                      onClick={async () => {
                        setIsAuditioning(true);
                        try {
                          await onAudition(selected.id, auditionText);
                        } finally {
                          setIsAuditioning(false);
                        }
                      }}
                      data-testid="voicebank-audition-btn"
                    >
                      <AudioWaveform size={13} />
                      <span>{isAuditioning ? "正在合成..." : "合成并试听"}</span>
                    </button>
                  </div>

                  {audition && (
                    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: 10, borderRadius: 9, background: "var(--bg-surface)" }} data-testid="voicebank-audition-player">
                      <button
                        className={`circle-play-btn ${isPlayingAudition ? "active" : ""}`}
                        onClick={() => void toggleAuditionPlay(audition)}
                      >
                        {isPlayingAudition ? <Pause size={11} /> : <Play size={11} />}
                      </button>
                      <div className="waveform-bars">
                        {audition.waveformPeaks.map((p, idx, arr) => (
                          <div
                            key={idx}
                            className={`waveform-bar ${auditionProgress > 0 && idx / arr.length <= auditionProgress ? "played" : ""}`}
                            style={{ height: `${Math.round(p * 100)}%` }}
                          />
                        ))}
                      </div>
                      <span className="duration-mono">{(audition.durationMs / 1000).toFixed(1)}s</span>
                    </div>
                  )}
                </div>

                {isDesigned && (
                  <div className="freeze-callout" data-testid="voicebank-freeze-callout">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5, fontWeight: 600 }}>
                      <Snowflake size={15} style={{ color: "var(--accent)" }} />
                      <span>试听满意？一键固化为克隆音色</span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                      设计音色每次推理存在细微音色漂移。将当前满意的试音样音固化为克隆音色，可在整期长视频中保持高度稳定一致的人声质感。
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <button
                        className="btn-primary"
                        disabled={!audition}
                        onClick={async () => {
                          if (!audition) return;
                          const newId = `${selected.id}-frozen-${Date.now().toString().slice(-3)}`;
                          await onFreezeDesigned({
                            sourceId: selected.id,
                            newId,
                            displayName: `${selected.displayName} (固化)`,
                            sampleAudioPath: audition.audioPath,
                            referenceText: audition.text,
                          });
                          setSelectedId(newId);
                        }}
                        data-testid="voicebank-freeze-btn"
                      >
                        <Snowflake size={12} />
                        <span>{audition ? "用当前试音一键固化" : "请先点击上方合成试音"}</span>
                      </button>
                      {audition && (
                        <span style={{ fontSize: 11, color: "var(--status-green)" }}>已自动填充试音 WAV 与台词</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {addModal && (
        <div className="modal-backdrop" onClick={() => setAddModal(null)}>
          <div className="modal-card" style={{ width: 440, padding: 18, gap: 12 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14.5, fontWeight: 600 }}>
              <Mic size={15} style={{ color: "var(--accent)" }} />
              <span>{addModal === "preset" ? "添加 Qwen3 预设音色" : "新建 VoiceDesign 设计音色"}</span>
            </div>
            <input
              className="field-input"
              placeholder="显示名称（如 温暖女声）"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            {addModal === "preset" && (
              <select className="field-input" value={draftPreset} onChange={(e) => setDraftPreset(e.target.value as CustomVoiceId)}>
                {(["serena", "aiden", "dylan", "eric", "ono_anna", "ryan", "sohee", "uncle_fu", "vivian"] as CustomVoiceId[]).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            )}
            <textarea
              className="field-input"
              rows={3}
              placeholder={addModal === "preset" ? "默认风格提示（可选）" : "自然语言描述声音特质，例如：沉稳磁性中年男旁白"}
              value={draftInstruct}
              onChange={(e) => setDraftInstruct(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn-secondary" onClick={() => setAddModal(null)}>取消</button>
              <button
                className="btn-primary"
                disabled={!draftName.trim() || (addModal === "designed" && !draftInstruct.trim())}
                onClick={async () => {
                  const id = `voice-${Date.now().toString().slice(-5)}`;
                  if (addModal === "preset") {
                    await onAddPreset({ id, displayName: draftName, preset: draftPreset, defaultInstruct: draftInstruct || undefined });
                  } else {
                    await onAddDesigned({ id, displayName: draftName, instruct: draftInstruct });
                  }
                  setDraftName("");
                  setDraftInstruct("");
                  setAddModal(null);
                  setSelectedId(id);
                }}
              >
                保存音色
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
