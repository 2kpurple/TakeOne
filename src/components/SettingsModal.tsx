import {
  AlertTriangle,
  BookOpen,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Cpu,
  Download,
  FolderOpen,
  Moon,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { analyzePronunciationLocal, backend } from "../api/backend";
import type {
  AiProviderSettings,
  AppearanceMode,
  EngineStatus,
  ModelDownloadMirror,
  ModelFamilyParams,
  ModelFamilySpec,
  ModelInventoryEntry,
  ModelOptionSpec,
  ModelParamPreset,
  ModelParamsUpdateResult,
  PronunciationAutoRules,
  SettingsTab,
  TakeOneSettings,
  ThemeAccent,
} from "../types/takeone";

interface SettingsModalProps {
  initialTab: SettingsTab;
  settings: TakeOneSettings;
  engineStatus: EngineStatus;
  models: ModelInventoryEntry[];
  modelFamilies: ModelFamilySpec[];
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
  onRestartEngine: () => Promise<boolean>;
  onUpdateModelFamilyParams: (
    family: string,
    params: ModelFamilyParams,
  ) => Promise<ModelParamsUpdateResult | undefined>;
  onResetModelFamilyParams: (family: string) => Promise<ModelParamsUpdateResult | undefined>;
  onChangeMirror: (m: ModelDownloadMirror) => void;
  onPickModelsDir: () => void;
  onRevealModelsDir: () => void;
  onRevealPath: (path: string) => void;
  onDownloadModel: (family: string, packageId: string) => void;
  onDeleteModel: (family: string, packageId: string) => Promise<void>;
  onUpdateRules: (rules: PronunciationAutoRules) => void;
  onAddEntry: (term: string, spoken: string, note?: string) => void;
  onDeleteEntry: (id: string) => void;
  onUpdateAiSettings: (ai: AiProviderSettings) => Promise<void>;
}

const OPTION_COPY: Record<string, { label: string; hint: string }> = {
  temperature: {
    label: "采样温度",
    hint: "越低越贴近母带、音色越稳；越高语调变化越丰富",
  },
  top_p: {
    label: "核采样阈值",
    hint: "限制累计概率池，克隆时 0.75–0.85 最能抑制漂移",
  },
  top_k: {
    label: "候选词上限",
    hint: "每步仅从前 K 个声学 token 中采样，0 表示关闭",
  },
  repetition_penalty: {
    label: "重复惩罚",
    hint: "略大于 1 可抑制结巴与拖音循环，通常 1.05 左右",
  },
  mem_saver: {
    label: "请求后释放显存图",
    hint: "每句合成完成后释放缓存计算图，降低统一内存峰值",
  },
  do_sample: {
    label: "主声学流随机采样",
    hint: "关闭后退化为贪心解码，声音最死板但完全确定",
  },
  subtalker_do_sample: {
    label: "副码本随机采样",
    hint: "控制声学细节码本是否启用随机采样",
  },
  subtalker_temperature: {
    label: "副码本采样温度",
    hint: "影响高频质感与细节自然度",
  },
  subtalker_top_p: {
    label: "副码本核采样",
    hint: "副码本的 nucleus 概率阈值",
  },
  subtalker_top_k: {
    label: "副码本候选上限",
    hint: "副码本每步保留的候选 token 数",
  },
  max_tokens: {
    label: "单块最大帧数",
    hint: "防止异常长尾失控的声学帧数上限",
  },
  text_chunk_size: {
    label: "长文本分块字数",
    hint: "单次送入模型的最大 UTF-8 字符长度",
  },
  stitch_decode: {
    label: "整段拼接解码",
    hint: "长句所有分块统一进一次声码器，消除接缝但更占显存",
  },
  attention: {
    label: "注意力后端",
    hint: "mixed 为推荐默认，修改可能轻微改变数值与速度",
  },
  activation_type: {
    label: "激活舍入精度",
    hint: "f32 为默认精度；bf16 更贴近参考半精度行为",
  },
  perf_mode: {
    label: "性能预设",
    hint: "off 为稳态默认；开启加速预设会启用融合内核",
  },
  voice_prompt_cache_slots: {
    label: "参考音色缓存槽位",
    hint: "缓存最近使用的克隆参考特征数量，默认 1",
  },
};

function getNumericRange(opt: ModelOptionSpec): { min: number; max: number; step: number } {
  switch (opt.name) {
    case "temperature":
    case "subtalker_temperature":
      return { min: 0.1, max: 1.5, step: 0.05 };
    case "top_p":
    case "subtalker_top_p":
      return { min: 0.1, max: 1.0, step: 0.05 };
    case "top_k":
    case "subtalker_top_k":
      return { min: 0, max: 100, step: 1 };
    case "repetition_penalty":
      return { min: 0.8, max: 1.5, step: 0.01 };
    case "max_tokens":
      return { min: 64, max: 4096, step: 64 };
    case "text_chunk_size":
      return { min: 128, max: 8192, step: 128 };
    case "voice_prompt_cache_slots":
      return { min: 0, max: 8, step: 1 };
    default: {
      const min = opt.min ?? 0;
      const max = opt.max ?? (opt.valueType === "int" ? 100 : 2.0);
      const step = opt.valueType === "int" ? 1 : 0.05;
      return { min, max, step };
    }
  }
}

function buildEffectiveParams(
  fam: ModelFamilySpec,
  saved?: ModelFamilyParams,
): ModelFamilyParams {
  const requestOptions: Record<string, unknown> = {};
  const sessionOptions: Record<string, unknown> = {};
  for (const opt of fam.options ?? []) {
    const baseline = opt.recommendedValue ?? opt.defaultValue;
    if (baseline !== undefined && baseline !== null) {
      if (opt.scope === "request") {
        requestOptions[opt.name] = baseline;
      } else {
        sessionOptions[opt.name] = baseline;
      }
    }
  }
  if (saved?.requestOptions) {
    for (const [k, v] of Object.entries(saved.requestOptions)) {
      if (v !== undefined && v !== null) requestOptions[k] = v;
    }
  }
  if (saved?.sessionOptions) {
    for (const [k, v] of Object.entries(saved.sessionOptions)) {
      if (v !== undefined && v !== null) sessionOptions[k] = v;
    }
  }
  return { requestOptions, sessionOptions };
}

function approxEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= 0.001;
  }
  return a === b;
}

