import {
  AudioWaveform,
  FileAudio,
  Loader2,
  Mic,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  Snowflake,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { analyzePronunciationLocal, isTauriRuntime } from "../api/backend";
import type {
  AppearanceMode,
  AudioImportInspection,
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
  onAudition: (voiceId: string, text: string) => Promise<VoiceAuditionResult | undefined>;
  onReadAudioDataUrl: (audioPath: string) => Promise<string>;
  onFreezeDesigned: (params: {
    sourceId: string;
    newId: string;
    displayName: string;
    sampleAudioPath: string;
    referenceText: string;
  }) => Promise<void>;
  onAddPreset: (params: { id: string; displayName: string; preset: CustomVoiceId; defaultInstruct?: string }) => Promise<void>;
  onAddCloned: (params: {
    id: string;
    displayName: string;
    sourceAudioPath: string;
    referenceText: string;
    trimStartMs?: number | null;
    trimEndMs?: number | null;
  }) => Promise<VoiceProfile | undefined>;
  onPickAudioFile: () => Promise<string | null>;
  onInspectAudioFile: (audioPath: string) => Promise<AudioImportInspection>;
  onInspectVoiceReference: (voiceId: string) => Promise<AudioImportInspection>;
  onTranscribeAudioFile: (
    audioPath: string,
    trimStartMs?: number | null,
    trimEndMs?: number | null,
  ) => Promise<string>;
  onAddDesigned: (params: { id: string; displayName: string; instruct: string }) => Promise<void>;
  onDeleteVoice: (voiceId: string) => Promise<void>;
}

type VoiceCategory = "cloned" | "designed" | "preset";
type CategoryFilter = "all" | VoiceCategory;

interface ActiveAudioState {
  voiceId: string;
  kind: "audition" | "ref";
  progress: number;
}

const AUDITION_PRESETS = [
  { label: "数字实测", text: "欢迎回来，今天我们来实测本地 5.20 版本语音引擎，推理速度提升了 30%，而且完全离线运行。" },
  { label: "中英混排", text: "TakeOne 基于 Qwen3-TTS 与 ForcedAligner，修改任意一句台词即可增量重录并自动对齐字幕。" },
  { label: "口播开场", text: "大家好，这期视频我们不聊虚的，直接上手看真实工作流里最省时间的三件事。" },
];

const CARD_WAVEFORM_BARS = 30;
const PLACEHOLDER_PEAKS = Array.from({ length: CARD_WAVEFORM_BARS }, (_, i) => {
  const wave = Math.sin(i * 0.55) * 0.16 + Math.cos(i * 0.25) * 0.1;
  return Number(Math.max(0.18, Math.min(0.62, 0.36 + wave)).toFixed(2));
});

function downsamplePeaks(peaks: number[], targetCount: number): number[] {
  if (peaks.length === 0) return PLACEHOLDER_PEAKS;
  if (peaks.length <= targetCount) return peaks;
  const out: number[] = [];
  const step = peaks.length / targetCount;
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let maxVal = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j] > maxVal) maxVal = peaks[j];
    }
    out.push(maxVal);
  }
  return out;
}

function basenameNoExt(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  const file = parts[parts.length - 1] || "";
  return file.replace(/\.[^.]+$/, "");
}

