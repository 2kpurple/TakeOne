import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Crosshair,
  Download,
  Edit3,
  FolderOpen,
  Moon,
  PanelRight,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauriRuntime } from "../api/backend";
import type {
  AppearanceMode,
  ExportResult,
  MasteringConfig,
  PronunciationSpan,
  QcWarning,
  SegmentCardDto,
  SegmentDirectives,
  StemExportMode,
  TakeRecord,
  ThemeAccent,
  VoiceProfile,
  WorkbenchSnapshot,
} from "../types/takeone";

interface WorkbenchProps {
  snapshot: WorkbenchSnapshot;
  voices: VoiceProfile[];
  accent: ThemeAccent;
  appearance: AppearanceMode;
  inspectorOpen: boolean;
  isRendering: boolean;
  renderingSegId: string | null;
  onChangeAccent: (a: ThemeAccent) => void;
  onToggleAppearance: () => void;
  onToggleInspector: () => void;
  onSaveRawScript: (rawScript: string) => Promise<void>;
  onUpdateSegment: (params: {
    segmentId: string;
    speaker: string | null;
    spokenText: string;
    directives: SegmentDirectives;
  }) => Promise<void>;
  onAddSegment: (speaker: string | null, spokenText: string) => Promise<void>;
  onDeleteSegment: (segmentId: string) => Promise<void>;
  onAssignSpeaker: (speaker: string | null, voiceId: string) => Promise<void>;
  onSelectTake: (segmentId: string, takeId: string) => Promise<void>;
  onDeleteTake: (segmentId: string, takeId: string) => Promise<void>;
  onApplyInlineOverride: (segmentId: string, span: PronunciationSpan, newSpoken: string) => Promise<void>;
  onRemoveInlineOverride: (segmentId: string, span: PronunciationSpan) => Promise<void>;
  onAddGlobalPronunciation: (term: string, spoken: string) => Promise<void>;
  onRender: (onlySegmentId: string | null, forceRetake: boolean) => Promise<void>;
  onExport: (stemMode: StemExportMode, mastering: MasteringConfig) => Promise<ExportResult>;
  onReadAudioDataUrl: (audioPath: string) => Promise<string>;
  onRevealPath: (path: string) => Promise<void>;
}

type FilterKind = "all" | "pending" | "qc";

const SPEAKER_COLORS = ["#D6453D", "#2272E5", "#0F8482", "#C5760A", "#7C52D9", "#1E9454"];
const RATES = [0.85, 1.0, 1.25, 1.5];

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function formatQcWarning(w: QcWarning): string {
  if ("deadSilence" in w) return `检测到静音异常 (峰值 ${w.deadSilence.peak.toFixed(4)})`;
  if ("runawayDuration" in w) {
    return `音频时长异常 (${(w.runawayDuration.actualMs / 1000).toFixed(1)}s，超过预期 ${(w.runawayDuration.expectedMaxMs / 1000).toFixed(1)}s)`;
  }
  if ("excessiveHeadSilence" in w) return `开头静音偏长 (${w.excessiveHeadSilence.ms}ms)`;
  if ("excessiveTailSilence" in w) return `尾部静音偏长 (${w.excessiveTailSilence.ms}ms)`;
  return `词级对齐覆盖率偏低 (${Math.round(w.lowWordCoverage.ratio * 100)}%)`;
}

function selectedTakeOf(card: SegmentCardDto): TakeRecord | null {
  if (!card.selectedTakeId) return card.takes[card.takes.length - 1] ?? null;
  return card.takes.find((t) => t.id === card.selectedTakeId) ?? card.takes[card.takes.length - 1] ?? null;
}

function buildPronunciationCandidates(span: PronunciationSpan): string[] {
  const set = new Set<string>([span.spoken]);
  const d = span.display.trim();
  if (/^\d+\.\d+$/.test(d)) {
    const [i, f] = d.split(".");
    const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    const intCn = digits[Number(i)] ?? i;
    const digitByDigit = [...f].map((c) => digits[Number(c)] ?? c).join("");
    set.add(`${intCn}点${digitByDigit}`);
    if (f.length === 2 && f[1] === "0") {
      set.add(`${intCn}点${digits[Number(f[0])]}十`);
    }
    if (f.length === 2 && f[0] !== "0" && f[1] !== "0") {
      set.add(`${intCn}点${digits[Number(f[0])]}十${digits[Number(f[1])]}`);
    }
  } else if (/^(19|20)\d{2}$/.test(d)) {
    const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    set.add([...d].map((c) => digits[Number(c)] ?? c).join(""));
    if (d === "2026") set.add("两千零二十六");
  } else if (d.endsWith("%")) {
    set.add(span.spoken);
  }
  return Array.from(set).filter(Boolean).slice(0, 4);
}

function activeHighlightRange(
  card: SegmentCardDto,
  timeMs: number,
  durationMs: number,
): [number, number] | null {
  const text = card.displayText;
  if (!text || durationMs <= 0) return null;
  const clamped = Math.max(0, Math.min(durationMs, timeMs));

  if (card.alignedWords.length > 0) {
    let wordIdx = card.alignedWords.findIndex((w) => clamped >= w.startMs && clamped <= w.endMs);
    if (wordIdx === -1) {
      for (let i = card.alignedWords.length - 1; i >= 0; i -= 1) {
        if (clamped >= card.alignedWords[i].startMs) {
          wordIdx = i;
          break;
        }
      }
      if (wordIdx === -1) wordIdx = 0;
    }
    const activeWord = card.alignedWords[wordIdx];
    const directIdx = text.indexOf(activeWord.word);
    if (directIdx !== -1) {
      return [directIdx, directIdx + activeWord.word.length];
    }
    const matchingSpan = card.pronunciation.spans.find(
      (s) => s.spoken === activeWord.word || s.spoken.includes(activeWord.word),
    );
    if (matchingSpan) {
      return [matchingSpan.displayCharStart, matchingSpan.displayCharEnd];
    }
  }

  const ratio = clamped / durationMs;
  const chunkLen = Math.min(4, Math.max(2, Math.floor(text.length / 8)));
  const start = Math.min(
    Math.max(0, text.length - chunkLen),
    Math.floor(ratio * Math.max(1, text.length - chunkLen + 1)),
  );
  return [start, Math.min(text.length, start + chunkLen)];
}