function buildPersistedParams(
  fam: ModelFamilySpec,
  effective: ModelFamilyParams,
): ModelFamilyParams {
  const requestOptions: Record<string, unknown> = {};
  const sessionOptions: Record<string, unknown> = {};
  for (const opt of fam.options ?? []) {
    const val =
      opt.scope === "request"
        ? effective.requestOptions[opt.name]
        : effective.sessionOptions[opt.name];
    if (val === undefined || val === null) continue;
    const baselineDefault = opt.defaultValue;
    const baselineRec = opt.recommendedValue ?? opt.defaultValue;
    const differsFromBaseline =
      !approxEqual(val, baselineDefault) || !approxEqual(val, baselineRec);
    if (opt.scope === "request") {
      if (opt.isCore || differsFromBaseline) {
        requestOptions[opt.name] = val;
      }
    } else if (differsFromBaseline) {
      sessionOptions[opt.name] = val;
    }
  }
  return { requestOptions, sessionOptions };
}

function detectActivePreset(
  fam: ModelFamilySpec,
  effective: ModelFamilyParams,
): ModelParamPreset | null {
  for (const preset of fam.presets ?? []) {
    const matches = Object.entries(preset.requestOptions).every(([k, v]) =>
      approxEqual(effective.requestOptions[k], v),
    );
    if (matches) return preset;
  }
  return null;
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
  modelFamilies,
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
  onRestartEngine,
  onUpdateModelFamilyParams,
  onResetModelFamilyParams,
  onChangeMirror,
  onPickModelsDir,
  onRevealModelsDir,
  onRevealPath,
  onDownloadModel,
  onDeleteModel,
  onUpdateRules,
  onAddEntry,
  onDeleteEntry,
  onUpdateAiSettings,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [activeFamilyKey, setActiveFamilyKey] = useState<string | null>(null);
  const [confirmDeletePkgId, setConfirmDeletePkgId] = useState<string | null>(null);
  const [expandedAdvancedFamilies, setExpandedAdvancedFamilies] = useState<Record<string, boolean>>({});
  const [draftParamsByFamily, setDraftParamsByFamily] = useState<Record<string, ModelFamilyParams>>({});
  const [restartNeededByFamily, setRestartNeededByFamily] = useState<Record<string, boolean>>({});
  const [restartingEngine, setRestartingEngine] = useState(false);
  const debounceTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [previewInput, setPreviewInput] = useState(
    "2026 年发布的 v2.5.1 版本，实测 5.20 准确率提升 30%，支持 Qwen3 本地离线推理。",
  );
  const [newTerm, setNewTerm] = useState("");
  const [newSpoken, setNewSpoken] = useState("");
  const [newNote, setNewNote] = useState("");
  const [aiDraft, setAiDraft] = useState<AiProviderSettings>({
    baseUrl: settings.ai?.baseUrl ?? "",
    apiKey: settings.ai?.apiKey ?? "",
    model: settings.ai?.model ?? "",
  });
  const [aiTesting, setAiTesting] = useState(false);
  const [aiSaving, setAiSaving] = useState(false);
  const [aiStatusMsg, setAiStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (tab === "models" && activeFamilyKey !== null) {
          setActiveFamilyKey(null);
          setConfirmDeletePkgId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, tab, activeFamilyKey]);

  useEffect(() => {
    const timers = debounceTimersRef.current;
    return () => {
      for (const t of Object.values(timers)) clearTimeout(t);
    };
  }, []);

  const previewAnalysis = analyzePronunciationLocal(previewInput, settings.pronunciation);
  const previewHits = previewAnalysis.spans.filter((s) => s.source !== "plain").length;

  const families: ModelFamilySpec[] =
    modelFamilies.length > 0
      ? modelFamilies
      : [
          {
            family: "qwen3_tts",
            displayName: "Qwen3-TTS",
            subtitle: "本地语音合成模型（Base 克隆 / CustomVoice 预设 / VoiceDesign 设计）",
            category: "tts",
            supportsParamPanel: false,
          },
          {
            family: "qwen3_asr",
            displayName: "Qwen3-ASR",
            subtitle: "离线语音识别，用于音视频导入转写与克隆参考文本提取",
            category: "asr",
            supportsParamPanel: false,
          },
          {
            family: "qwen3_forced_aligner",
            displayName: "Qwen3-ForcedAligner",
            subtitle: "词级强制对齐，驱动字幕毫秒级时间戳与漏字质检",
            category: "speech_analysis",
            supportsParamPanel: false,
          },
          {
            family: "silero_vad",
            displayName: "Silero VAD",
            subtitle: "内置 16kHz 语音端点检测，自动切分导入录音段落",
            category: "vad",
            supportsParamPanel: false,
          },
        ];

  const isReady = engineStatus.state === "ready";

  const commitFamilyParams = async (fam: ModelFamilySpec, nextParams: ModelFamilyParams) => {
    const persisted = buildPersistedParams(fam, nextParams);
    const res = await onUpdateModelFamilyParams(fam.family, persisted);
    if (res?.requiresEngineRestart) {
      setRestartNeededByFamily((prev) => ({ ...prev, [fam.family]: true }));
    }
  };

  const updateFamilyOption = (
    fam: ModelFamilySpec,
    opt: ModelOptionSpec,
    value: unknown,
    immediate: boolean,
  ) => {
    const current =
      draftParamsByFamily[fam.family] ??
      buildEffectiveParams(fam, settings.modelParams?.[fam.family]);
    const nextParams: ModelFamilyParams = {
      requestOptions: { ...current.requestOptions },
      sessionOptions: { ...current.sessionOptions },
    };
    if (opt.scope === "request") {
      nextParams.requestOptions[opt.name] = value;
    } else {
      nextParams.sessionOptions[opt.name] = value;
    }
    setDraftParamsByFamily((prev) => ({ ...prev, [fam.family]: nextParams }));

    const prevTimer = debounceTimersRef.current[fam.family];
    if (prevTimer) clearTimeout(prevTimer);

    if (immediate) {
      void commitFamilyParams(fam, nextParams);
    } else {
      debounceTimersRef.current[fam.family] = setTimeout(() => {
        void commitFamilyParams(fam, nextParams);
      }, 200);
    }
  };

  const applyFamilyPreset = (fam: ModelFamilySpec, preset: ModelParamPreset) => {
    const current =
      draftParamsByFamily[fam.family] ??
      buildEffectiveParams(fam, settings.modelParams?.[fam.family]);
    const nextParams: ModelFamilyParams = {
      requestOptions: { ...current.requestOptions, ...preset.requestOptions },
      sessionOptions: { ...current.sessionOptions },
    };
    const prevTimer = debounceTimersRef.current[fam.family];
    if (prevTimer) clearTimeout(prevTimer);
    setDraftParamsByFamily((prev) => ({ ...prev, [fam.family]: nextParams }));
    void commitFamilyParams(fam, nextParams);
  };

  const resetFamilyParams = async (fam: ModelFamilySpec) => {
    const prevTimer = debounceTimersRef.current[fam.family];
    if (prevTimer) clearTimeout(prevTimer);
    setDraftParamsByFamily((prev) => {
      const copy = { ...prev };
      delete copy[fam.family];
      return copy;
    });
    const res = await onResetModelFamilyParams(fam.family);
    if (res?.requiresEngineRestart) {
      setRestartNeededByFamily((prev) => ({ ...prev, [fam.family]: true }));
    }
  };

  const renderOptionControl = (
    fam: ModelFamilySpec,
    opt: ModelOptionSpec,
    effective: ModelFamilyParams,
    showScopeBadge: boolean,
  ) => {
    const rawVal =
      opt.scope === "request"
        ? effective.requestOptions[opt.name]
        : effective.sessionOptions[opt.name];
    const copy = OPTION_COPY[opt.name];
    const label = copy?.label ?? opt.name;
    const hint = copy?.hint ?? opt.description;

    if (opt.valueType === "bool") {
      const checked = Boolean(rawVal);
      return (
        <label className="param-row" key={`${opt.scope}-${opt.name}`} style={{ cursor: "pointer" }}>
          <div className="param-meta">
            <div className="param-label-line">
              <span className="param-label">{label}</span>
              <span className="param-key">{opt.name}</span>
              {showScopeBadge && (
                <span className={`param-scope-badge ${opt.scope === "request" ? "hot" : "session"}`}>
                  {opt.scope === "request" ? "热生效" : "需重启"}
                </span>
              )}
            </div>
            {hint && <div className="param-desc">{hint}</div>}
          </div>
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => updateFamilyOption(fam, opt, e.target.checked, true)}
            data-testid={`param-${fam.family}-${opt.name}`}
            style={{ width: 15, height: 15, accentColor: "var(--accent)", flexShrink: 0 }}
          />
        </label>
      );
    }

    if (opt.valueType === "enum" && opt.values && opt.values.length > 0) {
      const selected = typeof rawVal === "string" ? rawVal : (opt.values[0] ?? "");
      return (
        <div className="param-row" key={`${opt.scope}-${opt.name}`}>
          <div className="param-meta">
            <div className="param-label-line">
              <span className="param-label">{label}</span>
              <span className="param-key">{opt.name}</span>
              {showScopeBadge && (
                <span className={`param-scope-badge ${opt.scope === "request" ? "hot" : "session"}`}>
                  {opt.scope === "request" ? "热生效" : "需重启"}
                </span>
              )}
            </div>
            {hint && <div className="param-desc">{hint}</div>}
          </div>
          <select
            className="field-input"
            style={{ width: 132, flexShrink: 0 }}
            value={selected}
            onChange={(e) => updateFamilyOption(fam, opt, e.target.value, true)}
            data-testid={`param-${fam.family}-${opt.name}`}
          >
            {opt.values.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
      );
    }

    if (opt.valueType === "float" || opt.valueType === "int") {
      const range = getNumericRange(opt);
      const numeric =
        typeof rawVal === "number" && Number.isFinite(rawVal)
          ? rawVal
          : typeof opt.recommendedValue === "number"
            ? opt.recommendedValue
            : range.min;
      const parseNum = (raw: string) => {
        const parsed = opt.valueType === "int" ? parseInt(raw, 10) : parseFloat(raw);
        if (!Number.isFinite(parsed)) return null;
        const lower = opt.min ?? range.min;
        const clamped = opt.max !== undefined && opt.max !== null
          ? Math.min(opt.max, Math.max(lower, parsed))
          : Math.max(lower, parsed);
        return opt.valueType === "int" ? Math.round(clamped) : Math.round(clamped * 1000) / 1000;
      };
      return (
        <div className="param-row" key={`${opt.scope}-${opt.name}`}>
          <div className="param-meta">
            <div className="param-label-line">
              <span className="param-label">{label}</span>
              <span className="param-key">{opt.name}</span>
              {showScopeBadge && (
                <span className={`param-scope-badge ${opt.scope === "request" ? "hot" : "session"}`}>
                  {opt.scope === "request" ? "热生效" : "需重启"}
                </span>
              )}
            </div>
            {hint && <div className="param-desc">{hint}</div>}
          </div>
          <div className="param-slider-group">
            <input
              type="range"
              className="param-slider"
              min={range.min}
              max={range.max}
              step={range.step}
              value={Math.min(range.max, Math.max(range.min, numeric))}
              onChange={(e) => {
                const next = parseNum(e.target.value);
                if (next !== null) updateFamilyOption(fam, opt, next, false);
              }}
              data-testid={`param-slider-${fam.family}-${opt.name}`}
            />
            <input
              type="number"
              className="param-number-input"
              min={opt.min ?? range.min}
              max={opt.max ?? undefined}
              step={range.step}
              value={numeric}
              onChange={(e) => {
                const next = parseNum(e.target.value);
                if (next !== null) updateFamilyOption(fam, opt, next, false);
              }}
              data-testid={`param-${fam.family}-${opt.name}`}
            />
          </div>
        </div>
      );
    }

    return (
      <div className="param-row" key={`${opt.scope}-${opt.name}`}>
        <div className="param-meta">
          <div className="param-label-line">
            <span className="param-label">{label}</span>
            <span className="param-key">{opt.name}</span>
          </div>
          {hint && <div className="param-desc">{hint}</div>}
        </div>
        <input
          className="field-input"
          style={{ width: 140, flexShrink: 0 }}
          value={typeof rawVal === "string" ? rawVal : ""}
          onChange={(e) => updateFamilyOption(fam, opt, e.target.value, false)}
          data-testid={`param-${fam.family}-${opt.name}`}
        />
      </div>
    );
  };

  const ttsFamilies = families.filter((f) => f.category === "tts");
  const auxFamilies = families.filter((f) => f.category !== "tts");
  const activeFamily =
    tab === "models" && activeFamilyKey
      ? families.find((f) => f.family === activeFamilyKey) ?? null
      : null;
  const anyPendingRestart = isReady && Object.values(restartNeededByFamily).some(Boolean);
  const totalInstalledModels = models.filter((m) => m.isInstalled).length;

  const switchTab = (next: SettingsTab) => {
    setTab(next);
    setActiveFamilyKey(null);
    setConfirmDeletePkgId(null);
  };

  const activeFamilyEffective =
    activeFamily && activeFamily.supportsParamPanel
      ? draftParamsByFamily[activeFamily.family] ??
        buildEffectiveParams(activeFamily, settings.modelParams?.[activeFamily.family])
      : null;
  const activeFamilyPreset =
    activeFamily && activeFamilyEffective
      ? detectActivePreset(activeFamily, activeFamilyEffective)
      : null;

  const renderFamilyListRow = (fam: ModelFamilySpec, idx: number) => {
    const items = models.filter((m) => m.family === fam.family);
    const installedCount = items.filter((m) => m.isInstalled).length;
    const effective = fam.supportsParamPanel
      ? draftParamsByFamily[fam.family] ??
        buildEffectiveParams(fam, settings.modelParams?.[fam.family])
      : null;
    const activePreset = effective ? detectActivePreset(fam, effective) : null;
    const needsRestart = Boolean(restartNeededByFamily[fam.family]) && isReady;

    return (
      <button
        key={fam.family}
        type="button"
        className="model-family-row"
        style={{ borderTop: idx > 0 ? "1px solid var(--border-subtle)" : "none" }}
        onClick={() => {
          setActiveFamilyKey(fam.family);
          setConfirmDeletePkgId(null);
        }}
        data-testid={`model-family-row-${fam.family}`}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)" }}>
              {fam.displayName}
            </span>
            {fam.category === "tts" && <span className="family-active-pill">当前默认</span>}
            {fam.supportsParamPanel && (
              <span className={`family-preset-chip ${activePreset ? "preset" : ""}`}>
                {activePreset ? activePreset.label : "自定义参数"}
              </span>
            )}
            {needsRestart && <span className="param-scope-badge session">待重启生效</span>}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2 }}>
            {fam.subtitle}
          </div>
        </div>
        <div className="model-family-row-trailing">
          <span
            style={{
              fontSize: 11.5,
              fontFamily: "var(--font-mono)",
              color: installedCount > 0 ? "var(--status-green)" : "var(--text-tertiary)",
            }}
          >
            {fam.family === "silero_vad"
              ? installedCount > 0
                ? "内置就绪"
                : "缺失"
              : `已安装 ${installedCount}/${items.length}`}
          </span>
          <ChevronRight size={14} style={{ color: "var(--text-tertiary)" }} />
        </div>
      </button>
    );
  };

  return (
    <div className="modal-backdrop settings-modal-backdrop" onClick={onClose} data-testid="settings-modal">
      <div
        className="modal-card settings-modal-card"
        onClick={(e) => e.stopPropagation()}
        data-testid="settings-modal-card"
      >
        <aside className="settings-sidebar" data-testid="settings-sidebar">
          <div className="settings-sidebar-title">设置</div>

          <div className="settings-sidebar-scroll">
            <div className="settings-nav-group">
              <button
                type="button"
                className={`settings-nav-item ${tab === "engine" ? "active" : ""}`}
                onClick={() => switchTab("engine")}
                data-testid="settings-tab-engine"
              >
                <span className="settings-nav-label">
                  <Cpu size={14} />
                  <span className="settings-nav-text">引擎与存储</span>
                </span>
                <span
                  className={`status-dot ${isReady ? "green" : engineStatus.state === "failed" ? "red" : "muted"}`}
                />
              </button>

              <button
                type="button"
                className={`settings-nav-item ${tab === "models" ? "active" : ""}`}
                onClick={() => switchTab("models")}
                data-testid="settings-tab-models"
              >
                <span className="settings-nav-label">
                  <Boxes size={14} />
                  <span className="settings-nav-text">模型管理</span>
                </span>
                <span className="settings-nav-meta">
                  {anyPendingRestart && <span className="status-dot amber" title="会话级参数待重启生效" />}
                  <span className="settings-nav-count">{totalInstalledModels}</span>
                </span>
              </button>

              <button
                type="button"
                className={`settings-nav-item ${tab === "pronunciation" ? "active" : ""}`}
                onClick={() => switchTab("pronunciation")}
                data-testid="settings-tab-pronunciation"
              >
                <span className="settings-nav-label">
                  <BookOpen size={14} />
                  <span className="settings-nav-text">发音词典</span>
                </span>
                <span className="settings-nav-count">{settings.pronunciation.entries.length}</span>
              </button>

              <button
                type="button"
                className={`settings-nav-item ${tab === "ai" ? "active" : ""}`}
                onClick={() => switchTab("ai")}
                data-testid="settings-tab-ai"
              >
                <span className="settings-nav-label">
                  <Sparkles size={14} />
                  <span className="settings-nav-text">AI 服务</span>
                </span>
                <span
                  className={`status-dot ${settings.ai?.baseUrl && settings.ai?.model ? "green" : "muted"}`}
                />
              </button>
            </div>
          </div>

          <div className="settings-sidebar-footer">
            <div className="accent-swatch-pill">
              <button
                className={`accent-dot-btn ${accent === "bear" ? "active" : ""}`}
                onClick={() => onChangeAccent("bear")}
                title="Bear 朱红"
                data-testid="accent-bear"
              >
                <span className="accent-dot" style={{ background: appearance === "dark" ? "#EE645B" : "#D6453D" }} />
              </button>
              <button
                className={`accent-dot-btn ${accent === "things" ? "active" : ""}`}
                onClick={() => onChangeAccent("things")}
                title="Things 蔚蓝"
                data-testid="accent-things"
              >
                <span className="accent-dot" style={{ background: appearance === "dark" ? "#4E93FF" : "#2272E5" }} />
              </button>
            </div>
            <button
              className="btn-icon"
              onClick={onToggleAppearance}
              title="切换浅色 / 深色"
              data-testid="toggle-appearance"
            >
              {appearance === "dark" ? <Sun size={13} /> : <Moon size={13} />}
            </button>
          </div>
        </aside>

        <section className="settings-content-pane">
          <header className="settings-content-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              {tab === "engine" && (
                <span style={{ fontSize: 14, fontWeight: 650 }}>引擎与存储</span>
              )}
              {tab === "models" && !activeFamily && (
                <span style={{ fontSize: 14, fontWeight: 650 }}>模型管理</span>
              )}
              {tab === "models" && activeFamily && (
                <>
                  <button
                    type="button"
                    className="settings-back-btn"
                    onClick={() => {
                      setActiveFamilyKey(null);
                      setConfirmDeletePkgId(null);
                    }}
                    data-testid="family-detail-back-btn"
                  >
                    <ChevronLeft size={14} />
                    <span>模型管理</span>
                  </button>
                  <span style={{ color: "var(--border-hairline)" }}>/</span>
                  <span style={{ fontSize: 14, fontWeight: 650 }}>{activeFamily.displayName}</span>
                  {activeFamily.category === "tts" && (
                    <span className="family-active-pill">当前默认</span>
                  )}
                  {activeFamily.supportsParamPanel && (
                    <span
                      className={`family-preset-chip ${activeFamilyPreset ? "preset" : ""}`}
                      data-testid={`family-preset-badge-${activeFamily.family}`}
                    >
                      {activeFamilyPreset ? activeFamilyPreset.label : "自定义参数"}
                    </span>
                  )}
                </>
              )}
              {tab === "pronunciation" && (
                <span style={{ fontSize: 14, fontWeight: 650 }}>发音词典</span>
              )}
            </div>
            <button className="btn-icon" onClick={onClose} title="关闭 (Esc)" data-testid="settings-close-btn">
              <X size={14} />
            </button>
          </header>

          <div className="settings-content-scroll">
            {tab === "engine" && (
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
                      <button
                        className="btn-secondary"
                        onClick={() => {
                          setRestartNeededByFamily({});
                          onStopEngine();
                        }}
                        disabled={!isReady}
                      >
                        停止
                      </button>
                    </div>
                  </div>
                </div>

                <div className="inspector-card">
                  <div style={{ fontSize: 13, fontWeight: 600 }}>全局存储与下载源</div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 500 }}>全局模型根目录</div>
                      <div
                        style={{
                          fontSize: 11,
                          fontFamily: "var(--font-mono)",
                          color: "var(--text-secondary)",
                          marginTop: 2,
                          wordBreak: "break-all",
                        }}
                      >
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
                    <div style={{ fontSize: 12, fontWeight: 500 }}>模型下载源</div>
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
              </>
            )}

            {tab === "models" && !activeFamily && (
              <>
                <div className="inspector-card">
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>模型选择 · 语音合成（TTS）</div>
                    <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
                      点击模型家族进入二级菜单，管理权重文件、下载与推理参数
                    </div>
                  </div>
                  <div className="model-family-list">
                    {ttsFamilies.map((fam, idx) => renderFamilyListRow(fam, idx))}
                  </div>
                </div>

                <div className="inspector-card">
                  <div style={{ fontSize: 13, fontWeight: 600 }}>配套能力模型（转写 · 对齐 · 切分）</div>
                  <div className="model-family-list">
                    {auxFamilies.map((fam, idx) => renderFamilyListRow(fam, idx))}
                  </div>
                </div>
              </>
            )}

            {tab === "models" && activeFamily && (() => {
              const rawItems = models.filter((m) => m.family === activeFamily.family);
              // Keep installed weights first, then recommended packages, so large family catalogs stay scannable.
              const items = [...rawItems].sort((a, b) => {
                if (a.isInstalled !== b.isInstalled) return a.isInstalled ? -1 : 1;
                if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
                return a.displayName.localeCompare(b.displayName);
              });
              const installedCount = items.filter((m) => m.isInstalled).length;
              const totalInstalledBytes = items.reduce(
                (sum, m) => sum + (m.isInstalled && m.sizeBytes ? m.sizeBytes : 0),
                0,
              );
              const isAdvOpen = Boolean(expandedAdvancedFamilies[activeFamily.family]);
              const coreOptions = (activeFamily.options ?? []).filter((o) => o.isCore);
              const advancedOptions = (activeFamily.options ?? []).filter((o) => !o.isCore);
              const needsRestart = Boolean(restartNeededByFamily[activeFamily.family]) && isReady;

              return (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 14 }}
                  data-testid={`family-detail-view-${activeFamily.family}`}
                >
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                    {activeFamily.subtitle}
                  </div>

                  {needsRestart && (
                    <div
                      className="param-restart-banner"
                      data-testid={`family-restart-banner-${activeFamily.family}`}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <AlertTriangle size={13} style={{ color: "var(--status-amber)", flexShrink: 0 }} />
                        <span>会话级参数已变更，重启引擎后生效</span>
                      </div>
                      <button
                        className="btn-secondary"
                        disabled={restartingEngine}
                        onClick={async () => {
                          setRestartingEngine(true);
                          try {
                            const ok = await onRestartEngine();
                            if (ok) setRestartNeededByFamily({});
                          } finally {
                            setRestartingEngine(false);
                          }
                        }}
                        data-testid={`family-restart-engine-btn-${activeFamily.family}`}
                      >
                        <RefreshCw size={11} />
                        <span>{restartingEngine ? "重启中..." : "立即重启"}</span>
                      </button>
                    </div>
                  )}

                  {activeFamily.supportsParamPanel && activeFamilyEffective && (
                    <div className="inspector-card" data-testid={`family-params-panel-${activeFamily.family}`}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <SlidersHorizontal size={13} style={{ color: "var(--accent)" }} />
                          <span style={{ fontSize: 13, fontWeight: 600 }}>推理参数</span>
                        </div>
                        <button
                          className="btn-secondary"
                          style={{ padding: "4px 9px", fontSize: 11 }}
                          onClick={() => void resetFamilyParams(activeFamily)}
                          data-testid={`param-reset-${activeFamily.family}`}
                        >
                          <RotateCcw size={11} />
                          <span>恢复推荐默认</span>
                        </button>
                      </div>

                      {(activeFamily.presets ?? []).length > 0 && (
                        <div className="param-preset-pills">
                          {(activeFamily.presets ?? []).map((preset) => (
                            <button
                              key={preset.id}
                              className={`param-preset-pill ${activeFamilyPreset?.id === preset.id ? "active" : ""}`}
                              title={preset.description}
                              onClick={() => applyFamilyPreset(activeFamily, preset)}
                              data-testid={`param-preset-${activeFamily.family}-${preset.id}`}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="param-list">
                        {coreOptions.map((opt) =>
                          renderOptionControl(activeFamily, opt, activeFamilyEffective, true),
                        )}
                      </div>

                      {advancedOptions.length > 0 && (
                        <>
                          <button
                            className="param-advanced-toggle"
                            onClick={() =>
                              setExpandedAdvancedFamilies((prev) => ({
                                ...prev,
                                [activeFamily.family]: !prev[activeFamily.family],
                              }))
                            }
                            data-testid={`family-advanced-toggle-${activeFamily.family}`}
                          >
                            {isAdvOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            <span>高级参数（{advancedOptions.length} 项）</span>
                          </button>
                          {isAdvOpen && (
                            <div
                              className="param-list"
                              data-testid={`family-advanced-list-${activeFamily.family}`}
                            >
                              {advancedOptions.map((opt) =>
                                renderOptionControl(activeFamily, opt, activeFamilyEffective, true),
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  <div className="inspector-card">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>模型文件管理</div>
                        <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
                          已安装 {installedCount}/{items.length}
                          {totalInstalledBytes > 0 ? ` · 共占用 ${formatBytes(totalInstalledBytes)}` : ""}
                        </div>
                      </div>
                      {activeFamily.family !== "silero_vad" && (
                        <select
                          className="field-input"
                          style={{ width: 172 }}
                          value={settings.downloadMirror}
                          onChange={(e) => onChangeMirror(e.target.value as ModelDownloadMirror)}
                          aria-label="模型下载源"
                        >
                          <option value="modelscope">ModelScope 国内镜像</option>
                          <option value="huggingface">HuggingFace 官方源</option>
                        </select>
                      )}
                    </div>

                    {activeFamily.family !== "silero_vad" && (
                      <div className="family-root-bar">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>全局模型根目录</div>
                          <div
                            style={{
                              fontSize: 11,
                              fontFamily: "var(--font-mono)",
                              color: "var(--text-secondary)",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              marginTop: 1,
                            }}
                            title={modelsDirectory}
                          >
                            {modelsDirectory}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                          <button className="btn-secondary" onClick={onRevealModelsDir}>
                            <FolderOpen size={12} /> 打开
                          </button>
                          <button className="btn-secondary" onClick={onPickModelsDir}>
                            更改目录...
                          </button>
                        </div>
                      </div>
                    )}

                    {items.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        未在引擎 model_specs 目录中找到此模型族规格。
                      </div>
                    ) : (
                      <div style={{ background: "var(--bg-surface)", borderRadius: 9, overflow: "hidden" }}>
                        {items.map((entry, idx) => {
                          const isConfirmingDel = confirmDeletePkgId === entry.packageId;
                          return (
                            <div
                              key={entry.packageId}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                                padding: "9px 12px",
                                borderTop: idx > 0 ? "1px solid var(--border-subtle)" : "none",
                              }}
                              data-testid={`model-pkg-row-${entry.packageId}`}
                            >
                              <div style={{ minWidth: 0 }}>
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
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--text-secondary)" }}>
                                    {formatBytes(entry.sizeBytes)}
                                  </span>
                                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, color: "var(--status-green)" }}>
                                    <CheckCircle2 size={13} />
                                    <span>已安装</span>
                                  </span>
                                  <button
                                    className="btn-icon"
                                    title="在访达中定位模型文件"
                                    onClick={() => onRevealPath(entry.installedPath ?? modelsDirectory)}
                                    data-testid={`model-reveal-${entry.packageId}`}
                                  >
                                    <FolderOpen size={13} />
                                  </button>
                                  {entry.family !== "silero_vad" &&
                                    (isConfirmingDel ? (
                                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                        <button
                                          className="btn-secondary"
                                          style={{
                                            padding: "3px 8px",
                                            fontSize: 11,
                                            color: "var(--status-red)",
                                            borderColor: "var(--status-red)",
                                          }}
                                          onClick={async () => {
                                            await onDeleteModel(entry.family, entry.packageId);
                                            setConfirmDeletePkgId(null);
                                          }}
                                          data-testid={`model-delete-confirm-${entry.packageId}`}
                                        >
                                          确认删除
                                        </button>
                                        <button
                                          className="btn-secondary"
                                          style={{ padding: "3px 7px", fontSize: 11 }}
                                          onClick={() => setConfirmDeletePkgId(null)}
                                        >
                                          取消
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        className="btn-icon"
                                        title="删除本地模型文件释放磁盘"
                                        onClick={() => setConfirmDeletePkgId(entry.packageId)}
                                        data-testid={`model-delete-${entry.packageId}`}
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    ))}
                                </div>
                              ) : downloadProgress[entry.packageId] !== undefined ? (
                                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--accent)" }}>
                                  下载中 {downloadProgress[entry.packageId]}%
                                </span>
                              ) : (
                                <button
                                  className="btn-secondary"
                                  onClick={() => onDownloadModel(entry.family, entry.packageId)}
                                  data-testid={`model-download-${entry.packageId}`}
                                >
                                  <Download size={12} /> 下载
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {tab === "pronunciation" && (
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

            {tab === "ai" && (
              <div className="settings-card" data-testid="settings-ai-panel">
                <div className="card-title-row">
                  <span>全局 AI 服务（OpenAI 兼容接口）</span>
                  <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                    供文本智能分角与后续 AI 功能共用
                  </span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>
                      Base URL
                    </div>
                    <input
                      className="field-input"
                      placeholder="https://api.openai.com/v1 或 http://localhost:11434/v1"
                      value={aiDraft.baseUrl}
                      onChange={(e) => setAiDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
                      data-testid="ai-base-url-input"
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>
                      API Key（本地模型可留空）
                    </div>
                    <input
                      type="password"
                      className="field-input"
                      placeholder="sk-..."
                      value={aiDraft.apiKey}
                      onChange={(e) => setAiDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
                      data-testid="ai-api-key-input"
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>
                      Model
                    </div>
                    <input
                      className="field-input"
                      placeholder="gpt-4o-mini / deepseek-chat / qwen2.5:14b"
                      value={aiDraft.model}
                      onChange={(e) => setAiDraft((prev) => ({ ...prev, model: e.target.value }))}
                      data-testid="ai-model-input"
                    />
                  </div>
                </div>
                {aiStatusMsg && (
                  <div
                    style={{
                      fontSize: 12,
                      color: aiStatusMsg.ok ? "var(--status-green)" : "#dc2626",
                      marginTop: 4,
                    }}
                    data-testid="ai-status-msg"
                  >
                    {aiStatusMsg.text}
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={aiTesting || !aiDraft.baseUrl.trim() || !aiDraft.model.trim()}
                    onClick={async () => {
                      setAiTesting(true);
                      setAiStatusMsg(null);
                      try {
                        await backend.testAiConnection(aiDraft);
                        setAiStatusMsg({ ok: true, text: "连接测试成功" });
                      } catch (e) {
                        setAiStatusMsg({ ok: false, text: String(e) });
                      } finally {
                        setAiTesting(false);
                      }
                    }}
                    data-testid="ai-test-btn"
                  >
                    {aiTesting ? "测试中..." : "测试连接"}
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={aiSaving}
                    onClick={async () => {
                      setAiSaving(true);
                      setAiStatusMsg(null);
                      try {
                        await onUpdateAiSettings(aiDraft);
                        setAiStatusMsg({ ok: true, text: "已保存全局 AI 配置" });
                      } catch (e) {
                        setAiStatusMsg({ ok: false, text: String(e) });
                      } finally {
                        setAiSaving(false);
                      }
                    }}
                    data-testid="ai-save-btn"
                  >
                    {aiSaving ? "保存中..." : "保存配置"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
