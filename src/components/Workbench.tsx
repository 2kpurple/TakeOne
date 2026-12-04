import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Crosshair,
  Download,
  Edit3,
  FileUp,
  FolderOpen,
  Hash,
  ListOrdered,
  Loader2,
  PanelRight,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauriRuntime, stableColorIndex } from "../api/backend";
import {
  deriveTakeQcStatus,
  getSegmentQueueItem,
  isProjectRendering,
} from "../state/renderQueueReducer";
import type {
  BlockMoveDirection,
  ExportResult,
  MasteringConfig,
  ProjectRenderQueueState,
  PronunciationAutoRules,
  PronunciationSpan,
  QcWarning,
  ScriptBlock,
  SegmentCardDto,
  SegmentDirectives,
  StemExportMode,
  TakeRecord,
  VoiceProfile,
  WorkbenchSnapshot,
} from "../types/takeone";

interface WorkbenchProps {
  snapshot: WorkbenchSnapshot;
  voices: VoiceProfile[];
  globalAutoRules: PronunciationAutoRules;
  inspectorOpen: boolean;
  projectQueue?: ProjectRenderQueueState;
  hasAlignerModel: boolean;
  onToggleInspector: () => void;
  onUpdateSegment: (params: {
    segmentId: string;
    speaker: string;
    spokenText: string;
    directives: SegmentDirectives;
  }) => Promise<void>;
  onAddSegment: (speaker: string, spokenText: string) => Promise<void>;
  onInsertOrSplitSegment: (params: {
    afterSegmentId: string;
    updatedCurrentText?: string | null;
    speaker: string;
    newSpokenText: string;
  }) => Promise<string | null>;
  onInsertSegmentAfterBlock: (params: {
    afterBlockId: string;
    speaker: string;
    spokenText: string;
  }) => Promise<string | null>;
  onAddHeading: (title: string, afterBlockId?: string | null) => Promise<string | null>;
  onUpdateHeading: (headingId: string, title: string) => Promise<void>;
  onDeleteHeading: (headingId: string) => Promise<void>;
  onMoveBlock: (blockId: string, direction: BlockMoveDirection) => Promise<void>;
  onMergeSegmentWithPrevious: (
    segmentId: string,
  ) => Promise<{ targetSegmentId: string; cursorOffset: number } | null>;
  onConvertSegmentToHeading: (segmentId: string, title: string) => Promise<string | null>;
  onDeleteSegment: (segmentId: string) => Promise<void>;
  onUpsertCastAssignment: (params: {
    speaker: string;
    voiceId: string;
    speed?: number | null;
    instruct?: string | null;
  }) => Promise<boolean>;
  onRenameSpeaker: (oldSpeaker: string, newSpeaker: string) => Promise<boolean>;
  onDeleteSpeaker: (speaker: string) => Promise<boolean>;
  onSelectTake: (segmentId: string, takeId: string) => Promise<void>;
  onDeleteTake: (segmentId: string, takeId: string) => Promise<void>;
  onApplyInlineOverride: (segmentId: string, span: PronunciationSpan, newSpoken: string) => Promise<void>;
  onApplyInlineOverrideRange: (
    segmentId: string,
    displayCharStart: number,
    displayCharEnd: number,
    newSpoken: string,
  ) => Promise<void>;
  onRemoveInlineOverride: (segmentId: string, span: PronunciationSpan) => Promise<void>;
  onAddProjectPronunciationEntry: (term: string, spoken: string, note?: string) => Promise<void>;
  onDeleteProjectPronunciationEntry: (entryId: string) => Promise<void>;
  onUpdateProjectPronunciationRules: (autoRulesOverride: PronunciationAutoRules | null) => Promise<void>;
  onPromoteProjectPronunciationEntry: (entryId: string) => Promise<void>;
  onAddGlobalPronunciation: (term: string, spoken: string) => Promise<void>;
  onRender: (onlySegmentId: string | null, forceRetake: boolean) => Promise<void>;
  onCancelQueuedSegment: (segmentId: string) => Promise<void>;
  onStopRenderQueue: () => Promise<void>;
  onExport: (stemMode: StemExportMode, mastering: MasteringConfig) => Promise<ExportResult>;
  onReadAudioDataUrl: (audioPath: string) => Promise<string>;
  onRevealPath: (path: string) => Promise<void>;
  onOpenTextImport: (initialFilePath?: string | null) => void;
}

type FilterKind = "all" | "pending" | "qc";

type PronPopoverPayload =
  | {
      mode: "span";
      segmentId: string;
      span: PronunciationSpan;
      display: string;
      badgeLabel: string;
      badgeTone: "amber" | "teal" | "project";
      draft: string;
    }
  | {
      mode: "selection";
      segmentId: string;
      displayCharStart: number;
      displayCharEnd: number;
      display: string;
      badgeLabel: string;
      badgeTone: "amber" | "teal" | "project";
      draft: string;
    };

type PronPopoverState = PronPopoverPayload & { x: number; y: number };

const PRON_AUTO_RULE_ITEMS: ReadonlyArray<{
  key: keyof PronunciationAutoRules;
  title: string;
  example: string;
}> = [
  { key: "decimals", title: "小数逐位朗读", example: "5.20 → 五点二零" },
  { key: "percentages", title: "百分比规范化", example: "30% → 百分之三十" },
  { key: "versions", title: "版本号规范化", example: "v2.5.1 → v 二点五点一" },
  { key: "years", title: "四位年份逐位朗读", example: "2026年 → 二零二六年" },
];

const SPEAKER_COLORS = [
  "#D6453D",
  "#2272E5",
  "#0F8482",
  "#C5760A",
  "#7C52D9",
  "#1E9454",
  "#C73E78",
  "#4F678A",
];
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

function buildPronunciationCandidates(display: string, spoken: string): string[] {
  const set = new Set<string>(spoken ? [spoken] : []);
  const d = display.trim();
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
  } else if (d.endsWith("%") && spoken) {
    set.add(spoken);
  }
  return Array.from(set).filter(Boolean).slice(0, 4);
}

function badgeForSpan(span: PronunciationSpan): { label: string; tone: "amber" | "teal" | "project" } {
  if (span.source === "inlineOverride") {
    return { label: span.ruleName || "行内指定", tone: "amber" };
  }
  if (span.source === "projectDictionary") {
    return { label: span.ruleName || "项目词典", tone: "project" };
  }
  return { label: span.ruleName || "读法规则", tone: "teal" };
}

