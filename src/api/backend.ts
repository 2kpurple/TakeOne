import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AiProviderSettings,
  AlignedWord,
  AudioImportInspection,
  BlockMoveDirection,
  BootstrapPayload,
  CustomVoiceId,
  EngineStatus,
  EnqueueRenderResult,
  ExportResult,
  ImportedSpeakerSummary,
  InsertSegmentResult,
  MasteringConfig,
  MergeSegmentResult,
  ModelDownloadMirror,
  ModelFamilyParams,
  ModelFamilySpec,
  ModelInventoryEntry,
  ModelParamsUpdateResult,
  ProjectConfig,
  ProjectPronunciationConfig,
  ProjectQueuePhase,
  ProjectRenderQueueState,
  PromotePronunciationResult,
  PronunciationAnalysis,
  PronunciationAutoRules,
  PronunciationConfig,
  PronunciationSpan,
  PronunciationSpanSource,
  RenderEnqueueMode,
  RenderQueueEvent,
  RenderQueueItem,
  ScriptBlock,
  ScriptParseWarning,
  ScriptSegmentDraft,
  SegmentCardDto,
  SegmentDirectives,
  SegmentSyncState,
  SplitStrategy,
  StemExportMode,
  TakeOneSettings,
  TakeRecord,
  TextImportPreview,
  TextImportWriteMode,
  VoiceAuditionResult,
  VoiceDesignAuditionResult,
  VoiceProfile,
  WorkbenchSnapshot,
} from "../types/takeone";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface TakeOneBackend {
  getBootstrapState(): Promise<BootstrapPayload>;
  loadProjectSnapshot(projectId: string): Promise<WorkbenchSnapshot>;
  createProject(params: {
    name: string;
    defaultVoiceId: string;
    initialScript?: string;
    externalDirectory?: string;
  }): Promise<WorkbenchSnapshot>;
  mountExternalProject(directory: string): Promise<WorkbenchSnapshot>;
  unmountExternalProject(directory: string): Promise<void>;
  saveRawScript(projectId: string, rawScript: string): Promise<WorkbenchSnapshot>;
  updateSegment(params: {
    projectId: string;
    segmentId: string;
    speaker: string;
    spokenText: string;
    directives: SegmentDirectives;
  }): Promise<WorkbenchSnapshot>;
  addSegment(projectId: string, speaker: string, spokenText: string): Promise<WorkbenchSnapshot>;
  insertOrSplitSegment(params: {
    projectId: string;
    afterSegmentId: string;
    updatedCurrentText?: string | null;
    speaker: string;
    newSpokenText: string;
  }): Promise<InsertSegmentResult>;
  insertSegmentAfterBlock(params: {
    projectId: string;
    afterBlockId: string;
    speaker: string;
    spokenText: string;
  }): Promise<InsertSegmentResult>;
  deleteSegment(projectId: string, segmentId: string): Promise<WorkbenchSnapshot>;
  addHeading(params: {
    projectId: string;
    title: string;
    afterBlockId?: string | null;
  }): Promise<InsertSegmentResult>;
  updateHeading(params: {
    projectId: string;
    headingId: string;
    title: string;
  }): Promise<WorkbenchSnapshot>;
  deleteHeading(projectId: string, headingId: string): Promise<WorkbenchSnapshot>;
  moveBlock(params: {
    projectId: string;
    blockId: string;
    direction: BlockMoveDirection;
  }): Promise<WorkbenchSnapshot>;
  mergeSegmentWithPrevious(projectId: string, segmentId: string): Promise<MergeSegmentResult>;
  convertSegmentToHeading(params: {
    projectId: string;
    segmentId: string;
    title: string;
  }): Promise<InsertSegmentResult>;
  upsertCastAssignment(params: {
    projectId: string;
    speaker: string;
    voiceId: string;
    speed?: number | null;
    instruct?: string | null;
  }): Promise<WorkbenchSnapshot>;
  renameSpeaker(params: {
    projectId: string;
    oldSpeaker: string;
    newSpeaker: string;
  }): Promise<WorkbenchSnapshot>;
  deleteSpeaker(projectId: string, speaker: string): Promise<WorkbenchSnapshot>;
  selectTake(projectId: string, segmentId: string, takeId: string): Promise<WorkbenchSnapshot>;
  deleteTake(projectId: string, segmentId: string, takeId: string): Promise<WorkbenchSnapshot>;
  applyInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
    newSpoken: string,
  ): Promise<WorkbenchSnapshot>;
  applyInlineOverrideRange(
    projectId: string,
    segmentId: string,
    displayCharStart: number,
    displayCharEnd: number,
    newSpoken: string,
  ): Promise<WorkbenchSnapshot>;
  removeInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
  ): Promise<WorkbenchSnapshot>;
  addProjectPronunciationEntry(
    projectId: string,
    term: string,
    spoken: string,
    note?: string,
  ): Promise<WorkbenchSnapshot>;
  deleteProjectPronunciationEntry(projectId: string, entryId: string): Promise<WorkbenchSnapshot>;
  updateProjectPronunciationRules(
    projectId: string,
    autoRulesOverride: PronunciationAutoRules | null,
  ): Promise<WorkbenchSnapshot>;
  promoteProjectPronunciationEntry(
    projectId: string,
    entryId: string,
  ): Promise<PromotePronunciationResult>;
  enqueueRender(projectId: string, mode: RenderEnqueueMode): Promise<EnqueueRenderResult>;
  cancelQueuedSegment(projectId: string, segmentId: string): Promise<ProjectRenderQueueState>;
  stopRenderQueue(projectId: string): Promise<ProjectRenderQueueState>;
  getRenderQueueState(projectId: string): Promise<ProjectRenderQueueState>;
  subscribeRenderEvents(handler: (event: RenderQueueEvent) => void): () => void;
  exportProject(
    projectId: string,
    stemMode: StemExportMode,
    mastering?: MasteringConfig,
  ): Promise<ExportResult>;
  addPresetVoice(params: {
    id: string;
    displayName: string;
    preset: CustomVoiceId;
    defaultInstruct?: string;
  }): Promise<VoiceProfile>;
  addClonedVoice(params: {
    id: string;
    displayName: string;
    sourceAudioPath: string;
    referenceText: string;
    trimStartMs?: number | null;
    trimEndMs?: number | null;
    designInstruct?: string | null;
    language?: string | null;
  }): Promise<VoiceProfile>;
  inspectAudioFile(audioPath: string): Promise<AudioImportInspection>;
  inspectVoiceReference(voiceId: string): Promise<AudioImportInspection>;
  transcribeAudioFile(
    audioPath: string,
    trimStartMs?: number | null,
    trimEndMs?: number | null,
  ): Promise<string>;
  auditionVoiceDesign(params: {
    instruct: string;
    text: string;
    language?: string | null;
    speed?: number | null;
  }): Promise<VoiceDesignAuditionResult>;
  deleteVoice(voiceId: string): Promise<void>;
  synthesizeVoiceAudition(voiceId: string, text: string): Promise<VoiceAuditionResult>;
  updatePronunciationRules(autoRules: PronunciationAutoRules): Promise<TakeOneSettings>;
  addPronunciationEntry(term: string, spoken: string, note?: string): Promise<TakeOneSettings>;
  deletePronunciationEntry(entryId: string): Promise<TakeOneSettings>;
  analyzePronunciation(text: string): Promise<PronunciationAnalysis>;
  setThemePreferences(accent?: string, appearance?: string): Promise<TakeOneSettings>;
  setDownloadMirror(mirror: ModelDownloadMirror): Promise<TakeOneSettings>;
  setModelsDirectory(directory: string | null): Promise<BootstrapPayload>;
  refreshEngineStatus(): Promise<EngineStatus>;
  unloadAllModels(): Promise<void>;
  stopEngine(): Promise<EngineStatus>;
  restartEngine(): Promise<EngineStatus>;
  updateModelFamilyParams(family: string, params: ModelFamilyParams): Promise<ModelParamsUpdateResult>;
  resetModelFamilyParams(family: string): Promise<ModelParamsUpdateResult>;
  downloadModel(family: string, packageId: string): Promise<ModelInventoryEntry[]>;
  deleteModel(family: string, packageId: string): Promise<ModelInventoryEntry[]>;
  readAudioDataUrl(audioPath: string): Promise<string>;
  revealPath(path: string): Promise<void>;
  pickDirectory(title: string): Promise<string | null>;
  pickAudioFile(title: string): Promise<string | null>;
  pickTextFile(title: string): Promise<string | null>;
  testAiConnection(settings: AiProviderSettings): Promise<string>;
  updateAiSettings(ai: AiProviderSettings): Promise<TakeOneSettings>;
  previewTextImport(params: {
    projectId?: string;
    rawText?: string;
    filePath?: string;
    splitStrategy?: SplitStrategy;
  }): Promise<TextImportPreview>;
  aiFormatImportText(params: {
    projectId?: string;
    rawText?: string;
    filePath?: string;
    splitStrategy?: SplitStrategy;
  }): Promise<TextImportPreview>;
  applyTextImport(params: {
    projectId: string;
    segments: ScriptSegmentDraft[];
    speakerMappings: Record<string, string>;
    writeMode: TextImportWriteMode;
  }): Promise<WorkbenchSnapshot>;
  createProjectFromImport(params: {
    name: string;
    defaultVoiceId: string;
    segments: ScriptSegmentDraft[];
    speakerMappings: Record<string, string>;
    externalDirectory?: string;
  }): Promise<WorkbenchSnapshot>;
  buildAiImportPrompt(projectId?: string): Promise<string>;
}

