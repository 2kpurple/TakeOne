export type CustomVoiceId =
  | "aiden"
  | "dylan"
  | "eric"
  | "ono_anna"
  | "ryan"
  | "serena"
  | "sohee"
  | "uncle_fu"
  | "vivian";

export type Qwen3TtsVariant = "base" | "customVoice" | "voiceDesign";
export type ThemeAccent = "bear" | "things";
export type AppearanceMode = "light" | "dark";
export type StemExportMode = "none" | "perSegment" | "perSpeaker";
export type ModelDownloadMirror = "modelscope" | "huggingface";

export type SettingsTab = "engine" | "models" | "pronunciation" | "ai";

export type VoiceSource =
  | {
      cloned: {
        referenceAudioFile: string;
        referenceText: string;
        designInstruct?: string | null;
        frozenFromDesign?: string | null;
      };
    }
  | {
      preset: {
        voiceID: CustomVoiceId;
        defaultInstruct?: string | null;
      };
    };

export interface VoiceProfile {
  id: string;
  displayName: string;
  source: VoiceSource;
  defaultSpeed: number;
  language?: string | null;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CastAssignment {
  voiceID: string;
  speed?: number | null;
  instruct?: string | null;
}

export interface MasteringConfig {
  enabled: boolean;
  trimSilence: boolean;
  fadeMs: number;
  targetLUFS: number;
}

export interface ProjectPronunciationConfig {
  autoRulesOverride?: PronunciationAutoRules | null;
  entries: PronunciationEntry[];
}

export interface ProjectConfig {
  schemaVersion: number;
  id: string;
  name: string;
  defaultSpeaker: string;
  cast: Record<string, CastAssignment>;
  defaultPauseMs: number;
  mastering: MasteringConfig;
  pronunciation: ProjectPronunciationConfig;
  createdAt: string;
  updatedAt: string;
}

export interface PronunciationAutoRules {
  decimals: boolean;
  percentages: boolean;
  versions: boolean;
  years: boolean;
}

export interface PronunciationEntry {
  id: string;
  term: string;
  spoken: string;
  note?: string | null;
}

export interface PronunciationConfig {
  autoRules: PronunciationAutoRules;
  entries: PronunciationEntry[];
}

export type PronunciationSpanSource =
  | "plain"
  | "inlineOverride"
  | "projectDictionary"
  | "dictionary"
  | "autoRule";

export interface PromotePronunciationResult {
  settings: TakeOneSettings;
  snapshot: WorkbenchSnapshot;
}

export interface PronunciationSpan {
  id: number;
  display: string;
  spoken: string;
  source: PronunciationSpanSource;
  ruleName?: string | null;
  rawByteStart: number;
  rawByteEnd: number;
  displayCharStart: number;
  displayCharEnd: number;
}

export interface PronunciationAnalysis {
  spans: PronunciationSpan[];
  displayText: string;
  spokenText: string;
}

export interface SegmentDirectives {
  pauseAfterMs?: number | null;
  speed?: number | null;
  emotion?: string | null;
}

export interface SynthesisMetrics {
  wallMs: number;
  audioDurationMs: number;
  rtf: number;
}

export type TakeSource =
  | {
      recordedOriginal: {
        sourceAudioFile: string;
        startMs: number;
        endMs: number;
      };
    }
  | {
      synthesized: {
        modelID: string;
        voiceID: string;
        seed: number;
        metrics: SynthesisMetrics;
      };
    };

export type QcWarning =
  | { deadSilence: { peak: number } }
  | { runawayDuration: { actualMs: number; expectedMaxMs: number } }
  | { excessiveHeadSilence: { ms: number } }
  | { excessiveTailSilence: { ms: number } }
  | { lowWordCoverage: { ratio: number } };

export interface TakeRecord {
  id: string;
  audioFile: string;
  alignFile?: string | null;
  durationMs: number;
  source: TakeSource;
  contentFingerprint: string;
  qcWarnings: QcWarning[];
  createdAt: string;
}

export interface AlignedWord {
  word: string;
  startMs: number;
  endMs: number;
}

export interface ExportWordEntry {
  segmentId: string;
  speaker: string;
  word: string;
  startMs: number;
  endMs: number;
}

export type SegmentSyncState =
  | { kind: "upToDate" }
  | { kind: "stale" }
  | { kind: "missing" }
  | { kind: "unmappedSpeaker"; speaker: string };

export interface SegmentCardDto {
  id: string;
  index: number;
  sectionTitle?: string | null;
  speaker: string;
  speakerColorIndex: number;
  spokenText: string;
  displayText: string;
  resolvedTtsText: string;
  directives: SegmentDirectives;
  resolvedVoiceId?: string | null;
  effectiveSpeed?: number | null;
  resolvedVoiceIsCloned: boolean;
  syncState: SegmentSyncState;
  selectedTakeId?: string | null;
  takes: TakeRecord[];
  alignedWords: AlignedWord[];
  waveformPeaks: number[];
  hasQcWarnings: boolean;
  pronunciation: PronunciationAnalysis;
}

export interface ScriptParseWarning {
  kind: "invalidDirective" | "emptySegmentAfterStrippingDirectives";
  line: number;
  rawTag?: string;
  reason?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  directory: string;
  isExternalBookmark: boolean;
  readyCount: number;
  totalCount: number;
  qcWarningCount: number;
  updatedAt: string;
}

export type ScriptBlock =
  | { kind: "heading"; id: string; title: string }
  | {
      kind: "segment";
      id: string;
      sectionTitle?: string | null;
      speaker: string;
      spokenText: string;
      directives: SegmentDirectives;
    };

export type BlockMoveDirection = "up" | "down";

export interface MergeSegmentResult {
  snapshot: WorkbenchSnapshot;
  targetSegmentId: string;
  cursorOffset: number;
}

export interface WorkbenchSnapshot {
  projectDirectory: string;
  config: ProjectConfig;
  rawScript: string;
  blocks?: ScriptBlock[];
  cards: SegmentCardDto[];
  parseWarnings: ScriptParseWarning[];
  unmappedSpeakers: string[];
  skippedUnmappedSpeakers?: string[];
  readyCount: number;
  pendingCount: number;
  qcWarningCount: number;
  estimatedTotalDurationMs: number;
  masterWavPath?: string | null;
}

export interface ModelFamilyParams {
  requestOptions: Record<string, unknown>;
  sessionOptions: Record<string, unknown>;
}

export interface ModelOptionSpec {
  name: string;
  scope: "request" | "session";
  valueType: "float" | "int" | "bool" | "enum" | "string";
  description: string;
  defaultValue?: unknown;
  recommendedValue?: unknown;
  min?: number | null;
  max?: number | null;
  values?: string[];
  isCore: boolean;
}

export interface ModelParamPreset {
  id: string;
  label: string;
  description: string;
  requestOptions: Record<string, unknown>;
}

export interface ModelFamilySpec {
  family: string;
  displayName: string;
  subtitle: string;
  category: string;
  supportsParamPanel: boolean;
  presets?: ModelParamPreset[];
  options?: ModelOptionSpec[];
}

export interface ModelParamsUpdateResult {
  settings: TakeOneSettings;
  requiresEngineRestart: boolean;
}

export interface AiProviderSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type SplitStrategy = "smart" | "bySentence" | "preserveParagraphs";
export type TextImportWriteMode = "replace" | "append";

export interface ScriptSegmentDraft {
  sectionTitle?: string | null;
  speaker: string;
  spokenText: string;
  directives: SegmentDirectives;
}

export interface ImportedSpeakerSummary {
  rawName: string;
  normalizedName: string;
  segmentCount: number;
  isExistingInCast: boolean;
}

export interface TextImportPreview {
  segments: ScriptSegmentDraft[];
  speakers: ImportedSpeakerSummary[];
  previewMarkdown: string;
  detectedFormat: string;
  warnings: string[];
}

export interface InsertSegmentResult {
  snapshot: WorkbenchSnapshot;
  insertedSegmentId: string;
}

export interface TakeOneSettings {
  schemaVersion: number;
  modelsDirectoryPath?: string | null;
  downloadMirror: ModelDownloadMirror;
  pronunciation: PronunciationConfig;
  modelParams?: Record<string, ModelFamilyParams>;
  ai?: AiProviderSettings;
  themeAccent?: string | null;
  appearance?: string | null;
}

export type EngineStatus =
  | { state: "stopped" }
  | { state: "starting"; pid: number }
  | { state: "ready"; port: number; backend: "metal" | "cuda" | "cpu"; loadedModel?: string | null }
  | { state: "failed"; reason: string };

export interface ModelInventoryEntry {
  family: string;
  packageId: string;
  displayName: string;
  format: string;
  precision: string;
  isDefault: boolean;
  qwen3Variant?: Qwen3TtsVariant | null;
  isInstalled: boolean;
  sizeBytes?: number | null;
  downloadFile?: string | null;
  hfRepo?: string | null;
  msRepo?: string | null;
  installedPath?: string | null;
}

export interface BootstrapPayload {
  projects: ProjectSummary[];
  voices: VoiceProfile[];
  settings: TakeOneSettings;
  engineStatus: EngineStatus;
  models: ModelInventoryEntry[];
  modelFamilies: ModelFamilySpec[];
  modelsDirectory: string;
  isCustomModelsDirectory: boolean;
  platform: string;
}

export interface ExportResult {
  masterWavPath: string;
  srtPath: string;
  wordsJsonPath: string;
  timelineJsonPath: string;
  stemPaths: string[];
  totalDurationMs: number;
}

export interface VoiceAuditionResult {
  voiceId: string;
  text: string;
  spokenText: string;
  audioPath: string;
  durationMs: number;
  waveformPeaks: number[];
  seed: number;
}

export interface VoiceDesignAuditionResult {
  instruct: string;
  language?: string | null;
  speed: number;
  text: string;
  spokenText: string;
  audioPath: string;
  durationMs: number;
  waveformPeaks: number[];
  seed: number;
}

export interface AudioImportInspection {
  normalizedWavPath: string;
  durationMs: number;
  sampleRate: number;
  waveformPeaks: number[];
}

export type QueueItemStage = "tts" | "align";
export type QueueItemStatus = "queued" | "synthesizing" | "aligning";
export type ProjectQueuePhase = "idle" | "synthesizing" | "aligning" | "stopping";

export interface RenderQueueItem {
  segmentId: string;
  speaker: string;
  previewText: string;
  stage: QueueItemStage;
  status: QueueItemStatus;
  startedAtMs: number | null;
  cancellable: boolean;
}

export interface ProjectRenderQueueState {
  projectID: string;
  generation: number;
  phase: ProjectQueuePhase;
  items: RenderQueueItem[];
  completedTtsCount: number;
  totalPlannedCount: number;
  lastError?: string | null;
}

export type RenderEnqueueMode =
  | { mode: "batchIncremental" }
  | { mode: "singleSegment"; segmentId: string; forceRetake: boolean };

export interface EnqueueRenderResult {
  queue: ProjectRenderQueueState;
  enqueuedSegmentIds: string[];
  skippedUnmappedSpeakers: string[];
}

export type RenderQueueEvent =
  | { type: "queueUpdated"; state: ProjectRenderQueueState }
  | { type: "snapshotUpdated"; projectID: string; generation: number; snapshot: WorkbenchSnapshot }
  | {
      type: "runCompleted";
      projectID: string;
      generation: number;
      skippedUnmappedSpeakers: string[];
      stoppedByUser: boolean;
      error?: string | null;
    };

export type TakeQcDisplayStatus = "passed" | "warning" | "pendingAlignment";