function codePointOffsetInContainer(container: Node, targetNode: Node, targetOffset: number): number {
  const prefix = document.createRange();
  prefix.selectNodeContents(container);
  prefix.setEnd(targetNode, targetOffset);
  return Array.from(prefix.toString()).length;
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
  globalAutoRules,
  inspectorOpen,
  projectQueue,
  hasAlignerModel,
  onToggleInspector,
  onUpdateSegment,
  onAddSegment,
  onInsertOrSplitSegment,
  onInsertSegmentAfterBlock,
  onAddHeading,
  onUpdateHeading,
  onDeleteHeading,
  onMoveBlock,
  onMergeSegmentWithPrevious,
  onConvertSegmentToHeading,
  onDeleteSegment,
  onUpsertCastAssignment,
  onRenameSpeaker,
  onDeleteSpeaker,
  onSelectTake,
  onDeleteTake,
  onApplyInlineOverride,
  onApplyInlineOverrideRange,
  onRemoveInlineOverride,
  onAddProjectPronunciationEntry,
  onDeleteProjectPronunciationEntry,
  onUpdateProjectPronunciationRules,
  onPromoteProjectPronunciationEntry,
  onAddGlobalPronunciation,
  onRender,
  onCancelQueuedSegment,
  onStopRenderQueue,
  onExport,
  onReadAudioDataUrl,
  onRevealPath,
  onOpenTextImport,
}: WorkbenchProps) {
  const [filter, setFilter] = useState<FilterKind>("all");
  const [selectedSegId, setSelectedSegId] = useState<string>(snapshot.cards[0]?.id ?? "");
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [inlineDirectivePopover, setInlineDirectivePopover] = useState<{
    kind: "speed" | "emotion";
    segmentId: string;
    x: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const [inlineEmotionDraft, setInlineEmotionDraft] = useState("");
  const inlineDirectiveRef = useRef<HTMLDivElement | null>(null);
  const skipBlurSaveRef = useRef(false);
  const [editingHeadingId, setEditingHeadingId] = useState<string | null>(null);
  const [headingDraft, setHeadingDraft] = useState("");
  const [deleteConfirmSegId, setDeleteConfirmSegId] = useState<string | null>(null);
  const pendingCursorRef = useRef<{ segmentId: string; offset: number } | null>(null);
  const [castManagerOpen, setCastManagerOpen] = useState(false);
  const [castManagerRenameTarget, setCastManagerRenameTarget] = useState<string | null>(null);
  const [castManagerRenameDraft, setCastManagerRenameDraft] = useState("");
  const [exportOpen, setExportOpen] = useState(false);
  const [queuePopoverOpen, setQueuePopoverOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [stemMode, setStemMode] = useState<StemExportMode>("none");
  const [mastering, setMastering] = useState<MasteringConfig>(snapshot.config.mastering);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);

  const [popoverState, setPopoverState] = useState<PronPopoverState | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{
    x: number;
    y: number;
    anchorRect: DOMRect;
    payload: PronPopoverPayload;
  } | null>(null);

  const [activePlaySegId, setActivePlaySegId] = useState<string | null>(null);
  const [activeTimeMs, setActiveTimeMs] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isPausingBetween, setIsPausingBetween] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const pauseTimerRef = useRef<number | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const castPillRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const castPopoverRef = useRef<HTMLDivElement | null>(null);
  const castAddPopoverRef = useRef<HTMLDivElement | null>(null);
  const projectRulesPopoverRef = useRef<HTMLDivElement | null>(null);
  const queuePopoverRef = useRef<HTMLDivElement | null>(null);
  const speakerMenuRef = useRef<HTMLDivElement | null>(null);
  const selectionMenuRef = useRef<HTMLDivElement | null>(null);
  const [draftSpeed, setDraftSpeed] = useState<number>(1.0);
  const [draftEmotion, setDraftEmotion] = useState<string>("");

  const [castPopover, setCastPopover] = useState<{ speaker: string; x: number; y: number } | null>(null);
  const [castDraftSpeed, setCastDraftSpeed] = useState<string>("");
  const [castDraftInstruct, setCastDraftInstruct] = useState<string>("");
  const [castRenameDraft, setCastRenameDraft] = useState<string>("");
  const [castAddPopover, setCastAddPopover] = useState<{ x: number; y: number } | null>(null);
  const [projectRulesPopover, setProjectRulesPopover] = useState<{ x: number; y: number } | null>(null);
  const [projDictTerm, setProjDictTerm] = useState<string>("");
  const [projDictSpoken, setProjDictSpoken] = useState<string>("");
  const [newSpeakerName, setNewSpeakerName] = useState<string>("");
  const [newSpeakerVoiceId, setNewSpeakerVoiceId] = useState<string>(voices[0]?.id ?? "");
  const [speakerMenu, setSpeakerMenu] = useState<{
    segmentId: string;
    currentSpeaker: string;
    x: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const [quickSpeakerDraft, setQuickSpeakerDraft] = useState<string>("");

  const isProjectBusy = isProjectRendering(projectQueue);
  const queueItems = projectQueue?.items ?? [];
  const queueCount = queueItems.length;
  const hasActiveQueueTimer = useMemo(
    () => queueItems.some((item) => item.startedAtMs != null),
    [queueItems],
  );

  useEffect(() => {
    if (!hasActiveQueueTimer) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 100);
    return () => window.clearInterval(id);
  }, [hasActiveQueueTimer]);

  useEffect(() => {
    if (editingSegId && getSegmentQueueItem(projectQueue, editingSegId) !== null) {
      setEditingSegId(null);
    }
  }, [editingSegId, projectQueue]);

  const voiceById = useMemo(() => new Map(voices.map((v) => [v.id, v])), [voices]);

  const projectSpeakers = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const push = (sp: string) => {
      if (sp && !seen.has(sp)) {
        seen.add(sp);
        ordered.push(sp);
      }
    };
    push(snapshot.config.defaultSpeaker);
    for (const sp of Object.keys(snapshot.config.cast)) push(sp);
    for (const sp of snapshot.unmappedSpeakers) push(sp);
    for (const card of snapshot.cards) push(card.speaker);
    return ordered;
  }, [snapshot.config.defaultSpeaker, snapshot.config.cast, snapshot.unmappedSpeakers, snapshot.cards]);

  const hasRenderableCard = useMemo(
    () => snapshot.cards.some((c) => c.syncState.kind !== "unmappedSpeaker"),
    [snapshot.cards],
  );

  const openCastPopoverAt = useCallback(
    (speaker: string, anchorRect?: DOMRect | null) => {
      const rect = anchorRect ?? castPillRefs.current[speaker]?.getBoundingClientRect() ?? null;
      const popW = 324;
      const popH = 410;
      const rawX =
        rect && rect.left + popW > window.innerWidth - 12
          ? rect.right - popW
          : rect?.left ?? Math.round((window.innerWidth - popW) / 2);
      const x = Math.max(12, Math.min(window.innerWidth - popW - 12, rawX));
      const y = rect
        ? rect.bottom + 8 + popH > window.innerHeight
          ? Math.max(12, rect.top - popH - 8)
          : rect.bottom + 8
        : 108;
      const assignment = snapshot.config.cast[speaker];
      setCastDraftSpeed(assignment?.speed != null ? String(assignment.speed) : "");
      setCastDraftInstruct(assignment?.instruct ?? "");
      setCastRenameDraft(speaker);
      setCastAddPopover(null);
      setProjectRulesPopover(null);
      setSpeakerMenu(null);
      setPopoverState(null);
      setSelectionMenu(null);
      setCastPopover({ speaker, x, y });
    },
    [snapshot.config.cast],
  );

  useEffect(() => {
    if (
      !castPopover &&
      !castAddPopover &&
      !projectRulesPopover &&
      !queuePopoverOpen &&
      !speakerMenu &&
      !selectionMenu
    ) {
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (castPopover) {
        if (
          castPopoverRef.current?.contains(target) ||
          target.closest('[data-testid="cast-pill"]') ||
          target.closest('[data-testid="inspector-open-cast-btn"]')
        ) {
          return;
        }
        setCastPopover(null);
      }
      if (castAddPopover) {
        if (
          castAddPopoverRef.current?.contains(target) ||
          target.closest('[data-testid="cast-add-btn"]')
        ) {
          return;
        }
        setCastAddPopover(null);
      }
      if (projectRulesPopover) {
        if (
          projectRulesPopoverRef.current?.contains(target) ||
          target.closest('[data-testid="project-rules-btn"]')
        ) {
          return;
        }
        setProjectRulesPopover(null);
      }
      if (queuePopoverOpen) {
        if (
          queuePopoverRef.current?.contains(target) ||
          target.closest('[data-testid="topbar-queue-btn"]')
        ) {
          return;
        }
        setQueuePopoverOpen(false);
      }
      if (speakerMenu) {
        if (
          speakerMenuRef.current?.contains(target) ||
          target.closest('[data-testid="card-speaker-chip"]')
        ) {
          return;
        }
        setSpeakerMenu(null);
      }
      if (inlineDirectivePopover) {
        if (
          inlineDirectiveRef.current?.contains(target) ||
          target.closest('[data-testid="card-speed-chip"]') ||
          target.closest('[data-testid="card-emotion-chip"]')
        ) {
          return;
        }
        setInlineDirectivePopover(null);
      }
      if (selectionMenu) {
        if (selectionMenuRef.current?.contains(target)) {
          return;
        }
        setSelectionMenu(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [castPopover, castAddPopover, projectRulesPopover, queuePopoverOpen, speakerMenu, inlineDirectivePopover, selectionMenu]);

  useEffect(() => {
    if (!castPopover) return;
    const assignment = snapshot.config.cast[castPopover.speaker];
    setCastDraftSpeed(assignment?.speed != null ? String(assignment.speed) : "");
    setCastDraftInstruct(assignment?.instruct ?? "");
    setCastRenameDraft(castPopover.speaker);
  }, [
    castPopover?.speaker,
    castPopover ? snapshot.config.cast[castPopover.speaker]?.speed : undefined,
    castPopover ? snapshot.config.cast[castPopover.speaker]?.instruct : undefined,
  ]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webview").then(async ({ getCurrentWebview }) => {
      try {
        unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type !== "drop") return;
          const path = event.payload.paths.find((p) =>
            /\.(txt|md|srt|vtt|ass|ssa)$/i.test(p),
          );
          if (path) {
            onOpenTextImport(path);
          }
        });
      } catch {
        // Ignore in non-webview environments
      }
    });
    return () => {
      unlisten?.();
    };
  }, [onOpenTextImport]);

  useEffect(() => {
    setMastering(snapshot.config.mastering);
  }, [snapshot.config.id, snapshot.config.mastering]);

  useEffect(() => {
    if (!snapshot.cards.some((c) => c.id === selectedSegId)) {
      setSelectedSegId(snapshot.cards[0]?.id ?? "");
    }
  }, [snapshot.cards, selectedSegId]);

  const readyCards = useMemo(
    () => snapshot.cards.filter((c) => selectedTakeOf(c) !== null),
    [snapshot.cards],
  );
  const readyCardsRef = useRef(readyCards);
  readyCardsRef.current = readyCards;
  const cardsRef = useRef(snapshot.cards);
  cardsRef.current = snapshot.cards;
  const defaultPauseMsRef = useRef(snapshot.config.defaultPauseMs);
  defaultPauseMsRef.current = snapshot.config.defaultPauseMs;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;

  const totalReadyDurationMs = useMemo(
    () => readyCards.reduce((sum, c) => sum + (selectedTakeOf(c)?.durationMs ?? 0), 0),
    [readyCards],
  );

  const cardById = useMemo(() => {
    const map = new Map<string, SegmentCardDto>();
    for (const c of snapshot.cards) map.set(c.id, c);
    return map;
  }, [snapshot.cards]);

  const orderedBlocks: ScriptBlock[] = useMemo(() => {
    if (snapshot.blocks && snapshot.blocks.length > 0) {
      return snapshot.blocks;
    }
    const fallback: ScriptBlock[] = [];
    let lastSection: string | null = null;
    for (const c of snapshot.cards) {
      if (c.sectionTitle && c.sectionTitle !== lastSection) {
        fallback.push({ kind: "heading", id: `sec-fallback-${c.id}`, title: c.sectionTitle });
        lastSection = c.sectionTitle;
      }
      fallback.push({
        kind: "segment",
        id: c.id,
        sectionTitle: c.sectionTitle,
        speaker: c.speaker,
        spokenText: c.spokenText,
        directives: c.directives,
      });
    }
    return fallback;
  }, [snapshot.blocks, snapshot.cards]);

  const filteredCards = useMemo(() => {
    if (filter === "pending") {
      return snapshot.cards.filter((c) => c.syncState.kind !== "upToDate");
    }
    if (filter === "qc") {
      return snapshot.cards.filter((c) => c.hasQcWarnings);
    }
    return snapshot.cards;
  }, [snapshot.cards, filter]);

  const selectedCard = useMemo(
    () => snapshot.cards.find((c) => c.id === selectedSegId) ?? snapshot.cards[0] ?? null,
    [snapshot.cards, selectedSegId],
  );

  useEffect(() => {
    setDraftSpeed(selectedCard?.directives.speed ?? selectedCard?.effectiveSpeed ?? 1.0);
    setDraftEmotion(selectedCard?.directives.emotion ?? "");
  }, [
    selectedCard?.id,
    selectedCard?.directives.speed,
    selectedCard?.effectiveSpeed,
    selectedCard?.directives.emotion,
  ]);

  const stopPlaybackTimers = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (pauseTimerRef.current !== null) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    setIsPausingBetween(false);
    if (audioRef.current) {
      audioRef.current.pause();
    }
  }, []);

  const startSegmentPlayback = useCallback(
    async (segId: string, startMs = 0) => {
      const card = cardsRef.current.find((c) => c.id === segId);
      const take = card ? selectedTakeOf(card) : null;
      if (!card || !take) return;

      stopPlaybackTimers();
      setActivePlaySegId(segId);
      setSelectedSegId(segId);
      const clampedStart = Math.max(0, Math.min(take.durationMs, startMs));
      setActiveTimeMs(clampedStart);
      setIsPlaying(true);

      const advanceQueue = () => {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        const latestReady = readyCardsRef.current;
        const idx = latestReady.findIndex((c) => c.id === segId);
        if (idx >= 0 && idx + 1 < latestReady.length) {
          const latestCard = cardsRef.current.find((c) => c.id === segId) ?? card;
          const pauseMs = Math.max(0, latestCard.directives.pauseAfterMs ?? defaultPauseMsRef.current ?? 0);
          const nextSegId = latestReady[idx + 1].id;
          if (pauseMs > 0) {
            setIsPausingBetween(true);
            const waitMs = Math.max(1, Math.round(pauseMs / playbackRateRef.current));
            pauseTimerRef.current = window.setTimeout(() => {
              pauseTimerRef.current = null;
              setIsPausingBetween(false);
              void startSegmentPlayback(nextSegId, 0);
            }, waitMs);
          } else {
            void startSegmentPlayback(nextSegId, 0);
          }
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
          audio.playbackRate = playbackRateRef.current;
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
        const elapsed = (performance.now() - startedWall) * playbackRateRef.current;
        const nextMs = clampedStart + elapsed;
        if (nextMs >= take.durationMs) {
          setActiveTimeMs(take.durationMs);
          advanceQueue();
        } else {
          setActiveTimeMs(Math.round(nextMs));
        }
      }, 60);
    },
    [
      snapshot.projectDirectory,
      onReadAudioDataUrl,
      stopPlaybackTimers,
    ],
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
        setSelectionMenu(null);
        setCastPopover(null);
        setCastAddPopover(null);
        setProjectRulesPopover(null);
        setQueuePopoverOpen(false);
        setSpeakerMenu(null);
        setInlineDirectivePopover(null);
        setCastManagerOpen(false);
        setDeleteConfirmSegId(null);
        setExportOpen(false);
        setEditingSegId(null);
        return;
      }
      if (inInput) return;

      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if ((e.key === "[" || e.key === "]") && selectedCard && selectedCard.takes.length > 1) {
        if (isProjectBusy) return;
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
  }, [togglePlayPause, selectedCard, onSelectTake, isProjectBusy]);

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

  const openPronPopoverAt = useCallback(
    (rect: DOMRect, next: PronPopoverPayload) => {
      const popW = 368;
      const popH = 248;
      const x = Math.max(16, Math.min(window.innerWidth - popW - 16, rect.left));
      const y =
        rect.bottom + 8 + popH > window.innerHeight
          ? Math.max(16, rect.top - popH - 8)
          : rect.bottom + 8;
      setCastPopover(null);
      setCastAddPopover(null);
      setProjectRulesPopover(null);
      setSpeakerMenu(null);
      setSelectionMenu(null);
      setPopoverState({ ...next, x, y });
    },
    [projectQueue],
  );

  const handleSegmentTextContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>, card: SegmentCardDto) => {
      if (getSegmentQueueItem(projectQueue, card.id) !== null) {
        return;
      }
      const container = e.currentTarget;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        return;
      }
      const range = sel.getRangeAt(0);
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
        return;
      }
      const selectedRaw = range.toString();
      if (!selectedRaw || selectedRaw.includes("\n") || selectedRaw.includes("\r")) {
        return;
      }
      const rawChars = Array.from(selectedRaw);
      let lead = 0;
      while (lead < rawChars.length && /\s/.test(rawChars[lead])) lead += 1;
      let trail = 0;
      while (trail < rawChars.length - lead && /\s/.test(rawChars[rawChars.length - 1 - trail])) {
        trail += 1;
      }
      const trimmedChars = rawChars.slice(lead, rawChars.length - trail);
      const trimmed = trimmedChars.join("");
      if (
        trimmedChars.length < 1 ||
        trimmedChars.length > 24 ||
        trimmed.includes("]") ||
        trimmed.includes("|")
      ) {
        return;
      }

      const rawStart = codePointOffsetInContainer(container, range.startContainer, range.startOffset);
      const rawEnd = codePointOffsetInContainer(container, range.endContainer, range.endOffset);
      const displayCharStart = rawStart + lead;
      const displayCharEnd = rawEnd - trail;
      if (displayCharStart >= displayCharEnd) return;

      e.preventDefault();
      e.stopPropagation();

      const exactSpan = card.pronunciation.spans.find(
        (s) =>
          s.source !== "plain" &&
          s.displayCharStart === displayCharStart &&
          s.displayCharEnd === displayCharEnd,
      );
      const rangeRect = range.getBoundingClientRect();
      const anchorRect =
        rangeRect.width === 0 && rangeRect.height === 0
          ? container.getBoundingClientRect()
          : rangeRect;

      const payload: PronPopoverPayload = exactSpan
        ? (() => {
            const badge = badgeForSpan(exactSpan);
            return {
              mode: "span",
              segmentId: card.id,
              span: exactSpan,
              display: exactSpan.display,
              badgeLabel: badge.label,
              badgeTone: badge.tone,
              draft: exactSpan.spoken,
            };
          })()
        : {
            mode: "selection",
            segmentId: card.id,
            displayCharStart,
            displayCharEnd,
            display: trimmed,
            badgeLabel: "划词读法",
            badgeTone: "amber",
            draft: trimmed,
          };

      const menuW = 208;
      const menuH = 84;
      const clientX = e.clientX || anchorRect.left;
      const clientY = e.clientY || anchorRect.bottom + 4;
      const x = Math.max(12, Math.min(window.innerWidth - menuW - 12, clientX));
      const y = Math.max(12, Math.min(window.innerHeight - menuH - 12, clientY));

      setSelectedSegId(card.id);
      setCastPopover(null);
      setCastAddPopover(null);
      setProjectRulesPopover(null);
      setSpeakerMenu(null);
      setPopoverState(null);
      setSelectionMenu({ x, y, anchorRect, payload });
    },
    [projectQueue],
  );

  const renderCardText = (card: SegmentCardDto) => {
    const take = selectedTakeOf(card);
    const isCardLocked = getSegmentQueueItem(projectQueue, card.id) !== null;
    const showHighlight = activePlaySegId === card.id && take !== null && (isPlaying || activeTimeMs > 0);
    const hlRange = showHighlight && take ? activeHighlightRange(card, activeTimeMs, take.durationMs) : null;

    return (
      <div
        className="segment-text"
        onContextMenu={(e) => handleSegmentTextContextMenu(e, card)}
        onClick={(e) => {
          if (isCardLocked) return;
          const sel = window.getSelection()?.toString() ?? "";
          if (sel.trim().length > 0) return;
          if ((e.target as HTMLElement | null)?.closest(".pron-token")) return;
          setSelectedSegId(card.id);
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
            const chars = Array.from(span.display);
            const relStart = Math.max(0, hlRange[0] - sStart);
            const relEnd = Math.min(chars.length, hlRange[1] - sStart);
            return (
              <>
                {chars.slice(0, relStart).join("")}
                <span className="word-active" data-testid={`word-active-${card.id}`}>
                  {chars.slice(relStart, relEnd).join("")}
                </span>
                {chars.slice(relEnd).join("")}
              </>
            );
          };

          if (!isInteractive) {
            return <span key={span.id}>{renderSlice()}</span>;
          }

          const tokenClass =
            span.source === "inlineOverride"
              ? "override"
              : span.source === "projectDictionary"
                ? "project"
                : "";

          return (
            <span
              key={span.id}
              role="button"
              tabIndex={0}
              className={`pron-token ${tokenClass}`}
              title={`实际朗读：${span.spoken}（点击微调）`}
              data-source={span.source}
              data-testid={`pron-token-${card.id}-${span.id}`}
              onClick={(e) => {
                if (isCardLocked) return;
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                  return;
                }
                e.stopPropagation();
                setSelectedSegId(card.id);
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const badge = badgeForSpan(span);
                openPronPopoverAt(rect, {
                  mode: "span",
                  segmentId: card.id,
                  span,
                  display: span.display,
                  badgeLabel: badge.label,
                  badgeTone: badge.tone,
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
  const isSelectedSegLocked = selectedCard ? getSegmentQueueItem(projectQueue, selectedCard.id) !== null : false;
  const selectedTakeQcStatus = deriveTakeQcStatus(selectedTake, hasAlignerModel);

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

        <div className="topbar-actions">
          <button
            className="btn-secondary"
            onClick={() => onOpenTextImport(null)}
            data-testid="topbar-import-text-btn"
          >
            <FileUp size={12.5} />
            <span>导入文本</span>
          </button>
          <div style={{ position: "relative" }}>
            <button
              className="btn-secondary"
              onClick={() => {
                setQueuePopoverOpen(false);
                setExportOpen((v) => !v);
              }}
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
                  disabled={exporting || isProjectBusy || snapshot.readyCount === 0}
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

          <div style={{ position: "relative" }}>
            <button
              type="button"
              className={`btn-secondary ${queuePopoverOpen ? "active" : ""}`}
              onClick={() => {
                setExportOpen(false);
                setQueuePopoverOpen((v) => !v);
              }}
              data-testid="topbar-queue-btn"
            >
              {isProjectBusy ? <Loader2 size={12.5} className="spin" /> : <ListOrdered size={12.5} />}
              <span>配音队列</span>
              {queueCount > 0 && (
                <span className="cta-count-pill queue-count-pill" data-testid="topbar-queue-count">
                  {queueCount}
                </span>
              )}
            </button>

            {queuePopoverOpen && (
              <div
                ref={queuePopoverRef}
                className="pron-popover queue-popover"
                style={{ position: "absolute", top: "calc(100% + 8px)", right: 0 }}
                data-testid="queue-popover"
              >
                <div className="card-title-row">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <ListOrdered size={13} />
                    <span>配音队列</span>
                    <span className="queue-summary-meta">
                      {projectQueue?.phase === "stopping"
                        ? "停止中"
                        : isProjectBusy
                          ? `${projectQueue?.completedTtsCount ?? 0}/${projectQueue?.totalPlannedCount ?? 0}`
                          : "空闲"}
                    </span>
                  </span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {isProjectBusy && (
                      <button
                        type="button"
                        className="btn-secondary queue-stop-btn"
                        disabled={projectQueue?.phase === "stopping"}
                        onClick={() => void onStopRenderQueue()}
                        data-testid="queue-stop-btn"
                      >
                        <Square size={10} />
                        <span>{projectQueue?.phase === "stopping" ? "停止中" : "停止队列"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-mini-btn"
                      onClick={() => setQueuePopoverOpen(false)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>

                {queueItems.length === 0 ? (
                  <div className="queue-empty">暂无排队或进行中的配音任务</div>
                ) : (
                  <div className="queue-list">
                    {queueItems.map((item) => {
                      const statusLabel =
                        item.status === "synthesizing"
                          ? "配音中"
                          : item.status === "aligning"
                            ? "对齐中"
                            : "排队中";
                      const badgeTone =
                        item.status === "synthesizing"
                          ? "teal"
                          : item.status === "aligning"
                            ? "project"
                            : "muted";
                      const elapsedSec =
                        item.startedAtMs != null
                          ? `${(Math.max(0, nowMs - item.startedAtMs) / 1000).toFixed(1)}s`
                          : null;

                      return (
                        <div
                          key={`${item.stage}-${item.segmentId}`}
                          className={`queue-item ${item.status !== "queued" ? "active" : ""}`}
                          onClick={() => {
                            setSelectedSegId(item.segmentId);
                            rowRefs.current[item.segmentId]?.scrollIntoView({
                              behavior: "smooth",
                              block: "center",
                            });
                          }}
                          data-testid={`queue-item-${item.segmentId}`}
                          data-status={item.status}
                          data-stage={item.stage}
                        >
                          <div className="queue-item-head">
                            <span className={`pill-badge ${badgeTone}`}>{statusLabel}</span>
                            <span className="queue-item-speaker">
                              @{item.speaker} · {item.segmentId}
                            </span>
                            {elapsedSec !== null && (
                              <span
                                className="duration-mono queue-item-elapsed"
                                data-testid={`queue-elapsed-${item.segmentId}`}
                              >
                                {elapsedSec}
                              </span>
                            )}
                            {item.cancellable && (
                              <button
                                type="button"
                                className="text-reset-btn queue-item-cancel-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onCancelQueuedSegment(item.segmentId);
                                }}
                                data-testid={`queue-cancel-${item.segmentId}`}
                              >
                                取消
                              </button>
                            )}
                          </div>
                          <div className="queue-item-preview">{item.previewText}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            className="btn-primary"
            disabled={isProjectBusy || !hasRenderableCard}
            onClick={() => void onRender(null, false)}
            data-testid="topbar-render-btn"
          >
            <Sparkles size={13} />
            <span>{isProjectBusy ? "配音合成中..." : "增量配音"}</span>
            {snapshot.pendingCount > 0 && !isProjectBusy && (
              <span className="cta-count-pill">{snapshot.pendingCount}</span>
            )}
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
          <div className="cast-strip" data-testid="cast-strip">
            <div className="cast-strip-pills" style={{ overflow: "visible" }}>
              <button
                type="button"
                className={`btn-secondary cast-add-btn ${castManagerOpen ? "active" : ""}`}
                onClick={() => setCastManagerOpen(true)}
                data-testid="cast-manager-btn"
              >
                <Users size={12.5} />
                <span>角色阵容</span>
                <span className="cast-pill-override">{projectSpeakers.length}</span>
                {snapshot.unmappedSpeakers.length > 0 && (
                  <span className="cast-pill-unmapped" style={{ marginLeft: 2 }}>
                    <AlertTriangle size={11} />
                    <span>{snapshot.unmappedSpeakers.length} 未绑定</span>
                  </span>
                )}
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 4, marginLeft: 4 }}>
                {projectSpeakers.slice(0, 5).map((sp) => {
                  const color = SPEAKER_COLORS[stableColorIndex(sp) % SPEAKER_COLORS.length];
                  return (
                    <button
                      key={sp}
                      type="button"
                      className="cast-strip-preview-btn"
                      title={`点击管理 @${sp}`}
                      onClick={() => setCastManagerOpen(true)}
                    >
                      <span className="status-dot" style={{ background: color, width: 7, height: 7 }} />
                      <span>@{sp}</span>
                    </button>
                  );
                })}
                {projectSpeakers.length > 5 && (
                  <button
                    type="button"
                    className="cast-strip-preview-btn"
                    onClick={() => setCastManagerOpen(true)}
                  >
                    +{projectSpeakers.length - 5}
                  </button>
                )}
              </div>
            </div>

            <div className="cast-strip-actions">
              {(() => {
                const projPron = snapshot.config.pronunciation;
                const entryCount = projPron?.entries.length ?? 0;
                const hasRuleOverride = projPron?.autoRulesOverride != null;
                const badgeCount = entryCount + (hasRuleOverride ? 1 : 0);
                return (
                  <button
                    type="button"
                    className={`btn-secondary cast-add-btn ${projectRulesPopover ? "active" : ""}`}
                    onClick={(e) => {
                      if (projectRulesPopover) {
                        setProjectRulesPopover(null);
                        return;
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const popW = 368;
                      const popH = 420;
                      const x = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.right - popW));
                      const y =
                        rect.bottom + 8 + popH > window.innerHeight
                          ? Math.max(12, rect.top - popH - 8)
                          : rect.bottom + 8;
                      setCastPopover(null);
                      setCastAddPopover(null);
                      setSpeakerMenu(null);
                      setPopoverState(null);
                      setProjectRulesPopover({ x, y });
                    }}
                    data-testid="project-rules-btn"
                  >
                    <BookOpen size={12} />
                    <span>项目读法</span>
                    {badgeCount > 0 && (
                      <span className="cast-pill-override" data-testid="project-rules-badge">
                        {entryCount > 0 ? entryCount : "自定义"}
                      </span>
                    )}
                  </button>
                );
              })()}

              <button
                type="button"
                className="btn-secondary cast-add-btn"
                disabled={isProjectBusy}
                onClick={(e) => {
                  if (castAddPopover) {
                    setCastAddPopover(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const popW = 280;
                  const x = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.right - popW));
                  const y = rect.bottom + 8;
                  setNewSpeakerName("");
                  setNewSpeakerVoiceId(voices[0]?.id ?? "");
                  setCastPopover(null);
                  setProjectRulesPopover(null);
                  setSpeakerMenu(null);
                  setPopoverState(null);
                  setCastAddPopover({ x, y });
                }}
                data-testid="cast-add-btn"
              >
                <Plus size={12} />
                <span>新建角色</span>
              </button>
            </div>
          </div>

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
              </div>

              <div className="script-scroll" data-testid="script-scroll">
                <div className="script-column">
                  {(filter === "all"
                    ? orderedBlocks
                    : filteredCards.map(
                        (c): ScriptBlock => ({
                          kind: "segment",
                          id: c.id,
                          sectionTitle: c.sectionTitle,
                          speaker: c.speaker,
                          spokenText: c.spokenText,
                          directives: c.directives,
                        }),
                      )
                  ).map((block, blockIdx, allBlocks) => {
                    if (block.kind === "heading") {
                      const isEditingHeading = editingHeadingId === block.id;
                      return (
                        <div
                          key={block.id}
                          className="chapter-heading"
                          data-testid={`heading-block-${block.id}`}
                        >
                          <span className="chapter-hash">#</span>
                          {isEditingHeading ? (
                            <input
                              className="field-input"
                              style={{ flex: 1, fontSize: 15, fontWeight: 600, padding: "4px 8px" }}
                              value={headingDraft}
                              onChange={(e) => setHeadingDraft(e.target.value)}
                              onBlur={() => {
                                if (skipBlurSaveRef.current) {
                                  skipBlurSaveRef.current = false;
                                  return;
                                }
                                if (headingDraft.trim() && headingDraft.trim() !== block.title) {
                                  void onUpdateHeading(block.id, headingDraft.trim());
                                }
                                setEditingHeadingId(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  skipBlurSaveRef.current = true;
                                  setEditingHeadingId(null);
                                  return;
                                }
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  skipBlurSaveRef.current = true;
                                  const cleanTitle = headingDraft.trim() || block.title;
                                  const speaker =
                                    selectedCard?.speaker ?? snapshot.config.defaultSpeaker;
                                  void (async () => {
                                    if (cleanTitle !== block.title) {
                                      await onUpdateHeading(block.id, cleanTitle);
                                    }
                                    setEditingHeadingId(null);
                                    const newId = await onInsertSegmentAfterBlock({
                                      afterBlockId: block.id,
                                      speaker,
                                      spokenText: " ",
                                    });
                                    if (newId) {
                                      setSelectedSegId(newId);
                                      setEditingSegId(newId);
                                      setEditDraft("");
                                    }
                                  })();
                                }
                              }}
                              autoFocus
                              data-testid={`heading-input-${block.id}`}
                            />
                          ) : (
                            <span
                              className="chapter-title"
                              onClick={() => {
                                setEditingHeadingId(block.id);
                                setHeadingDraft(block.title);
                              }}
                              data-testid={`heading-title-${block.id}`}
                            >
                              {block.title || "未命名章节"}
                            </span>
                          )}
                          <div className="chapter-actions">
                            <button
                              type="button"
                              className="icon-mini-btn"
                              title="上移章节"
                              disabled={isProjectBusy || blockIdx === 0}
                              onClick={() => void onMoveBlock(block.id, "up")}
                              data-testid={`move-up-${block.id}`}
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              className="icon-mini-btn"
                              title="下移章节"
                              disabled={isProjectBusy || blockIdx + 1 >= allBlocks.length}
                              onClick={() => void onMoveBlock(block.id, "down")}
                              data-testid={`move-down-${block.id}`}
                            >
                              <ArrowDown size={12} />
                            </button>
                            <button
                              type="button"
                              className="icon-mini-btn"
                              title="删除章节标题（保留台词）"
                              disabled={isProjectBusy}
                              onClick={() => void onDeleteHeading(block.id)}
                              data-testid={`delete-heading-${block.id}`}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    }

                    const card = cardById.get(block.id);
                    if (!card) return null;
                    const isSelected = selectedCard?.id === card.id;
                    const isActivelyPlaying = activePlaySegId === card.id && isPlaying;
                    const isHighlightedCard = activePlaySegId === card.id && isSelected;
                    const isElevated = isSelected;
                    const take = selectedTakeOf(card);
                    const speakerColor = SPEAKER_COLORS[card.speakerColorIndex % SPEAKER_COLORS.length];
                    const queueItem = getSegmentQueueItem(projectQueue, card.id);
                    const isSegLocked = queueItem !== null;
                    const queueClass = queueItem
                      ? queueItem.status === "queued"
                        ? "queue-queued"
                        : "queue-active"
                      : "";
                    const hasCustomPause =
                      card.directives.pauseAfterMs != null &&
                      card.directives.pauseAfterMs !== snapshot.config.defaultPauseMs;

                    return (
                      <div
                        key={card.id}
                        ref={(el) => {
                          rowRefs.current[card.id] = el;
                        }}
                        className={`segment-row ${isElevated ? "elevated" : ""} ${
                          isActivelyPlaying ? "playing-active" : ""
                        } ${queueClass}`}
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
                              <div className="segment-gutter">
                                {queueItem?.cancellable ? (
                                  <button
                                    type="button"
                                    className="circle-play-btn queue-cancel"
                                    title="取消排队"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void onCancelQueuedSegment(card.id);
                                    }}
                                    data-testid={`seg-cancel-queue-${card.id}`}
                                  >
                                    <X size={11} />
                                  </button>
                                ) : queueItem ? (
                                  <button
                                    type="button"
                                    className="circle-play-btn queue-busy"
                                    disabled
                                    title={queueItem.status === "aligning" ? "正在对齐..." : "正在合成..."}
                                    data-testid={`seg-queue-spinner-${card.id}`}
                                  >
                                    <Loader2 size={11} className="spin" />
                                  </button>
                                ) : take ? (
                                  <button
                                    type="button"
                                    className={`circle-play-btn ${isActivelyPlaying ? "active" : ""}`}
                                    title={isActivelyPlaying ? "暂停" : "试听此句"}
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
                                    {isActivelyPlaying ? (
                                      <Pause size={10.5} />
                                    ) : (
                                      <Play size={10.5} style={{ marginLeft: 1 }} />
                                    )}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="circle-play-btn render-action"
                                    title="合成此句"
                                    disabled={
                                      isSegLocked ||
                                      projectQueue?.phase === "stopping" ||
                                      card.syncState.kind === "unmappedSpeaker"
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void onRender(card.id, false);
                                    }}
                                    data-testid={`seg-render-single-${card.id}`}
                                  >
                                    <Sparkles size={11} />
                                  </button>
                                )}
                              </div>
                              <div className="segment-content">
                                <div className="segment-meta">
                                  <button
                                    type="button"
                                    className={`speaker-chip clickable ${
                                      card.syncState.kind === "unmappedSpeaker" ? "unmapped" : ""
                                    }`}
                                    disabled={isSegLocked}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (isSegLocked) return;
                                      setSelectedSegId(card.id);
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      const menuW = 248;
                                      const estH = 220;
                                      const x = Math.max(
                                        12,
                                        Math.min(window.innerWidth - menuW - 12, rect.left),
                                      );
                                      const openUp = rect.bottom + 6 + estH > window.innerHeight;
                                      setQuickSpeakerDraft("");
                                      setCastPopover(null);
                                      setCastAddPopover(null);
                                      setProjectRulesPopover(null);
                                      setPopoverState(null);
                                      setSpeakerMenu({
                                        segmentId: card.id,
                                        currentSpeaker: card.speaker,
                                        x,
                                        top: openUp ? undefined : rect.bottom + 6,
                                        bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
                                      });
                                    }}
                                    data-testid="card-speaker-chip"
                                    data-segment-id={card.id}
                                    data-speaker={card.speaker}
                                  >
                                    <span
                                      className="status-dot"
                                      style={{ background: speakerColor, width: 7, height: 7 }}
                                    />
                                    <span>@{card.speaker}</span>
                                    <ChevronDown size={11} style={{ opacity: 0.65 }} />
                                  </button>

                                  <button
                                    type="button"
                                    className={`speaker-chip clickable ${
                                      card.directives.speed && Math.abs(card.directives.speed - 1) > 0.01
                                        ? "custom"
                                        : ""
                                    }`}
                                    disabled={isSegLocked}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (isSegLocked) return;
                                      setSelectedSegId(card.id);
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      const openUp = rect.bottom + 6 + 220 > window.innerHeight;
                                      setSpeakerMenu(null);
                                      setInlineDirectivePopover({
                                        kind: "speed",
                                        segmentId: card.id,
                                        x: Math.max(12, Math.min(window.innerWidth - 180, rect.left)),
                                        top: openUp ? undefined : rect.bottom + 6,
                                        bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
                                      });
                                    }}
                                    data-testid="card-speed-chip"
                                    data-segment-id={card.id}
                                  >
                                    <span>
                                      {card.directives.speed != null
                                        ? `${card.directives.speed.toFixed(2).replace(/\.?0+$/, "")}x`
                                        : "语速"}
                                    </span>
                                    <ChevronDown size={10} style={{ opacity: 0.65 }} />
                                  </button>

                                  {!card.resolvedVoiceIsCloned && (
                                    <button
                                      type="button"
                                      className="speaker-chip clickable"
                                      disabled={isSegLocked}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (isSegLocked) return;
                                        setSelectedSegId(card.id);
                                        setInlineEmotionDraft(card.directives.emotion ?? "");
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const openUp = rect.bottom + 6 + 230 > window.innerHeight;
                                        setSpeakerMenu(null);
                                        setInlineDirectivePopover({
                                          kind: "emotion",
                                          segmentId: card.id,
                                          x: Math.max(12, Math.min(window.innerWidth - 220, rect.left)),
                                          top: openUp ? undefined : rect.bottom + 6,
                                          bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
                                        });
                                      }}
                                      data-testid="card-emotion-chip"
                                      data-segment-id={card.id}
                                    >
                                      <span>{card.directives.emotion || "情绪"}</span>
                                      <ChevronDown size={10} style={{ opacity: 0.65 }} />
                                    </button>
                                  )}

                                  {isActivelyPlaying && (
                                    <span className="eq-bars" aria-label="播放中">
                                      <span className="eq-bar" />
                                      <span className="eq-bar" />
                                      <span className="eq-bar" />
                                    </span>
                                  )}

                                  {hasCustomPause ? (
                                    <span className="seg-directive-hint">
                                      {card.directives.pauseAfterMs === 0
                                        ? "无停顿"
                                        : `停顿 ${card.directives.pauseAfterMs}ms`}
                                    </span>
                                  ) : null}

                                  {queueItem ? (
                                    <span
                                      className={`pill-badge ${
                                        queueItem.status === "synthesizing"
                                          ? "teal"
                                          : queueItem.status === "aligning"
                                            ? "project"
                                            : "muted"
                                      }`}
                                      data-testid={`seg-queue-status-${card.id}`}
                                    >
                                      {queueItem.status === "synthesizing"
                                        ? "配音中"
                                        : queueItem.status === "aligning"
                                          ? "对齐中"
                                          : "排队中"}
                                    </span>
                                  ) : (
                                    <>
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
                                    </>
                                  )}

                                  <div className="segment-meta-right">
                                    {queueItem?.startedAtMs != null ? (
                                      <span className="duration-mono" data-testid={`seg-elapsed-${card.id}`}>
                                        {(Math.max(0, nowMs - queueItem.startedAtMs) / 1000).toFixed(1)}s
                                      </span>
                                    ) : take ? (
                                      <span className="duration-mono">{(take.durationMs / 1000).toFixed(1)}s</span>
                                    ) : null}
                                    <div className="seg-row-actions">
                                      {filter === "all" && (
                                        <>
                                          <button
                                            type="button"
                                            className="icon-mini-btn"
                                            title="上移段落"
                                            disabled={isSegLocked || blockIdx === 0}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void onMoveBlock(card.id, "up");
                                            }}
                                            data-testid={`move-up-${card.id}`}
                                          >
                                            <ArrowUp size={12} />
                                          </button>
                                          <button
                                            type="button"
                                            className="icon-mini-btn"
                                            title="下移段落"
                                            disabled={
                                              isSegLocked || blockIdx + 1 >= allBlocks.length
                                            }
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void onMoveBlock(card.id, "down");
                                            }}
                                            data-testid={`move-down-${card.id}`}
                                          >
                                            <ArrowDown size={12} />
                                          </button>
                                        </>
                                      )}
                                      <button
                                        type="button"
                                        className="icon-mini-btn"
                                        title="删除此段落"
                                        disabled={isSegLocked || isProjectBusy}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (card.takes.length > 0) {
                                            setDeleteConfirmSegId(card.id);
                                          } else {
                                            void onDeleteSegment(card.id);
                                          }
                                        }}
                                        data-testid={`delete-seg-${card.id}`}
                                      >
                                        <Trash2 size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="icon-mini-btn seg-edit-btn"
                                        title="编辑本段台词"
                                        disabled={isSegLocked}
                                        style={isSegLocked ? { visibility: "hidden", pointerEvents: "none" } : undefined}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (isSegLocked) return;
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
                                </div>

                                {editingSegId === card.id ? (
                                  <textarea
                                    ref={(el) => {
                                      if (
                                        el &&
                                        pendingCursorRef.current?.segmentId === card.id
                                      ) {
                                        const offset = pendingCursorRef.current.offset;
                                        pendingCursorRef.current = null;
                                        window.requestAnimationFrame(() => {
                                          el.setSelectionRange(offset, offset);
                                        });
                                      }
                                    }}
                                    className="field-input"
                                    rows={Math.min(5, Math.max(1, Math.ceil(editDraft.length / 36)))}
                                    style={{
                                      fontSize: 14,
                                      lineHeight: 1.6,
                                      padding: "6px 8px",
                                      resize: "none",
                                    }}
                                    value={editDraft}
                                    onChange={(e) => setEditDraft(e.target.value)}
                                    onBlur={() => {
                                      if (skipBlurSaveRef.current) {
                                        skipBlurSaveRef.current = false;
                                        return;
                                      }
                                      const headingMatch = editDraft.match(/^#\s+(.+)$/);
                                      if (headingMatch) {
                                        const title = headingMatch[1].trim();
                                        void onConvertSegmentToHeading(card.id, title);
                                        setEditingSegId(null);
                                        return;
                                      }
                                      const trimmed = editDraft.trim();
                                      if (trimmed && trimmed !== card.spokenText.trim()) {
                                        void onUpdateSegment({
                                          segmentId: card.id,
                                          speaker: card.speaker,
                                          spokenText: trimmed,
                                          directives: card.directives,
                                        });
                                      }
                                      setEditingSegId(null);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing) return;
                                      if (e.key === "Escape") {
                                        e.preventDefault();
                                        skipBlurSaveRef.current = true;
                                        setEditingSegId(null);
                                        return;
                                      }
                                      if (e.key === "Enter" && !e.shiftKey) {
                                        e.preventDefault();
                                        const headingMatch = editDraft.match(/^#\s+(.+)$/);
                                        if (headingMatch) {
                                          skipBlurSaveRef.current = true;
                                          const title = headingMatch[1].trim();
                                          void (async () => {
                                            const hid = await onConvertSegmentToHeading(
                                              card.id,
                                              title,
                                            );
                                            if (hid) {
                                              const newId = await onInsertSegmentAfterBlock({
                                                afterBlockId: hid,
                                                speaker: card.speaker,
                                                spokenText: " ",
                                              });
                                              if (newId) {
                                                setSelectedSegId(newId);
                                                setEditingSegId(newId);
                                                setEditDraft("");
                                                return;
                                              }
                                            }
                                            setEditingSegId(null);
                                          })();
                                          return;
                                        }
                                        const cursor = e.currentTarget.selectionStart ?? editDraft.length;
                                        const before = editDraft.slice(0, cursor).trim();
                                        const after = editDraft.slice(cursor).trim();
                                        if (!before && !after) return;
                                        skipBlurSaveRef.current = true;
                                        const nextSpoken = after || " ";
                                        void onInsertOrSplitSegment({
                                          afterSegmentId: card.id,
                                          updatedCurrentText:
                                            before && before !== card.spokenText.trim() ? before : null,
                                          speaker: card.speaker,
                                          newSpokenText: nextSpoken,
                                        }).then((newId) => {
                                          if (newId) {
                                            setSelectedSegId(newId);
                                            setEditingSegId(newId);
                                            setEditDraft(after);
                                          } else {
                                            setEditingSegId(null);
                                          }
                                        });
                                        return;
                                      }
                                      const selStart = e.currentTarget.selectionStart ?? 0;
                                      const selEnd = e.currentTarget.selectionEnd ?? 0;
                                      if (
                                        e.key === "Backspace" &&
                                        selStart === 0 &&
                                        selEnd === 0
                                      ) {
                                        if (editDraft.length === 0 && snapshot.cards.length > 1) {
                                          e.preventDefault();
                                          skipBlurSaveRef.current = true;
                                          const curIdx = snapshot.cards.findIndex((c) => c.id === card.id);
                                          const prevCard = curIdx > 0 ? snapshot.cards[curIdx - 1] : null;
                                          void onDeleteSegment(card.id).then(() => {
                                            if (prevCard) {
                                              setSelectedSegId(prevCard.id);
                                              setEditingSegId(prevCard.id);
                                              setEditDraft(prevCard.spokenText);
                                            } else {
                                              setEditingSegId(null);
                                            }
                                          });
                                          return;
                                        }
                                        const prevBlock = blockIdx > 0 ? allBlocks[blockIdx - 1] : null;
                                        if (prevBlock && prevBlock.kind === "segment") {
                                          e.preventDefault();
                                          skipBlurSaveRef.current = true;
                                          void (async () => {
                                            if (editDraft.trim() !== card.spokenText.trim()) {
                                              await onUpdateSegment({
                                                segmentId: card.id,
                                                speaker: card.speaker,
                                                spokenText: editDraft.trim(),
                                                directives: card.directives,
                                              });
                                            }
                                            const res = await onMergeSegmentWithPrevious(card.id);
                                            if (res) {
                                              pendingCursorRef.current = {
                                                segmentId: res.targetSegmentId,
                                                offset: res.cursorOffset,
                                              };
                                              setSelectedSegId(res.targetSegmentId);
                                              setEditingSegId(res.targetSegmentId);
                                              const prevCard = cardById.get(res.targetSegmentId);
                                              setEditDraft(
                                                `${prevCard?.spokenText ?? ""}${editDraft}`,
                                              );
                                            }
                                          })();
                                        }
                                      }
                                    }}
                                    autoFocus
                                    data-testid={`edit-textarea-${card.id}`}
                                  />
                                ) : (
                                  renderCardText(card)
                                )}
                              </div>
                            </div>
                          );
                  })}

                  <div style={{ padding: "14px 12px 20px", display: "flex", gap: 8 }}>
                    <button
                      className="btn-secondary"
                      disabled={isProjectBusy}
                      onClick={() =>
                        void onAddSegment(
                          selectedCard?.speaker ?? snapshot.config.defaultSpeaker,
                          "在这里输入新的口播台词。",
                        )
                      }
                      data-testid="add-segment-btn"
                    >
                      <Plus size={12.5} />
                      <span>添加新段落</span>
                    </button>
                    <button
                      className="btn-secondary"
                      disabled={isProjectBusy}
                      onClick={() => {
                        void onAddHeading("新章节", null).then((hid) => {
                          if (hid) {
                            setEditingHeadingId(hid);
                            setHeadingDraft("新章节");
                          }
                        });
                      }}
                      data-testid="add-heading-btn"
                    >
                      <Hash size={12.5} />
                      <span>添加章节</span>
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
                      {activePlayCard ? `@${activePlayCard.speaker} · ${activePlayCard.id}` : "暂无可播段落"}
                    </div>
                    <div className="dock-time">
                      {formatClock(globalPlayMs)} / {formatClock(totalReadyDurationMs)}
                    </div>
                  </div>

                  {isPausingBetween && (
                    <span className="dock-pause-indicator" data-testid="dock-pause-indicator">
                      停顿中
                    </span>
                  )}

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
                </div>
              </div>
        </div>

        {/* Right De-Formified Inspector */}
        <aside
          className={`inspector ${inspectorOpen ? "open" : "collapsed"}`}
          aria-hidden={!inspectorOpen}
          data-testid={inspectorOpen ? "inspector" : undefined}
        >
          <div className="inspector-inner">
            {!selectedCard ? (
              <div className="inspector-empty" data-testid="inspector-empty">
                当前剧本暂无段落。点击「+ 新增段落」或「导入文本」后，可在此查看单句试听与参数设置。
              </div>
            ) : (
              <>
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
                  disabled={
                    isSelectedSegLocked ||
                    projectQueue?.phase === "stopping" ||
                    selectedCard.syncState.kind === "unmappedSpeaker"
                  }
                  onClick={() => void onRender(selectedCard.id, true)}
                  data-testid="qc-retake-btn"
                >
                  <RefreshCw size={12.5} />
                  <span>换 Seed 重录以修复</span>
                </button>
              </div>
            )}

            <div className="inspector-card">
              <div className="card-title-row">
                <span>角色与音色</span>
                <span className="seg-id-mono">{selectedCard.id}</span>
              </div>
              {(() => {
                const speakerColor =
                  SPEAKER_COLORS[selectedCard.speakerColorIndex % SPEAKER_COLORS.length];
                const boundVoice = selectedCard.resolvedVoiceId
                  ? voiceById.get(selectedCard.resolvedVoiceId) ?? null
                  : null;
                return (
                  <div className="inspector-speaker-row">
                    <span
                      className="monogram"
                      style={{
                        background: `color-mix(in srgb, ${speakerColor} 16%, transparent)`,
                        color: speakerColor,
                      }}
                    >
                      {selectedCard.speaker.slice(0, 1)}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }} data-testid="inspector-speaker-name">
                        @{selectedCard.speaker}
                      </div>
                      <div
                        className={`inspector-voice-sub ${!boundVoice ? "unmapped" : ""}`}
                        data-testid="inspector-voice-name"
                      >
                        {boundVoice ? boundVoice.displayName : "未绑定音色"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: "5px 9px", fontSize: 11.5 }}
                      onClick={(e) => openCastPopoverAt(selectedCard.speaker, e.currentTarget.getBoundingClientRect())}
                      data-testid="inspector-open-cast-btn"
                    >
                      <SlidersHorizontal size={11.5} />
                      <span>编辑角色</span>
                    </button>
                  </div>
                );
              })()}
            </div>

            <div className="inspector-card">
              <div className="card-title-row">
                <span>多版本抽卡对比</span>
              </div>

              {selectedTake && (() => {
                const isSelectedPlaying = activePlaySegId === selectedCard.id && isPlaying;
                const isSelectedActive = activePlaySegId === selectedCard.id;
                const playFraction =
                  isSelectedActive && selectedTake.durationMs > 0
                    ? Math.max(0, Math.min(1, activeTimeMs / selectedTake.durationMs))
                    : 0;
                const peaks =
                  selectedCard.waveformPeaks.length > 0
                    ? selectedCard.waveformPeaks
                    : Array(48).fill(0.35);
                return (
                  <div className="inspector-waveform-box" data-testid="inspector-waveform">
                    <button
                      type="button"
                      className={`circle-play-btn ${isSelectedPlaying ? "active" : ""}`}
                      title={isSelectedPlaying ? "暂停" : "试听当前版本"}
                      onClick={() => {
                        if (isSelectedPlaying) {
                          stopPlaybackTimers();
                          setIsPlaying(false);
                        } else {
                          void startSegmentPlayback(
                            selectedCard.id,
                            isSelectedActive && activeTimeMs < selectedTake.durationMs - 80
                              ? activeTimeMs
                              : 0,
                          );
                        }
                      }}
                      data-testid="inspector-play-btn"
                    >
                      {isSelectedPlaying ? <Pause size={10.5} /> : <Play size={10.5} style={{ marginLeft: 1 }} />}
                    </button>

                    <div
                      className="waveform-bars"
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        void startSegmentPlayback(selectedCard.id, Math.round(frac * selectedTake.durationMs));
                      }}
                      data-testid="inspector-waveform-bars"
                    >
                      {peaks.map((p, idx, arr) => (
                        <div
                          key={idx}
                          className={`waveform-bar ${
                            isSelectedActive && idx / arr.length <= playFraction ? "played" : ""
                          }`}
                          style={{ height: `${Math.round(Math.max(0.18, p) * 100)}%` }}
                        />
                      ))}
                    </div>

                    <span className="duration-mono">{(selectedTake.durationMs / 1000).toFixed(1)}s</span>
                  </div>
                );
              })()}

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
                          disabled={isProjectBusy}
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
                          disabled={isProjectBusy}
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
                disabled={
                  isSelectedSegLocked ||
                  projectQueue?.phase === "stopping" ||
                  selectedCard.syncState.kind === "unmappedSpeaker"
                }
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
                <div style={{ fontSize: 12, lineHeight: 1.55 }} data-testid="inspector-tts-text">
                  {selectedCard.resolvedTtsText}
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
                        disabled={isSelectedSegLocked}
                        onClick={() =>
                          void onUpdateSegment({
                            segmentId: selectedCard.id,
                            speaker: selectedCard.speaker,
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
                    alignItems: "center",
                    fontSize: 11,
                    color: "var(--text-secondary)",
                    marginBottom: 4,
                  }}
                >
                  <span>局部语速</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontFamily: "var(--font-mono)" }} data-testid="inspector-speed-value">
                      {draftSpeed.toFixed(2)}x
                    </span>
                    {selectedCard.directives.speed != null && (
                      <button
                        type="button"
                        className="text-reset-btn"
                        disabled={isSelectedSegLocked}
                        onClick={() =>
                          void onUpdateSegment({
                            segmentId: selectedCard.id,
                            speaker: selectedCard.speaker,
                            spokenText: selectedCard.spokenText,
                            directives: { ...selectedCard.directives, speed: null },
                          })
                        }
                        data-testid="inspector-speed-reset-btn"
                      >
                        重置
                      </button>
                    )}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.3}
                  step={0.02}
                  style={{ width: "100%", accentColor: "var(--accent)" }}
                  disabled={isSelectedSegLocked}
                  value={draftSpeed}
                  onChange={(e) => setDraftSpeed(Number(e.target.value))}
                  onPointerUp={() =>
                    void onUpdateSegment({
                      segmentId: selectedCard.id,
                      speaker: selectedCard.speaker,
                      spokenText: selectedCard.spokenText,
                      directives: { ...selectedCard.directives, speed: draftSpeed },
                    })
                  }
                  onKeyUp={() =>
                    void onUpdateSegment({
                      segmentId: selectedCard.id,
                      speaker: selectedCard.speaker,
                      spokenText: selectedCard.spokenText,
                      directives: { ...selectedCard.directives, speed: draftSpeed },
                    })
                  }
                  data-testid="inspector-speed-slider"
                />
              </div>

              <div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>情绪与风格提示</div>
                {selectedCard.resolvedVoiceIsCloned ? (
                  <div className="cloned-hint-note" data-testid="inspector-emotion-cloned-note">
                    克隆音色不支持情绪提示词
                  </div>
                ) : (
                  <input
                    className="field-input"
                    placeholder="如：沉稳、热情、轻声旁白"
                    disabled={isSelectedSegLocked}
                    value={draftEmotion}
                    onChange={(e) => setDraftEmotion(e.target.value)}
                    onBlur={() => {
                      if ((selectedCard.directives.emotion ?? "") !== draftEmotion.trim()) {
                        void onUpdateSegment({
                          segmentId: selectedCard.id,
                          speaker: selectedCard.speaker,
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
                    data-testid="inspector-emotion-input"
                  />
                )}
              </div>
            </div>

            {selectedTake && selectedTakeQcStatus === "pendingAlignment" && (
              <div className="inspector-pending-align" data-testid="inspector-pending-align">
                <Clock size={13} />
                <span>音频已就绪（待对齐）</span>
              </div>
            )}

            <button
              className="btn-secondary"
              style={{ justifyContent: "center", color: "var(--status-red)" }}
              disabled={isProjectBusy}
              onClick={() => void onDeleteSegment(selectedCard.id)}
              data-testid="inspector-delete-seg-btn"
            >
              <Trash2 size={12} />
              <span>删除此段落</span>
            </button>
              </>
            )}
          </div>
        </aside>
      </div>

      {popoverState && (() => {
        const candidates = buildPronunciationCandidates(popoverState.display, popoverState.draft);
        const showCandidates = popoverState.mode === "span" || candidates.length > 1;
        const cleanDraft = popoverState.draft.trim();
        return (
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
                <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 13,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    data-testid="pron-popover-term"
                  >
                    {popoverState.display}
                  </span>
                  <span className={`pill-badge ${popoverState.badgeTone}`}>
                    {popoverState.badgeLabel}
                  </span>
                </span>
                <button className="icon-mini-btn" onClick={() => setPopoverState(null)}>
                  <X size={13} />
                </button>
              </div>

              {showCandidates && candidates.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {candidates.map((cand) => (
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
              )}

              <input
                className="field-input"
                value={popoverState.draft}
                onChange={(e) => setPopoverState({ ...popoverState, draft: e.target.value })}
                placeholder="输入自定义中文读法"
                autoFocus
                data-testid="pron-popover-input"
              />

              <div className="pron-popover-actions">
                <button
                  type="button"
                  className="btn-primary"
                  style={{ flex: 1, justifyContent: "center" }}
                  disabled={!cleanDraft || getSegmentQueueItem(projectQueue, popoverState.segmentId) !== null}
                  onClick={async () => {
                    if (popoverState.mode === "span") {
                      await onApplyInlineOverride(popoverState.segmentId, popoverState.span, cleanDraft);
                    } else {
                      await onApplyInlineOverrideRange(
                        popoverState.segmentId,
                        popoverState.displayCharStart,
                        popoverState.displayCharEnd,
                        cleanDraft,
                      );
                    }
                    window.getSelection()?.removeAllRanges();
                    setPopoverState(null);
                  }}
                  data-testid="pron-apply-inline"
                >
                  仅本句
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!cleanDraft || isProjectBusy}
                  onClick={async () => {
                    await onAddProjectPronunciationEntry(popoverState.display, cleanDraft);
                    window.getSelection()?.removeAllRanges();
                    setPopoverState(null);
                  }}
                  data-testid="pron-save-project"
                >
                  存本项目
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!cleanDraft}
                  onClick={async () => {
                    await onAddGlobalPronunciation(popoverState.display, cleanDraft);
                    window.getSelection()?.removeAllRanges();
                    setPopoverState(null);
                  }}
                  data-testid="pron-save-global"
                >
                  存全局
                </button>
              </div>

              {popoverState.mode === "span" && popoverState.span.source === "inlineOverride" && (
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ justifyContent: "center" }}
                  disabled={getSegmentQueueItem(projectQueue, popoverState.segmentId) !== null}
                  onClick={async () => {
                    await onRemoveInlineOverride(popoverState.segmentId, popoverState.span);
                    setPopoverState(null);
                  }}
                  data-testid="pron-reset"
                >
                  <RotateCcw size={11.5} />
                  <span>还原默认</span>
                </button>
              )}
            </div>
          </>
        );
      })()}

      {projectRulesPopover && (() => {
        const projPron = snapshot.config.pronunciation;
        const projEntries = projPron?.entries ?? [];
        const autoOverride = projPron?.autoRulesOverride ?? null;
        return (
          <div
            ref={projectRulesPopoverRef}
            className="pron-popover project-rules-popover"
            style={{ left: projectRulesPopover.x, top: projectRulesPopover.y }}
            data-testid="project-rules-popover"
          >
            <div className="card-title-row">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <BookOpen size={13} />
                <span>项目专属读法</span>
              </span>
              <button className="icon-mini-btn" onClick={() => setProjectRulesPopover(null)}>
                <X size={13} />
              </button>
            </div>

            <div className="proj-rules-add-row">
              <input
                className="field-input"
                style={{ width: 108, flexShrink: 0 }}
                placeholder="原文"
                disabled={isProjectBusy}
                value={projDictTerm}
                onChange={(e) => setProjDictTerm(e.target.value)}
                data-testid="proj-dict-term-input"
              />
              <input
                className="field-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder="读法"
                disabled={isProjectBusy}
                value={projDictSpoken}
                onChange={(e) => setProjDictSpoken(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isProjectBusy && projDictTerm.trim() && projDictSpoken.trim()) {
                    void (async () => {
                      await onAddProjectPronunciationEntry(projDictTerm.trim(), projDictSpoken.trim());
                      setProjDictTerm("");
                      setProjDictSpoken("");
                    })();
                  }
                }}
                data-testid="proj-dict-spoken-input"
              />
              <button
                type="button"
                className="btn-primary"
                style={{ padding: "5px 10px" }}
                disabled={isProjectBusy || !projDictTerm.trim() || !projDictSpoken.trim()}
                onClick={async () => {
                  await onAddProjectPronunciationEntry(projDictTerm.trim(), projDictSpoken.trim());
                  setProjDictTerm("");
                  setProjDictSpoken("");
                }}
                data-testid="proj-dict-add-btn"
              >
                添加
              </button>
            </div>

            {projEntries.length === 0 ? (
              <div className="proj-rules-empty">
                暂无项目专属词条，可在剧本中划词添加或在此录入。
              </div>
            ) : (
              <div className="proj-rules-list">
                {projEntries.map((entry) => (
                  <div key={entry.id} className="proj-rules-entry" data-testid="proj-dict-entry">
                    <div className="proj-rules-entry-main">
                      <span className="proj-rules-term">{entry.term}</span>
                      <span style={{ color: "var(--text-tertiary)", fontSize: 11 }}>→</span>
                      <span className="proj-rules-spoken">{entry.spoken}</span>
                      {entry.note && <span className="proj-rules-note">{entry.note}</span>}
                    </div>
                    <div className="proj-rules-entry-actions">
                      <button
                        type="button"
                        className="text-reset-btn proj-promote-btn"
                        title="移入全局词典"
                        disabled={isProjectBusy}
                        onClick={() => void onPromoteProjectPronunciationEntry(entry.id)}
                        data-testid="promote-proj-entry"
                        data-term={entry.term}
                      >
                        <ArrowUpRight size={11} />
                        <span>落入全局</span>
                      </button>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        title="删除项目词条"
                        disabled={isProjectBusy}
                        onClick={() => void onDeleteProjectPronunciationEntry(entry.id)}
                        data-testid="delete-proj-entry"
                        data-term={entry.term}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="cast-divider" />

            <label className="proj-rule-override-header">
              <div>
                <div style={{ fontSize: 12, fontWeight: 500 }}>覆盖全局自动规范化</div>
                <div style={{ fontSize: 10.5, color: "var(--text-tertiary)", marginTop: 1 }}>
                  {autoOverride ? "仅对当前项目生效" : "当前继承全局自动规则"}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={isProjectBusy}
                checked={autoOverride !== null}
                onChange={(e) => {
                  if (e.target.checked) {
                    void onUpdateProjectPronunciationRules({ ...globalAutoRules });
                  } else {
                    void onUpdateProjectPronunciationRules(null);
                  }
                }}
                data-testid="proj-rule-override-toggle"
              />
            </label>

            {autoOverride && (
              <div className="proj-auto-rules-box">
                {PRON_AUTO_RULE_ITEMS.map(({ key, title, example }, idx) => (
                  <label
                    key={key}
                    className="proj-auto-rule-row"
                    style={{ borderTop: idx > 0 ? "1px solid var(--border-subtle)" : "none" }}
                  >
                    <div>
                      <div style={{ fontSize: 11.5, fontWeight: 500 }}>{title}</div>
                      <div style={{ fontSize: 10.5, fontFamily: "var(--font-mono)", color: "var(--status-teal)" }}>
                        {example}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      disabled={isProjectBusy}
                      checked={autoOverride[key]}
                      onChange={(e) =>
                        void onUpdateProjectPronunciationRules({
                          ...autoOverride,
                          [key]: e.target.checked,
                        })
                      }
                      data-testid={`proj-rule-toggle-${key}`}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {castPopover && (() => {
        const sp = castPopover.speaker;
        const assignment = snapshot.config.cast[sp] ?? null;
        const boundVoice = assignment ? voiceById.get(assignment.voiceID) ?? null : null;
        const isCloned = boundVoice ? "cloned" in boundVoice.source : false;
        const isDefault = sp === snapshot.config.defaultSpeaker;
        const isUsedInScript = snapshot.cards.some((c) => c.speaker === sp);
        const color = SPEAKER_COLORS[stableColorIndex(sp) % SPEAKER_COLORS.length];

        const parseDraftSpeed = (): number | null => {
          const trimmed = castDraftSpeed.trim();
          if (!trimmed) return null;
          const n = Number.parseFloat(trimmed);
          return Number.isFinite(n) && n > 0 ? n : null;
        };

        const savePersona = async (overrideSpeed?: number | null, overrideInstruct?: string | null) => {
          if (!boundVoice) return;
          const nextSpeed = overrideSpeed !== undefined ? overrideSpeed : parseDraftSpeed();
          const nextInstruct =
            overrideInstruct !== undefined ? overrideInstruct : castDraftInstruct.trim() || null;
          await onUpsertCastAssignment({
            speaker: sp,
            voiceId: boundVoice.id,
            speed: nextSpeed,
            instruct: isCloned ? null : nextInstruct,
          });
        };

        const sliderValue = parseDraftSpeed() ?? boundVoice?.defaultSpeed ?? 1.0;

        return (
          <div
            ref={castPopoverRef}
            className="pron-popover cast-popover"
            style={{ left: castPopover.x, top: castPopover.y }}
            data-testid="cast-popover"
            data-speaker={sp}
          >
              <div className="card-title-row">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span className="status-dot" style={{ background: color, width: 8, height: 8 }} />
                  <span>@{sp}</span>
                  {isDefault && <span className="pill-badge muted">默认角色</span>}
                </span>
                <button className="icon-mini-btn" onClick={() => setCastPopover(null)}>
                  <X size={13} />
                </button>
              </div>

              <div className="cast-field">
                <label className="cast-field-label" htmlFor="cast-voice-select">
                  绑定全局音色
                </label>
                <select
                  id="cast-voice-select"
                  className="field-input"
                  disabled={isProjectBusy}
                  value={boundVoice ? boundVoice.id : ""}
                  onChange={(e) => {
                    const nextVoiceId = e.target.value;
                    if (!nextVoiceId) return;
                    const nextVoice = voiceById.get(nextVoiceId);
                    const nextIsCloned = nextVoice ? "cloned" in nextVoice.source : false;
                    void onUpsertCastAssignment({
                      speaker: sp,
                      voiceId: nextVoiceId,
                      speed: parseDraftSpeed(),
                      instruct: nextIsCloned ? null : castDraftInstruct.trim() || null,
                    });
                  }}
                  data-testid="cast-voice-select"
                >
                  {!boundVoice && <option value="">请选择音色...</option>}
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.displayName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="cast-field">
                <div className="cast-field-head">
                  <span className="cast-field-label">角色默认语速</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className="cast-field-meta">
                      {parseDraftSpeed() != null
                        ? `${parseDraftSpeed()!.toFixed(2)}x`
                        : `跟随音色 (${(boundVoice?.defaultSpeed ?? 1).toFixed(2)}x)`}
                    </span>
                    {castDraftSpeed.trim() !== "" && (
                      <button
                        type="button"
                        className="text-reset-btn"
                        disabled={!boundVoice || isProjectBusy}
                        onClick={() => {
                          setCastDraftSpeed("");
                          void savePersona(null);
                        }}
                        data-testid="cast-speed-reset-btn"
                      >
                        重置
                      </button>
                    )}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input
                    type="range"
                    min={0.7}
                    max={1.4}
                    step={0.02}
                    style={{ flex: 1, accentColor: "var(--accent)" }}
                    disabled={!boundVoice || isProjectBusy}
                    value={Math.max(0.7, Math.min(1.4, sliderValue))}
                    onChange={(e) => setCastDraftSpeed(Number(e.target.value).toFixed(2))}
                    onPointerUp={() => void savePersona()}
                  />
                  <input
                    type="number"
                    min={0.6}
                    max={1.6}
                    step={0.02}
                    className="field-input"
                    style={{ width: 72, fontFamily: "var(--font-mono)", textAlign: "right" }}
                    placeholder={(boundVoice?.defaultSpeed ?? 1.0).toFixed(2)}
                    disabled={!boundVoice || isProjectBusy}
                    value={castDraftSpeed}
                    onChange={(e) => setCastDraftSpeed(e.target.value)}
                    onBlur={() => void savePersona()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void savePersona();
                      }
                    }}
                    data-testid="cast-speed-input"
                  />
                </div>
              </div>

              <div className="cast-field">
                <span className="cast-field-label">角色默认情绪与风格提示词</span>
                {isCloned ? (
                  <div className="cloned-hint-note" data-testid="cast-instruct-cloned-note">
                    克隆音色不支持情绪提示词
                  </div>
                ) : (
                  <input
                    className="field-input"
                    placeholder="默认继承音色设置，如：温和克制、节奏明快"
                    disabled={!boundVoice || isProjectBusy}
                    value={castDraftInstruct}
                    onChange={(e) => setCastDraftInstruct(e.target.value)}
                    onBlur={() => void savePersona()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void savePersona();
                      }
                    }}
                    data-testid="cast-instruct-input"
                  />
                )}
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ padding: "5px 11px", fontSize: 11.5 }}
                  disabled={!boundVoice || isProjectBusy}
                  onClick={() => void savePersona()}
                  data-testid="cast-save-btn"
                >
                  <Check size={12} />
                  <span>保存人设</span>
                </button>
              </div>

              <div className="cast-divider" />

              <div className="cast-field">
                <span className="cast-field-label">重命名角色</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    className="field-input"
                    disabled={isProjectBusy}
                    value={castRenameDraft}
                    onChange={(e) => setCastRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isProjectBusy && castRenameDraft.trim() && castRenameDraft.trim() !== sp) {
                        void (async () => {
                          const nextName = castRenameDraft.trim();
                          const ok = await onRenameSpeaker(sp, nextName);
                          if (ok) {
                            setCastPopover((prev) => (prev ? { ...prev, speaker: nextName } : null));
                          }
                        })();
                      }
                    }}
                    data-testid="cast-rename-input"
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={isProjectBusy || !castRenameDraft.trim() || castRenameDraft.trim() === sp}
                    onClick={async () => {
                      const nextName = castRenameDraft.trim();
                      const ok = await onRenameSpeaker(sp, nextName);
                      if (ok) {
                        setCastPopover((prev) => (prev ? { ...prev, speaker: nextName } : null));
                      }
                    }}
                    data-testid="cast-rename-btn"
                  >
                    重命名
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                  {isDefault
                    ? "默认角色不可删除"
                    : isUsedInScript
                      ? "剧本中仍有引用，不可删除"
                      : "未在剧本中使用，可移除"}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ color: isDefault || isUsedInScript ? undefined : "var(--status-red)" }}
                  disabled={isProjectBusy || isDefault || isUsedInScript}
                  onClick={async () => {
                    const ok = await onDeleteSpeaker(sp);
                    if (ok) setCastPopover(null);
                  }}
                  data-testid="cast-delete-btn"
                >
                  <Trash2 size={12} />
                  <span>删除角色</span>
                </button>
              </div>
            </div>
        );
      })()}

      {castAddPopover && (
        <div
          ref={castAddPopoverRef}
          className="pron-popover cast-add-popover"
          style={{ left: castAddPopover.x, top: castAddPopover.y }}
          data-testid="cast-add-popover"
        >
            <div className="card-title-row">
              <span>新建角色</span>
              <button className="icon-mini-btn" onClick={() => setCastAddPopover(null)}>
                <X size={13} />
              </button>
            </div>
            <div className="cast-field">
              <span className="cast-field-label">角色名</span>
              <input
                className="field-input"
                placeholder="如：嘉宾、解说、旁白"
                value={newSpeakerName}
                onChange={(e) => setNewSpeakerName(e.target.value)}
                autoFocus
                data-testid="cast-new-name-input"
              />
            </div>
            <div className="cast-field">
              <span className="cast-field-label">绑定音色</span>
              <select
                className="field-input"
                value={newSpeakerVoiceId}
                onChange={(e) => setNewSpeakerVoiceId(e.target.value)}
                data-testid="cast-new-voice-select"
              >
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
              <button className="btn-secondary" onClick={() => setCastAddPopover(null)}>
                取消
              </button>
              <button
                className="btn-primary"
                disabled={!newSpeakerName.trim() || !newSpeakerVoiceId}
                onClick={async () => {
                  const ok = await onUpsertCastAssignment({
                    speaker: newSpeakerName.trim(),
                    voiceId: newSpeakerVoiceId,
                    speed: null,
                    instruct: null,
                  });
                  if (ok) setCastAddPopover(null);
                }}
                data-testid="cast-new-submit-btn"
              >
                创建角色
              </button>
            </div>
          </div>
      )}

      {selectionMenu && (
        <div
          ref={selectionMenuRef}
          className="selection-context-menu"
          style={{ left: selectionMenu.x, top: selectionMenu.y }}
          role="menu"
          data-testid="text-selection-menu"
        >
          <button
            type="button"
            role="menuitem"
            className="selection-context-item"
            onClick={() => {
              const { anchorRect, payload } = selectionMenu;
              setSelectionMenu(null);
              openPronPopoverAt(anchorRect, payload);
            }}
            data-testid="selection-menu-pronunciation"
          >
            <BookOpen size={12.5} />
            <span className="selection-context-label">修改「{selectionMenu.payload.display}」读法…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="selection-context-item"
            onClick={() => {
              const text = selectionMenu.payload.display;
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(text).catch(() => {});
              }
              setSelectionMenu(null);
            }}
            data-testid="selection-menu-copy"
          >
            <Copy size={12.5} />
            <span className="selection-context-label">复制文本</span>
          </button>
        </div>
      )}

      {speakerMenu && (() => {
        const targetCard = snapshot.cards.find((c) => c.id === speakerMenu.segmentId);
        if (!targetCard || getSegmentQueueItem(projectQueue, targetCard.id) !== null) return null;
        const switchTo = async (nextSpeaker: string) => {
          const clean = nextSpeaker.trim();
          if (!clean) return;
          await onUpdateSegment({
            segmentId: targetCard.id,
            speaker: clean,
            spokenText: targetCard.spokenText,
            directives: targetCard.directives,
          });
          setSpeakerMenu(null);
        };
        return (
          <div
            ref={speakerMenuRef}
            className="pron-popover speaker-menu-popover"
            style={{
              left: speakerMenu.x,
              ...(speakerMenu.top !== undefined ? { top: speakerMenu.top } : {}),
              ...(speakerMenu.bottom !== undefined ? { bottom: speakerMenu.bottom } : {}),
            }}
            data-testid="card-speaker-menu"
          >
              <div className="speaker-menu-list">
                {projectSpeakers.map((sp) => {
                  const assignment = snapshot.config.cast[sp] ?? null;
                  const boundVoice = assignment ? voiceById.get(assignment.voiceID) ?? null : null;
                  const color = SPEAKER_COLORS[stableColorIndex(sp) % SPEAKER_COLORS.length];
                  const active = sp === targetCard.speaker;
                  return (
                    <button
                      key={sp}
                      type="button"
                      className={`speaker-menu-item ${active ? "active" : ""}`}
                      onClick={() => void switchTo(sp)}
                      data-testid={`speaker-menu-option-${sp}`}
                    >
                      <span className="status-dot" style={{ background: color, width: 7, height: 7 }} />
                      <span className="speaker-menu-name">@{sp}</span>
                      <span className={`speaker-menu-voice ${!boundVoice ? "unmapped" : ""}`}>
                        {boundVoice ? boundVoice.displayName : "未绑定"}
                      </span>
                      {active && <Check size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />}
                    </button>
                  );
                })}
              </div>
              <div className="cast-divider" />
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="field-input"
                  placeholder="新建角色并切换..."
                  value={quickSpeakerDraft}
                  onChange={(e) => setQuickSpeakerDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && quickSpeakerDraft.trim()) {
                      void switchTo(quickSpeakerDraft);
                    }
                  }}
                  data-testid="card-speaker-new-input"
                />
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!quickSpeakerDraft.trim()}
                  onClick={() => void switchTo(quickSpeakerDraft)}
                  data-testid="card-speaker-new-submit"
                >
                  切换
                </button>
              </div>
            </div>
        );
      })()}
      {inlineDirectivePopover && (() => {
        const seg = snapshot.cards.find((c) => c.id === inlineDirectivePopover.segmentId);
        if (!seg) return null;

        if (inlineDirectivePopover.kind === "speed") {
          const presets = [0.85, 0.9, 1.0, 1.1, 1.15, 1.25];
          return (
            <div
              ref={inlineDirectiveRef}
              className="pron-popover speaker-menu-popover"
              style={{
                position: "fixed",
                left: inlineDirectivePopover.x,
                ...(inlineDirectivePopover.top !== undefined
                  ? { top: inlineDirectivePopover.top }
                  : {}),
                ...(inlineDirectivePopover.bottom !== undefined
                  ? { bottom: inlineDirectivePopover.bottom }
                  : {}),
                width: 170,
                zIndex: 80,
              }}
              data-testid="inline-speed-popover"
            >
              <div className="speaker-menu-list">
                <button
                  type="button"
                  className={`speaker-menu-item ${seg.directives.speed == null ? "active" : ""}`}
                  onClick={() => {
                    void onUpdateSegment({
                      segmentId: seg.id,
                      speaker: seg.speaker,
                      spokenText: seg.spokenText,
                      directives: { ...seg.directives, speed: null },
                    });
                    setInlineDirectivePopover(null);
                  }}
                  data-testid="inline-speed-default"
                >
                  <span style={{ flex: 1, textAlign: "left" }}>跟随角色默认</span>
                  {seg.directives.speed == null && <Check size={12} style={{ color: "var(--accent)" }} />}
                </button>
                {presets.map((val) => {
                  const active =
                    seg.directives.speed != null && Math.abs(seg.directives.speed - val) < 0.01;
                  return (
                    <button
                      key={val}
                      type="button"
                      className={`speaker-menu-item ${active ? "active" : ""}`}
                      onClick={() => {
                        void onUpdateSegment({
                          segmentId: seg.id,
                          speaker: seg.speaker,
                          spokenText: seg.spokenText,
                          directives: { ...seg.directives, speed: val },
                        });
                        setInlineDirectivePopover(null);
                      }}
                      data-testid={`inline-speed-${val}`}
                    >
                      <span style={{ flex: 1, textAlign: "left", fontFamily: "var(--font-mono)" }}>
                        {val.toFixed(2).replace(/\.?0+$/, "")}x
                      </span>
                      {active && <Check size={12} style={{ color: "var(--accent)" }} />}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        }

        const emotions = ["沉稳", "热情", "兴奋", "悲伤", "轻声"];
        const saveEmotion = (val: string | null) => {
          void onUpdateSegment({
            segmentId: seg.id,
            speaker: seg.speaker,
            spokenText: seg.spokenText,
            directives: { ...seg.directives, emotion: val },
          });
          setInlineDirectivePopover(null);
        };
        return (
          <div
            ref={inlineDirectiveRef}
            className="pron-popover speaker-menu-popover"
            style={{
              position: "fixed",
              left: inlineDirectivePopover.x,
              ...(inlineDirectivePopover.top !== undefined
                ? { top: inlineDirectivePopover.top }
                : {}),
              ...(inlineDirectivePopover.bottom !== undefined
                ? { bottom: inlineDirectivePopover.bottom }
                : {}),
              width: 210,
              zIndex: 80,
            }}
            data-testid="inline-emotion-popover"
          >
            <div className="speaker-menu-list">
              <button
                type="button"
                className={`speaker-menu-item ${!seg.directives.emotion ? "active" : ""}`}
                onClick={() => saveEmotion(null)}
              >
                <span style={{ flex: 1, textAlign: "left" }}>跟随角色默认</span>
                {!seg.directives.emotion && <Check size={12} style={{ color: "var(--accent)" }} />}
              </button>
              {emotions.map((em) => (
                <button
                  key={em}
                  type="button"
                  className={`speaker-menu-item ${seg.directives.emotion === em ? "active" : ""}`}
                  onClick={() => saveEmotion(em)}
                >
                  <span style={{ flex: 1, textAlign: "left" }}>{em}</span>
                  {seg.directives.emotion === em && <Check size={12} style={{ color: "var(--accent)" }} />}
                </button>
              ))}
            </div>
            <div className="cast-divider" />
            <div style={{ display: "flex", gap: 6 }}>
              <input
                className="field-input"
                placeholder="自定义情绪..."
                value={inlineEmotionDraft}
                onChange={(e) => setInlineEmotionDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    saveEmotion(inlineEmotionDraft.trim() || null);
                  }
                }}
              />
              <button
                type="button"
                className="btn-secondary"
                onClick={() => saveEmotion(inlineEmotionDraft.trim() || null)}
              >
                确定
              </button>
            </div>
          </div>
        );
      })()}

      {deleteConfirmSegId && (() => {
        const targetCard = cardById.get(deleteConfirmSegId);
        if (!targetCard) return null;
        return (
          <div
            className="modal-backdrop"
            onClick={() => setDeleteConfirmSegId(null)}
            data-testid="delete-seg-confirm-modal"
          >
            <div
              className="modal-card"
              style={{ width: 400, padding: 18, gap: 12 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="card-title-row">
                <span style={{ fontSize: 14.5 }}>确认删除此段落？</span>
                <button className="icon-mini-btn" onClick={() => setDeleteConfirmSegId(null)}>
                  <X size={14} />
                </button>
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--text-secondary)" }}>
                段落「{targetCard.displayText.slice(0, 24)}
                {targetCard.displayText.length > 24 ? "…" : ""}」已有{" "}
                <strong>{targetCard.takes.length}</strong> 条配音音频，删除后该段台词将从剧本移除。
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setDeleteConfirmSegId(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ background: "var(--status-red)" }}
                  onClick={() => {
                    const id = deleteConfirmSegId;
                    setDeleteConfirmSegId(null);
                    void onDeleteSegment(id);
                  }}
                  data-testid="confirm-delete-seg-btn"
                >
                  确认删除
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {castManagerOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setCastManagerOpen(false)}
          data-testid="cast-manager-modal"
        >
          <div
            className="modal-card"
            style={{ width: 760 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 className="modal-header-title">
                <Users size={15} />
                <span>角色阵容管理（{projectSpeakers.length}）</span>
              </h3>
              <button className="icon-mini-btn" onClick={() => setCastManagerOpen(false)} aria-label="关闭">
                <X size={15} />
              </button>
            </div>

            <div className="modal-body">
              <div className="cast-table">
                <div className="cast-table-head">
                  <span>角色</span>
                  <span>绑定音色</span>
                  <span>语速</span>
                  <span>人设 / 风格</span>
                  <span style={{ textAlign: "right" }}>操作</span>
                </div>
                {projectSpeakers.map((sp) => {
                  const assignment = snapshot.config.cast[sp] ?? null;
                  const boundVoice = assignment ? voiceById.get(assignment.voiceID) ?? null : null;
                  const isCloned = boundVoice ? "cloned" in boundVoice.source : false;
                  const color = SPEAKER_COLORS[stableColorIndex(sp) % SPEAKER_COLORS.length];
                  const segCount = snapshot.cards.filter((c) => c.speaker === sp).length;
                  const isDefault = sp === snapshot.config.defaultSpeaker;
                  const isRenaming = castManagerRenameTarget === sp;

                  return (
                    <div
                      key={sp}
                      className="cast-table-row"
                      data-testid={`cast-row-${sp}`}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span className="status-dot" style={{ background: color, width: 8, height: 8, flexShrink: 0 }} />
                        {isRenaming ? (
                          <input
                            className="field-input"
                            style={{ padding: "3px 6px", fontSize: 12 }}
                            value={castManagerRenameDraft}
                            onChange={(e) => setCastManagerRenameDraft(e.target.value)}
                            onBlur={() => {
                              const next = castManagerRenameDraft.trim();
                              setCastManagerRenameTarget(null);
                              if (next && next !== sp) {
                                void onRenameSpeaker(sp, next);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                              if (e.key === "Escape") setCastManagerRenameTarget(null);
                            }}
                            autoFocus
                          />
                        ) : (
                          <span
                            style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                            title={`@${sp}（${segCount} 句）`}
                          >
                            @{sp}
                          </span>
                        )}
                        <span style={{ fontSize: 11, color: "var(--text-tertiary)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
                          {segCount}句
                        </span>
                        {isDefault && (
                          <span className="pill-badge muted" style={{ fontSize: 10, flexShrink: 0 }}>
                            默认
                          </span>
                        )}
                      </div>

                      <select
                        className="field-input"
                        style={{ fontSize: 12.5, padding: "5px 8px" }}
                        disabled={isProjectBusy}
                        value={boundVoice ? boundVoice.id : ""}
                        onChange={(e) => {
                          const vid = e.target.value;
                          if (!vid) return;
                          void onUpsertCastAssignment({
                            speaker: sp,
                            voiceId: vid,
                            speed: assignment?.speed ?? null,
                            instruct: assignment?.instruct ?? null,
                          });
                        }}
                        data-testid={`cast-row-voice-${sp}`}
                      >
                        {!boundVoice && <option value="">未绑定音色...</option>}
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.displayName}
                          </option>
                        ))}
                      </select>

                      <input
                        className="field-input"
                        type="number"
                        step="0.05"
                        min="0.5"
                        max="2.0"
                        placeholder="1.0"
                        disabled={isProjectBusy || !boundVoice}
                        style={{ fontSize: 12, padding: "5px 6px", fontVariantNumeric: "tabular-nums" }}
                        defaultValue={assignment?.speed != null ? String(assignment.speed) : ""}
                        onBlur={(e) => {
                          if (!boundVoice) return;
                          const raw = e.target.value.trim();
                          const num = raw ? Number(raw) : null;
                          if (num !== null && (!Number.isFinite(num) || num <= 0)) return;
                          if (num !== (assignment?.speed ?? null)) {
                            void onUpsertCastAssignment({
                              speaker: sp,
                              voiceId: boundVoice.id,
                              speed: num,
                              instruct: assignment?.instruct ?? null,
                            });
                          }
                        }}
                        data-testid={`cast-row-speed-${sp}`}
                      />

                      {isCloned || !boundVoice ? (
                        <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                          {!boundVoice ? "请先绑定音色" : "克隆音色不支持"}
                        </span>
                      ) : (
                        <input
                          className="field-input"
                          placeholder="如：轻快自然"
                          disabled={isProjectBusy}
                          style={{ fontSize: 12, padding: "5px 8px" }}
                          defaultValue={assignment?.instruct ?? ""}
                          onBlur={(e) => {
                            const next = e.target.value.trim() || null;
                            if (next !== (assignment?.instruct ?? null)) {
                              void onUpsertCastAssignment({
                                speaker: sp,
                                voiceId: boundVoice.id,
                                speed: assignment?.speed ?? null,
                                instruct: next,
                              });
                            }
                          }}
                          data-testid={`cast-row-instruct-${sp}`}
                        />
                      )}

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
                        <button
                          type="button"
                          className="icon-mini-btn"
                          title="重命名角色"
                          disabled={isProjectBusy}
                          onClick={() => {
                            setCastManagerRenameTarget(sp);
                            setCastManagerRenameDraft(sp);
                          }}
                          data-testid={`cast-row-rename-${sp}`}
                        >
                          <Edit3 size={12.5} />
                        </button>
                        <button
                          type="button"
                          className="icon-mini-btn"
                          title={
                            isDefault
                              ? "默认角色不可删除"
                              : segCount > 0
                              ? `仍有 ${segCount} 句台词使用`
                              : "删除角色"
                          }
                          disabled={isProjectBusy || isDefault || segCount > 0}
                          onClick={() => void onDeleteSpeaker(sp)}
                          data-testid={`cast-row-delete-${sp}`}
                        >
                          <Trash2 size={12.5} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="modal-footer" style={{ justifyContent: "space-between" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1 }}>
                <input
                  className="field-input"
                  style={{ flex: 1 }}
                  placeholder="输入新角色名（如 解说 / 旁白）"
                  value={newSpeakerName}
                  onChange={(e) => setNewSpeakerName(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === "Enter" && newSpeakerName.trim() && newSpeakerVoiceId) {
                      const ok = await onUpsertCastAssignment({
                        speaker: newSpeakerName.trim(),
                        voiceId: newSpeakerVoiceId,
                        speed: null,
                        instruct: null,
                      });
                      if (ok) setNewSpeakerName("");
                    }
                  }}
                  data-testid="cast-manager-new-name"
                />
                <select
                  className="field-input"
                  style={{ width: 210 }}
                  value={newSpeakerVoiceId}
                  onChange={(e) => setNewSpeakerVoiceId(e.target.value)}
                  data-testid="cast-manager-new-voice"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.displayName}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={isProjectBusy || !newSpeakerName.trim() || !newSpeakerVoiceId}
                  onClick={async () => {
                    const ok = await onUpsertCastAssignment({
                      speaker: newSpeakerName.trim(),
                      voiceId: newSpeakerVoiceId,
                      speed: null,
                      instruct: null,
                    });
                    if (ok) setNewSpeakerName("");
                  }}
                  data-testid="cast-manager-new-submit"
                >
                  <Plus size={12.5} />
                  <span>添加角色</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
