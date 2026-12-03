import { BookOpen, CheckCircle2, Cpu, Download, FolderOpen, Moon, Sun, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { analyzePronunciationLocal } from "../api/backend";
import type {
  AppearanceMode,
  EngineStatus,
  ModelDownloadMirror,
  ModelInventoryEntry,
  PronunciationAutoRules,
  TakeOneSettings,
  ThemeAccent,
} from "../types/takeone";

interface SettingsModalProps {
  initialTab: "engine" | "pronunciation";
  settings: TakeOneSettings;
  engineStatus: EngineStatus;
  models: ModelInventoryEntry[];
  modelsDirectory: string;
  accent: ThemeAccent;
  appearance: AppearanceMode;
  downloadProgress: Record<string, number>;
  onClose: () => void;
  onChangeAccent: (a: ThemeAccent) => void;
  onToggleAppearance: () => void;
  onRefreshEngine: () => void;
  onUnloadModels: () => void;
  onStopEngine: () => void;
  onChangeMirror: (m: ModelDownloadMirror) => void;
  onPickModelsDir: () => void;
  onRevealModelsDir: () => void;
  onDownloadModel: (family: string, packageId: string) => void;
  onUpdateRules: (rules: PronunciationAutoRules) => void;
  onAddEntry: (term: string, spoken: string, note?: string) => void;
  onDeleteEntry: (id: string) => void;
}

function formatBytes(bytes?: number | null): string {
  if (!bytes) return "";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}

export function SettingsModal({
  initialTab,
  settings,
  engineStatus,
  models,
  modelsDirectory,
  accent,
  appearance,
  downloadProgress,
  onClose,
  onChangeAccent,
  onToggleAppearance,
  onRefreshEngine,
  onUnloadModels,
  onStopEngine,
  onChangeMirror,
  onPickModelsDir,
  onRevealModelsDir,
  onDownloadModel,
  onUpdateRules,
  onAddEntry,
  onDeleteEntry,
}: SettingsModalProps) {
  const [tab, setTab] = useState<"engine" | "pronunciation">(initialTab);
  const [previewInput, setPreviewInput] = useState(
    "2026 年发布的 v2.5.1 版本，实测 5.20 准确率提升 30%，支持 Qwen3 本地离线推理。",
  );
  const [newTerm, setNewTerm] = useState("");
  const [newSpoken, setNewSpoken] = useState("");
  const [newNote, setNewNote] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const previewAnalysis = analyzePronunciationLocal(previewInput, settings.pronunciation);
  const previewHits = previewAnalysis.spans.filter((s) => s.source !== "plain").length;

  const families: Array<{ key: string; title: string; subtitle: string }> = [
    { key: "qwen3_tts", title: "Qwen3-TTS", subtitle: "本地语音合成模型（Base 克隆 / CustomVoice 预设 / VoiceDesign 设计）" },
    { key: "qwen3_asr", title: "Qwen3-ASR", subtitle: "离线语音识别，用于音视频导入转写与克隆参考文本提取" },
    { key: "qwen3_forced_aligner", title: "Qwen3-ForcedAligner", subtitle: "词级强制对齐，驱动字幕毫秒级时间戳与漏字质检" },
    { key: "silero_vad", title: "Silero VAD", subtitle: "内置 16kHz 语音端点检测，自动切分导入录音段落" },
  ];

  const isReady = engineStatus.state === "ready";

  return (
    <div className="modal-backdrop" onClick={onClose} data-testid="settings-modal">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 18px",
            borderBottom: "1px solid var(--border-hairline)",
            background: "var(--bg-bar)",
          }}
        >
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="btn-secondary"
              style={
                tab === "engine"
                  ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "transparent" }
                  : { background: "transparent", borderColor: "transparent" }
              }
              onClick={() => setTab("engine")}
              data-testid="settings-tab-engine"
            >
              <Cpu size={13} />
              <span>引擎与模型</span>
            </button>
            <button
              className="btn-secondary"
              style={
                tab === "pronunciation"
                  ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "transparent" }
                  : { background: "transparent", borderColor: "transparent" }
              }
              onClick={() => setTab("pronunciation")}
              data-testid="settings-tab-pronunciation"
            >
              <BookOpen size={13} />
              <span>发音词典</span>
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div className="accent-swatch-pill">
              <button
                className={`accent-dot-btn ${accent === "bear" ? "active" : ""}`}
                onClick={() => onChangeAccent("bear")}
                title="Bear 朱红"
              >
                <span className="accent-dot" style={{ background: appearance === "dark" ? "#EE645B" : "#D6453D" }} />
              </button>
              <button
                className={`accent-dot-btn ${accent === "things" ? "active" : ""}`}
                onClick={() => onChangeAccent("things")}
                title="Things 蔚蓝"
              >
                <span className="accent-dot" style={{ background: appearance === "dark" ? "#4E93FF" : "#2272E5" }} />
              </button>
            </div>
            <button className="btn-icon" onClick={onToggleAppearance} title="切换浅色 / 深色">
              {appearance === "dark" ? <Sun size={13} /> : <Moon size={13} />}
            </button>
            <button className="btn-icon" onClick={onClose} title="关闭 (Esc)" data-testid="settings-close-btn">
              <X size={14} />
            </button>
          </div>
        </div>

        <div style={{ overflowY: "auto", padding: 20, display: "flex", flexDirection: "column", gap: 16 }}>
          {tab === "engine" ? (
            <>
              <div className="inspector-card">
                <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
                  <span className={`status-dot ${isReady ? "green" : engineStatus.state === "failed" ? "red" : "muted"}`} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>audio.cpp 本地推理引擎</div>
                    <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2 }}>
                      {engineStatus.state === "ready"
                        ? `运行中 · ${engineStatus.backend.toUpperCase()} · 端口 ${engineStatus.port}`
                        : engineStatus.state === "failed"
                          ? `启动失败：${engineStatus.reason}`
                          : "已停止 · 执行配音、重录或转写时会自动按需启动"}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button className="btn-secondary" onClick={onRefreshEngine}>刷新</button>
                    <button className="btn-secondary" onClick={onUnloadModels} disabled={!isReady}>释放显存</button>
                    <button className="btn-secondary" onClick={onStopEngine} disabled={!isReady}>停止</button>
                  </div>
                </div>
              </div>

              <div className="inspector-card">
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>存储与下载</div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>模型存储位置</div>
                    <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-secondary)", marginTop: 2 }}>
                      {modelsDirectory}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button className="btn-secondary" onClick={onRevealModelsDir}>
                      <FolderOpen size={12} /> 打开
                    </button>
                    <button className="btn-secondary" onClick={onPickModelsDir}>更改位置...</button>
                  </div>
                </div>
                <div style={{ height: 1, background: "var(--border-subtle)" }} />
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>模型下载源</div>
                    <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>支持断点续传下载单文件 GGUF 权重</div>
                  </div>
                  <select
                    className="field-input"
                    style={{ width: 196 }}
                    value={settings.downloadMirror}
                    onChange={(e) => onChangeMirror(e.target.value as ModelDownloadMirror)}
                  >
                    <option value="modelscope">ModelScope 国内镜像</option>
                    <option value="huggingface">HuggingFace 官方源</option>
                  </select>
                </div>
              </div>

              {families.map((fam) => {
                const items = models.filter((m) => m.family === fam.key);
                return (
                  <div className="inspector-card" key={fam.key}>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{fam.title}</div>
                      <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2 }}>{fam.subtitle}</div>
                    </div>
                    {items.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>未在引擎 model_specs 目录中找到此模型族规格。</div>
                    ) : (
                      <div style={{ background: "var(--bg-surface)", borderRadius: 9, overflow: "hidden" }}>
                        {items.map((entry, idx) => (
                          <div
                            key={entry.packageId}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              padding: "9px 12px",
                              borderTop: idx > 0 ? "1px solid var(--border-subtle)" : "none",
                            }}
                          >
                            <div>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 500 }}>
                                <span>{entry.displayName}</span>
                                {entry.isDefault && (
                                  <span
                                    style={{
                                      fontSize: 10,
                                      padding: "1px 6px",
                                      borderRadius: 99,
                                      background: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    推荐
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
                                {entry.format.toUpperCase()} · {entry.precision.toUpperCase()}
                              </div>
                            </div>
                            {entry.isInstalled ? (
                              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, color: "var(--status-green)" }}>
                                <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-secondary)" }}>
                                  {formatBytes(entry.sizeBytes)}
                                </span>
                                <CheckCircle2 size={14} />
                                <span>已安装</span>
                              </div>
                            ) : downloadProgress[entry.packageId] !== undefined ? (
                              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--accent)" }}>
                                下载中 {downloadProgress[entry.packageId]}%
                              </span>
                            ) : (
                              <button
                                className="btn-secondary"
                                onClick={() => onDownloadModel(entry.family, entry.packageId)}
                              >
                                <Download size={12} /> 下载
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          ) : (
            <>
              <div className="inspector-card">
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>中文自动正则规范化</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2 }}>
                    只作用于送入 TTS 的朗读文本，字幕与剧本正文始终保持原样。
                  </div>
                </div>
                <div style={{ background: "var(--bg-surface)", borderRadius: 9, overflow: "hidden" }}>
                  {(
                    [
                      ["decimals", "小数点逐位规范化", "5.20 → 五点二零"],
                      ["percentages", "百分比规范化", "30% → 百分之三十"],
                      ["versions", "版本号规范化", "v2.5.1 → v 二点五点一"],
                      ["years", "四位年份逐位朗读", "2026年 → 二零二六年"],
                    ] as const
                  ).map(([key, title, example], idx) => (
                    <label
                      key={key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "9px 12px",
                        borderTop: idx > 0 ? "1px solid var(--border-subtle)" : "none",
                        cursor: "pointer",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 500 }}>{title}</div>
                        <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--status-teal)" }}>{example}</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.pronunciation.autoRules[key]}
                        onChange={(e) =>
                          onUpdateRules({
                            ...settings.pronunciation.autoRules,
                            [key]: e.target.checked,
                          })
                        }
                        data-testid={`rule-toggle-${key}`}
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="inspector-card">
                <div className="card-title-row">
                  <span>实时读法预览台</span>
                  <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--status-teal)" }}>
                    命中 {previewHits} 处规则
                  </span>
                </div>
                <input
                  className="field-input"
                  value={previewInput}
                  onChange={(e) => setPreviewInput(e.target.value)}
                  data-testid="pron-preview-input"
                />
                <div className="tts-quote-block">
                  <div className="tts-quote-bar" />
                  <div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--text-tertiary)", marginBottom: 3 }}>
                      实际送入 TTS 朗读
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.55 }} data-testid="pron-preview-output">
                      {previewAnalysis.spokenText}
                    </div>
                  </div>
                </div>
              </div>

              <div className="inspector-card">
                <div className="card-title-row">
                  <span>全局自定义读法词典</span>
                  <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-tertiary)" }}>
                    {settings.pronunciation.entries.length} 条
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    className="field-input"
                    style={{ width: 130 }}
                    placeholder="原文（如 Kimi）"
                    value={newTerm}
                    onChange={(e) => setNewTerm(e.target.value)}
                    data-testid="dict-term-input"
                  />
                  <input
                    className="field-input"
                    style={{ width: 140 }}
                    placeholder="读法（如 奇米）"
                    value={newSpoken}
                    onChange={(e) => setNewSpoken(e.target.value)}
                    data-testid="dict-spoken-input"
                  />
                  <input
                    className="field-input"
                    placeholder="备注（可选）"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                  />
                  <button
                    className="btn-primary"
                    disabled={!newTerm.trim() || !newSpoken.trim()}
                    onClick={() => {
                      onAddEntry(newTerm, newSpoken, newNote);
                      setNewTerm("");
                      setNewSpoken("");
                      setNewNote("");
                    }}
                    data-testid="dict-add-btn"
                  >
                    添加
                  </button>
                </div>

                <div style={{ background: "var(--bg-surface)", borderRadius: 9, overflow: "hidden" }}>
                  {settings.pronunciation.entries.map((entry, idx) => (
                    <div
                      key={entry.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "8px 12px",
                        borderTop: idx > 0 ? "1px solid var(--border-subtle)" : "none",
                      }}
                    >
                      <span style={{ width: 120, fontFamily: "var(--font-mono)", fontWeight: 500 }}>{entry.term}</span>
                      <span style={{ color: "var(--text-tertiary)" }}>→</span>
                      <span style={{ width: 136, color: "var(--status-teal)", fontWeight: 500 }}>{entry.spoken}</span>
                      <span style={{ flex: 1, fontSize: 11.5, color: "var(--text-tertiary)" }}>{entry.note || ""}</span>
                      <button className="icon-mini-btn" onClick={() => onDeleteEntry(entry.id)} title="删除词条">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