class TauriBackend implements TakeOneBackend {
  getBootstrapState() {
    return invoke<BootstrapPayload>("get_bootstrap_state");
  }
  loadProjectSnapshot(projectId: string) {
    return invoke<WorkbenchSnapshot>("load_project_snapshot", { projectId });
  }
  createProject(params: {
    name: string;
    defaultVoiceId: string;
    initialScript?: string;
    externalDirectory?: string;
  }) {
    return invoke<WorkbenchSnapshot>("create_project", params);
  }
  mountExternalProject(directory: string) {
    return invoke<WorkbenchSnapshot>("mount_external_project", { directory });
  }
  unmountExternalProject(directory: string) {
    return invoke<void>("unmount_external_project", { directory });
  }
  saveRawScript(projectId: string, rawScript: string) {
    return invoke<WorkbenchSnapshot>("save_raw_script", { projectId, rawScript });
  }
  updateSegment(params: {
    projectId: string;
    segmentId: string;
    speaker: string;
    spokenText: string;
    directives: SegmentDirectives;
  }) {
    return invoke<WorkbenchSnapshot>("update_segment", params);
  }
  addSegment(projectId: string, speaker: string, spokenText: string) {
    return invoke<WorkbenchSnapshot>("add_segment", { projectId, speaker, spokenText });
  }
  insertOrSplitSegment(params: {
    projectId: string;
    afterSegmentId: string;
    updatedCurrentText?: string | null;
    speaker: string;
    newSpokenText: string;
  }) {
    return invoke<InsertSegmentResult>("insert_or_split_segment", params);
  }
  insertSegmentAfterBlock(params: {
    projectId: string;
    afterBlockId: string;
    speaker: string;
    spokenText: string;
  }) {
    return invoke<InsertSegmentResult>("insert_segment_after_block", params);
  }
  deleteSegment(projectId: string, segmentId: string) {
    return invoke<WorkbenchSnapshot>("delete_segment", { projectId, segmentId });
  }
  addHeading(params: { projectId: string; title: string; afterBlockId?: string | null }) {
    return invoke<InsertSegmentResult>("add_heading", params);
  }
  updateHeading(params: { projectId: string; headingId: string; title: string }) {
    return invoke<WorkbenchSnapshot>("update_heading", params);
  }
  deleteHeading(projectId: string, headingId: string) {
    return invoke<WorkbenchSnapshot>("delete_heading", { projectId, headingId });
  }
  moveBlock(params: { projectId: string; blockId: string; direction: BlockMoveDirection }) {
    return invoke<WorkbenchSnapshot>("move_block", params);
  }
  mergeSegmentWithPrevious(projectId: string, segmentId: string) {
    return invoke<MergeSegmentResult>("merge_segment_with_previous", { projectId, segmentId });
  }
  convertSegmentToHeading(params: { projectId: string; segmentId: string; title: string }) {
    return invoke<InsertSegmentResult>("convert_segment_to_heading", params);
  }
  upsertCastAssignment(params: {
    projectId: string;
    speaker: string;
    voiceId: string;
    speed?: number | null;
    instruct?: string | null;
  }) {
    return invoke<WorkbenchSnapshot>("upsert_cast_assignment", {
      projectId: params.projectId,
      speaker: params.speaker,
      voiceId: params.voiceId,
      speed: params.speed ?? null,
      instruct: params.instruct ?? null,
    });
  }
  renameSpeaker(params: { projectId: string; oldSpeaker: string; newSpeaker: string }) {
    return invoke<WorkbenchSnapshot>("rename_speaker", params);
  }
  deleteSpeaker(projectId: string, speaker: string) {
    return invoke<WorkbenchSnapshot>("delete_speaker", { projectId, speaker });
  }
  selectTake(projectId: string, segmentId: string, takeId: string) {
    return invoke<WorkbenchSnapshot>("select_take", { projectId, segmentId, takeId });
  }
  deleteTake(projectId: string, segmentId: string, takeId: string) {
    return invoke<WorkbenchSnapshot>("delete_take", { projectId, segmentId, takeId });
  }
  applyInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
    newSpoken: string,
  ) {
    return invoke<WorkbenchSnapshot>("apply_inline_override", {
      projectId,
      segmentId,
      span,
      newSpoken,
    });
  }
  applyInlineOverrideRange(
    projectId: string,
    segmentId: string,
    displayCharStart: number,
    displayCharEnd: number,
    newSpoken: string,
  ) {
    return invoke<WorkbenchSnapshot>("apply_inline_override_range", {
      projectId,
      segmentId,
      displayCharStart,
      displayCharEnd,
      newSpoken,
    });
  }
  removeInlineOverride(projectId: string, segmentId: string, span: PronunciationSpan) {
    return invoke<WorkbenchSnapshot>("remove_inline_override", {
      projectId,
      segmentId,
      span,
    });
  }
  addProjectPronunciationEntry(projectId: string, term: string, spoken: string, note?: string) {
    return invoke<WorkbenchSnapshot>("add_project_pronunciation_entry", {
      projectId,
      term,
      spoken,
      note: note ?? null,
    });
  }
  deleteProjectPronunciationEntry(projectId: string, entryId: string) {
    return invoke<WorkbenchSnapshot>("delete_project_pronunciation_entry", {
      projectId,
      entryId,
    });
  }
  updateProjectPronunciationRules(
    projectId: string,
    autoRulesOverride: PronunciationAutoRules | null,
  ) {
    return invoke<WorkbenchSnapshot>("update_project_pronunciation_rules", {
      projectId,
      autoRulesOverride,
    });
  }
  promoteProjectPronunciationEntry(projectId: string, entryId: string) {
    return invoke<PromotePronunciationResult>("promote_project_pronunciation_entry", {
      projectId,
      entryId,
    });
  }
  enqueueRender(projectId: string, mode: RenderEnqueueMode) {
    return invoke<EnqueueRenderResult>("enqueue_render", { projectId, mode });
  }
  cancelQueuedSegment(projectId: string, segmentId: string) {
    return invoke<ProjectRenderQueueState>("cancel_queued_segment", { projectId, segmentId });
  }
  stopRenderQueue(projectId: string) {
    return invoke<ProjectRenderQueueState>("stop_render_queue", { projectId });
  }
  getRenderQueueState(projectId: string) {
    return invoke<ProjectRenderQueueState>("get_render_queue_state", { projectId });
  }
  subscribeRenderEvents(handler: (event: RenderQueueEvent) => void): () => void {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<RenderQueueEvent>("render-queue-event", (ev) => {
      if (!disposed) handler(ev.payload);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
      unlisten = null;
    };
  }
  exportProject(projectId: string, stemMode: StemExportMode, mastering?: MasteringConfig) {
    return invoke<ExportResult>("export_project", { projectId, stemMode, mastering });
  }
  addPresetVoice(params: {
    id: string;
    displayName: string;
    preset: CustomVoiceId;
    defaultInstruct?: string;
  }) {
    return invoke<VoiceProfile>("add_preset_voice", params);
  }
  addClonedVoice(params: {
    id: string;
    displayName: string;
    sourceAudioPath: string;
    referenceText: string;
    trimStartMs?: number | null;
    trimEndMs?: number | null;
    designInstruct?: string | null;
    language?: string | null;
  }) {
    return invoke<VoiceProfile>("add_cloned_voice", params);
  }
  inspectAudioFile(audioPath: string) {
    return invoke<AudioImportInspection>("inspect_audio_file", { audioPath });
  }
  inspectVoiceReference(voiceId: string) {
    return invoke<AudioImportInspection>("inspect_voice_reference", { voiceId });
  }
  transcribeAudioFile(audioPath: string, trimStartMs?: number | null, trimEndMs?: number | null) {
    return invoke<string>("transcribe_audio_file", { audioPath, trimStartMs, trimEndMs });
  }
  auditionVoiceDesign(params: {
    instruct: string;
    text: string;
    language?: string | null;
    speed?: number | null;
  }) {
    return invoke<VoiceDesignAuditionResult>("audition_voice_design", params);
  }
  deleteVoice(voiceId: string) {
    return invoke<void>("delete_voice", { voiceId });
  }
  synthesizeVoiceAudition(voiceId: string, text: string) {
    return invoke<VoiceAuditionResult>("synthesize_voice_audition", { voiceId, text });
  }
  updatePronunciationRules(autoRules: PronunciationAutoRules) {
    return invoke<TakeOneSettings>("update_pronunciation_rules", { autoRules });
  }
  addPronunciationEntry(term: string, spoken: string, note?: string) {
    return invoke<TakeOneSettings>("add_pronunciation_entry", { term, spoken, note });
  }
  deletePronunciationEntry(entryId: string) {
    return invoke<TakeOneSettings>("delete_pronunciation_entry", { entryId });
  }
  analyzePronunciation(text: string) {
    return invoke<PronunciationAnalysis>("analyze_pronunciation", { text });
  }
  setThemePreferences(accent?: string, appearance?: string) {
    return invoke<TakeOneSettings>("set_theme_preferences", { accent, appearance });
  }
  setDownloadMirror(mirror: ModelDownloadMirror) {
    return invoke<TakeOneSettings>("set_download_mirror", { mirror });
  }
  setModelsDirectory(directory: string | null) {
    return invoke<BootstrapPayload>("set_models_directory", { directory });
  }
  refreshEngineStatus() {
    return invoke<EngineStatus>("refresh_engine_status");
  }
  unloadAllModels() {
    return invoke<void>("unload_all_models");
  }
  stopEngine() {
    return invoke<EngineStatus>("stop_engine");
  }
  restartEngine() {
    return invoke<EngineStatus>("restart_engine");
  }
  updateModelFamilyParams(family: string, params: ModelFamilyParams) {
    return invoke<ModelParamsUpdateResult>("update_model_family_params", { family, params });
  }
  resetModelFamilyParams(family: string) {
    return invoke<ModelParamsUpdateResult>("reset_model_family_params", { family });
  }
  downloadModel(family: string, packageId: string) {
    return invoke<ModelInventoryEntry[]>("download_model", { family, packageId });
  }
  deleteModel(family: string, packageId: string) {
    return invoke<ModelInventoryEntry[]>("delete_model", { family, packageId });
  }
  readAudioDataUrl(audioPath: string) {
    return invoke<string>("read_audio_data_url", { audioPath });
  }
  revealPath(path: string) {
    return invoke<void>("reveal_path", { path });
  }
  async pickDirectory(title: string) {
    const selected = await open({ directory: true, multiple: false, title });
    return typeof selected === "string" ? selected : null;
  }
  async pickAudioFile(title: string) {
    const selected = await open({
      multiple: false,
      title,
      filters: [{ name: "Audio / Video", extensions: ["wav", "m4a", "mp3", "flac", "aiff", "aac", "mp4", "mov"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  async pickTextFile(title: string) {
    const selected = await open({
      multiple: false,
      title,
      filters: [{ name: "Text / Subtitle", extensions: ["txt", "md", "srt", "vtt", "ass", "ssa"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  testAiConnection(settings: AiProviderSettings) {
    return invoke<string>("test_ai_connection", { settings });
  }
  updateAiSettings(ai: AiProviderSettings) {
    return invoke<TakeOneSettings>("update_ai_settings", { ai });
  }
  previewTextImport(params: {
    projectId?: string;
    rawText?: string;
    filePath?: string;
    splitStrategy?: SplitStrategy;
  }) {
    return invoke<TextImportPreview>("preview_text_import", params);
  }
  aiFormatImportText(params: {
    projectId?: string;
    rawText?: string;
    filePath?: string;
    splitStrategy?: SplitStrategy;
  }) {
    return invoke<TextImportPreview>("ai_format_import_text", params);
  }
  applyTextImport(params: {
    projectId: string;
    segments: ScriptSegmentDraft[];
    speakerMappings: Record<string, string>;
    writeMode: TextImportWriteMode;
  }) {
    return invoke<WorkbenchSnapshot>("apply_text_import", params);
  }
  createProjectFromImport(params: {
    name: string;
    defaultVoiceId: string;
    segments: ScriptSegmentDraft[];
    speakerMappings: Record<string, string>;
    externalDirectory?: string;
  }) {
    return invoke<WorkbenchSnapshot>("create_project_from_import", params);
  }
  buildAiImportPrompt(projectId?: string) {
    return invoke<string>("build_ai_import_prompt", { projectId });
  }
}

// ===== Deterministic Browser / Playwright E2E Fixture Backend =====

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
function digitsToCn(d: string): string {
  return [...d].map((c) => CN_DIGITS[Number(c)] ?? "").join("");
}
function intToCn(n: number): string {
  if (n === 0) return "零";
  if (n >= 10000) return digitsToCn(String(n));
  const units = ["", "十", "百", "千"];
  const ds = [...String(n)].map(Number);
  let out = "";
  let zero = false;
  ds.forEach((d, idx) => {
    const place = ds.length - 1 - idx;
    if (d === 0) {
      if (out) zero = true;
    } else {
      if (zero) {
        out += "零";
        zero = false;
      }
      if (!(place === 1 && d === 1 && !out)) out += CN_DIGITS[d];
      out += units[place];
    }
  });
  return out;
}
function decimalToCn(raw: string): string {
  const [i, f = ""] = raw.split(".");
  return `${intToCn(Number(i))}点${digitsToCn(f)}`;
}

export function analyzePronunciationLocal(
  rawText: string,
  config: PronunciationConfig,
  projectPron?: ProjectPronunciationConfig,
): PronunciationAnalysis {
  const effectiveAutoRules = projectPron?.autoRulesOverride ?? config.autoRules;
  const projectEntries = projectPron?.entries ?? [];
  const spans: PronunciationSpan[] = [];
  let nextId = 0;
  let dispCursor = 0;
  const inlineRe = /\[([^\]|]+)\|([^\]]+)\]/g;
  let cursor = 0;

  const pushPlainWithRules = (slice: string, baseOffset: number) => {
    type Cand = {
      start: number;
      end: number;
      spoken: string;
      source: Exclude<PronunciationSpanSource, "plain" | "inlineOverride">;
      ruleName: string;
      priority: number;
    };
    const cands: Cand[] = [];
    const sortedProject = [...projectEntries].sort((a, b) => b.term.length - a.term.length);
    for (const e of sortedProject) {
      if (!e.term || !e.spoken) continue;
      let idx = slice.indexOf(e.term);
      while (idx !== -1) {
        cands.push({
          start: idx,
          end: idx + e.term.length,
          spoken: e.spoken,
          source: "projectDictionary",
          ruleName: e.note || "项目词典",
          priority: 1,
        });
        idx = slice.indexOf(e.term, idx + e.term.length);
      }
    }
    const sortedGlobal = [...config.entries].sort((a, b) => b.term.length - a.term.length);
    for (const e of sortedGlobal) {
      if (!e.term || !e.spoken) continue;
      let idx = slice.indexOf(e.term);
      while (idx !== -1) {
        cands.push({
          start: idx,
          end: idx + e.term.length,
          spoken: e.spoken,
          source: "dictionary",
          ruleName: e.note || "全局词典",
          priority: 2,
        });
        idx = slice.indexOf(e.term, idx + e.term.length);
      }
    }
    if (effectiveAutoRules.versions) {
      for (const m of slice.matchAll(/\bv\d+(?:\.\d+)+\b/gi)) {
        const txt = m[0];
        const spoken = `v ${txt
          .slice(1)
          .split(".")
          .map((p) => intToCn(Number(p)))
          .join("点")}`;
        cands.push({
          start: m.index!,
          end: m.index! + txt.length,
          spoken,
          source: "autoRule",
          ruleName: "版本号",
          priority: 3,
        });
      }
    }
    if (effectiveAutoRules.percentages) {
      for (const m of slice.matchAll(/\d+(?:\.\d+)?%/g)) {
        const body = m[0].slice(0, -1);
        const spoken = `百分之${body.includes(".") ? decimalToCn(body) : intToCn(Number(body))}`;
        cands.push({
          start: m.index!,
          end: m.index! + m[0].length,
          spoken,
          source: "autoRule",
          ruleName: "百分比",
          priority: 4,
        });
      }
    }
    if (effectiveAutoRules.years) {
      for (const m of slice.matchAll(/\b(?:19|20)\d{2}(?=\s*年)/g)) {
        cands.push({
          start: m.index!,
          end: m.index! + m[0].length,
          spoken: digitsToCn(m[0]),
          source: "autoRule",
          ruleName: "年份",
          priority: 5,
        });
      }
    }
    if (effectiveAutoRules.decimals) {
      for (const m of slice.matchAll(/\b\d+\.\d+\b/g)) {
        cands.push({
          start: m.index!,
          end: m.index! + m[0].length,
          spoken: decimalToCn(m[0]),
          source: "autoRule",
          ruleName: "小数",
          priority: 6,
        });
      }
    }
    cands.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - b.start - (a.end - a.start));
    const accepted: Cand[] = [];
    let occ = 0;
    for (const c of cands) {
      if (c.start >= occ && c.end > c.start) {
        accepted.push(c);
        occ = c.end;
      }
    }
    let pos = 0;
    for (const c of accepted) {
      if (c.start > pos) {
        const txt = slice.slice(pos, c.start);
        const charLen = Array.from(txt).length;
        spans.push({
          id: nextId++,
          display: txt,
          spoken: txt,
          source: "plain",
          rawByteStart: baseOffset + pos,
          rawByteEnd: baseOffset + c.start,
          displayCharStart: dispCursor,
          displayCharEnd: dispCursor + charLen,
        });
        dispCursor += charLen;
      }
      const disp = slice.slice(c.start, c.end);
      const charLen = Array.from(disp).length;
      spans.push({
        id: nextId++,
        display: disp,
        spoken: c.spoken,
        source: c.source,
        ruleName: c.ruleName,
        rawByteStart: baseOffset + c.start,
        rawByteEnd: baseOffset + c.end,
        displayCharStart: dispCursor,
        displayCharEnd: dispCursor + charLen,
      });
      dispCursor += charLen;
      pos = c.end;
    }
    if (pos < slice.length) {
      const txt = slice.slice(pos);
      const charLen = Array.from(txt).length;
      spans.push({
        id: nextId++,
        display: txt,
        spoken: txt,
        source: "plain",
        rawByteStart: baseOffset + pos,
        rawByteEnd: baseOffset + slice.length,
        displayCharStart: dispCursor,
        displayCharEnd: dispCursor + charLen,
      });
      dispCursor += charLen;
    }
  };

  for (const m of rawText.matchAll(inlineRe)) {
    const start = m.index!;
    if (start > cursor) pushPlainWithRules(rawText.slice(cursor, start), cursor);
    const display = m[1];
    const spoken = m[2];
    const charLen = Array.from(display).length;
    spans.push({
      id: nextId++,
      display,
      spoken,
      source: "inlineOverride",
      ruleName: "行内指定",
      rawByteStart: start,
      rawByteEnd: start + m[0].length,
      displayCharStart: dispCursor,
      displayCharEnd: dispCursor + charLen,
    });
    dispCursor += charLen;
    cursor = start + m[0].length;
  }
  if (cursor < rawText.length) pushPlainWithRules(rawText.slice(cursor), cursor);

  return {
    spans,
    displayText: spans.map((s) => s.display).join(""),
    spokenText: spans.map((s) => s.spoken).join(""),
  };
}

function mapDisplayCharToLocalIndex(
  rawText: string,
  span: PronunciationSpan,
  displayCharPos: number,
  isStart: boolean,
): number | null {
  if (span.rawByteStart > span.rawByteEnd || span.rawByteEnd > rawText.length) {
    return null;
  }
  if (span.source === "inlineOverride") {
    return isStart ? span.rawByteStart : span.rawByteEnd;
  }
  const localCharOffset = displayCharPos - span.displayCharStart;
  if (localCharOffset < 0) return null;
  const rawSlice = rawText.slice(span.rawByteStart, span.rawByteEnd);
  const chars = Array.from(rawSlice);
  if (localCharOffset > chars.length) return null;
  const localUnitOffset = chars.slice(0, localCharOffset).join("").length;
  return span.rawByteStart + localUnitOffset;
}

export function applyInlineOverrideRangeLocal(
  rawText: string,
  analysis: PronunciationAnalysis,
  displayCharStart: number,
  displayCharEnd: number,
  newSpoken: string,
): string | null {
  const cleanSpoken = newSpoken.trim();
  const displayChars = Array.from(analysis.displayText);
  if (
    !cleanSpoken ||
    cleanSpoken.includes("]") ||
    displayCharStart < 0 ||
    displayCharStart >= displayCharEnd ||
    displayCharEnd > displayChars.length
  ) {
    return null;
  }

  let effStart = displayCharStart;
  let effEnd = displayCharEnd;
  for (const span of analysis.spans) {
    if (
      span.source === "inlineOverride" &&
      span.displayCharEnd > effStart &&
      span.displayCharStart < effEnd
    ) {
      effStart = Math.min(effStart, span.displayCharStart);
      effEnd = Math.max(effEnd, span.displayCharEnd);
    }
  }

  const startSpan = analysis.spans.find(
    (s) => s.displayCharStart <= effStart && effStart < s.displayCharEnd,
  );
  const endSpan = analysis.spans.find(
    (s) => s.displayCharStart < effEnd && effEnd <= s.displayCharEnd,
  );
  if (!startSpan || !endSpan) return null;

  const rawStart = mapDisplayCharToLocalIndex(rawText, startSpan, effStart, true);
  const rawEnd = mapDisplayCharToLocalIndex(rawText, endSpan, effEnd, false);
  if (rawStart === null || rawEnd === null || rawStart >= rawEnd || rawEnd > rawText.length) {
    return null;
  }

  const selectedDisplay = displayChars.slice(effStart, effEnd).join("");
  if (!selectedDisplay || selectedDisplay.includes("]") || selectedDisplay.includes("|")) {
    return null;
  }

  return `${rawText.slice(0, rawStart)}[${selectedDisplay}|${cleanSpoken}]${rawText.slice(rawEnd)}`;
}

const DEFAULT_SPEAKER_NAME = "旁白";
const UTF8_ENCODER = new TextEncoder();

export function stableColorIndex(name: string): number {
  let hash = 5381n;
  const mask = 0xffffffffffffffffn;
  for (const b of UTF8_ENCODER.encode(name)) {
    hash = (((hash << 5n) + hash) + BigInt(b)) & mask;
  }
  return Number(hash % 8n);
}

export function validateSpeakerName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("角色名不能为空");
  }
  if ([...trimmed].length > 24) {
    throw new Error("角色名不能超过 24 个字符");
  }
  if (/[\s[\]]/.test(trimmed)) {
    throw new Error("角色名不能包含空白或方括号");
  }
  return trimmed;
}

function isVoiceCloned(voice: VoiceProfile): boolean {
  return "cloned" in voice.source;
}

function effectiveInstructForVoice(
  voice: VoiceProfile,
  overrideInstruct?: string | null,
): string | null {
  const cleanOverride = overrideInstruct?.trim() || null;
  if ("cloned" in voice.source) {
    return null;
  }
  return cleanOverride ?? (voice.source.preset.defaultInstruct?.trim() || null);
}

function computeSynthesisFingerprint(
  resolvedTtsText: string,
  voiceId: string,
  effectiveSpeed: number,
  effectiveInstruct: string | null,
): string {
  const inst = effectiveInstruct?.trim() ?? "";
  return `v2\n${voiceId}\n${resolvedTtsText}\nspeed=${effectiveSpeed.toFixed(4)}\ninstruct=${inst}`;
}

interface ParsedFixtureSegment {
  id: string;
  index: number;
  sectionTitle: string | null;
  speaker: string;
  spokenText: string;
  directives: SegmentDirectives;
  pronunciation: PronunciationAnalysis;
}

function parseDirectiveToken(
  inner: string,
): { kind: "pause"; value: number } | { kind: "speed"; value: number } | { kind: "emotion"; value: string } | { kind: "error"; reason: string } | null {
  const sepIdx = inner.search(/[\s:：]/);
  const key = (sepIdx === -1 ? inner : inner.slice(0, sepIdx)).trim().toLowerCase();
  const val = sepIdx === -1 ? "" : inner.slice(sepIdx + 1).trim();

  if (key === "停顿" || key === "pause") {
    if (!val) return { kind: "error", reason: "停顿标记缺少时长值" };
    const lower = val.toLowerCase();
    if (lower.endsWith("ms")) {
      const ms = Number.parseInt(lower.slice(0, -2).trim(), 10);
      return Number.isFinite(ms) && ms >= 0
        ? { kind: "pause", value: ms }
        : { kind: "error", reason: `无效停顿毫秒值: ${val}` };
    }
    if (lower.endsWith("s")) {
      const s = Number.parseFloat(lower.slice(0, -1).trim());
      return Number.isFinite(s) && s >= 0
        ? { kind: "pause", value: Math.round(s * 1000) }
        : { kind: "error", reason: `无效停顿秒值: ${val}` };
    }
    const ms = Number.parseInt(lower, 10);
    return Number.isFinite(ms) && ms >= 0
      ? { kind: "pause", value: ms }
      : { kind: "error", reason: `无效停顿值: ${val}` };
  }

  if (key === "语速" || key === "speed") {
    const cleaned = val.replace(/[xX]+$/, "");
    const s = Number.parseFloat(cleaned);
    return Number.isFinite(s) && s > 0
      ? { kind: "speed", value: s }
      : { kind: "error", reason: `语速必须为正数: ${val}` };
  }

  if (key === "情绪" || key === "语气" || key === "emotion") {
    return val ? { kind: "emotion", value: val } : { kind: "error", reason: "情绪标记不能为空" };
  }

  return null;
}

function parseScriptMarkdown(
  markdown: string,
  defaultSpeaker: string,
  pronunciation: PronunciationConfig,
  projectPron?: ProjectPronunciationConfig,
): { segments: ParsedFixtureSegment[]; warnings: ScriptParseWarning[] } {
  const segments: ParsedFixtureSegment[] = [];
  const warnings: ScriptParseWarning[] = [];
  let currentSection: string | null = null;
  const fallbackSpeaker = defaultSpeaker.trim() || DEFAULT_SPEAKER_NAME;

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let blockLines: Array<{ lineNo: number; text: string }> = [];

  const flushBlock = () => {
    if (blockLines.length === 0) return;
    const startLine = blockLines[0].lineNo;
    const rawBlock = blockLines.map((b) => b.text).join("\n");
    blockLines = [];

    let speaker = fallbackSpeaker;
    let body = rawBlock;
    if (rawBlock.startsWith("\\[@")) {
      body = `[@${rawBlock.slice(3)}`;
    } else {
      const m = rawBlock.match(/^\[@([^\s[\]]{1,24})\]\s*([\s\S]+)$/);
      if (m) {
        speaker = m[1];
        body = m[2].trim();
      }
    }

    const directives: SegmentDirectives = {};
    let cleaned = "";
    let cursor = 0;
    for (const m of body.matchAll(/\[([^\]]+)\]/g)) {
      const full = m[0];
      const inner = m[1].trim();
      const idx = m.index!;
      if (inner.includes("|")) continue;
      const parsed = parseDirectiveToken(inner);
      if (!parsed) continue;
      cleaned += body.slice(cursor, idx);
      cursor = idx + full.length;
      if (parsed.kind === "pause") directives.pauseAfterMs = parsed.value;
      else if (parsed.kind === "speed") directives.speed = parsed.value;
      else if (parsed.kind === "emotion") directives.emotion = parsed.value;
      else {
        warnings.push({
          kind: "invalidDirective",
          line: startLine,
          rawTag: full,
          reason: parsed.reason,
        });
      }
    }
    cleaned += body.slice(cursor);
    const spokenText = cleaned.trim();
    if (!spokenText) {
      warnings.push({ kind: "emptySegmentAfterStrippingDirectives", line: startLine });
      return;
    }

    const analysis = analyzePronunciationLocal(spokenText, pronunciation, projectPron);
    const index = segments.length;
    segments.push({
      id: `seg-${String(index + 1).padStart(3, "0")}`,
      index,
      sectionTitle: currentSection,
      speaker,
      spokenText,
      directives,
      pronunciation: analysis,
    });
  };

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) {
      flushBlock();
      return;
    }
    if (trimmed.startsWith("#")) {
      flushBlock();
      const title = trimmed.replace(/^#+/, "").trim();
      if (title) currentSection = title;
      return;
    }
    blockLines.push({ lineNo: idx + 1, text: trimmed });
  });
  flushBlock();

  return { segments, warnings };
}

interface FixtureSegmentDraft {
  sectionTitle: string | null;
  speaker: string;
  spokenText: string;
  directives: SegmentDirectives;
}

function rebuildScriptMarkdown(drafts: FixtureSegmentDraft[]): string {
  const blocks: string[] = [];
  let lastSection: string | null = null;
  for (const d of drafts) {
    if (d.sectionTitle && d.sectionTitle !== lastSection) {
      blocks.push(`# ${d.sectionTitle.trim()}`);
      lastSection = d.sectionTitle;
    }
    const sp = d.speaker.trim() || DEFAULT_SPEAKER_NAME;
    let line = `[@${sp}] ${d.spokenText.trim()}`;
    if (d.directives.pauseAfterMs != null) {
      line += ` [停顿 ${d.directives.pauseAfterMs}ms]`;
    }
    if (d.directives.speed != null) {
      line += ` [语速 ${d.directives.speed.toFixed(2)}]`;
    }
    if (d.directives.emotion?.trim()) {
      line += ` [情绪 ${d.directives.emotion.trim()}]`;
    }
    blocks.push(line);
  }
  return blocks.length === 0 ? "" : `${blocks.join("\n\n")}\n`;
}

interface FixtureManifestEntry {
  selectedTakeId: string | null;
  takes: TakeRecord[];
  alignedWordsByTakeId: Record<string, AlignedWord[]>;
  peaksByTakeId: Record<string, number[]>;
}

interface FixtureProjectState {
  projectDirectory: string;
  config: ProjectConfig;
  rawScript: string;
  masterWavPath: string | null;
  manifest: Record<string, FixtureManifestEntry>;
}

interface QueuedFixtureTtsItem {
  seg: ParsedFixtureSegment;
  checkpointKey: string;
  voiceId: string;
  effectiveSpeed: number;
  synthesisFingerprint: string;
  previewText: string;
}

interface QueuedFixtureAlignItem {
  segmentId: string;
  takeId: string;
  speaker: string;
  previewText: string;
}

interface FixtureQueueRuntime {
  projectID: string;
  generation: number;
  phase: ProjectQueuePhase;
  activeTts: (QueuedFixtureTtsItem & { startedAtMs: number }) | null;
  activeAlign: (QueuedFixtureAlignItem & { startedAtMs: number }) | null;
  ttsQueue: QueuedFixtureTtsItem[];
  alignQueue: QueuedFixtureAlignItem[];
  completedTtsCount: number;
  totalPlannedCount: number;
  skippedUnmappedSpeakers: string[];
  stopRequested: boolean;
  lastError: string | null;
}

function previewTextFor(displayText: string): string {
  const singleLine = displayText.trim().replace(/\s+/g, " ");
  const chars = Array.from(singleLine);
  if (chars.length <= 48) return singleLine;
  return `${chars.slice(0, 48).join("")}...`;
}

function readFixtureQueueDelayMs(): number {
  if (typeof window === "undefined") return 0;
  const raw = (window as { __TAKEONE_QUEUE_DELAY_MS__?: unknown }).__TAKEONE_QUEUE_DELAY_MS__;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function yieldFixtureStep(delayMs: number): Promise<void> {
  if (delayMs > 0) {
    return new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return Promise.resolve();
}

function buildFixtureAlignedWords(displayText: string, durationMs: number): AlignedWord[] {
  const chars = Array.from(displayText.trim());
  if (chars.length === 0) return [];
  const chunkCount = Math.min(4, Math.max(1, Math.ceil(chars.length / 6)));
  const step = Math.ceil(chars.length / chunkCount);
  const words: AlignedWord[] = [];
  const slotMs = Math.max(150, Math.floor((durationMs - 200) / chunkCount));
  for (let i = 0; i < chunkCount; i++) {
    const chunk = chars.slice(i * step, (i + 1) * step).join("");
    if (!chunk) continue;
    const startMs = 100 + i * slotMs;
    const endMs = Math.min(durationMs - 50, startMs + slotMs - 40);
    words.push({ word: chunk, startMs, endMs: Math.max(startMs + 40, endMs) });
  }
  return words;
}

function makePeaks(seed: number, n = 108): number[] {
  return Array.from({ length: n }, (_, i) => {
    const env = Math.sin(((i + 1) / (n + 1)) * Math.PI);
    const w = 0.32 + 0.68 * Math.abs(Math.sin(i * 0.78 + seed * 1.13) * Math.cos(i * 0.31 + seed));
    return Math.max(0.14, Math.min(0.96, 0.14 + 0.82 * env * w));
  });
}

class BrowserFixtureBackend implements TakeOneBackend {
  private settings: TakeOneSettings = {
    schemaVersion: 1,
    modelsDirectoryPath: null,
    downloadMirror: "modelscope",
    pronunciation: {
      autoRules: { decimals: true, percentages: true, versions: true, years: true },
      entries: [
        { id: "e1", term: "Qwen3", spoken: "千问三", note: "模型名称" },
        { id: "e2", term: "TakeOne", spoken: "太可万", note: "品牌英文" },
        { id: "e3", term: "LUFS", spoken: "响度单位", note: "母带术语" },
      ],
    },
    modelParams: {},
    themeAccent: "bear",
    appearance: "light",
  };

  private modelFamilies: ModelFamilySpec[] = [
    {
      family: "qwen3_tts",
      displayName: "Qwen3-TTS",
      subtitle: "本地语音合成模型（Base 克隆 / CustomVoice 预设 / VoiceDesign 设计）",
      category: "tts",
      supportsParamPanel: true,
      presets: [
        {
          id: "stable_clone",
          label: "稳态克隆（推荐）",
          description: "最贴近母带音色，显著抑制跑偏与漂移",
          requestOptions: { temperature: 0.85, top_p: 0.8, top_k: 20, repetition_penalty: 1.05 },
        },
        {
          id: "expressive",
          label: "自然表现力",
          description: "语调起伏更活跃，适合轻松口播与对话",
          requestOptions: { temperature: 0.9, top_p: 0.9, top_k: 40, repetition_penalty: 1.05 },
        },
        {
          id: "strict_lock",
          label: "极稳锁音",
          description: "极低方差与高一致性，适合短句与解说",
          requestOptions: { temperature: 0.75, top_p: 0.75, top_k: 15, repetition_penalty: 1.08 },
        },
      ],
      options: [
        {
          name: "temperature",
          scope: "request",
          valueType: "float",
          description: "Main codec sampling temperature",
          defaultValue: 0.9,
          recommendedValue: 0.85,
          min: 0.1,
          max: 1.5,
          isCore: true,
        },
        {
          name: "top_p",
          scope: "request",
          valueType: "float",
          description: "Main codec nucleus sampling limit",
          defaultValue: 1.0,
          recommendedValue: 0.8,
          min: 0.1,
          max: 1.0,
          isCore: true,
        },
        {
          name: "top_k",
          scope: "request",
          valueType: "int",
          description: "Main codec top-k sampling limit",
          defaultValue: 50,
          recommendedValue: 20,
          min: 0,
          max: 100,
          isCore: true,
        },
        {
          name: "repetition_penalty",
          scope: "request",
          valueType: "float",
          description: "Main codec repetition penalty",
          defaultValue: 1.05,
          recommendedValue: 1.05,
          min: 0.8,
          max: 1.5,
          isCore: true,
        },
        {
          name: "mem_saver",
          scope: "session",
          valueType: "bool",
          description: "Release the talker cached-step graph after each request",
          defaultValue: false,
          recommendedValue: true,
          isCore: true,
        },
        {
          name: "do_sample",
          scope: "request",
          valueType: "bool",
          description: "Sample the main codec stream instead of greedy decoding",
          defaultValue: true,
          recommendedValue: true,
          isCore: false,
        },
        {
          name: "subtalker_temperature",
          scope: "request",
          valueType: "float",
          description: "Subtalker sampling temperature",
          defaultValue: 0.9,
          recommendedValue: 0.9,
          min: 0.1,
          max: 1.5,
          isCore: false,
        },
        {
          name: "subtalker_top_p",
          scope: "request",
          valueType: "float",
          description: "Subtalker nucleus sampling limit",
          defaultValue: 1.0,
          recommendedValue: 1.0,
          min: 0.1,
          max: 1.0,
          isCore: false,
        },
        {
          name: "subtalker_top_k",
          scope: "request",
          valueType: "int",
          description: "Subtalker top-k sampling limit",
          defaultValue: 50,
          recommendedValue: 50,
          min: 0,
          max: 100,
          isCore: false,
        },
        {
          name: "max_tokens",
          scope: "request",
          valueType: "int",
          description: "Maximum generated codec frames per text chunk",
          defaultValue: 2048,
          recommendedValue: 2048,
          min: 64,
          max: 4096,
          isCore: false,
        },
        {
          name: "stitch_decode",
          scope: "session",
          valueType: "bool",
          description: "Voice concatenated speech codes of all chunks in one decoder pass",
          defaultValue: false,
          recommendedValue: false,
          isCore: false,
        },
        {
          name: "attention",
          scope: "session",
          valueType: "enum",
          description: "Attention preference for talker and code predictor",
          defaultValue: "mixed",
          recommendedValue: "mixed",
          values: ["mixed", "auto", "eager", "flash"],
          isCore: false,
        },
      ],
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

  private voices: VoiceProfile[] = [
    {
      id: "host-lin",
      displayName: "林澈 · 播客主理人",
      source: {
        cloned: {
          referenceAudioFile: "refs/host-lin.wav",
          referenceText: "大家好，欢迎回到今天的端侧音频工具评测。",
          frozenFromDesign: null,
        },
      },
      defaultSpeed: 1.0,
      language: "zh",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    },
    {
      id: "narrator-warm",
      displayName: "知性纪录片女声",
      source: {
        cloned: {
          referenceAudioFile: "refs/narrator-warm.wav",
          referenceText: "温和克制、吐字清晰、略带磁性、语速平稳的中文纪实旁白试音样本。",
          designInstruct: "温和克制、吐字清晰、略带磁性、语速平稳的中文纪实旁白女声",
          frozenFromDesign: null,
        },
      },
      defaultSpeed: 1.0,
      language: "zh",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    },
    {
      id: "serena-studio",
      displayName: "Serena · 清晰旁白",
      source: {
        preset: {
          voiceID: "serena",
          defaultInstruct: "自然流畅、节奏明快",
        },
      },
      defaultSpeed: 1.0,
      language: "zh",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    },
    {
      id: "ryan-narrator",
      displayName: "Ryan · 沉稳男声",
      source: {
        preset: {
          voiceID: "ryan",
          defaultInstruct: "沉稳理性、节奏稳健",
        },
      },
      defaultSpeed: 1.0,
      language: "zh",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    },
  ];

  private designSeq = 0;

  private projects: Record<string, FixtureProjectState>;
  private queueRuntimes: Record<string, FixtureQueueRuntime> = {};
  private queueProjectOrder: string[] = [];
  private queueInFlight = false;
  private renderListeners = new Set<(event: RenderQueueEvent) => void>();
  private engineStatus: EngineStatus = {
    state: "ready",
    port: 18421,
    backend: "metal",
    loadedModel: "qwen3_tts_1_7b_base_q8_0",
  };
  private models: ModelInventoryEntry[] = [
    {
      family: "qwen3_tts",
      packageId: "qwen3_tts_1_7b_base_q8_0",
      displayName: "Qwen3-TTS 1.7B Base (克隆)",
      format: "gguf",
      precision: "q8_0",
      isDefault: true,
      qwen3Variant: "base",
      isInstalled: true,
      sizeBytes: 1_920_000_000,
    },
    {
      family: "qwen3_tts",
      packageId: "qwen3_tts_1_7b_customvoice_q8_0",
      displayName: "Qwen3-TTS 1.7B CustomVoice (预设)",
      format: "gguf",
      precision: "q8_0",
      isDefault: true,
      qwen3Variant: "customVoice",
      isInstalled: true,
      sizeBytes: 1_890_000_000,
    },
    {
      family: "qwen3_tts",
      packageId: "qwen3_tts_1_7b_voicedesign_q8_0",
      displayName: "Qwen3-TTS 1.7B VoiceDesign (设计)",
      format: "gguf",
      precision: "q8_0",
      isDefault: false,
      qwen3Variant: "voiceDesign",
      isInstalled: false,
    },
    {
      family: "qwen3_asr",
      packageId: "qwen3_asr_1_7b_q8_0",
      displayName: "Qwen3-ASR 1.7B 离线语音识别",
      format: "gguf",
      precision: "q8_0",
      isDefault: true,
      isInstalled: true,
      sizeBytes: 1_780_000_000,
    },
    {
      family: "qwen3_forced_aligner",
      packageId: "qwen3_forced_aligner_0_6b_q8_0",
      displayName: "Qwen3-ForcedAligner 0.6B 词级对齐",
      format: "gguf",
      precision: "q8_0",
      isDefault: true,
      isInstalled: true,
      sizeBytes: 680_000_000,
    },
    {
      family: "silero_vad",
      packageId: "silero_vad",
      displayName: "Silero VAD (内置 16kHz 端点检测)",
      format: "onnx",
      precision: "fp32",
      isDefault: true,
      isInstalled: true,
      sizeBytes: 2_300_000,
    },
  ];

  constructor() {
    this.projects = {
      "ep-14-local-tts": this.buildPrimaryProject(),
      "takeone-launch": this.buildSecondaryProject(),
    };
  }

  private resolveSegmentVoice(
    config: ProjectConfig,
    seg: ParsedFixtureSegment,
  ): {
    voice: VoiceProfile;
    effectiveSpeed: number;
    effectiveInstruct: string | null;
    synthesisFingerprint: string;
  } | null {
    const cast = config.cast[seg.speaker];
    if (!cast) return null;
    const voice = this.voices.find((v) => v.id === cast.voiceID);
    if (!voice) return null;
    const effectiveSpeed = seg.directives.speed ?? cast.speed ?? voice.defaultSpeed;
    const overrideInstruct = seg.directives.emotion?.trim() || cast.instruct?.trim() || null;
    const effectiveInstruct = effectiveInstructForVoice(voice, overrideInstruct);
    const synthesisFingerprint = computeSynthesisFingerprint(
      seg.pronunciation.spokenText,
      voice.id,
      effectiveSpeed,
      effectiveInstruct,
    );
    return { voice, effectiveSpeed, effectiveInstruct, synthesisFingerprint };
  }

  private buildSnapshot(
    proj: FixtureProjectState,
    skippedUnmappedSpeakers: string[] = [],
  ): WorkbenchSnapshot {
    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    const unmappedSet = new Set<string>();
    const unmappedSpeakers: string[] = [];
    let readyCount = 0;
    let pendingCount = 0;
    let qcWarningCount = 0;
    let estimatedTotalDurationMs = 0;

    const cards: SegmentCardDto[] = parsed.segments.map((seg, i) => {
      const resolved = this.resolveSegmentVoice(proj.config, seg);
      const entry = proj.manifest[seg.id];
      const takes = entry?.takes ?? [];
      const selectedTakeId = entry?.selectedTakeId ?? null;
      const selectedTake = selectedTakeId
        ? takes.find((t) => t.id === selectedTakeId) ?? null
        : null;

      let syncState: SegmentSyncState;
      if (!resolved) {
        syncState = { kind: "unmappedSpeaker", speaker: seg.speaker };
        if (!unmappedSet.has(seg.speaker)) {
          unmappedSet.add(seg.speaker);
          unmappedSpeakers.push(seg.speaker);
        }
      } else if (!selectedTake) {
        syncState = { kind: "missing" };
      } else {
        const voiceMatches =
          "recordedOriginal" in selectedTake.source ||
          selectedTake.source.synthesized.voiceID === resolved.voice.id;
        syncState =
          selectedTake.contentFingerprint === resolved.synthesisFingerprint && voiceMatches
            ? { kind: "upToDate" }
            : { kind: "stale" };
      }

      if (syncState.kind === "upToDate") readyCount += 1;
      else pendingCount += 1;

      const hasQcWarnings = (selectedTake?.qcWarnings.length ?? 0) > 0;
      if (hasQcWarnings) qcWarningCount += 1;

      if (selectedTake) {
        estimatedTotalDurationMs += selectedTake.durationMs;
        if (i + 1 < parsed.segments.length) {
          estimatedTotalDurationMs += seg.directives.pauseAfterMs ?? proj.config.defaultPauseMs;
        }
      }

      const alignedWords = selectedTake
        ? entry?.alignedWordsByTakeId[selectedTake.id] ?? []
        : [];
      const waveformPeaks = selectedTake
        ? entry?.peaksByTakeId[selectedTake.id] ?? []
        : [];

      return {
        id: seg.id,
        index: seg.index,
        sectionTitle: seg.sectionTitle,
        speaker: seg.speaker,
        speakerColorIndex: stableColorIndex(seg.speaker),
        spokenText: seg.spokenText,
        displayText: seg.pronunciation.displayText,
        resolvedTtsText: seg.pronunciation.spokenText,
        directives: seg.directives,
        resolvedVoiceId: resolved?.voice.id ?? null,
        effectiveSpeed: resolved?.effectiveSpeed ?? null,
        resolvedVoiceIsCloned: resolved ? isVoiceCloned(resolved.voice) : false,
        syncState,
        selectedTakeId,
        takes,
        alignedWords,
        waveformPeaks,
        hasQcWarnings,
        pronunciation: seg.pronunciation,
      };
    });

    const blocks: ScriptBlock[] = [];
    let secSeq = 1;
    let segIdx = 0;
    for (const rawBlock of proj.rawScript.replace(/\r\n/g, "\n").split(/\n\s*\n/)) {
      const trimmed = rawBlock.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("#")) {
        const title = trimmed.replace(/^#+/, "").trim();
        blocks.push({ kind: "heading", id: `sec-${String(secSeq++).padStart(3, "0")}`, title });
      } else if (segIdx < parsed.segments.length) {
        const s = parsed.segments[segIdx++];
        blocks.push({
          kind: "segment",
          id: s.id,
          sectionTitle: null,
          speaker: s.speaker,
          spokenText: s.spokenText,
          directives: s.directives,
        });
      }
    }

    return structuredClone({
      projectDirectory: proj.projectDirectory,
      config: proj.config,
      rawScript: proj.rawScript,
      blocks,
      cards,
      parseWarnings: parsed.warnings,
      unmappedSpeakers,
      skippedUnmappedSpeakers,
      readyCount,
      pendingCount,
      qcWarningCount,
      estimatedTotalDurationMs,
      masterWavPath: proj.masterWavPath,
    });
  }

  private buildPrimaryProject(): FixtureProjectState {
    const raw1 = "欢迎回来，今天我们实测 [5.20|五点二零] 版本 Qwen3 本地配音引擎，2026 年推理速度提升 30%。";
    const raw2 = "最省心的变化是改一句台词只需要重录这一句，其余分镜的音轨和字幕完全不动。";
    const raw3 = "这一段我们在 v2.5.1 架构下对比了原声与克隆音色的自然度，注意听停顿与换气细节。";
    const raw4 = "这一句故意留作待合成段落，用来演示增量配音按钮上的待处理角标与筛选条。";

    const config: ProjectConfig = {
      schemaVersion: 1,
      id: "ep-14-local-tts",
      name: "第 14 期 · 本地 AI 配音实测",
      defaultSpeaker: "主持人",
      cast: {
        主持人: { voiceID: "host-lin" },
        嘉宾: { voiceID: "serena-studio" },
      },
      defaultPauseMs: 300,
      mastering: { enabled: true, trimSilence: true, fadeMs: 10, targetLUFS: -16 },
      pronunciation: { autoRulesOverride: null, entries: [] },
      createdAt: "2026-12-02T09:00:00Z",
      updatedAt: "2026-12-02T09:10:00Z",
    };

    const rawScript =
      `# 开场引入\n\n` +
      `[@主持人] ${raw1} [停顿 400ms]\n\n` +
      `[@嘉宾] ${raw2} [停顿 300ms] [语速 1.06]\n\n` +
      `# 实测对比\n\n` +
      `[@主持人] ${raw3} [情绪 沉稳]\n\n` +
      `[@嘉宾] ${raw4}\n`;

    const parsed = parseScriptMarkdown(
      rawScript,
      config.defaultSpeaker,
      this.settings.pronunciation,
      config.pronunciation,
    );
    const fp1 = this.resolveSegmentVoice(config, parsed.segments[0])!.synthesisFingerprint;
    const fp2 = this.resolveSegmentVoice(config, parsed.segments[1])!.synthesisFingerprint;
    const fp3 = this.resolveSegmentVoice(config, parsed.segments[2])!.synthesisFingerprint;

    return {
      projectDirectory: "~/Documents/TakeOne/ep-14-local-tts",
      config,
      rawScript,
      masterWavPath: null,
      manifest: {
        "seg-001": {
          selectedTakeId: "take-02",
          takes: [
            {
              id: "take-01",
              audioFile: "takes/seg-001/take-01.wav",
              durationMs: 4120,
              source: { recordedOriginal: { sourceAudioFile: "imports/raw.wav", startMs: 0, endMs: 4120 } },
              contentFingerprint: fp1,
              qcWarnings: [],
              createdAt: "2026-12-02T09:00:00Z",
            },
            {
              id: "take-02",
              audioFile: "takes/seg-001/take-02.wav",
              alignFile: "takes/seg-001/take-02.align.json",
              durationMs: 3840,
              source: {
                synthesized: {
                  modelID: "qwen3_tts_1_7b_base_q8_0",
                  voiceID: "host-lin",
                  seed: 42,
                  metrics: { wallMs: 520, audioDurationMs: 3840, rtf: 0.135 },
                },
              },
              contentFingerprint: fp1,
              qcWarnings: [],
              createdAt: "2026-12-02T09:05:00Z",
            },
          ],
          alignedWordsByTakeId: {
            "take-02": [
              { word: "欢迎回来", startMs: 120, endMs: 740 },
              { word: "五点二零", startMs: 820, endMs: 1560 },
              { word: "千问三", startMs: 1620, endMs: 2380 },
              { word: "百分之三十", startMs: 2450, endMs: 3500 },
            ],
          },
          peaksByTakeId: {
            "take-01": makePeaks(11),
            "take-02": makePeaks(1),
          },
        },
        "seg-002": {
          selectedTakeId: "take-01",
          takes: [
            {
              id: "take-01",
              audioFile: "takes/seg-002/take-01.wav",
              alignFile: "takes/seg-002/take-01.align.json",
              durationMs: 3420,
              source: {
                synthesized: {
                  modelID: "qwen3_tts_1_7b_customvoice_q8_0",
                  voiceID: "serena-studio",
                  seed: 7,
                  metrics: { wallMs: 410, audioDurationMs: 3420, rtf: 0.12 },
                },
              },
              contentFingerprint: fp2,
              qcWarnings: [],
              createdAt: "2026-12-02T09:06:00Z",
            },
          ],
          alignedWordsByTakeId: {},
          peaksByTakeId: { "take-01": makePeaks(2) },
        },
        "seg-003": {
          selectedTakeId: "take-01",
          takes: [
            {
              id: "take-01",
              audioFile: "takes/seg-003/take-01.wav",
              durationMs: 4860,
              source: {
                synthesized: {
                  modelID: "qwen3_tts_1_7b_base_q8_0",
                  voiceID: "host-lin",
                  seed: 99,
                  metrics: { wallMs: 640, audioDurationMs: 4860, rtf: 0.13 },
                },
              },
              contentFingerprint: fp3,
              qcWarnings: [{ lowWordCoverage: { ratio: 0.74 } }, { excessiveTailSilence: { ms: 820 } }],
              createdAt: "2026-12-02T09:08:00Z",
            },
          ],
          alignedWordsByTakeId: {},
          peaksByTakeId: { "take-01": makePeaks(3) },
        },
      },
    };
  }

  private buildSecondaryProject(): FixtureProjectState {
    const raw1 = "欢迎了解 TakeOne，跨平台运行在 macOS 与 Windows 的剧本级口播配音工作台。";
    return {
      projectDirectory: "~/Documents/TakeOne/takeone-launch",
      config: {
        schemaVersion: 1,
        id: "takeone-launch",
        name: "TakeOne 1.0 宣传片",
        defaultSpeaker: DEFAULT_SPEAKER_NAME,
        cast: {
          [DEFAULT_SPEAKER_NAME]: { voiceID: "serena-studio" },
        },
        defaultPauseMs: 300,
        mastering: { enabled: true, trimSilence: true, fadeMs: 10, targetLUFS: -16 },
        pronunciation: { autoRulesOverride: null, entries: [] },
        createdAt: "2026-12-01T08:00:00Z",
        updatedAt: "2026-12-01T08:00:00Z",
      },
      rawScript: `# 产品发布\n\n[@${DEFAULT_SPEAKER_NAME}] ${raw1}\n`,
      masterWavPath: null,
      manifest: {},
    };
  }

  async getBootstrapState(): Promise<BootstrapPayload> {
    const projects = Object.values(this.projects).map((proj) => {
      const s = this.buildSnapshot(proj);
      return {
        id: s.config.id,
        name: s.config.name,
        directory: s.projectDirectory,
        isExternalBookmark: false,
        readyCount: s.readyCount,
        totalCount: s.cards.length,
        qcWarningCount: s.qcWarningCount,
        updatedAt: s.config.updatedAt,
      };
    });
    return {
      projects,
      voices: [...this.voices],
      settings: structuredClone(this.settings),
      engineStatus: this.engineStatus,
      models: [...this.models],
      modelFamilies: structuredClone(this.modelFamilies),
      modelsDirectory: "~/Library/Application Support/TakeOne/models",
      isCustomModelsDirectory: false,
      platform: "macos",
    };
  }

  async loadProjectSnapshot(projectId: string) {
    const proj = this.projects[projectId] || Object.values(this.projects)[0];
    return this.buildSnapshot(proj);
  }

  async createProject(params: { name: string; defaultVoiceId: string; initialScript?: string }) {
    const id = `proj-${Date.now()}`;
    const defaultSpeaker = DEFAULT_SPEAKER_NAME;
    const rawScript =
      params.initialScript?.trim() ||
      `# 开场\n[@${defaultSpeaker}] 欢迎来到本期视频，今天我们来实测 TakeOne 本地配音工作台。\n`;
    const cast: ProjectConfig["cast"] = {};
    if (params.defaultVoiceId.trim()) {
      cast[defaultSpeaker] = { voiceID: params.defaultVoiceId.trim() };
    }
    const now = new Date().toISOString();
    const proj: FixtureProjectState = {
      projectDirectory: `~/Documents/TakeOne/${id}`,
      config: {
        schemaVersion: 1,
        id,
        name: params.name,
        defaultSpeaker,
        cast,
        defaultPauseMs: 300,
        mastering: { enabled: true, trimSilence: true, fadeMs: 10, targetLUFS: -16 },
        pronunciation: { autoRulesOverride: null, entries: [] },
        createdAt: now,
        updatedAt: now,
      },
      rawScript,
      masterWavPath: null,
      manifest: {},
    };
    this.projects[id] = proj;
    return this.buildSnapshot(proj);
  }

  async mountExternalProject() {
    return this.loadProjectSnapshot("ep-14-local-tts");
  }
  async unmountExternalProject() {}

  async saveRawScript(projectId: string, rawScript: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    proj.rawScript = rawScript;
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async updateSegment(params: {
    projectId: string;
    segmentId: string;
    speaker: string;
    spokenText: string;
    directives: SegmentDirectives;
  }) {
    this.assertSegmentMutable(params.projectId, params.segmentId);
    const proj = this.projects[params.projectId];
    const resolvedSpeaker = params.speaker.trim()
      ? validateSpeakerName(params.speaker)
      : proj.config.defaultSpeaker;
    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    let found = false;
    const drafts: FixtureSegmentDraft[] = parsed.segments.map((seg) => {
      if (seg.id === params.segmentId) {
        found = true;
        return {
          sectionTitle: seg.sectionTitle,
          speaker: resolvedSpeaker,
          spokenText: params.spokenText,
          directives: params.directives,
        };
      }
      return {
        sectionTitle: seg.sectionTitle,
        speaker: seg.speaker,
        spokenText: seg.spokenText,
        directives: seg.directives,
      };
    });
    if (!found) throw new Error(`找不到段落 ${params.segmentId}`);
    proj.rawScript = rebuildScriptMarkdown(drafts);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async addSegment(projectId: string, speaker: string, spokenText: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const resolvedSpeaker = speaker.trim()
      ? validateSpeakerName(speaker)
      : proj.config.defaultSpeaker;
    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    const lastSection = parsed.segments[parsed.segments.length - 1]?.sectionTitle ?? "新章节";
    const drafts: FixtureSegmentDraft[] = parsed.segments.map((seg) => ({
      sectionTitle: seg.sectionTitle,
      speaker: seg.speaker,
      spokenText: seg.spokenText,
      directives: seg.directives,
    }));
    drafts.push({
      sectionTitle: lastSection,
      speaker: resolvedSpeaker,
      spokenText,
      directives: {},
    });
    proj.rawScript = rebuildScriptMarkdown(drafts);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async insertOrSplitSegment(params: {
    projectId: string;
    afterSegmentId: string;
    updatedCurrentText?: string | null;
    speaker: string;
    newSpokenText: string;
  }): Promise<InsertSegmentResult> {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const resolvedSpeaker = params.speaker.trim()
      ? validateSpeakerName(params.speaker)
      : proj.config.defaultSpeaker;
    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    const idx = parsed.segments.findIndex((s) => s.id === params.afterSegmentId);
    if (idx < 0) throw new Error(`Segment not found: ${params.afterSegmentId}`);
    const drafts: FixtureSegmentDraft[] = parsed.segments.map((seg, i) => ({
      sectionTitle: seg.sectionTitle,
      speaker: seg.speaker,
      spokenText:
        i === idx && params.updatedCurrentText !== undefined && params.updatedCurrentText !== null
          ? params.updatedCurrentText
          : seg.spokenText,
      directives: seg.directives,
    }));
    drafts.splice(idx + 1, 0, {
      sectionTitle: drafts[idx].sectionTitle,
      speaker: resolvedSpeaker,
      spokenText: params.newSpokenText,
      directives: {},
    });
    proj.rawScript = rebuildScriptMarkdown(drafts);
    proj.config.updatedAt = new Date().toISOString();
    const snapshot = this.buildSnapshot(proj);
    const insertedSegmentId = snapshot.cards[idx + 1]?.id ?? "";
    return { snapshot, insertedSegmentId };
  }

  private serializeMockBlocks(blocks: ScriptBlock[]): string {
    const out: string[] = [];
    for (const b of blocks) {
      if (b.kind === "heading") {
        out.push(`# ${b.title.trim() || "新章节"}`);
      } else {
        let line = `[@${b.speaker}] ${b.spokenText}`;
        if (b.directives.pauseAfterMs != null) line += ` [停顿 ${b.directives.pauseAfterMs}ms]`;
        if (b.directives.speed != null) line += ` [语速 ${b.directives.speed.toFixed(2)}]`;
        if (b.directives.emotion) line += ` [情绪 ${b.directives.emotion}]`;
        out.push(line);
      }
    }
    return out.length > 0 ? `${out.join("\n\n")}\n` : "";
  }

  async insertSegmentAfterBlock(params: {
    projectId: string;
    afterBlockId: string;
    speaker: string;
    spokenText: string;
  }): Promise<InsertSegmentResult> {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = [...(snapBefore.blocks ?? [])];
    const idx = blocks.findIndex((b) => b.id === params.afterBlockId);
    if (idx < 0) throw new Error(`Block not found: ${params.afterBlockId}`);
    const resolvedSpeaker = params.speaker.trim()
      ? validateSpeakerName(params.speaker)
      : proj.config.defaultSpeaker;
    const insertedSegIdx = blocks.slice(0, idx + 1).filter((b) => b.kind === "segment").length;
    blocks.splice(idx + 1, 0, {
      kind: "segment",
      id: "seg-new",
      speaker: resolvedSpeaker,
      spokenText: params.spokenText,
      directives: {},
    });
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    const snapshot = this.buildSnapshot(proj);
    return { snapshot, insertedSegmentId: snapshot.cards[insertedSegIdx]?.id ?? "" };
  }

  async addHeading(params: {
    projectId: string;
    title: string;
    afterBlockId?: string | null;
  }): Promise<InsertSegmentResult> {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = [...(snapBefore.blocks ?? [])];
    const newHeading: ScriptBlock = {
      kind: "heading",
      id: "sec-new",
      title: params.title.trim() || "新章节",
    };
    let targetIdx = blocks.length;
    if (params.afterBlockId) {
      const idx = blocks.findIndex((b) => b.id === params.afterBlockId);
      if (idx >= 0) targetIdx = idx + 1;
    }
    blocks.splice(targetIdx, 0, newHeading);
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    const snapshot = this.buildSnapshot(proj);
    return { snapshot, insertedSegmentId: snapshot.blocks?.[targetIdx]?.id ?? "" };
  }

  async updateHeading(params: {
    projectId: string;
    headingId: string;
    title: string;
  }): Promise<WorkbenchSnapshot> {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = (snapBefore.blocks ?? []).map((b) =>
      b.kind === "heading" && b.id === params.headingId
        ? { ...b, title: params.title.trim() || "未命名章节" }
        : b,
    );
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async deleteHeading(projectId: string, headingId: string): Promise<WorkbenchSnapshot> {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = (snapBefore.blocks ?? []).filter(
      (b) => !(b.kind === "heading" && b.id === headingId),
    );
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async moveBlock(params: {
    projectId: string;
    blockId: string;
    direction: BlockMoveDirection;
  }): Promise<WorkbenchSnapshot> {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = [...(snapBefore.blocks ?? [])];
    const idx = blocks.findIndex((b) => b.id === params.blockId);
    if (idx < 0) throw new Error(`Block not found: ${params.blockId}`);
    if (params.direction === "up" && idx > 0) {
      [blocks[idx], blocks[idx - 1]] = [blocks[idx - 1], blocks[idx]];
    } else if (params.direction === "down" && idx + 1 < blocks.length) {
      [blocks[idx], blocks[idx + 1]] = [blocks[idx + 1], blocks[idx]];
    }
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async mergeSegmentWithPrevious(
    projectId: string,
    segmentId: string,
  ): Promise<MergeSegmentResult> {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = [...(snapBefore.blocks ?? [])];
    const idx = blocks.findIndex((b) => b.kind === "segment" && b.id === segmentId);
    if (idx <= 0) throw new Error("无法向上合并");
    const cur = blocks[idx];
    const prev = blocks[idx - 1];
    if (cur.kind !== "segment" || prev.kind !== "segment") {
      throw new Error("上一块为章节标题，无法合并");
    }
    const cursorOffset = prev.spokenText.length;
    blocks[idx - 1] = { ...prev, spokenText: `${prev.spokenText}${cur.spokenText}` };
    blocks.splice(idx, 1);
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    const snapshot = this.buildSnapshot(proj);
    return { snapshot, targetSegmentId: prev.id, cursorOffset };
  }

  async convertSegmentToHeading(params: {
    projectId: string;
    segmentId: string;
    title: string;
  }): Promise<InsertSegmentResult> {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const snapBefore = this.buildSnapshot(proj);
    const blocks = [...(snapBefore.blocks ?? [])];
    const idx = blocks.findIndex((b) => b.kind === "segment" && b.id === params.segmentId);
    if (idx < 0) throw new Error(`Segment not found: ${params.segmentId}`);
    blocks[idx] = { kind: "heading", id: "sec-new", title: params.title.trim() || "新章节" };
    proj.rawScript = this.serializeMockBlocks(blocks);
    proj.config.updatedAt = new Date().toISOString();
    const snapshot = this.buildSnapshot(proj);
    return { snapshot, insertedSegmentId: snapshot.blocks?.[idx]?.id ?? "" };
  }

  async deleteSegment(projectId: string, segmentId: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    const drafts: FixtureSegmentDraft[] = parsed.segments
      .filter((seg) => seg.id !== segmentId)
      .map((seg) => ({
        sectionTitle: seg.sectionTitle,
        speaker: seg.speaker,
        spokenText: seg.spokenText,
        directives: seg.directives,
      }));
    proj.rawScript = rebuildScriptMarkdown(drafts);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async upsertCastAssignment(params: {
    projectId: string;
    speaker: string;
    voiceId: string;
    speed?: number | null;
    instruct?: string | null;
  }) {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const cleanSpeaker = validateSpeakerName(params.speaker);
    const cleanVoiceId = params.voiceId.trim();
    if (!cleanVoiceId) throw new Error("请选择全局音色");
    if (!this.voices.some((v) => v.id === cleanVoiceId)) {
      throw new Error(`找不到音色 ${cleanVoiceId}`);
    }
    if (params.speed != null && (!Number.isFinite(params.speed) || params.speed <= 0)) {
      throw new Error("角色语速必须为正数");
    }
    const cleanInstruct = params.instruct?.trim() || null;
    proj.config.cast[cleanSpeaker] = {
      voiceID: cleanVoiceId,
      speed: params.speed ?? null,
      instruct: cleanInstruct,
    };
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async renameSpeaker(params: { projectId: string; oldSpeaker: string; newSpeaker: string }) {
    this.assertProjectStructuralMutable(params.projectId);
    const proj = this.projects[params.projectId];
    const cleanOld = params.oldSpeaker.trim();
    if (!cleanOld) throw new Error("原角色名不能为空");
    const cleanNew = validateSpeakerName(params.newSpeaker);
    if (cleanOld === cleanNew) throw new Error("新角色名不能与原角色名相同");

    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    if (
      cleanNew in proj.config.cast ||
      parsed.segments.some((s) => s.speaker === cleanNew)
    ) {
      throw new Error(`角色 @${cleanNew} 已存在`);
    }
    const exists =
      cleanOld in proj.config.cast ||
      proj.config.defaultSpeaker === cleanOld ||
      parsed.segments.some((s) => s.speaker === cleanOld);
    if (!exists) throw new Error(`角色 @${cleanOld} 不存在`);

    if (cleanOld in proj.config.cast) {
      const assignment = proj.config.cast[cleanOld];
      delete proj.config.cast[cleanOld];
      proj.config.cast[cleanNew] = assignment;
    }
    if (proj.config.defaultSpeaker === cleanOld) {
      proj.config.defaultSpeaker = cleanNew;
    }

    let scriptChanged = false;
    const drafts: FixtureSegmentDraft[] = parsed.segments.map((seg) => {
      if (seg.speaker === cleanOld) {
        scriptChanged = true;
        return {
          sectionTitle: seg.sectionTitle,
          speaker: cleanNew,
          spokenText: seg.spokenText,
          directives: seg.directives,
        };
      }
      return {
        sectionTitle: seg.sectionTitle,
        speaker: seg.speaker,
        spokenText: seg.spokenText,
        directives: seg.directives,
      };
    });
    if (scriptChanged) {
      proj.rawScript = rebuildScriptMarkdown(drafts);
    }
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async deleteSpeaker(projectId: string, speaker: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const cleanSpeaker = speaker.trim();
    if (!cleanSpeaker) throw new Error("角色名不能为空");
    if (cleanSpeaker === proj.config.defaultSpeaker) {
      throw new Error("默认角色不可删除");
    }
    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    if (parsed.segments.some((s) => s.speaker === cleanSpeaker)) {
      throw new Error(`角色 @${cleanSpeaker} 仍在剧本中使用，无法删除`);
    }
    delete proj.config.cast[cleanSpeaker];
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async selectTake(projectId: string, segmentId: string, takeId: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const entry = proj.manifest[segmentId];
    if (!entry || !entry.takes.some((t) => t.id === takeId)) {
      throw new Error(`找不到版本 ${takeId}`);
    }
    entry.selectedTakeId = takeId;
    return this.buildSnapshot(proj);
  }

  async deleteTake(projectId: string, segmentId: string, takeId: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const entry = proj.manifest[segmentId];
    if (!entry) throw new Error(`找不到段落 ${segmentId}`);
    entry.takes = entry.takes.filter((t) => t.id !== takeId);
    delete entry.alignedWordsByTakeId[takeId];
    delete entry.peaksByTakeId[takeId];
    if (entry.selectedTakeId === takeId) {
      entry.selectedTakeId = entry.takes[entry.takes.length - 1]?.id ?? null;
    }
    return this.buildSnapshot(proj);
  }

  async applyInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
    newSpoken: string,
  ) {
    this.assertSegmentMutable(projectId, segmentId);
    const snap = await this.loadProjectSnapshot(projectId);
    const card = snap.cards.find((c) => c.id === segmentId);
    if (!card) throw new Error(`找不到段落 ${segmentId}`);
    const updated =
      card.spokenText.slice(0, span.rawByteStart) +
      `[${span.display}|${newSpoken.trim()}]` +
      card.spokenText.slice(span.rawByteEnd);
    return this.updateSegment({
      projectId,
      segmentId,
      speaker: card.speaker,
      spokenText: updated,
      directives: card.directives,
    });
  }

  async applyInlineOverrideRange(
    projectId: string,
    segmentId: string,
    displayCharStart: number,
    displayCharEnd: number,
    newSpoken: string,
  ) {
    this.assertSegmentMutable(projectId, segmentId);
    const snap = await this.loadProjectSnapshot(projectId);
    const card = snap.cards.find((c) => c.id === segmentId);
    if (!card) throw new Error(`找不到段落 ${segmentId}`);
    const updated = applyInlineOverrideRangeLocal(
      card.spokenText,
      card.pronunciation,
      displayCharStart,
      displayCharEnd,
      newSpoken,
    );
    if (!updated) throw new Error("无效的划词读法范围");
    return this.updateSegment({
      projectId,
      segmentId,
      speaker: card.speaker,
      spokenText: updated,
      directives: card.directives,
    });
  }

  async removeInlineOverride(projectId: string, segmentId: string, span: PronunciationSpan) {
    this.assertSegmentMutable(projectId, segmentId);
    const snap = await this.loadProjectSnapshot(projectId);
    const card = snap.cards.find((c) => c.id === segmentId);
    if (!card) throw new Error(`找不到段落 ${segmentId}`);
    const updated =
      card.spokenText.slice(0, span.rawByteStart) +
      span.display +
      card.spokenText.slice(span.rawByteEnd);
    return this.updateSegment({
      projectId,
      segmentId,
      speaker: card.speaker,
      spokenText: updated,
      directives: card.directives,
    });
  }

  async addProjectPronunciationEntry(
    projectId: string,
    term: string,
    spoken: string,
    note?: string,
  ) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const cleanTerm = term.trim();
    const cleanSpoken = spoken.trim();
    const cleanNote = note?.trim() || null;
    if (!cleanTerm || !cleanSpoken) throw new Error("原文与读法均不能为空");
    const existing = proj.config.pronunciation.entries.find((e) => e.term.trim() === cleanTerm);
    if (existing) {
      existing.term = cleanTerm;
      existing.spoken = cleanSpoken;
      existing.note = cleanNote;
    } else {
      proj.config.pronunciation.entries.push({
        id: `proj-entry-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        term: cleanTerm,
        spoken: cleanSpoken,
        note: cleanNote,
      });
    }
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async deleteProjectPronunciationEntry(projectId: string, entryId: string) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    proj.config.pronunciation.entries = proj.config.pronunciation.entries.filter(
      (e) => e.id !== entryId,
    );
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async updateProjectPronunciationRules(
    projectId: string,
    autoRulesOverride: PronunciationAutoRules | null,
  ) {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    proj.config.pronunciation.autoRulesOverride = autoRulesOverride
      ? { ...autoRulesOverride }
      : null;
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }

  async promoteProjectPronunciationEntry(
    projectId: string,
    entryId: string,
  ): Promise<PromotePronunciationResult> {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const idx = proj.config.pronunciation.entries.findIndex((e) => e.id === entryId);
    if (idx === -1) throw new Error(`项目词典词条 ${entryId} 不存在`);
    const [entry] = proj.config.pronunciation.entries.splice(idx, 1);
    const cleanTerm = entry.term.trim();
    const cleanSpoken = entry.spoken.trim();
    const cleanNote = entry.note?.trim() || null;
    const existing = this.settings.pronunciation.entries.find((e) => e.term.trim() === cleanTerm);
    if (existing) {
      existing.term = cleanTerm;
      existing.spoken = cleanSpoken;
      existing.note = cleanNote;
    } else {
      this.settings.pronunciation.entries.push({
        id: entry.id,
        term: cleanTerm,
        spoken: cleanSpoken,
        note: cleanNote,
      });
    }
    proj.config.updatedAt = new Date().toISOString();
    return {
      settings: structuredClone(this.settings),
      snapshot: this.buildSnapshot(proj),
    };
  }

  private emitRenderEvent(event: RenderQueueEvent) {
    for (const listener of [...this.renderListeners]) {
      listener(structuredClone(event));
    }
  }

  private getOrCreateQueueRuntime(projectId: string): FixtureQueueRuntime {
    return (this.queueRuntimes[projectId] ??= {
      projectID: projectId,
      generation: 0,
      phase: "idle",
      activeTts: null,
      activeAlign: null,
      ttsQueue: [],
      alignQueue: [],
      completedTtsCount: 0,
      totalPlannedCount: 0,
      skippedUnmappedSpeakers: [],
      stopRequested: false,
      lastError: null,
    });
  }

  private isSegmentQueuedOrActive(runtime: FixtureQueueRuntime, segmentId: string): boolean {
    return (
      runtime.activeTts?.seg.id === segmentId ||
      runtime.activeAlign?.segmentId === segmentId ||
      runtime.ttsQueue.some((q) => q.seg.id === segmentId) ||
      runtime.alignQueue.some((q) => q.segmentId === segmentId)
    );
  }

  private isSegmentActiveOrAligning(runtime: FixtureQueueRuntime, segmentId: string): boolean {
    return (
      runtime.activeTts?.seg.id === segmentId ||
      runtime.activeAlign?.segmentId === segmentId ||
      runtime.alignQueue.some((q) => q.segmentId === segmentId)
    );
  }

  private hasQueueWork(runtime: FixtureQueueRuntime): boolean {
    return (
      runtime.activeTts !== null ||
      runtime.activeAlign !== null ||
      runtime.ttsQueue.length > 0 ||
      runtime.alignQueue.length > 0
    );
  }

  private assertSegmentMutable(projectId: string, segmentId: string) {
    const runtime = this.queueRuntimes[projectId];
    if (!runtime || runtime.phase === "idle") return;
    if (this.isSegmentQueuedOrActive(runtime, segmentId)) {
      throw new Error("该段落正在配音队列中，请等待完成或取消排队后再编辑");
    }
  }

  private assertProjectStructuralMutable(projectId: string) {
    const runtime = this.queueRuntimes[projectId];
    if (!runtime || runtime.phase === "idle") return;
    throw new Error("当前项目正在配音中，请等待完成或停止队列后再修改项目结构");
  }

  private queueToDto(runtime: FixtureQueueRuntime): ProjectRenderQueueState {
    const items: RenderQueueItem[] = [];
    if (runtime.activeTts) {
      items.push({
        segmentId: runtime.activeTts.seg.id,
        speaker: runtime.activeTts.seg.speaker,
        previewText: runtime.activeTts.previewText,
        stage: "tts",
        status: "synthesizing",
        startedAtMs: runtime.activeTts.startedAtMs,
        cancellable: false,
      });
    }
    if (runtime.activeAlign) {
      items.push({
        segmentId: runtime.activeAlign.segmentId,
        speaker: runtime.activeAlign.speaker,
        previewText: runtime.activeAlign.previewText,
        stage: "align",
        status: "aligning",
        startedAtMs: runtime.activeAlign.startedAtMs,
        cancellable: false,
      });
    }

    const pushTtsQueued = () => {
      for (const q of runtime.ttsQueue) {
        items.push({
          segmentId: q.seg.id,
          speaker: q.seg.speaker,
          previewText: q.previewText,
          stage: "tts",
          status: "queued",
          startedAtMs: null,
          cancellable: true,
        });
      }
    };
    const pushAlignQueued = () => {
      for (const q of runtime.alignQueue) {
        items.push({
          segmentId: q.segmentId,
          speaker: q.speaker,
          previewText: q.previewText,
          stage: "align",
          status: "queued",
          startedAtMs: null,
          cancellable: false,
        });
      }
    };

    if (runtime.phase === "aligning" || runtime.phase === "stopping") {
      pushAlignQueued();
      pushTtsQueued();
    } else {
      pushTtsQueued();
      pushAlignQueued();
    }

    return {
      projectID: runtime.projectID,
      generation: runtime.generation,
      phase: runtime.phase,
      items,
      completedTtsCount: runtime.completedTtsCount,
      totalPlannedCount: runtime.totalPlannedCount,
      lastError: runtime.lastError,
    };
  }

  private insertTtsBucketed(runtime: FixtureQueueRuntime, item: QueuedFixtureTtsItem) {
    if (runtime.phase === "aligning") {
      runtime.ttsQueue.push(item);
      return;
    }
    for (let i = runtime.ttsQueue.length - 1; i >= 0; i -= 1) {
      if (
        runtime.ttsQueue[i].checkpointKey === item.checkpointKey &&
        runtime.ttsQueue[i].seg.speaker === item.seg.speaker
      ) {
        runtime.ttsQueue.splice(i + 1, 0, item);
        return;
      }
    }
    for (let i = runtime.ttsQueue.length - 1; i >= 0; i -= 1) {
      if (runtime.ttsQueue[i].checkpointKey === item.checkpointKey) {
        runtime.ttsQueue.splice(i + 1, 0, item);
        return;
      }
    }
    if (runtime.activeTts && runtime.activeTts.checkpointKey === item.checkpointKey) {
      runtime.ttsQueue.unshift(item);
      return;
    }
    runtime.ttsQueue.push(item);
  }

  private finishFixtureProject(projectId: string, stoppedByUser: boolean): ProjectRenderQueueState {
    this.queueProjectOrder = this.queueProjectOrder.filter((id) => id !== projectId);
    const runtime = this.getOrCreateQueueRuntime(projectId);
    runtime.phase = "idle";
    runtime.stopRequested = false;
    const dto = this.queueToDto(runtime);
    this.emitRenderEvent({ type: "queueUpdated", state: dto });
    this.emitRenderEvent({
      type: "runCompleted",
      projectID: projectId,
      generation: runtime.generation,
      skippedUnmappedSpeakers: [...runtime.skippedUnmappedSpeakers],
      stoppedByUser,
      error: runtime.lastError,
    });
    return dto;
  }

  private scheduleNextQueueStep() {
    if (this.queueInFlight) return;

    while (this.queueProjectOrder.length > 0) {
      const projectId = this.queueProjectOrder[0];
      const runtime = this.queueRuntimes[projectId];
      if (!runtime) {
        this.queueProjectOrder.shift();
        continue;
      }

      if (runtime.phase === "idle") {
        this.queueProjectOrder.shift();
      } else if (runtime.phase === "synthesizing") {
        const nextTts = runtime.ttsQueue.shift();
        if (nextTts) {
          this.dispatchFixtureTts(projectId, nextTts);
          return;
        }
        const nextAlign = runtime.alignQueue.shift();
        if (nextAlign) {
          runtime.phase = "aligning";
          this.dispatchFixtureAlign(projectId, nextAlign);
          return;
        }
        this.finishFixtureProject(projectId, runtime.stopRequested);
      } else if (runtime.phase === "aligning") {
        const nextAlign = runtime.alignQueue.shift();
        if (nextAlign) {
          this.dispatchFixtureAlign(projectId, nextAlign);
          return;
        }
        if (!runtime.stopRequested && runtime.ttsQueue.length > 0) {
          runtime.phase = "synthesizing";
          const nextTts = runtime.ttsQueue.shift()!;
          this.dispatchFixtureTts(projectId, nextTts);
          return;
        }
        this.finishFixtureProject(projectId, runtime.stopRequested);
      } else if (runtime.phase === "stopping") {
        const nextAlign = runtime.alignQueue.shift();
        if (nextAlign) {
          this.dispatchFixtureAlign(projectId, nextAlign);
          return;
        }
        this.finishFixtureProject(projectId, true);
      }
    }
  }

  private dispatchFixtureTts(projectId: string, queued: QueuedFixtureTtsItem) {
    const runtime = this.getOrCreateQueueRuntime(projectId);
    runtime.activeTts = { ...queued, startedAtMs: Date.now() };
    const generation = runtime.generation;
    this.emitRenderEvent({ type: "queueUpdated", state: this.queueToDto(runtime) });

    this.queueInFlight = true;
    const delayMs = readFixtureQueueDelayMs();
    void yieldFixtureStep(delayMs).then(() => {
      this.queueInFlight = false;
      const rt = this.queueRuntimes[projectId];
      if (!rt || rt.generation !== generation) {
        this.scheduleNextQueueStep();
        return;
      }
      const active = rt.activeTts;
      rt.activeTts = null;

      const proj = this.projects[projectId];
      if (proj && active) {
        const entry = (proj.manifest[active.seg.id] ??= {
          selectedTakeId: null,
          takes: [],
          alignedWordsByTakeId: {},
          peaksByTakeId: {},
        });
        const nextId = `take-${String(entry.takes.length + 1).padStart(2, "0")}`;
        const modelID =
          active.checkpointKey === "base_tts"
            ? "qwen3_tts_1_7b_base_q8_0"
            : "qwen3_tts_1_7b_customvoice_q8_0";
        entry.takes.push({
          id: nextId,
          audioFile: `takes/${active.seg.id}/${nextId}.wav`,
          alignFile: null,
          durationMs: 3200,
          source: {
            synthesized: {
              modelID,
              voiceID: active.voiceId,
              seed: 1000 + active.seg.index * 37 + entry.takes.length,
              metrics: { wallMs: 380, audioDurationMs: 3200, rtf: 0.11 },
            },
          },
          contentFingerprint: active.synthesisFingerprint,
          qcWarnings: [],
          createdAt: new Date().toISOString(),
        });
        entry.selectedTakeId = nextId;
        entry.peaksByTakeId[nextId] = makePeaks(active.seg.index + entry.takes.length);
        proj.config.updatedAt = new Date().toISOString();

        rt.completedTtsCount += 1;
        const hasAligner = this.models.some(
          (m) => m.family === "qwen3_forced_aligner" && m.isInstalled,
        );
        if (hasAligner) {
          rt.alignQueue.push({
            segmentId: active.seg.id,
            takeId: nextId,
            speaker: active.seg.speaker,
            previewText: active.previewText,
          });
        }
        if (rt.stopRequested) {
          rt.phase = "stopping";
        }
        this.emitRenderEvent({
          type: "snapshotUpdated",
          projectID: projectId,
          generation,
          snapshot: this.buildSnapshot(proj, rt.skippedUnmappedSpeakers),
        });
      }
      this.scheduleNextQueueStep();
    });
  }

  private dispatchFixtureAlign(projectId: string, queued: QueuedFixtureAlignItem) {
    const runtime = this.getOrCreateQueueRuntime(projectId);
    runtime.activeAlign = { ...queued, startedAtMs: Date.now() };
    const generation = runtime.generation;
    this.emitRenderEvent({ type: "queueUpdated", state: this.queueToDto(runtime) });

    this.queueInFlight = true;
    const delayMs = readFixtureQueueDelayMs();
    void yieldFixtureStep(delayMs).then(() => {
      this.queueInFlight = false;
      const rt = this.queueRuntimes[projectId];
      if (!rt || rt.generation !== generation) {
        this.scheduleNextQueueStep();
        return;
      }
      const active = rt.activeAlign;
      rt.activeAlign = null;

      const proj = this.projects[projectId];
      if (proj && active) {
        const entry = proj.manifest[active.segmentId];
        const take = entry?.takes.find((t) => t.id === active.takeId);
        if (entry && take) {
          take.alignFile = `takes/${active.segmentId}/${active.takeId}.align.json`;
          const parsed = parseScriptMarkdown(
            proj.rawScript,
            proj.config.defaultSpeaker,
            this.settings.pronunciation,
            proj.config.pronunciation,
          );
          const seg = parsed.segments.find((s) => s.id === active.segmentId);
          entry.alignedWordsByTakeId[active.takeId] = buildFixtureAlignedWords(
            seg?.pronunciation.displayText ?? active.previewText,
            take.durationMs,
          );
          proj.config.updatedAt = new Date().toISOString();
          this.emitRenderEvent({
            type: "snapshotUpdated",
            projectID: projectId,
            generation,
            snapshot: this.buildSnapshot(proj, rt.skippedUnmappedSpeakers),
          });
        }
      }
      this.scheduleNextQueueStep();
    });
  }

  async enqueueRender(projectId: string, mode: RenderEnqueueMode): Promise<EnqueueRenderResult> {
    const proj = this.projects[projectId];
    const runtime = this.getOrCreateQueueRuntime(projectId);

    if (runtime.phase !== "idle") {
      if (mode.mode === "batchIncremental") {
        throw new Error("当前项目正在配音中，请等待完成或停止队列");
      }
      if (runtime.phase === "stopping") {
        throw new Error("当前队列正在停止中，请等待对齐完成后再试");
      }
      if (this.isSegmentQueuedOrActive(runtime, mode.segmentId)) {
        throw new Error("该段落已在配音队列中");
      }
    }

    const parsed = parseScriptMarkdown(
      proj.rawScript,
      proj.config.defaultSpeaker,
      this.settings.pronunciation,
      proj.config.pronunciation,
    );
    const skippedUnmappedSpeakers: string[] = [];
    const skippedSet = new Set<string>();
    const pending: QueuedFixtureTtsItem[] = [];

    const tryPushSegment = (seg: ParsedFixtureSegment, forceRetake: boolean, singleMode: boolean) => {
      const resolved = this.resolveSegmentVoice(proj.config, seg);
      if (!resolved) {
        if (singleMode) throw new Error(`角色 @${seg.speaker} 尚未绑定音色`);
        if (!skippedSet.has(seg.speaker)) {
          skippedSet.add(seg.speaker);
          skippedUnmappedSpeakers.push(seg.speaker);
        }
        return;
      }
      const entry = proj.manifest[seg.id];
      const selected = entry?.selectedTakeId
        ? entry.takes.find((t) => t.id === entry.selectedTakeId) ?? null
        : null;
      const upToDate =
        selected &&
        selected.contentFingerprint === resolved.synthesisFingerprint &&
        ("recordedOriginal" in selected.source ||
          selected.source.synthesized.voiceID === resolved.voice.id);
      if (forceRetake || !upToDate) {
        const checkpointKey = "cloned" in resolved.voice.source ? "base_tts" : "custom_voice_tts";
        pending.push({
          seg,
          checkpointKey,
          voiceId: resolved.voice.id,
          effectiveSpeed: resolved.effectiveSpeed,
          synthesisFingerprint: resolved.synthesisFingerprint,
          previewText: previewTextFor(seg.pronunciation.displayText),
        });
      }
    };

    if (mode.mode === "singleSegment") {
      const seg = parsed.segments.find((s) => s.id === mode.segmentId);
      if (!seg) throw new Error(`找不到段落 ${mode.segmentId}`);
      tryPushSegment(seg, mode.forceRetake, true);
    } else {
      for (const seg of parsed.segments) {
        tryPushSegment(seg, false, false);
      }
    }

    const checkpointOrder: string[] = [];
    const checkpointSpeakers = new Map<string, string[]>();
    const buckets = new Map<string, QueuedFixtureTtsItem[]>();
    for (const task of pending) {
      if (!checkpointSpeakers.has(task.checkpointKey)) {
        checkpointOrder.push(task.checkpointKey);
        checkpointSpeakers.set(task.checkpointKey, []);
      }
      const speakers = checkpointSpeakers.get(task.checkpointKey)!;
      if (!speakers.includes(task.seg.speaker)) {
        speakers.push(task.seg.speaker);
      }
      const key = `${task.checkpointKey}\n${task.seg.speaker}`;
      const list = buckets.get(key) ?? [];
      list.push(task);
      buckets.set(key, list);
    }
    const orderedTasks: QueuedFixtureTtsItem[] = [];
    for (const ck of checkpointOrder) {
      for (const sp of checkpointSpeakers.get(ck) ?? []) {
        orderedTasks.push(...(buckets.get(`${ck}\n${sp}`) ?? []));
      }
    }

    if (orderedTasks.length === 0) {
      return {
        queue: this.queueToDto(runtime),
        enqueuedSegmentIds: [],
        skippedUnmappedSpeakers,
      };
    }

    const enqueuedSegmentIds = orderedTasks.map((t) => t.seg.id);
    const wasIdle = runtime.phase === "idle";
    if (wasIdle) {
      runtime.generation += 1;
      runtime.phase = "synthesizing";
      runtime.ttsQueue = [...orderedTasks];
      runtime.activeTts = null;
      runtime.alignQueue = [];
      runtime.activeAlign = null;
      runtime.completedTtsCount = 0;
      runtime.totalPlannedCount = orderedTasks.length;
      runtime.skippedUnmappedSpeakers = [...skippedUnmappedSpeakers];
      runtime.stopRequested = false;
      runtime.lastError = null;
      if (!this.queueProjectOrder.includes(projectId)) {
        this.queueProjectOrder.push(projectId);
      }
    } else {
      runtime.totalPlannedCount += orderedTasks.length;
      for (const task of orderedTasks) {
        this.insertTtsBucketed(runtime, task);
      }
    }

    this.emitRenderEvent({ type: "queueUpdated", state: this.queueToDto(runtime) });
    this.scheduleNextQueueStep();

    return {
      queue: this.queueToDto(runtime),
      enqueuedSegmentIds,
      skippedUnmappedSpeakers,
    };
  }

  async cancelQueuedSegment(projectId: string, segmentId: string): Promise<ProjectRenderQueueState> {
    const runtime = this.queueRuntimes[projectId];
    if (!runtime) {
      throw new Error("该段落当前不在排队中");
    }
    const idx = runtime.ttsQueue.findIndex((item) => item.seg.id === segmentId);
    if (idx !== -1) {
      runtime.ttsQueue.splice(idx, 1);
      runtime.totalPlannedCount = Math.max(0, runtime.totalPlannedCount - 1);
      if (!this.hasQueueWork(runtime)) {
        const dto = this.finishFixtureProject(projectId, true);
        this.scheduleNextQueueStep();
        return dto;
      }
      const dto = this.queueToDto(runtime);
      this.emitRenderEvent({ type: "queueUpdated", state: dto });
      return dto;
    }
    if (this.isSegmentActiveOrAligning(runtime, segmentId)) {
      throw new Error("当前段落正在合成或待对齐，请使用停止队列");
    }
    throw new Error("该段落当前不在排队中");
  }

  async stopRenderQueue(projectId: string): Promise<ProjectRenderQueueState> {
    const runtime = this.queueRuntimes[projectId];
    if (!runtime || runtime.phase === "idle") {
      return this.queueToDto(this.getOrCreateQueueRuntime(projectId));
    }
    const dropped = runtime.ttsQueue.length;
    runtime.ttsQueue = [];
    runtime.totalPlannedCount = Math.max(0, runtime.totalPlannedCount - dropped);
    runtime.stopRequested = true;
    runtime.phase = "stopping";
    if (!this.hasQueueWork(runtime)) {
      const dto = this.finishFixtureProject(projectId, true);
      this.scheduleNextQueueStep();
      return dto;
    }
    const dto = this.queueToDto(runtime);
    this.emitRenderEvent({ type: "queueUpdated", state: dto });
    return dto;
  }

  async getRenderQueueState(projectId: string): Promise<ProjectRenderQueueState> {
    return this.queueToDto(this.getOrCreateQueueRuntime(projectId));
  }

  subscribeRenderEvents(handler: (event: RenderQueueEvent) => void): () => void {
    this.renderListeners.add(handler);
    return () => {
      this.renderListeners.delete(handler);
    };
  }

  async exportProject(projectId: string): Promise<ExportResult> {
    this.assertProjectStructuralMutable(projectId);
    const proj = this.projects[projectId];
    const snap = this.buildSnapshot(proj);
    proj.masterWavPath = `${proj.projectDirectory}/export/master.wav`;
    return {
      masterWavPath: proj.masterWavPath,
      srtPath: `${proj.projectDirectory}/export/captions.srt`,
      wordsJsonPath: `${proj.projectDirectory}/export/words.json`,
      timelineJsonPath: `${proj.projectDirectory}/export/timeline.json`,
      stemPaths: [],
      totalDurationMs: snap.estimatedTotalDurationMs,
    };
  }

  async addPresetVoice(params: {
    id: string;
    displayName: string;
    preset: CustomVoiceId;
    defaultInstruct?: string;
  }) {
    const v: VoiceProfile = {
      id: params.id,
      displayName: params.displayName,
      source: { preset: { voiceID: params.preset, defaultInstruct: params.defaultInstruct ?? null } },
      defaultSpeed: 1,
      language: "zh",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.voices.push(v);
    return v;
  }

  async addClonedVoice(params: {
    id: string;
    displayName: string;
    sourceAudioPath: string;
    referenceText: string;
    trimStartMs?: number | null;
    trimEndMs?: number | null;
    designInstruct?: string | null;
    language?: string | null;
  }) {
    const v: VoiceProfile = {
      id: params.id,
      displayName: params.displayName,
      source: {
        cloned: {
          referenceAudioFile: params.sourceAudioPath,
          referenceText: params.referenceText,
          designInstruct: params.designInstruct?.trim() || null,
          frozenFromDesign: null,
        },
      },
      defaultSpeed: 1.0,
      language: params.language ?? "zh",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.voices.push(v);
    return v;
  }

  async auditionVoiceDesign(params: {
    instruct: string;
    text: string;
    language?: string | null;
    speed?: number | null;
  }): Promise<VoiceDesignAuditionResult> {
    const cleanInstruct = params.instruct.trim();
    if (!cleanInstruct) {
      throw new Error("音色描述不能为空");
    }
    const cleanText = params.text.trim();
    if (!cleanText) {
      throw new Error("试听文本不能为空");
    }
    const hasVoiceDesign = this.models.some(
      (m) => m.family === "qwen3_tts" && m.qwen3Variant === "voiceDesign" && m.isInstalled,
    );
    if (!hasVoiceDesign) {
      throw new Error("未安装 Qwen3-TTS VoiceDesign 设计模型");
    }
    const analysis = analyzePronunciationLocal(cleanText, this.settings.pronunciation);
    const speed =
      params.speed != null && Number.isFinite(params.speed)
        ? Math.min(2.0, Math.max(0.5, params.speed))
        : 1.0;
    this.designSeq += 1;
    const seed = 3100 + this.designSeq;
    const baseMs = Math.max(1400, analysis.spokenText.length * 140);
    const durationMs = Math.round(baseMs / speed);
    return {
      instruct: cleanInstruct,
      language: params.language?.trim() || null,
      speed,
      text: cleanText,
      spokenText: analysis.spokenText,
      audioPath: `/tmp/voice-design-${seed}.wav`,
      durationMs,
      waveformPeaks: makePeaks(seed, 72),
      seed,
    };
  }

  async deleteVoice(voiceId: string) {
    this.voices = this.voices.filter((v) => v.id !== voiceId);
  }

  async synthesizeVoiceAudition(voiceId: string, text: string): Promise<VoiceAuditionResult> {
    const a = analyzePronunciationLocal(text, this.settings.pronunciation);
    return {
      voiceId,
      text,
      spokenText: a.spokenText,
      audioPath: `/tmp/audition-${voiceId}.wav`,
      durationMs: 2640,
      waveformPeaks: makePeaks(9, 64),
      seed: 2026,
    };
  }

  async updatePronunciationRules(autoRules: PronunciationAutoRules) {
    this.settings.pronunciation.autoRules = autoRules;
    return structuredClone(this.settings);
  }

  async addPronunciationEntry(term: string, spoken: string, note?: string) {
    const cleanTerm = term.trim();
    const cleanSpoken = spoken.trim();
    const cleanNote = note?.trim() || null;
    const existing = this.settings.pronunciation.entries.find((e) => e.term.trim() === cleanTerm);
    if (existing) {
      existing.term = cleanTerm;
      existing.spoken = cleanSpoken;
      existing.note = cleanNote;
    } else {
      this.settings.pronunciation.entries.push({
        id: `entry-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        term: cleanTerm,
        spoken: cleanSpoken,
        note: cleanNote,
      });
    }
    return structuredClone(this.settings);
  }

  async deletePronunciationEntry(entryId: string) {
    this.settings.pronunciation.entries = this.settings.pronunciation.entries.filter(
      (e) => e.id !== entryId,
    );
    return structuredClone(this.settings);
  }

  async analyzePronunciation(text: string) {
    return analyzePronunciationLocal(text, this.settings.pronunciation);
  }

  async setThemePreferences(accent?: string, appearance?: string) {
    if (accent) this.settings.themeAccent = accent;
    if (appearance) this.settings.appearance = appearance;
    return structuredClone(this.settings);
  }

  async setDownloadMirror(mirror: ModelDownloadMirror) {
    this.settings.downloadMirror = mirror;
    return structuredClone(this.settings);
  }

  async setModelsDirectory() {
    return this.getBootstrapState();
  }

  async refreshEngineStatus() {
    return this.engineStatus;
  }

  async unloadAllModels() {}

  async stopEngine() {
    this.engineStatus = { state: "stopped" };
    return this.engineStatus;
  }

  async restartEngine() {
    this.engineStatus = {
      state: "ready",
      port: 18421,
      backend: "metal",
      loadedModel: "qwen3_tts_1_7b_base_q8_0",
    };
    return this.engineStatus;
  }

  private effectiveSessionKey(family: string, params?: ModelFamilyParams): string {
    const base: Record<string, unknown> = family === "qwen3_tts" ? { mem_saver: true } : {};
    const merged = { ...base, ...(params?.sessionOptions ?? {}) };
    const sortedEntries = Object.entries(merged).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(sortedEntries);
  }

  async updateModelFamilyParams(
    family: string,
    params: ModelFamilyParams,
  ): Promise<ModelParamsUpdateResult> {
    const prevSession = this.effectiveSessionKey(family, this.settings.modelParams?.[family]);
    this.settings.modelParams = {
      ...(this.settings.modelParams ?? {}),
      [family]: structuredClone(params),
    };
    const nextSession = this.effectiveSessionKey(family, params);
    return {
      settings: structuredClone(this.settings),
      requiresEngineRestart: prevSession !== nextSession && this.engineStatus.state === "ready",
    };
  }

  async resetModelFamilyParams(family: string): Promise<ModelParamsUpdateResult> {
    const prevSession = this.effectiveSessionKey(family, this.settings.modelParams?.[family]);
    const nextMap = { ...(this.settings.modelParams ?? {}) };
    delete nextMap[family];
    this.settings.modelParams = nextMap;
    const nextSession = this.effectiveSessionKey(family, undefined);
    return {
      settings: structuredClone(this.settings),
      requiresEngineRestart: prevSession !== nextSession && this.engineStatus.state === "ready",
    };
  }

  async downloadModel(_family: string, packageId: string) {
    const m = this.models.find((x) => x.packageId === packageId);
    if (m) {
      m.isInstalled = true;
      m.sizeBytes = 1_850_000_000;
      m.installedPath = `~/Library/Application Support/TakeOne/models/${packageId}.gguf`;
    }
    return [...this.models];
  }

  async deleteModel(_family: string, packageId: string) {
    const m = this.models.find((x) => x.packageId === packageId);
    if (m && m.family !== "silero_vad") {
      m.isInstalled = false;
      m.sizeBytes = null;
      m.installedPath = null;
    }
    return [...this.models];
  }

  async readAudioDataUrl() {
    return "";
  }
  async revealPath() {}
  async inspectAudioFile(audioPath: string): Promise<AudioImportInspection> {
    return {
      normalizedWavPath: audioPath,
      durationMs: 11_400,
      sampleRate: 24_000,
      waveformPeaks: makePeaks(17, 72),
    };
  }
  async inspectVoiceReference(voiceId: string): Promise<AudioImportInspection> {
    return {
      normalizedWavPath: `/tmp/ref-${voiceId}.wav`,
      durationMs: 10_800,
      sampleRate: 24_000,
      waveformPeaks: makePeaks(voiceId.length + 5, 72),
    };
  }
  async transcribeAudioFile() {
    return "欢迎回到本期播客，今天我们来实测用一段干净的母带音频克隆专属声音。";
  }
  async pickDirectory() {
    return null;
  }
  async pickAudioFile() {
    return "/Users/demo/Desktop/播客母带_主理人.wav";
  }
  async pickTextFile() {
    return null;
  }
  async testAiConnection(settings: AiProviderSettings) {
    if (!settings.baseUrl.trim() || !settings.model.trim()) {
      throw new Error("请先填写 Base URL 与 Model");
    }
    return "OK";
  }
  async updateAiSettings(ai: AiProviderSettings) {
    this.settings = { ...this.settings, ai: { ...ai } };
    return this.settings;
  }
  private getExistingSpeakersForProject(projectId?: string): { defaultSpeaker: string; existing: string[] } {
    if (!projectId || !this.projects[projectId]) {
      return { defaultSpeaker: DEFAULT_SPEAKER_NAME, existing: [DEFAULT_SPEAKER_NAME] };
    }
    const cfg = this.projects[projectId].config;
    const keys = Object.keys(cfg.cast);
    if (!keys.includes(cfg.defaultSpeaker)) keys.unshift(cfg.defaultSpeaker);
    return { defaultSpeaker: cfg.defaultSpeaker, existing: keys };
  }
  private parseFixtureImport(
    rawText: string,
    projectId?: string,
    splitStrategy: SplitStrategy = "smart",
    formatHint?: string,
  ): TextImportPreview {
    const { defaultSpeaker, existing } = this.getExistingSpeakersForProject(projectId);
    const cleanedText = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    const normSpeaker = (s: string) => {
      const cleaned = s.trim().replace(/[\[\]]/g, "").replace(/\s+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
      return cleaned || defaultSpeaker;
    };

    let detectedFormat = formatHint || "text";
    let segments: ScriptSegmentDraft[] = [];

    const tsRe = /^(?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3}\s*-->\s*(?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3}/;
    if (/^\[events\]/im.test(cleanedText) && /^dialogue:/im.test(cleanedText)) {
      detectedFormat = "ass";
      const rawItems: Array<{ sp?: string; text: string }> = [];
      for (const line of cleanedText.split("\n")) {
        if (/^dialogue:/i.test(line.trim())) {
          const cols = line.trim().slice(9).split(",");
          if (cols.length >= 10) {
            const sp = cols[4].trim();
            const body = cols.slice(9).join(",").replace(/\{\\[^}]*\}/g, "").replace(/\\[Nnh]/g, " ").trim();
            if (body) rawItems.push({ sp: sp ? normSpeaker(sp) : undefined, text: body });
          }
        }
      }
      const distinct = new Set(rawItems.map((i) => i.sp).filter(Boolean));
      segments = rawItems.map((i) => ({
        sectionTitle: null,
        speaker: distinct.size >= 2 && i.sp ? i.sp : defaultSpeaker,
        spokenText: i.text,
        directives: {},
      }));
    } else if (cleanedText.split("\n").some((l) => tsRe.test(l.trim()))) {
      detectedFormat = /^\s*WEBVTT/i.test(cleanedText) ? "vtt" : "srt";
      const rawItems: Array<{ sp?: string; text: string }> = [];
      for (const block of cleanedText.split(/\n\s*\n/)) {
        const lines = block.split("\n");
        const tsIdx = lines.findIndex((l) => tsRe.test(l.trim()));
        if (tsIdx < 0) continue;
        const bodyLines = lines.slice(tsIdx + 1);
        const joinedRaw = bodyLines.join(" ");
        const vMatch = joinedRaw.match(/<v(?:\.[^\s>]*)?\s+([^>]+)>/);
        const text = bodyLines
          .map((l) => l.replace(/\{\\[^}]*\}/g, "").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim())
          .filter(Boolean)
          .join(" ");
        if (text) rawItems.push({ sp: vMatch ? normSpeaker(vMatch[1]) : undefined, text });
      }
      const distinct = new Set(rawItems.map((i) => i.sp).filter(Boolean));
      segments = rawItems.map((i) => ({
        sectionTitle: null,
        speaker: distinct.size >= 2 && i.sp ? i.sp : defaultSpeaker,
        spokenText: i.text,
        directives: {},
      }));
    } else {
      let curSection: string | null = null;
      const lines = cleanedText.split("\n");
      const rawEntries: Array<{ section: string | null; kind: "native" | "colon" | "plain"; sp?: string; text: string }> = [];
      for (const rawLine of lines) {
        const t = rawLine.trim();
        if (!t || /^(?:-{3,}|\*{3,}|_{3,})$/.test(t)) continue;
        if (t.startsWith("#")) {
          const title = t.replace(/^#+/, "").trim();
          if (title) curSection = title;
          continue;
        }
        const nativeM = t.match(/^\[@([^\[\]\n]{1,32})\]\s*(.+)$/);
        if (nativeM) {
          const body = nativeM[2].replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "").trim();
          if (body) rawEntries.push({ section: curSection, kind: "native", sp: normSpeaker(nativeM[1]), text: body });
          continue;
        }
        const cleaned = t
          .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/^>+\s*/, "")
          .replace(/^[-*]\s+/, "")
          .replace(/\*\*|__|`/g, "")
          .trim();
        if (!cleaned) continue;
        const colonM = cleaned.match(/^([^：:\[\]\n]{1,24})[：:]\s*(.+)$/);
        if (colonM && !/^\d+$|^https?$/i.test(colonM[1].trim())) {
          rawEntries.push({ section: curSection, kind: "colon", sp: normSpeaker(colonM[1]), text: colonM[2].trim() });
        } else {
          rawEntries.push({ section: curSection, kind: "plain", text: cleaned });
        }
      }
      const colonEntries = rawEntries.filter((e) => e.kind === "colon");
      const colonSpeakers = new Set(colonEntries.map((e) => e.sp));
      const useColon = colonSpeakers.size >= 2 && colonEntries.length * 2 >= Math.max(1, rawEntries.length);
      for (const entry of rawEntries) {
        if (entry.kind === "native" || (useColon && entry.kind === "colon")) {
          segments.push({ sectionTitle: entry.section, speaker: entry.sp!, spokenText: entry.text, directives: {} });
        } else if (useColon && entry.kind === "plain" && segments.length > 0 && segments[segments.length - 1].sectionTitle === entry.section) {
          segments[segments.length - 1].spokenText += entry.text;
        } else {
          const fullText = entry.kind === "colon" ? `${entry.sp}：${entry.text}` : entry.text;
          segments.push({ sectionTitle: entry.section, speaker: defaultSpeaker, spokenText: fullText, directives: {} });
        }
      }
    }

    const splitOut: ScriptSegmentDraft[] = [];
    const sentRe = /[^。！？!?…]+[。！？!?…]+[”’」』）)》】"']*/g;
    for (const seg of segments) {
      const shouldSplit =
        splitStrategy === "bySentence" || (splitStrategy === "smart" && seg.spokenText.length > 100);
      if (!shouldSplit) {
        splitOut.push(seg);
        continue;
      }
      const parts = seg.spokenText.match(sentRe);
      if (!parts || parts.length === 0) {
        splitOut.push(seg);
      } else {
        const consumed = parts.join("");
        const tail = seg.spokenText.slice(consumed.length).trim();
        for (const p of parts) {
          if (p.trim()) splitOut.push({ ...seg, spokenText: p.trim() });
        }
        if (tail) splitOut.push({ ...seg, spokenText: tail });
      }
    }

    const counts = new Map<string, number>();
    const order: string[] = [];
    for (const s of splitOut) {
      if (!counts.has(s.speaker)) order.push(s.speaker);
      counts.set(s.speaker, (counts.get(s.speaker) ?? 0) + 1);
    }
    const existingSet = new Set(existing);
    const speakers: ImportedSpeakerSummary[] = order.map((name) => ({
      rawName: name,
      normalizedName: name,
      segmentCount: counts.get(name) ?? 0,
      isExistingInCast: existingSet.has(name),
    }));
    const previewMarkdown = rebuildScriptMarkdown(
      splitOut.map((s) => ({
        sectionTitle: s.sectionTitle ?? null,
        speaker: s.speaker,
        spokenText: s.spokenText,
        directives: s.directives,
      })),
    );
    return {
      segments: splitOut,
      speakers,
      previewMarkdown,
      detectedFormat,
      warnings: splitOut.length === 0 ? ["未从导入文本中识别出有效台词段落"] : [],
    };
  }
  async previewTextImport(params: {
    projectId?: string;
    rawText?: string;
    filePath?: string;
    splitStrategy?: SplitStrategy;
  }): Promise<TextImportPreview> {
    const text = params.rawText ?? "";
    if (!text.trim()) throw new Error("请粘贴文本或选择要导入的文件");
    return this.parseFixtureImport(text, params.projectId, params.splitStrategy ?? "smart");
  }
  async aiFormatImportText(params: {
    projectId?: string;
    rawText?: string;
    filePath?: string;
    splitStrategy?: SplitStrategy;
  }): Promise<TextImportPreview> {
    if (!this.settings.ai?.baseUrl.trim() || !this.settings.ai?.model.trim()) {
      throw new Error("请先在设置中配置 AI 服务地址与模型");
    }
    const text = params.rawText ?? "";
    return this.parseFixtureImport(text, params.projectId, params.splitStrategy ?? "smart", "markdown");
  }
  async applyTextImport(params: {
    projectId: string;
    segments: ScriptSegmentDraft[];
    speakerMappings: Record<string, string>;
    writeMode: TextImportWriteMode;
  }): Promise<WorkbenchSnapshot> {
    const proj = this.projects[params.projectId];
    if (!proj) throw new Error(`Project not found: ${params.projectId}`);
    const fallbackVoiceId =
      proj.config.cast[proj.config.defaultSpeaker]?.voiceID ??
      Object.values(proj.config.cast)[0]?.voiceID ??
      this.voices[0]?.id;

    const existingDrafts =
      params.writeMode === "append"
        ? parseScriptMarkdown(
            proj.rawScript,
            proj.config.defaultSpeaker,
            this.settings.pronunciation,
            proj.config.pronunciation,
          ).segments.map((s) => ({
            sectionTitle: s.sectionTitle ?? null,
            speaker: s.speaker,
            spokenText: s.spokenText,
            directives: s.directives,
          }))
        : [];

    for (const seg of params.segments) {
      const mapped = params.speakerMappings[seg.speaker]?.trim() || seg.speaker;
      if (!proj.config.cast[mapped] && fallbackVoiceId) {
        proj.config.cast[mapped] = { voiceID: fallbackVoiceId, speed: null, instruct: null };
      }
      existingDrafts.push({
        sectionTitle: seg.sectionTitle ?? null,
        speaker: mapped,
        spokenText: seg.spokenText,
        directives: seg.directives ?? {},
      });
    }
    proj.rawScript = rebuildScriptMarkdown(existingDrafts);
    proj.config.updatedAt = new Date().toISOString();
    return this.buildSnapshot(proj);
  }
  async createProjectFromImport(params: {
    name: string;
    defaultVoiceId: string;
    segments: ScriptSegmentDraft[];
    speakerMappings: Record<string, string>;
  }): Promise<WorkbenchSnapshot> {
    const created = await this.createProject({
      name: params.name,
      defaultVoiceId: params.defaultVoiceId,
    });
    return this.applyTextImport({
      projectId: created.config.id,
      segments: params.segments,
      speakerMappings: params.speakerMappings,
      writeMode: "replace",
    });
  }
  async buildAiImportPrompt(projectId?: string): Promise<string> {
    const { defaultSpeaker, existing } = this.getExistingSpeakersForProject(projectId);
    return `请将以下文本整理为适合配音朗读的纯文本剧本格式（[@角色名] 台词，旁白归属 [@${defaultSpeaker}]），优先复用已有角色：${existing.join("、")}。不要输出 [情绪] 或 [停顿]。`;
  }
}

export const backend: TakeOneBackend = isTauriRuntime()
  ? new TauriBackend()
  : new BrowserFixtureBackend();