export function Workbench({
  snapshot,
  voices,
  accent,
  appearance,
  inspectorOpen,
  isRendering,
  renderingSegId,
  onChangeAccent,
  onToggleAppearance,
  onToggleInspector,
  onSaveRawScript,
  onUpdateSegment,
  onAddSegment,
  onDeleteSegment,
  onAssignSpeaker,
  onSelectTake,
  onDeleteTake,
  onApplyInlineOverride,
  onRemoveInlineOverride,
  onAddGlobalPronunciation,
  onRender,
  onExport,
  onReadAudioDataUrl,
  onRevealPath,
}: WorkbenchProps) {
  const [mode, setMode] = useState<"script" | "markdown">("script");
  const [filter, setFilter] = useState<FilterKind>("all");
  const [selectedSegId, setSelectedSegId] = useState<string>(snapshot.cards[0]?.id ?? "");
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [rawDraft, setRawDraft] = useState(snapshot.rawScript);
  const [exportOpen, setExportOpen] = useState(false);
  const [stemMode, setStemMode] = useState<StemExportMode>("none");
  const [mastering, setMastering] = useState<MasteringConfig>(snapshot.config.mastering);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);

  const [popoverState, setPopoverState] = useState<{
    segmentId: string;
    span: PronunciationSpan;
    x: number;
    y: number;
    draft: string;
  } | null>(null);

  // Continuous queue playback state (keeps activeSegId + activeTimeMs on pause for persistent highlight)
  const [activePlaySegId, setActivePlaySegId] = useState<string | null>(null);
  const [activeTimeMs, setActiveTimeMs] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [draftSpeed, setDraftSpeed] = useState<number>(1.0);
  const [draftEmotion, setDraftEmotion] = useState<string>("");

  useEffect(() => {
    setRawDraft(snapshot.rawScript);
    setMastering(snapshot.config.mastering);
  }, [snapshot.config.id, snapshot.rawScript, snapshot.config.mastering]);

  useEffect(() => {
    if (!snapshot.cards.some((c) => c.id === selectedSegId)) {
      setSelectedSegId(snapshot.cards[0]?.id ?? "");
    }
  }, [snapshot.cards, selectedSegId]);

  const readyCards = useMemo(
    () => snapshot.cards.filter((c) => selectedTakeOf(c) !== null),
    [snapshot.cards],
  );

  const totalReadyDurationMs = useMemo(
    () => readyCards.reduce((sum, c) => sum + (selectedTakeOf(c)?.durationMs ?? 0), 0),
    [readyCards],
  );

  const filteredCards = useMemo(() => {
    if (filter === "pending") {
      return snapshot.cards.filter((c) => c.syncState.kind !== "upToDate");
    }
    if (filter === "qc") {
      return snapshot.cards.filter((c) => c.hasQcWarnings);
    }
    return snapshot.cards;
  }, [snapshot.cards, filter]);

  const groupedChapters = useMemo(() => {
    const groups: Array<{ title: string; cards: SegmentCardDto[] }> = [];
    for (const card of filteredCards) {
      const title = card.sectionTitle || "正文段落";
      const last = groups[groups.length - 1];
      if (last && last.title === title) {
        last.cards.push(card);
      } else {
        groups.push({ title, cards: [card] });
      }
    }
    return groups;
  }, [filteredCards]);

  const selectedCard = useMemo(
    () => snapshot.cards.find((c) => c.id === selectedSegId) ?? snapshot.cards[0] ?? null,
    [snapshot.cards, selectedSegId],
  );

  useEffect(() => {
    setDraftSpeed(selectedCard?.directives.speed ?? 1.0);
    setDraftEmotion(selectedCard?.directives.emotion ?? "");
  }, [selectedCard?.id, selectedCard?.directives.speed, selectedCard?.directives.emotion]);

  const stopPlaybackTimers = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
    }
  }, []);

  const startSegmentPlayback = useCallback(
    async (segId: string, startMs = 0) => {
      const card = snapshot.cards.find((c) => c.id === segId);
      const take = card ? selectedTakeOf(card) : null;
      if (!card || !take) return;

      stopPlaybackTimers();
      setActivePlaySegId(segId);
      setSelectedSegId(segId);
      const clampedStart = Math.max(0, Math.min(take.durationMs, startMs));
      setActiveTimeMs(clampedStart);
      setIsPlaying(true);

      const advanceQueue = () => {
        const idx = readyCards.findIndex((c) => c.id === segId);
        if (idx >= 0 && idx + 1 < readyCards.length) {
          void startSegmentPlayback(readyCards[idx + 1].id, 0);
        } else {
          stopPlaybackTimers();
          setIsPlaying(false);
          setActivePlaySegId(null);
          setActiveTimeMs(0);
        }
      };

      if (isTauriRuntime()) {
        try {
          const isAbsolute = /^([a-zA-Z]:[\\/]|\/)/.test(take.audioFile);
          const sep = snapshot.projectDirectory.includes("\\") ? "\\" : "/";
          const absPath = isAbsolute
            ? take.audioFile
            : `${snapshot.projectDirectory.replace(/[\\/]+$/, "")}${sep}${take.audioFile}`;
          const dataUrl = await onReadAudioDataUrl(absPath);
          const audio = new Audio(dataUrl);
          audio.playbackRate = playbackRate;
          audio.currentTime = clampedStart / 1000;
          audio.ontimeupdate = () => {
            setActiveTimeMs(Math.round(audio.currentTime * 1000));
          };
          audio.onended = advanceQueue;
          audioRef.current = audio;
          await audio.play();
          return;
        } catch {
          // Fall back to deterministic timer if audio playback fails
        }
      }

      const startedWall = performance.now();
      timerRef.current = window.setInterval(() => {
        const elapsed = (performance.now() - startedWall) * playbackRate;
        const nextMs = clampedStart + elapsed;
        if (nextMs >= take.durationMs) {
          setActiveTimeMs(take.durationMs);
          advanceQueue();
        } else {
          setActiveTimeMs(Math.round(nextMs));
        }
      }, 60);
    },
    [snapshot.cards, snapshot.projectDirectory, readyCards, playbackRate, onReadAudioDataUrl, stopPlaybackTimers],
  );

  const togglePlayPause = useCallback(() => {
    if (isPlaying) {
      stopPlaybackTimers();
      setIsPlaying(false);
      return;
    }
    const targetId =
      activePlaySegId && readyCards.some((c) => c.id === activePlaySegId)
        ? activePlaySegId
        : selectedCard && selectedTakeOf(selectedCard)
          ? selectedCard.id
          : readyCards[0]?.id;
    if (!targetId) return;
    const resumeMs =
      targetId === activePlaySegId &&
      activeTimeMs < ((selectedTakeOf(snapshot.cards.find((c) => c.id === targetId)!)?.durationMs ?? 0) - 80)
        ? activeTimeMs
        : 0;
    void startSegmentPlayback(targetId, resumeMs);
  }, [isPlaying, activePlaySegId, activeTimeMs, readyCards, selectedCard, snapshot.cards, startSegmentPlayback, stopPlaybackTimers]);

  const stepSegment = useCallback(
    (delta: number) => {
      if (readyCards.length === 0) return;
      const curId = activePlaySegId ?? selectedSegId;
      const idx = Math.max(0, readyCards.findIndex((c) => c.id === curId));
      const nextIdx = Math.max(0, Math.min(readyCards.length - 1, idx + delta));
      void startSegmentPlayback(readyCards[nextIdx].id, 0);
    },
    [readyCards, activePlaySegId, selectedSegId, startSegmentPlayback],
  );

  useEffect(() => {
    return () => stopPlaybackTimers();
  }, [stopPlaybackTimers]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Global workbench hotkeys: Space (play/pause), [ / ] (A/B take switch), Escape (close popover)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);

      if (e.key === "Escape") {
        setPopoverState(null);
        setExportOpen(false);
        setEditingSegId(null);
        return;
      }
      if (inInput) return;

      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if ((e.key === "[" || e.key === "]") && selectedCard && selectedCard.takes.length > 1) {
        e.preventDefault();
        const idx = selectedCard.takes.findIndex((t) => t.id === selectedCard.selectedTakeId);
        const current = idx >= 0 ? idx : selectedCard.takes.length - 1;
        const nextIdx = e.key === "[" ? Math.max(0, current - 1) : Math.min(selectedCard.takes.length - 1, current + 1);
        const nextTake = selectedCard.takes[nextIdx];
        if (nextTake && nextTake.id !== selectedCard.selectedTakeId) {
          void onSelectTake(selectedCard.id, nextTake.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlayPause, selectedCard, onSelectTake]);

  // Compute global timeline playhead position
  const activePlayCard = snapshot.cards.find((c) => c.id === activePlaySegId) ?? readyCards[0] ?? null;
  const globalPlayMs = useMemo(() => {
    if (!activePlaySegId) return 0;
    let sum = 0;
    for (const c of readyCards) {
      if (c.id === activePlaySegId) {
        return sum + activeTimeMs;
      }
      sum += selectedTakeOf(c)?.durationMs ?? 0;
    }
    return sum;
  }, [readyCards, activePlaySegId, activeTimeMs]);

  const renderCardText = (card: SegmentCardDto) => {
    const take = selectedTakeOf(card);
    const showHighlight = activePlaySegId === card.id && take !== null && (isPlaying || activeTimeMs > 0);
    const hlRange = showHighlight && take ? activeHighlightRange(card, activeTimeMs, take.durationMs) : null;

    return (
      <div
        className="segment-text"
        onDoubleClick={() => {
          setEditingSegId(card.id);
          setEditDraft(card.spokenText);
        }}
      >
        {card.pronunciation.spans.map((span) => {
          const isInteractive = span.source !== "plain";
          const sStart = span.displayCharStart;
          const sEnd = span.displayCharEnd;

          const renderSlice = () => {
            if (!hlRange || hlRange[1] <= sStart || hlRange[0] >= sEnd) {
              return span.display;
            }
            const relStart = Math.max(0, hlRange[0] - sStart);
            const relEnd = Math.min(span.display.length, hlRange[1] - sStart);
            return (
              <>
                {span.display.slice(0, relStart)}
                <span className="word-active" data-testid={`word-active-${card.id}`}>
                  {span.display.slice(relStart, relEnd)}
                </span>
                {span.display.slice(relEnd)}
              </>
            );
          };

          if (!isInteractive) {
            return <span key={span.id}>{renderSlice()}</span>;
          }

          return (
            <span
              key={span.id}
              role="button"
              tabIndex={0}
              className={`pron-token ${span.source === "inlineOverride" ? "override" : ""}`}
              title={`实际朗读：${span.spoken}（点击微调）`}
              data-testid={`pron-token-${card.id}-${span.id}`}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedSegId(card.id);
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const popW = 348;
                const popH = 230;
                const x = Math.max(16, Math.min(window.innerWidth - popW - 16, rect.left));
                const y =
                  rect.bottom + 8 + popH > window.innerHeight
                    ? Math.max(16, rect.top - popH - 8)
                    : rect.bottom + 8;
                setPopoverState({
                  segmentId: card.id,
                  span,
                  x,
                  y,
                  draft: span.spoken,
                });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  (e.currentTarget as HTMLElement).click();
                }
              }}
            >
              {renderSlice()}
            </span>
          );
        })}
      </div>
    );
  };

  const selectedTake = selectedCard ? selectedTakeOf(selectedCard) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }} data-testid="workbench-view">
      {/* Unified Top Workspace Bar */}
      <div className="topbar" data-tauri-drag-region data-testid="topbar">
        <div className="topbar-title-group">
          <div className="topbar-title">{snapshot.config.name}</div>
          <div className="topbar-subtitle">
            {snapshot.readyCount}/{snapshot.cards.length} 段已就绪 · 约 {formatClock(snapshot.estimatedTotalDurationMs)}
          </div>
        </div>

        <div className="segmented-pill">
          <button
            className={`segmented-btn ${mode === "script" ? "active" : ""}`}
            onClick={() => setMode("script")}
            data-testid="mode-script-btn"
          >
            剧本
          </button>
          <button
            className={`segmented-btn ${mode === "markdown" ? "active" : ""}`}
            onClick={() => setMode("markdown")}
            data-testid="mode-markdown-btn"
          >
            script.md
          </button>
        </div>

        <div className="topbar-actions">
          <div style={{ position: "relative" }}>
            <button
              className="btn-secondary"
              onClick={() => setExportOpen((v) => !v)}
              data-testid="topbar-export-btn"
            >
              <Download size={12.5} />
              <span>导出</span>
            </button>
            {exportOpen && (
              <div
                className="pron-popover"
                style={{ position: "absolute", top: "calc(100% + 8px)", right: 0, width: 292 }}
                data-testid="export-popover"
              >
                <div className="card-title-row">
                  <span>导出母带与字幕</span>
                  <button className="icon-mini-btn" onClick={() => setExportOpen(false)}>
                    <X size={13} />
                  </button>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {(
                    [
                      ["none", "仅导出合并母带 WAV + SRT"],
                      ["perSegment", "同时按段落导出独立分轨"],
                      ["perSpeaker", "同时按角色导出独立音轨"],
                    ] as const
                  ).map(([val, label]) => (
                    <label
                      key={val}
                      style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, cursor: "pointer" }}
                    >
                      <input
                        type="radio"
                        name="stemMode"
                        checked={stemMode === val}
                        onChange={() => setStemMode(val)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: 12,
                    padding: "6px 8px",
                    borderRadius: 7,
                    background: "var(--bg-surface)",
                    cursor: "pointer",
                  }}
                >
                  <span>母带响度归一化 (-16 LUFS)</span>
                  <input
                    type="checkbox"
                    checked={mastering.enabled}
                    onChange={(e) => setMastering({ ...mastering, enabled: e.target.checked })}
                  />
                </label>
                <button
                  className="btn-primary"
                  style={{ justifyContent: "center" }}
                  disabled={exporting || snapshot.readyCount === 0}
                  onClick={async () => {
                    setExporting(true);
                    try {
                      const res = await onExport(stemMode, mastering);
                      setLastExport(res);
                    } finally {
                      setExporting(false);
                    }
                  }}
                  data-testid="confirm-export-btn"
                >
                  <Download size={12.5} />
                  <span>{exporting ? "正在导出..." : "立即导出"}</span>
                </button>
                {lastExport && (
                  <button
                    className="btn-secondary"
                    style={{ justifyContent: "center" }}
                    onClick={() => void onRevealPath(lastExport.masterWavPath)}
                  >
                    <FolderOpen size={12.5} />
                    <span>打开导出目录 ({formatClock(lastExport.totalDurationMs)})</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <button
            className="btn-primary"
            disabled={isRendering || snapshot.unmappedSpeakers.length > 0}
            onClick={() => void onRender(null, false)}
            data-testid="topbar-render-btn"
          >
            <Sparkles size={13} />
            <span>{isRendering ? "配音合成中..." : "增量配音"}</span>
            {snapshot.pendingCount > 0 && !isRendering && (
              <span className="cta-count-pill">{snapshot.pendingCount}</span>
            )}
          </button>

          <div className="accent-swatch-pill">
            <button
              className={`accent-dot-btn ${accent === "bear" ? "active" : ""}`}
              onClick={() => onChangeAccent("bear")}
              title="Bear 朱红主题"
              data-testid="accent-bear"
            >
              <span className="accent-dot" style={{ background: appearance === "dark" ? "#EE645B" : "#D6453D" }} />
            </button>
            <button
              className={`accent-dot-btn ${accent === "things" ? "active" : ""}`}
              onClick={() => onChangeAccent("things")}
              title="Things 蔚蓝主题"
              data-testid="accent-things"
            >
              <span className="accent-dot" style={{ background: appearance === "dark" ? "#4E93FF" : "#2272E5" }} />
            </button>
          </div>

          <button
            className="btn-icon"
            onClick={onToggleAppearance}
            title="切换浅色 / 深色模式 (⌘⇧L)"
            data-testid="toggle-appearance"
          >
            {appearance === "dark" ? <Sun size={13.5} /> : <Moon size={13.5} />}
          </button>

          <button
            className={`btn-icon ${inspectorOpen ? "active" : ""}`}
            onClick={onToggleInspector}
            title="展开 / 折叠右侧检查器 (⌥⌘I)"
            data-testid="toggle-inspector"
          >
            <PanelRight size={13.5} />
          </button>
        </div>
      </div>

      {/* Main Split: Center Script Canvas + Right Inspector */}
      <div className="workbench-body">
        <div className="center-pane" data-testid="center-pane">
          {snapshot.unmappedSpeakers.length > 0 && (
            <div className="unmapped-banner" data-testid="unmapped-banner">
              <AlertTriangle size={14} style={{ color: "var(--status-amber)", flexShrink: 0 }} />
              <span style={{ flex: 1 }}>
                角色 {snapshot.unmappedSpeakers.join("、")} 尚未绑定音色，请先在右侧检查器分配音色后再开始合成。
              </span>
              {voices[0] && (
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    for (const sp of snapshot.unmappedSpeakers) {
                      await onAssignSpeaker(sp, voices[0].id);
                    }
                  }}
                >
                  全部绑定默认音色
                </button>
              )}
            </div>
          )}

          {mode === "script" ? (
            <>
              {/* Filter Triage Strip */}
              <div className="filter-strip" data-testid="filter-strip">
                <div className="filter-pills">
                  <button
                    className={`filter-pill ${filter === "all" ? "active" : ""}`}
                    onClick={() => setFilter("all")}
                    data-testid="filter-all"
                  >
                    <span>全部</span>
                    <span className="filter-pill-count">{snapshot.cards.length}</span>
                  </button>
                  <button
                    className={`filter-pill ${filter === "pending" ? "active" : ""}`}
                    onClick={() => setFilter("pending")}
                    data-testid="filter-pending"
                  >
                    <span>待合成与已修改</span>
                    <span className="filter-pill-count">{snapshot.pendingCount}</span>
                  </button>
                  <button
                    className={`filter-pill ${filter === "qc" ? "active" : ""}`}
                    onClick={() => setFilter("qc")}
                    data-testid="filter-qc"
                  >
                    <span>有质检告警</span>
                    <span className="filter-pill-count">{snapshot.qcWarningCount}</span>
                  </button>
                </div>
                <span className="filter-hint">点击虚线词微调读法 · Space 试听</span>
              </div>

              {/* Bear Editorial Script Stream */}
              <div className="script-scroll" data-testid="script-scroll">
                <div className="script-column">
                  {groupedChapters.map((group) => {
                    const readyInChapter = group.cards.filter((c) => selectedTakeOf(c) !== null).length;
                    return (
                      <div key={group.title}>
                        <div className="chapter-heading">
                          <span className="chapter-hash">#</span>
                          <span className="chapter-title">{group.title}</span>
                          <span className="chapter-progress">
                            {readyInChapter} / {group.cards.length}
                          </span>
                        </div>

                        {group.cards.map((card) => {
                          const isSelected = selectedCard?.id === card.id;
                          const isActivelyPlaying = activePlaySegId === card.id && isPlaying;
                          const isHighlightedCard = activePlaySegId === card.id && isSelected;
                          const isElevated = isSelected;
                          const take = selectedTakeOf(card);
                          const speakerColor = SPEAKER_COLORS[card.speakerColorIndex % SPEAKER_COLORS.length];
                          const isCardRendering = isRendering && (renderingSegId === null || renderingSegId === card.id);
                          const playFraction =
                            isHighlightedCard && take && take.durationMs > 0
                              ? Math.max(0, Math.min(1, activeTimeMs / take.durationMs))
                              : 0;

                          return (
                            <div
                              key={card.id}
                              ref={(el) => {
                                rowRefs.current[card.id] = el;
                              }}
                              className={`segment-row ${isElevated ? "elevated" : ""} ${
                                isActivelyPlaying ? "playing-active" : ""
                              }`}
                              onClick={() => {
                                setSelectedSegId(card.id);
                                if (!isPlaying && activePlaySegId !== card.id) {
                                  setActivePlaySegId(null);
                                  setActiveTimeMs(0);
                                }
                              }}
                              data-testid={`segment-row-${card.id}`}
                            >
                              <div className="segment-play-bar" />
                              <div className="segment-content">
                                <div className="segment-meta">
                                  <span className="speaker-chip">
                                    <span
                                      className="status-dot"
                                      style={{ background: speakerColor, width: 7, height: 7 }}
                                    />
                                    <span>{card.speaker || "默认旁白"}</span>
                                  </span>

                                  <span className="seg-id-mono">{card.id}</span>

                                  {isActivelyPlaying && (
                                    <span className="eq-bars" aria-label="播放中">
                                      <span className="eq-bar" />
                                      <span className="eq-bar" />
                                      <span className="eq-bar" />
                                    </span>
                                  )}

                                  {card.directives.pauseAfterMs ? (
                                    <span className="seg-directive-hint">停顿 {card.directives.pauseAfterMs}ms</span>
                                  ) : null}
                                  {card.directives.speed && Math.abs(card.directives.speed - 1) > 0.01 ? (
                                    <span className="seg-directive-hint">{card.directives.speed.toFixed(2)}x</span>
                                  ) : null}
                                  {card.directives.emotion ? (
                                    <span className="seg-directive-hint">{card.directives.emotion}</span>
                                  ) : null}

                                  {card.syncState.kind === "missing" && (
                                    <span className="pill-badge muted">待合成</span>
                                  )}
                                  {card.syncState.kind === "stale" && (
                                    <span className="pill-badge amber">已修改</span>
                                  )}
                                  {card.syncState.kind === "unmappedSpeaker" && (
                                    <span className="pill-badge red">未绑定音色</span>
                                  )}
                                  {card.hasQcWarnings && (
                                    <span className="pill-badge amber" data-testid={`qc-badge-${card.id}`}>
                                      <AlertTriangle size={10} />
                                      <span>质检告警</span>
                                    </span>
                                  )}

                                  <div className="segment-meta-right">
                                    <button
                                      className="icon-mini-btn"
                                      title="编辑本段台词"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedSegId(card.id);
                                        setEditingSegId(card.id);
                                        setEditDraft(card.spokenText);
                                      }}
                                      data-testid={`edit-seg-${card.id}`}
                                    >
                                      <Edit3 size={12} />
                                    </button>
                                  </div>
                                </div>

                                {editingSegId === card.id ? (
                                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                    <textarea
                                      className="field-input"
                                      rows={3}
                                      style={{ fontSize: 14, lineHeight: 1.6 }}
                                      value={editDraft}
                                      onChange={(e) => setEditDraft(e.target.value)}
                                      autoFocus
                                      data-testid={`edit-textarea-${card.id}`}
                                    />
                                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                                      <button
                                        className="btn-secondary"
                                        onClick={() => setEditingSegId(null)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        className="btn-primary"
                                        onClick={async () => {
                                          await onUpdateSegment({
                                            segmentId: card.id,
                                            speaker: card.speaker ?? null,
                                            spokenText: editDraft,
                                            directives: card.directives,
                                          });
                                          setEditingSegId(null);
                                        }}
                                        data-testid={`save-seg-${card.id}`}
                                      >
                                        <Check size={12} />
                                        <span>保存台词</span>
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  renderCardText(card)
                                )}

                                {take ? (
                                  <div className="inline-audio-strip">
                                    <button
                                      className={`circle-play-btn ${isActivelyPlaying ? "active" : ""}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (isActivelyPlaying) {
                                          stopPlaybackTimers();
                                          setIsPlaying(false);
                                        } else {
                                          void startSegmentPlayback(
                                            card.id,
                                            isHighlightedCard && activeTimeMs < take.durationMs - 80
                                              ? activeTimeMs
                                              : 0,
                                          );
                                        }
                                      }}
                                      data-testid={`seg-play-${card.id}`}
                                    >
                                      {isActivelyPlaying ? <Pause size={10.5} /> : <Play size={10.5} />}
                                    </button>

                                    <div
                                      className="waveform-bars"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                                        void startSegmentPlayback(card.id, Math.round(frac * take.durationMs));
                                      }}
                                    >
                                      {(card.waveformPeaks.length > 0 ? card.waveformPeaks : Array(36).fill(0.35)).map(
                                        (p, idx, arr) => (
                                          <div
                                            key={idx}
                                            className={`waveform-bar ${
                                              isHighlightedCard && idx / arr.length <= playFraction ? "played" : ""
                                            }`}
                                            style={{ height: `${Math.round(Math.max(0.18, p) * 100)}%` }}
                                          />
                                        ),
                                      )}
                                    </div>

                                    <span className="duration-mono">{(take.durationMs / 1000).toFixed(1)}s</span>
                                    <span className="take-chip">{take.id}</span>
                                  </div>
                                ) : (
                                  <div className="inline-audio-strip">
                                    <button
                                      className="btn-secondary"
                                      style={{ height: 24, padding: "0 9px", fontSize: 11.5 }}
                                      disabled={isCardRendering}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void onRender(card.id, false);
                                      }}
                                      data-testid={`seg-render-single-${card.id}`}
                                    >
                                      <Sparkles size={11.5} />
                                      <span>{isCardRendering ? "正在合成..." : "合成此句"}</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}

                  <div style={{ padding: "14px 12px 20px" }}>
                    <button
                      className="btn-secondary"
                      onClick={() => void onAddSegment(selectedCard?.speaker ?? null, "在这里输入新的口播台词。")}
                      data-testid="add-segment-btn"
                    >
                      <Plus size={12.5} />
                      <span>添加新段落</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Floating Frosted-Glass Capsule Dock (inside center-pane; never overlaps inspector) */}
              <div className="floating-dock-wrap">
                <div className="floating-dock" data-testid="floating-dock">
                  <div className="dock-transport">
                    <button
                      className="icon-mini-btn"
                      onClick={() => stepSegment(-1)}
                      disabled={readyCards.length === 0}
                      title="上一句"
                      data-testid="dock-prev-btn"
                    >
                      <SkipBack size={14} />
                    </button>
                    <button
                      className="dock-play-btn"
                      onClick={togglePlayPause}
                      disabled={readyCards.length === 0}
                      title="播放 / 暂停 (Space)"
                      data-testid="dock-play-btn"
                    >
                      {isPlaying ? <Pause size={14} /> : <Play size={14} style={{ marginLeft: 1.5 }} />}
                    </button>
                    <button
                      className="icon-mini-btn"
                      onClick={() => stepSegment(1)}
                      disabled={readyCards.length === 0}
                      title="下一句"
                      data-testid="dock-next-btn"
                    >
                      <SkipForward size={14} />
                    </button>
                  </div>

                  <div className="dock-meta">
                    <div className="dock-title">
                      {activePlayCard ? `${activePlayCard.speaker || "旁白"} · ${activePlayCard.id}` : "暂无可播段落"}
                    </div>
                    <div className="dock-time">
                      {formatClock(globalPlayMs)} / {formatClock(totalReadyDurationMs)}
                    </div>
                  </div>

                  <div className="dock-timeline" data-testid="dock-timeline">
                    {readyCards.map((c) => {
                      const tk = selectedTakeOf(c)!;
                      const isCur = c.id === activePlaySegId;
                      const segIdx = readyCards.findIndex((item) => item.id === c.id);
                      const curIdx = activePlaySegId
                        ? readyCards.findIndex((item) => item.id === activePlaySegId)
                        : -1;
                      const fillPct =
                        curIdx > segIdx
                          ? 100
                          : isCur && tk.durationMs > 0
                            ? Math.min(100, Math.round((activeTimeMs / tk.durationMs) * 100))
                            : 0;
                      return (
                        <div
                          key={c.id}
                          className={`dock-seg-track ${isCur ? "active" : ""}`}
                          style={{ flex: Math.max(1, tk.durationMs) }}
                          title={`${c.id} (${(tk.durationMs / 1000).toFixed(1)}s)`}
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                            void startSegmentPlayback(c.id, Math.round(frac * tk.durationMs));
                          }}
                        >
                          <div className="dock-seg-fill" style={{ width: `${fillPct}%` }} />
                        </div>
                      );
                    })}
                  </div>

                  <button
                    className={`dock-rate-btn ${playbackRate !== 1.0 ? "custom" : ""}`}
                    onClick={() => {
                      const nextIdx = (RATES.indexOf(playbackRate) + 1) % RATES.length;
                      setPlaybackRate(RATES[nextIdx]);
                    }}
                    title="切换试听倍速"
                    data-testid="dock-rate-btn"
                  >
                    {playbackRate.toFixed(playbackRate % 1 === 0 ? 1 : 2)}x
                  </button>

                  <button
                    className="icon-mini-btn"
                    title="定位到当前播放段落"
                    onClick={() => {
                      const id = activePlaySegId ?? selectedSegId;
                      rowRefs.current[id]?.scrollIntoView({ behavior: "smooth", block: "center" });
                    }}
                  >
                    <Crosshair size={13.5} />
                  </button>

                  <button
                    className="icon-mini-btn"
                    title="在文件管理器中打开项目目录"
                    onClick={() => void onRevealPath(snapshot.projectDirectory)}
                  >
                    <FolderOpen size={13.5} />
                  </button>
                </div>
              </div>
            </>
          ) : (
            /* Raw Markdown Editor View */
            <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: 18, gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-secondary)" }}>
                  {snapshot.projectDirectory}/script.md {rawDraft !== snapshot.rawScript ? "· 未保存" : ""}
                </span>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    className="btn-secondary"
                    disabled={rawDraft === snapshot.rawScript}
                    onClick={() => setRawDraft(snapshot.rawScript)}
                  >
                    <RotateCcw size={12} /> 还原
                  </button>
                  <button
                    className="btn-primary"
                    disabled={rawDraft === snapshot.rawScript}
                    onClick={() => void onSaveRawScript(rawDraft)}
                    data-testid="save-raw-script-btn"
                  >
                    <Check size={12} /> 保存并同步
                  </button>
                </div>
              </div>
              <textarea
                className="field-input"
                style={{
                  flex: 1,
                  fontFamily: "var(--font-mono)",
                  fontSize: 13,
                  lineHeight: 1.7,
                  padding: 14,
                  resize: "none",
                }}
                value={rawDraft}
                onChange={(e) => setRawDraft(e.target.value)}
                data-testid="raw-script-textarea"
              />
            </div>
          )}
        </div>

        {/* Right De-Formified Inspector */}
        {inspectorOpen && selectedCard && (
          <aside className="inspector" data-testid="inspector">
            {/* 1. Top-surfaced QC Alert Card (ONLY when selected take has warnings) */}
            {selectedTake && selectedTake.qcWarnings.length > 0 && (
              <div className="inspector-card qc-alert" data-testid="inspector-qc-card">
                <div className="card-title-row" style={{ color: "var(--status-amber)" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <AlertTriangle size={14} />
                    <span>音频质检告警</span>
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
                    {selectedTake.qcWarnings.length} 项
                  </span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12, lineHeight: 1.45 }}>
                  {selectedTake.qcWarnings.map((w, idx) => (
                    <div key={idx}>• {formatQcWarning(w)}</div>
                  ))}
                </div>
                <button
                  className="btn-primary"
                  style={{ justifyContent: "center" }}
                  disabled={isRendering}
                  onClick={() => void onRender(selectedCard.id, true)}
                  data-testid="qc-retake-btn"
                >
                  <RefreshCw size={12.5} />
                  <span>换 Seed 重录以修复</span>
                </button>
              </div>
            )}

            {/* 2. Unified Speaker & Voice Card */}
            <div className="inspector-card">
              <div className="card-title-row">
                <span>角色与音色</span>
                <span className="seg-id-mono">{selectedCard.id}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span
                  className="monogram"
                  style={{
                    background: `color-mix(in srgb, ${
                      SPEAKER_COLORS[selectedCard.speakerColorIndex % SPEAKER_COLORS.length]
                    } 16%, transparent)`,
                    color: SPEAKER_COLORS[selectedCard.speakerColorIndex % SPEAKER_COLORS.length],
                  }}
                >
                  {(selectedCard.speaker || "旁").slice(0, 1)}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{selectedCard.speaker || "默认旁白"}</div>
                  <select
                    className="field-input"
                    style={{ marginTop: 5 }}
                    value={selectedCard.resolvedVoiceId ?? snapshot.config.defaultVoiceID}
                    onChange={(e) => void onAssignSpeaker(selectedCard.speaker ?? null, e.target.value)}
                    data-testid="inspector-voice-select"
                  >
                    {voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* 3. Take History & A/B Compare Card */}
            <div className="inspector-card">
              <div className="card-title-row">
                <span>多版本抽卡对比</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--text-tertiary)" }}>
                  [ / ] 切换
                </span>
              </div>

              {selectedCard.takes.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>本句尚未生成音频版本。</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {selectedCard.takes.map((tk) => {
                    const active = tk.id === selectedTake?.id;
                    const metaText =
                      "recordedOriginal" in tk.source
                        ? "导入原声"
                        : `Seed ${tk.source.synthesized.seed} · RTF ${tk.source.synthesized.metrics.rtf.toFixed(2)}`;
                    return (
                      <div
                        key={tk.id}
                        className={`take-row ${active ? "selected" : ""}`}
                        data-testid={`inspector-take-${tk.id}`}
                      >
                        <button
                          type="button"
                          className="take-row-main"
                          onClick={() => void onSelectTake(selectedCard.id, tk.id)}
                        >
                          <div style={{ flex: 1, textAlign: "left", minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600 }}>
                              <span style={{ fontFamily: "var(--font-mono)" }}>{tk.id}</span>
                              {tk.qcWarnings.length > 0 && (
                                <AlertTriangle size={11} style={{ color: "var(--status-amber)" }} />
                              )}
                            </div>
                            <div style={{ fontSize: 10.5, color: "var(--text-secondary)", marginTop: 2 }}>{metaText}</div>
                          </div>
                          <span className="duration-mono">{(tk.durationMs / 1000).toFixed(1)}s</span>
                        </button>
                        <button
                          type="button"
                          className="take-delete-btn"
                          title={`删除版本 ${tk.id}`}
                          aria-label={`删除版本 ${tk.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (activePlaySegId === selectedCard.id && active) {
                              stopPlaybackTimers();
                              setIsPlaying(false);
                              setActivePlaySegId(null);
                              setActiveTimeMs(0);
                            }
                            void onDeleteTake(selectedCard.id, tk.id);
                          }}
                          data-testid={`inspector-take-delete-${tk.id}`}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                className="btn-secondary"
                style={{ justifyContent: "center" }}
                disabled={isRendering}
                onClick={() => void onRender(selectedCard.id, true)}
                data-testid="inspector-retake-btn"
              >
                <RefreshCw size={12} />
                <span>重录新版本 (抽卡)</span>
              </button>
            </div>

            {/* 4. Bear Left-Accented TTS Quote Block */}
            <div className="inspector-card">
              <div className="card-title-row">
                <span>读法与 TTS 原文</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--status-teal)" }}>
                  {selectedCard.pronunciation.spans.filter((s) => s.source !== "plain").length} 处规则
                </span>
              </div>
              <div className="tts-quote-block">
                <div className="tts-quote-bar" />
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--text-tertiary)", marginBottom: 3 }}>
                    实际送入 TTS 朗读
                  </div>
                  <div style={{ fontSize: 12, lineHeight: 1.55 }} data-testid="inspector-tts-text">
                    {selectedCard.resolvedTtsText}
                  </div>
                </div>
              </div>
            </div>

            {/* 5. Delivery Directives Card */}
            <div className="inspector-card">
              <div className="card-title-row">
                <span>停顿、语速与情绪</span>
              </div>
              <div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 5 }}>句末停顿</div>
                <div className="pause-grid">
                  {[0, 200, 400, 800].map((ms) => {
                    const current = selectedCard.directives.pauseAfterMs ?? snapshot.config.defaultPauseMs;
                    return (
                      <button
                        key={ms}
                        className={`pause-btn ${current === ms ? "active" : ""}`}
                        onClick={() =>
                          void onUpdateSegment({
                            segmentId: selectedCard.id,
                            speaker: selectedCard.speaker ?? null,
                            spokenText: selectedCard.spokenText,
                            directives: { ...selectedCard.directives, pauseAfterMs: ms },
                          })
                        }
                      >
                        {ms === 0 ? "无" : `${ms}ms`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11,
                    color: "var(--text-secondary)",
                    marginBottom: 4,
                  }}
                >
                  <span>局部语速</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>
                    {draftSpeed.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.3}
                  step={0.02}
                  style={{ width: "100%", accentColor: "var(--accent)" }}
                  value={draftSpeed}
                  onChange={(e) => setDraftSpeed(Number(e.target.value))}
                  onPointerUp={() =>
                    void onUpdateSegment({
                      segmentId: selectedCard.id,
                      speaker: selectedCard.speaker ?? null,
                      spokenText: selectedCard.spokenText,
                      directives: { ...selectedCard.directives, speed: draftSpeed },
                    })
                  }
                  onKeyUp={() =>
                    void onUpdateSegment({
                      segmentId: selectedCard.id,
                      speaker: selectedCard.speaker ?? null,
                      spokenText: selectedCard.spokenText,
                      directives: { ...selectedCard.directives, speed: draftSpeed },
                    })
                  }
                />
              </div>

              <div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>情绪与风格提示</div>
                <input
                  className="field-input"
                  placeholder="如：沉稳、热情、轻声旁白"
                  value={draftEmotion}
                  onChange={(e) => setDraftEmotion(e.target.value)}
                  onBlur={() => {
                    if ((selectedCard.directives.emotion ?? "") !== draftEmotion.trim()) {
                      void onUpdateSegment({
                        segmentId: selectedCard.id,
                        speaker: selectedCard.speaker ?? null,
                        spokenText: selectedCard.spokenText,
                        directives: { ...selectedCard.directives, emotion: draftEmotion.trim() || null },
                      });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                />
              </div>
            </div>

            {/* 6. Quiet Healthy QC Footer */}
            {selectedTake && selectedTake.qcWarnings.length === 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 10px",
                  fontSize: 11.5,
                  color: "var(--status-green)",
                }}
              >
                <CheckCircle2 size={13} />
                <span>音频质检 · 已通过</span>
              </div>
            )}

            <button
              className="btn-secondary"
              style={{ justifyContent: "center", color: "var(--status-red)" }}
              onClick={() => void onDeleteSegment(selectedCard.id)}
              data-testid="inspector-delete-seg-btn"
            >
              <Trash2 size={12} />
              <span>删除此段落</span>
            </button>
          </aside>
        )}
      </div>

      {/* Floating Pronunciation Popover */}
      {popoverState && (
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 75 }}
            onClick={() => setPopoverState(null)}
          />
          <div
            className="pron-popover"
            style={{ left: popoverState.x, top: popoverState.y }}
            data-testid="pron-popover"
          >
            <div className="card-title-row">
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{popoverState.span.display}</span>
                <span className={`pill-badge ${popoverState.span.source === "inlineOverride" ? "amber" : "teal"}`}>
                  {popoverState.span.ruleName || "读法规则"}
                </span>
              </span>
              <button className="icon-mini-btn" onClick={() => setPopoverState(null)}>
                <X size={13} />
              </button>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {buildPronunciationCandidates(popoverState.span).map((cand) => (
                <button
                  key={cand}
                  className={`filter-pill ${popoverState.draft === cand ? "active" : ""}`}
                  onClick={() => setPopoverState({ ...popoverState, draft: cand })}
                  data-testid={`pron-cand-${cand}`}
                >
                  {cand}
                </button>
              ))}
            </div>

            <input
              className="field-input"
              value={popoverState.draft}
              onChange={(e) => setPopoverState({ ...popoverState, draft: e.target.value })}
              placeholder="输入自定义中文读法"
              data-testid="pron-popover-input"
            />

            <div style={{ display: "flex", gap: 6 }}>
              <button
                className="btn-primary"
                style={{ flex: 1, justifyContent: "center" }}
                disabled={!popoverState.draft.trim()}
                onClick={async () => {
                  await onApplyInlineOverride(
                    popoverState.segmentId,
                    popoverState.span,
                    popoverState.draft.trim(),
                  );
                  setPopoverState(null);
                }}
                data-testid="pron-apply-inline"
              >
                仅改本句
              </button>
              <button
                className="btn-secondary"
                disabled={!popoverState.draft.trim()}
                onClick={async () => {
                  await onAddGlobalPronunciation(popoverState.span.display, popoverState.draft.trim());
                  setPopoverState(null);
                }}
                data-testid="pron-add-global"
              >
                加入全局词典
              </button>
              {popoverState.span.source === "inlineOverride" && (
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    await onRemoveInlineOverride(popoverState.segmentId, popoverState.span);
                    setPopoverState(null);
                  }}
                  data-testid="pron-reset"
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