function voiceMeta(voice: VoiceProfile): {
  category: VoiceCategory;
  tag: string;
  model: string;
  summary: string;
  accentColor: string;
} {
  if ("cloned" in voice.source) {
    const refText = voice.source.cloned.referenceText.trim();
    return {
      category: "cloned",
      tag: voice.source.cloned.frozenFromDesign ? "已固化" : "克隆",
      model: voice.source.cloned.frozenFromDesign
        ? `Qwen3-TTS Base · 固化自 ${voice.source.cloned.frozenFromDesign}`
        : refText
          ? "Qwen3-TTS Base · 高保真 ICL 母带克隆"
          : "Qwen3-TTS Base · 纯声纹 X-Vector 克隆",
      summary: refText ? `参考文本：${refText}` : `参考母带：${voice.source.cloned.referenceAudioFile}`,
      accentColor: "var(--status-teal)",
    };
  }
  if ("designed" in voice.source) {
    return {
      category: "designed",
      tag: "设计",
      model: "Qwen3-TTS VoiceDesign · 自然语言提示词驱动",
      summary: voice.source.designed.instruct,
      accentColor: "var(--accent)",
    };
  }
  return {
    category: "preset",
    tag: voice.source.preset.voiceID,
    model: `Qwen3-TTS CustomVoice · 内置预设 ${voice.source.preset.voiceID}`,
    summary: voice.source.preset.defaultInstruct || "Qwen3-TTS CustomVoice 原生内置音色",
    accentColor: "#2272E5",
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
  onAddCloned,
  onPickAudioFile,
  onInspectAudioFile,
  onInspectVoiceReference,
  onTranscribeAudioFile,
  onAddDesigned,
  onDeleteVoice,
}: VoiceBankProps) {
  const [drawerVoiceId, setDrawerVoiceId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [auditionText, setAuditionText] = useState(AUDITION_PRESETS[0].text);
  const [isAuditioning, setIsAuditioning] = useState(false);
  const [cardSynthesizingId, setCardSynthesizingId] = useState<string | null>(null);

  // Unified active voice playback (shared seamlessly between cards and drawer)
  const [activeAudio, setActiveAudio] = useState<ActiveAudioState | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  const playSeqRef = useRef(0);

  // Add / Clone modal state
  const [addModal, setAddModal] = useState<"clone" | "preset" | "designed" | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftInstruct, setDraftInstruct] = useState("");
  const [draftPreset, setDraftPreset] = useState<CustomVoiceId>("serena");

  // Master audio import & clone modal state
  const [cloneSourcePath, setCloneSourcePath] = useState<string | null>(null);
  const [cloneInspection, setCloneInspection] = useState<AudioImportInspection | null>(null);
  const [cloneRefText, setCloneRefText] = useState("");
  const [cloneTrimStartSec, setCloneTrimStartSec] = useState("0");
  const [cloneTrimEndSec, setCloneTrimEndSec] = useState("");
  const [cloneInspecting, setCloneInspecting] = useState(false);
  const [cloneTranscribing, setCloneTranscribing] = useState(false);
  const [cloneSubmitting, setCloneSubmitting] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [isPlayingMaster, setIsPlayingMaster] = useState(false);
  const [masterProgress, setMasterProgress] = useState(0);
  const masterAudioRef = useRef<HTMLAudioElement | null>(null);
  const masterTimerRef = useRef<number | null>(null);

  // Stored reference master audio cache for Cloned voices
  const [refCache, setRefCache] = useState<Record<string, AudioImportInspection>>({});

  const stopVoicePlayback = useCallback(() => {
    playSeqRef.current += 1;
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (voiceAudioRef.current) {
      voiceAudioRef.current.pause();
      voiceAudioRef.current = null;
    }
    setActiveAudio(null);
  }, []);

  const stopMasterPlayback = useCallback(() => {
    if (masterTimerRef.current !== null) {
      window.clearInterval(masterTimerRef.current);
      masterTimerRef.current = null;
    }
    if (masterAudioRef.current) {
      masterAudioRef.current.pause();
      masterAudioRef.current = null;
    }
    setIsPlayingMaster(false);
  }, []);

  useEffect(
    () => () => {
      stopVoicePlayback();
      stopMasterPlayback();
    },
    [stopVoicePlayback, stopMasterPlayback],
  );

  // Pre-inspect cloned voice references so cards display real waveforms & durations immediately
  useEffect(() => {
    let cancelled = false;
    const pending = voices.filter((v) => "cloned" in v.source && !refCache[v.id]);
    if (pending.length === 0) return;

    for (const v of pending) {
      void onInspectVoiceReference(v.id)
        .then((info) => {
          if (!cancelled) {
            setRefCache((prev) => (prev[v.id] ? prev : { ...prev, [v.id]: info }));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [voices, refCache, onInspectVoiceReference]);

  // Close drawer cleanly on Escape when no modal is blocking it
  useEffect(() => {
    if (!drawerVoiceId && !addModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (addModal) {
        stopMasterPlayback();
        setAddModal(null);
        setCloneError(null);
        return;
      }
      if (drawerVoiceId) {
        setDrawerVoiceId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerVoiceId, addModal, stopMasterPlayback]);

  // If the voice currently in drawer was deleted externally, close the drawer
  const drawerVoice = useMemo(
    () => (drawerVoiceId ? voices.find((v) => v.id === drawerVoiceId) ?? null : null),
    [voices, drawerVoiceId],
  );

  useEffect(() => {
    if (drawerVoiceId && !drawerVoice) {
      setDrawerVoiceId(null);
    }
  }, [drawerVoiceId, drawerVoice]);

  const startVoiceFilePlayback = useCallback(
    async (
      voiceId: string,
      kind: "audition" | "ref",
      audioPath: string,
      durationMs: number,
      seekFraction?: number,
    ) => {
      stopMasterPlayback();
      stopVoicePlayback();
      const seq = ++playSeqRef.current;
      const startFrac = seekFraction !== undefined ? Math.max(0, Math.min(1, seekFraction)) : 0;
      setActiveAudio({ voiceId, kind, progress: startFrac });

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
              setActiveAudio({ voiceId, kind, progress: Math.min(1, audio.currentTime / audio.duration) });
            }
          };
          audio.onended = () => {
            if (playSeqRef.current !== seq) return;
            setActiveAudio(null);
          };
          voiceAudioRef.current = audio;
          await audio.play();
          return;
        } catch {
          if (playSeqRef.current !== seq) return;
          // Fallback to deterministic timer in browser E2E mode
        }
      }

      const dur = Math.max(600, durationMs);
      const startWall = performance.now() - startFrac * dur;
      voiceTimerRef.current = window.setInterval(() => {
        if (playSeqRef.current !== seq) return;
        const frac = Math.min(1, (performance.now() - startWall) / dur);
        setActiveAudio({ voiceId, kind, progress: frac });
        if (frac >= 1) {
          stopVoicePlayback();
        }
      }, 60);
    },
    [onReadAudioDataUrl, stopMasterPlayback, stopVoicePlayback],
  );

  const handleCardQuickAudition = async (voice: VoiceProfile, seekFraction?: number) => {
    const isPlayingThis = activeAudio?.voiceId === voice.id;
    if (isPlayingThis && seekFraction === undefined) {
      stopVoicePlayback();
      return;
    }

    // 1. Prefer cached audition result if already synthesized
    const cachedAudition = auditionsByVoice[voice.id];
    if (cachedAudition) {
      await startVoiceFilePlayback(
        voice.id,
        "audition",
        cachedAudition.audioPath,
        cachedAudition.durationMs,
        seekFraction,
      );
      return;
    }

    // 2. For cloned voices without an audition cache, play stored reference master audio
    if ("cloned" in voice.source) {
      let refInfo = refCache[voice.id];
      if (!refInfo) {
        try {
          refInfo = await onInspectVoiceReference(voice.id);
          setRefCache((prev) => ({ ...prev, [voice.id]: refInfo }));
        } catch {
          return;
        }
      }
      await startVoiceFilePlayback(
        voice.id,
        "ref",
        refInfo.normalizedWavPath,
        refInfo.durationMs,
        seekFraction,
      );
      return;
    }

    // 3. For designed/preset voices without cache, synthesize default sample text on click & auto-play
    if (cardSynthesizingId) return;
    stopVoicePlayback();
    setCardSynthesizingId(voice.id);
    try {
      const sampleText = AUDITION_PRESETS[0].text;
      const res = await onAudition(voice.id, sampleText);
      if (res) {
        await startVoiceFilePlayback(voice.id, "audition", res.audioPath, res.durationMs);
      }
    } finally {
      setCardSynthesizingId((curr) => (curr === voice.id ? null : curr));
    }
  };

  const toggleRefPlay = async (voiceId: string, info: AudioImportInspection, seekFraction?: number) => {
    const isPlayingThis = activeAudio?.voiceId === voiceId && activeAudio.kind === "ref";
    if (isPlayingThis && seekFraction === undefined) {
      stopVoicePlayback();
      return;
    }
    await startVoiceFilePlayback(voiceId, "ref", info.normalizedWavPath, info.durationMs, seekFraction);
  };

  const toggleAuditionPlay = async (voiceId: string, res: VoiceAuditionResult, seekFraction?: number) => {
    const isPlayingThis = activeAudio?.voiceId === voiceId && activeAudio.kind === "audition";
    if (isPlayingThis && seekFraction === undefined) {
      stopVoicePlayback();
      return;
    }
    await startVoiceFilePlayback(voiceId, "audition", res.audioPath, res.durationMs, seekFraction);
  };

  const closeAddModal = () => {
    stopMasterPlayback();
    setAddModal(null);
    setCloneError(null);
  };

  const openCloneModal = () => {
    setDraftName("");
    setCloneSourcePath(null);
    setCloneInspection(null);
    setCloneRefText("");
    setCloneTrimStartSec("0");
    setCloneTrimEndSec("");
    setCloneError(null);
    setMasterProgress(0);
    setAddModal("clone");
  };

  const handlePickMasterAudio = async () => {
    setCloneError(null);
    const picked = await onPickAudioFile();
    if (!picked) return;
    stopMasterPlayback();
    setCloneSourcePath(picked);
    if (!draftName.trim()) {
      setDraftName(basenameNoExt(picked));
    }
    setCloneInspecting(true);
    try {
      const info = await onInspectAudioFile(picked);
      setCloneInspection(info);
      setCloneTrimStartSec("0");
      const totalSec = info.durationMs / 1000;
      setCloneTrimEndSec(totalSec > 15 ? "15.0" : totalSec.toFixed(1));
      setMasterProgress(0);
    } catch (err) {
      setCloneError(String(err));
      setCloneInspection(null);
    } finally {
      setCloneInspecting(false);
    }
  };

  const parsedTrimBoundsMs = (): { startMs: number | null; endMs: number | null } => {
    if (!cloneInspection) return { startMs: null, endMs: null };
    const startSec = Number.parseFloat(cloneTrimStartSec);
    const endSec = Number.parseFloat(cloneTrimEndSec);
    const totalMs = cloneInspection.durationMs;
    const startMs = Number.isFinite(startSec) ? Math.max(0, Math.round(startSec * 1000)) : 0;
    const endMs = Number.isFinite(endSec) ? Math.min(totalMs, Math.round(endSec * 1000)) : totalMs;
    if (startMs === 0 && Math.abs(endMs - totalMs) <= 120) {
      return { startMs: null, endMs: null };
    }
    return { startMs, endMs };
  };

  const toggleMasterPreviewPlay = async () => {
    if (!cloneInspection) return;
    if (isPlayingMaster) {
      stopMasterPlayback();
      return;
    }
    stopVoicePlayback();
    setIsPlayingMaster(true);
    setMasterProgress(0);

    const { startMs, endMs } = parsedTrimBoundsMs();
    const startSec = (startMs ?? 0) / 1000;
    const endSec = (endMs ?? cloneInspection.durationMs) / 1000;
    const clipMs = Math.max(300, (endSec - startSec) * 1000);

    if (isTauriRuntime()) {
      try {
        const dataUrl = await onReadAudioDataUrl(cloneInspection.normalizedWavPath);
        const audio = new Audio(dataUrl);
        audio.currentTime = startSec;
        audio.ontimeupdate = () => {
          if (audio.currentTime >= endSec) {
            stopMasterPlayback();
            setMasterProgress(1);
            return;
          }
          setMasterProgress(Math.max(0, Math.min(1, (audio.currentTime - startSec) / Math.max(0.1, endSec - startSec))));
        };
        audio.onended = () => {
          setIsPlayingMaster(false);
          setMasterProgress(1);
        };
        masterAudioRef.current = audio;
        await audio.play();
        return;
      } catch {
        // Fallback to deterministic timer in non-Tauri environments
      }
    }

    const startWall = performance.now();
    masterTimerRef.current = window.setInterval(() => {
      const frac = Math.min(1, (performance.now() - startWall) / clipMs);
      setMasterProgress(frac);
      if (frac >= 1) stopMasterPlayback();
    }, 60);
  };

  const ttsPreview = analyzePronunciationLocal(auditionText, pronunciation).spokenText;

  const searchFiltered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return voices;
    return voices.filter((v) => {
      const meta = voiceMeta(v);
      return (
        v.displayName.toLowerCase().includes(q) ||
        v.id.toLowerCase().includes(q) ||
        meta.tag.toLowerCase().includes(q) ||
        meta.summary.toLowerCase().includes(q)
      );
    });
  }, [voices, searchQuery]);

  const grouped = useMemo(
    () => ({
      cloned: searchFiltered.filter((v) => "cloned" in v.source),
      designed: searchFiltered.filter((v) => "designed" in v.source),
      preset: searchFiltered.filter((v) => "preset" in v.source),
    }),
    [searchFiltered],
  );

  const filterTabs: { id: CategoryFilter; label: string; count: number }[] = [
    { id: "all", label: "全部", count: searchFiltered.length },
    { id: "cloned", label: "克隆", count: grouped.cloned.length },
    { id: "designed", label: "设计", count: grouped.designed.length },
    { id: "preset", label: "预设", count: grouped.preset.length },
  ];

  const renderCard = (v: VoiceProfile) => {
    const meta = voiceMeta(v);
    const isDrawerOpen = drawerVoice?.id === v.id;
    const isPlaying = activeAudio?.voiceId === v.id;
    const isSynthesizing = cardSynthesizingId === v.id;
    const cachedAudition = auditionsByVoice[v.id];
    const cachedRef = refCache[v.id];
    const hasPlayableAudio = Boolean(cachedAudition || cachedRef);
    const rawPeaks = cachedAudition?.waveformPeaks ?? cachedRef?.waveformPeaks;
    const cardPeaks = rawPeaks ? downsamplePeaks(rawPeaks, CARD_WAVEFORM_BARS) : PLACEHOLDER_PEAKS;
    const durationMs = cachedAudition?.durationMs ?? cachedRef?.durationMs ?? null;
    const progress = isPlaying ? activeAudio.progress : 0;

    let statusLabel = "点击试听";
    if (isSynthesizing) {
      statusLabel = "合成中...";
    } else if (durationMs !== null) {
      statusLabel = `${(durationMs / 1000).toFixed(1)}s`;
    } else if (meta.category === "cloned") {
      statusLabel = "母带";
    }

    return (
      <div
        key={v.id}
        role="button"
        tabIndex={0}
        className={`voice-card ${isDrawerOpen ? "selected" : ""} ${isPlaying ? "playing" : ""}`}
        onClick={() => setDrawerVoiceId(v.id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setDrawerVoiceId(v.id);
          }
        }}
        data-testid={`voice-item-${v.id}`}
      >
        <div className="voice-card-header">
          <span
            className="monogram"
            style={{
              background: `color-mix(in srgb, ${meta.accentColor} 16%, transparent)`,
              color: meta.accentColor,
            }}
          >
            {v.displayName.slice(0, 1).toUpperCase()}
          </span>
          <div className="voice-card-title-block">
            <div className="voice-card-title-row">
              <span className="voice-card-name">{v.displayName}</span>
              <span className="pill-badge muted">{meta.tag}</span>
            </div>
            <div className="voice-card-id">{v.id}</div>
          </div>
          <span className="voice-card-speed">{v.defaultSpeed.toFixed(1)}x</span>
        </div>

        <p className="voice-card-summary">{meta.summary}</p>

        <div
          className="voice-card-audition"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`circle-play-btn ${isPlaying ? "active" : !hasPlayableAudio ? "render-action" : ""}`}
            disabled={isSynthesizing}
            onClick={(e) => {
              e.stopPropagation();
              void handleCardQuickAudition(v);
            }}
            title={isPlaying ? "暂停试听" : hasPlayableAudio ? "直接试听" : "合成并试听"}
            data-testid={`voice-card-play-${v.id}`}
          >
            {isSynthesizing ? (
              <Loader2 size={11} className="spin" />
            ) : isPlaying ? (
              <Pause size={11} />
            ) : (
              <Play size={11} />
            )}
          </button>

          <div
            className={`waveform-bars ${!rawPeaks ? "placeholder" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              if (!hasPlayableAudio || isSynthesizing) {
                void handleCardQuickAudition(v);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              void handleCardQuickAudition(v, frac);
            }}
          >
            {cardPeaks.map((p, idx, arr) => (
              <div
                key={idx}
                className={`waveform-bar ${progress > 0 && idx / arr.length <= progress ? "played" : ""}`}
                style={{ height: `${Math.round(Math.max(0.18, p) * 100)}%` }}
              />
            ))}
          </div>

          <span className="voice-card-duration">{statusLabel}</span>
        </div>
      </div>
    );
  };

  const renderGroupSection = (title: string, sub: string, items: VoiceProfile[], showHeader: boolean) => {
    if (items.length === 0) return null;
    return (
      <section className="voicebank-group" key={title}>
        {showHeader && (
          <div className="voicebank-group-header">
            <span>
              <strong>{title}</strong>{" "}
              <span className="voicebank-group-sub">{sub}</span>
            </span>
            <span className="voicebank-group-count">{items.length}</span>
          </div>
        )}
        <div className="voice-cards-grid">{items.map(renderCard)}</div>
      </section>
    );
  };

  const visibleEmpty =
    categoryFilter === "all"
      ? searchFiltered.length === 0
      : grouped[categoryFilter].length === 0;

  const drawerAudition = drawerVoice ? auditionsByVoice[drawerVoice.id] : undefined;
  const drawerRefInfo = drawerVoice ? refCache[drawerVoice.id] : undefined;
  const drawerAuditionPlaying = Boolean(
    drawerVoice && activeAudio?.voiceId === drawerVoice.id && activeAudio.kind === "audition",
  );
  const drawerAuditionProgress = drawerAuditionPlaying && activeAudio ? activeAudio.progress : 0;
  const drawerRefPlaying = Boolean(
    drawerVoice && activeAudio?.voiceId === drawerVoice.id && activeAudio.kind === "ref",
  );
  const drawerRefProgress = drawerRefPlaying && activeAudio ? activeAudio.progress : 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }} data-testid="voicebank-view">
      <div className="topbar" data-tauri-drag-region>
        <div className="topbar-title-group">
          <div className="topbar-title">全局音色库</div>
          <div className="topbar-subtitle">{voices.length} 个可用音色 · 卡片直点试听，点击卡片查看详情与固化</div>
        </div>
        <div className="topbar-actions">
          <button
            className="btn-primary"
            onClick={openCloneModal}
            data-testid="voicebank-import-clone-btn"
          >
            <Upload size={12.5} /> 导入母带克隆
          </button>
          <button className="btn-secondary" onClick={() => setAddModal("designed")}>
            <Sparkles size={12} /> 设计音色
          </button>
          <button className="btn-secondary" onClick={() => setAddModal("preset")}>
            <Plus size={12} /> 预设音色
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

      <div className="filter-strip voicebank-toolbar">
        <div className="filter-pills">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`filter-pill ${categoryFilter === tab.id ? "active" : ""}`}
              onClick={() => setCategoryFilter(tab.id)}
              data-testid={`voicebank-filter-${tab.id}`}
            >
              <span>{tab.label}</span>
              <span className="filter-pill-count">{tab.count}</span>
            </button>
          ))}
        </div>

        <div className="voicebank-search-wrap">
          <Search size={12.5} className="voicebank-search-icon" />
          <input
            type="text"
            className="voicebank-search-input"
            placeholder="搜索名称、ID 或风格提示..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            data-testid="voicebank-search-input"
          />
          {searchQuery && (
            <button
              type="button"
              className="icon-mini-btn"
              onClick={() => setSearchQuery("")}
              title="清空搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="voicebank-grid-scroll" data-testid="voicebank-grid">
        <div className="voicebank-grid-inner">
          {visibleEmpty ? (
            <div className="voicebank-empty" data-testid="voicebank-empty">
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                {voices.length === 0 ? "音色库暂无音色" : "没有找到匹配的音色"}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {voices.length === 0
                  ? "点击右上角导入母带克隆、设计新音色或添加内置预设。"
                  : "尝试更换搜索关键词或切换全部分类筛选。"}
              </div>
              {(searchQuery || categoryFilter !== "all") && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setSearchQuery("");
                    setCategoryFilter("all");
                  }}
                >
                  清除筛选条件
                </button>
              )}
            </div>
          ) : categoryFilter === "all" ? (
            <>
              {renderGroupSection("克隆音色", "Base", grouped.cloned, true)}
              {renderGroupSection("设计音色", "VoiceDesign", grouped.designed, true)}
              {renderGroupSection("预设音色", "CustomVoice", grouped.preset, true)}
            </>
          ) : (
            renderGroupSection(
              categoryFilter === "cloned" ? "克隆音色" : categoryFilter === "designed" ? "设计音色" : "预设音色",
              categoryFilter === "cloned" ? "Base" : categoryFilter === "designed" ? "VoiceDesign" : "CustomVoice",
              grouped[categoryFilter],
              false,
            )
          )}
        </div>
      </div>

      {/* Slide-over Voice Detail Drawer */}
      {drawerVoice && (() => {
        const meta = voiceMeta(drawerVoice);
        const isDesigned = meta.category === "designed";
        return (
          <div
            className="voice-drawer-backdrop"
            onClick={() => setDrawerVoiceId(null)}
            data-testid="voicebank-drawer-backdrop"
          >
            <aside
              className="voice-drawer"
              onClick={(e) => e.stopPropagation()}
              data-testid="voicebank-drawer"
            >
              <div className="voice-drawer-topbar">
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                  音色详情与试音台
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={async () => {
                      const targetId = drawerVoice.id;
                      if (activeAudio?.voiceId === targetId) {
                        stopVoicePlayback();
                      }
                      await onDeleteVoice(targetId);
                      setDrawerVoiceId((curr) => (curr === targetId ? null : curr));
                    }}
                    title="删除音色"
                    data-testid="voicebank-delete-btn"
                  >
                    <Trash2 size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-mini-btn"
                    onClick={() => setDrawerVoiceId(null)}
                    title="关闭抽屉 (Esc)"
                    data-testid="voicebank-drawer-close"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              <div className="voice-drawer-content">
                <div className="inspector-card" style={{ padding: 18 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span
                      className="monogram"
                      style={{
                        width: 44,
                        height: 44,
                        fontSize: 17,
                        background: `color-mix(in srgb, ${meta.accentColor} 16%, transparent)`,
                        color: meta.accentColor,
                      }}
                    >
                      {drawerVoice.displayName.slice(0, 1).toUpperCase()}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 17, fontWeight: 600 }}>{drawerVoice.displayName}</span>
                        <span className="take-chip">{drawerVoice.id}</span>
                        <span className="take-chip">{drawerVoice.defaultSpeed.toFixed(1)}x</span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 3 }}>{meta.model}</div>
                    </div>
                  </div>

                  <div className="tts-quote-block">
                    <div className="tts-quote-bar" />
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55 }}>{meta.summary}</div>
                  </div>

                  {meta.category === "cloned" && drawerRefInfo && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "9px 11px",
                        borderRadius: 9,
                        background: "var(--bg-surface)",
                      }}
                      data-testid="voicebank-ref-player"
                    >
                      <button
                        type="button"
                        className={`circle-play-btn ${drawerRefPlaying ? "active" : ""}`}
                        onClick={() => void toggleRefPlay(drawerVoice.id, drawerRefInfo)}
                        title="播放 / 暂停母带参考原声"
                        data-testid="voicebank-ref-play-btn"
                      >
                        {drawerRefPlaying ? <Pause size={11} /> : <Play size={11} />}
                      </button>
                      <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                        母带原声
                      </span>
                      <div
                        className="waveform-bars"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          void toggleRefPlay(drawerVoice.id, drawerRefInfo, frac);
                        }}
                      >
                        {drawerRefInfo.waveformPeaks.map((p, idx, arr) => (
                          <div
                            key={idx}
                            className={`waveform-bar ${drawerRefProgress > 0 && idx / arr.length <= drawerRefProgress ? "played" : ""}`}
                            style={{ height: `${Math.round(Math.max(0.18, p) * 100)}%` }}
                          />
                        ))}
                      </div>
                      <span className="duration-mono">{(drawerRefInfo.durationMs / 1000).toFixed(1)}s</span>
                    </div>
                  )}
                </div>

                <div className="inspector-card" style={{ padding: 18 }}>
                  <div className="card-title-row" style={{ flexWrap: "wrap", gap: 8 }}>
                    <span style={{ fontSize: 13.5 }}>即时试音台</span>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {AUDITION_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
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
                      type="button"
                      className="btn-primary"
                      disabled={isAuditioning || !auditionText.trim()}
                      onClick={async () => {
                        setIsAuditioning(true);
                        try {
                          const res = await onAudition(drawerVoice.id, auditionText);
                          if (res) {
                            await startVoiceFilePlayback(drawerVoice.id, "audition", res.audioPath, res.durationMs);
                          }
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

                  {drawerAudition && (
                    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: 10, borderRadius: 9, background: "var(--bg-surface)" }} data-testid="voicebank-audition-player">
                      <button
                        type="button"
                        className={`circle-play-btn ${drawerAuditionPlaying ? "active" : ""}`}
                        onClick={() => void toggleAuditionPlay(drawerVoice.id, drawerAudition)}
                      >
                        {drawerAuditionPlaying ? <Pause size={11} /> : <Play size={11} />}
                      </button>
                      <div
                        className="waveform-bars"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          void toggleAuditionPlay(drawerVoice.id, drawerAudition, frac);
                        }}
                      >
                        {drawerAudition.waveformPeaks.map((p, idx, arr) => (
                          <div
                            key={idx}
                            className={`waveform-bar ${drawerAuditionProgress > 0 && idx / arr.length <= drawerAuditionProgress ? "played" : ""}`}
                            style={{ height: `${Math.round(p * 100)}%` }}
                          />
                        ))}
                      </div>
                      <span className="duration-mono">{(drawerAudition.durationMs / 1000).toFixed(1)}s</span>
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
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={!drawerAudition}
                        onClick={async () => {
                          if (!drawerAudition) return;
                          const newId = `${drawerVoice.id}-frozen-${Date.now().toString().slice(-3)}`;
                          await onFreezeDesigned({
                            sourceId: drawerVoice.id,
                            newId,
                            displayName: `${drawerVoice.displayName} (固化)`,
                            sampleAudioPath: drawerAudition.audioPath,
                            referenceText: drawerAudition.text,
                          });
                          setDrawerVoiceId(newId);
                        }}
                        data-testid="voicebank-freeze-btn"
                      >
                        <Snowflake size={12} />
                        <span>{drawerAudition ? "用当前试音一键固化" : "请先点击上方合成试音"}</span>
                      </button>
                      {drawerAudition && (
                        <span style={{ fontSize: 11, color: "var(--status-green)" }}>已自动填充试音 WAV 与台词</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </div>
        );
      })()}

      {/* Import Master Audio for Voice Cloning Modal */}
      {addModal === "clone" && (
        <div className="modal-backdrop" onClick={closeAddModal} data-testid="clone-import-modal">
          <div className="modal-card" style={{ width: 540, padding: 20, gap: 14 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title-row">
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14.5 }}>
                <Upload size={15} style={{ color: "var(--accent)" }} />
                <span>导入母带创建克隆音色</span>
              </span>
              <button className="icon-mini-btn" onClick={closeAddModal}>
                <X size={14} />
              </button>
            </div>

            {cloneError && (
              <div style={{ padding: "8px 10px", borderRadius: 8, background: "var(--status-red-soft)", color: "var(--status-red)", fontSize: 12 }}>
                {cloneError}
              </div>
            )}

            {/* Step 1: Pick Master Audio File */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>1. 选择人声母带文件</div>
              <button
                className="btn-secondary"
                style={{
                  width: "100%",
                  justifyContent: "space-between",
                  padding: "11px 12px",
                  borderStyle: "dashed",
                }}
                onClick={() => void handlePickMasterAudio()}
                disabled={cloneInspecting}
                data-testid="clone-pick-audio-btn"
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <FileAudio size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {cloneInspecting
                      ? "正在解析母带音频..."
                      : cloneSourcePath
                        ? cloneSourcePath.split(/[\\/]/).pop()
                        : "点击选择 WAV / M4A / MP3 / FLAC / AIFF / MP4 音频"}
                  </span>
                </span>
                <span style={{ fontSize: 11.5, color: "var(--accent)" }}>
                  {cloneSourcePath ? "重新选择" : "浏览文件"}
                </span>
              </button>

              {cloneInspection && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    padding: 11,
                    borderRadius: 9,
                    background: "var(--bg-surface)",
                  }}
                  data-testid="clone-audio-preview"
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <button
                      className={`circle-play-btn ${isPlayingMaster ? "active" : ""}`}
                      onClick={() => void toggleMasterPreviewPlay()}
                      data-testid="clone-preview-play-btn"
                    >
                      {isPlayingMaster ? <Pause size={11} /> : <Play size={11} />}
                    </button>
                    <div className="waveform-bars">
                      {cloneInspection.waveformPeaks.map((p, idx, arr) => (
                        <div
                          key={idx}
                          className={`waveform-bar ${masterProgress > 0 && idx / arr.length <= masterProgress ? "played" : ""}`}
                          style={{ height: `${Math.round(p * 100)}%` }}
                        />
                      ))}
                    </div>
                    <span className="duration-mono">{(cloneInspection.durationMs / 1000).toFixed(1)}s</span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, color: "var(--text-secondary)" }}>
                    <span>截取区间（秒）</span>
                    <input
                      className="field-input"
                      style={{ width: 70, padding: "4px 7px", fontFamily: "var(--font-mono)" }}
                      value={cloneTrimStartSec}
                      onChange={(e) => setCloneTrimStartSec(e.target.value)}
                      data-testid="clone-trim-start"
                    />
                    <span>至</span>
                    <input
                      className="field-input"
                      style={{ width: 70, padding: "4px 7px", fontFamily: "var(--font-mono)" }}
                      value={cloneTrimEndSec}
                      onChange={(e) => setCloneTrimEndSec(e.target.value)}
                      data-testid="clone-trim-end"
                    />
                    <span style={{ marginLeft: "auto", color: cloneInspection.durationMs > 15_000 ? "var(--status-amber)" : "var(--text-tertiary)" }}>
                      建议 3–15 秒清晰干声
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Step 2: Voice Display Name */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>2. 音色名称</div>
              <input
                className="field-input"
                placeholder="例如：主理人干声母带"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                data-testid="clone-name-input"
              />
            </div>

            {/* Step 3: Reference Text + One-click ASR */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="card-title-row">
                <span style={{ fontSize: 12 }}>3. 母带对应参考文本（强烈建议填写）</span>
                <button
                  className="btn-secondary"
                  style={{ padding: "3px 9px", fontSize: 11 }}
                  disabled={!cloneSourcePath || cloneTranscribing}
                  onClick={async () => {
                    if (!cloneSourcePath) return;
                    setCloneError(null);
                    setCloneTranscribing(true);
                    try {
                      const { startMs, endMs } = parsedTrimBoundsMs();
                      const text = await onTranscribeAudioFile(cloneSourcePath, startMs, endMs);
                      setCloneRefText(text);
                    } catch (err) {
                      setCloneError(String(err));
                    } finally {
                      setCloneTranscribing(false);
                    }
                  }}
                  data-testid="clone-asr-btn"
                >
                  <Wand2 size={11.5} />
                  <span>{cloneTranscribing ? "识别中..." : "AI 自动识别 (ASR)"}</span>
                </button>
              </div>
              <textarea
                className="field-input"
                rows={3}
                placeholder="填写截取区间内说话人念出的准确文字（留空将自动回退纯声纹模式）"
                value={cloneRefText}
                onChange={(e) => setCloneRefText(e.target.value)}
                data-testid="clone-reftext-input"
              />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 2 }}>
              <button className="btn-secondary" onClick={closeAddModal}>
                取消
              </button>
              <button
                className="btn-primary"
                disabled={!cloneSourcePath || !draftName.trim() || cloneSubmitting || cloneInspecting}
                onClick={async () => {
                  if (!cloneSourcePath) return;
                  setCloneError(null);
                  setCloneSubmitting(true);
                  try {
                    const id = `clone-${Date.now().toString().slice(-6)}`;
                    const { startMs, endMs } = parsedTrimBoundsMs();
                    const created = await onAddCloned({
                      id,
                      displayName: draftName.trim(),
                      sourceAudioPath: cloneSourcePath,
                      referenceText: cloneRefText.trim(),
                      trimStartMs: startMs,
                      trimEndMs: endMs,
                    });
                    if (created) {
                      setDrawerVoiceId(created.id);
                      closeAddModal();
                    }
                  } catch (err) {
                    setCloneError(String(err));
                  } finally {
                    setCloneSubmitting(false);
                  }
                }}
                data-testid="clone-submit-btn"
              >
                <Upload size={12.5} />
                <span>{cloneSubmitting ? "正在导入并标准化..." : "创建克隆音色"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Preset / Designed Voice Modal */}
      {(addModal === "preset" || addModal === "designed") && (
        <div className="modal-backdrop" onClick={closeAddModal}>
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
              <button className="btn-secondary" onClick={closeAddModal}>取消</button>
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
                  closeAddModal();
                  setDrawerVoiceId(id);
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
