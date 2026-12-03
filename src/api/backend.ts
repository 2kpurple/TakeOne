import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AudioImportInspection,
  BootstrapPayload,
  CustomVoiceId,
  EngineStatus,
  ExportResult,
  MasteringConfig,
  ModelDownloadMirror,
  ModelFamilyParams,
  ModelFamilySpec,
  ModelInventoryEntry,
  ModelParamsUpdateResult,
  PronunciationAnalysis,
  PronunciationAutoRules,
  PronunciationConfig,
  PronunciationSpan,
  SegmentCardDto,
  SegmentDirectives,
  StemExportMode,
  TakeOneSettings,
  VoiceAuditionResult,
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
    speaker: string | null;
    spokenText: string;
    directives: SegmentDirectives;
  }): Promise<WorkbenchSnapshot>;
  addSegment(projectId: string, speaker: string | null, spokenText: string): Promise<WorkbenchSnapshot>;
  deleteSegment(projectId: string, segmentId: string): Promise<WorkbenchSnapshot>;
  assignSpeaker(projectId: string, speaker: string | null, voiceId: string): Promise<WorkbenchSnapshot>;
  selectTake(projectId: string, segmentId: string, takeId: string): Promise<WorkbenchSnapshot>;
  deleteTake(projectId: string, segmentId: string, takeId: string): Promise<WorkbenchSnapshot>;
  applyInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
    newSpoken: string,
  ): Promise<WorkbenchSnapshot>;
  removeInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
  ): Promise<WorkbenchSnapshot>;
  renderProject(
    projectId: string,
    onlySegmentId: string | null,
    forceRetake: boolean,
  ): Promise<WorkbenchSnapshot>;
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
  }): Promise<VoiceProfile>;
  inspectAudioFile(audioPath: string): Promise<AudioImportInspection>;
  inspectVoiceReference(voiceId: string): Promise<AudioImportInspection>;
  transcribeAudioFile(
    audioPath: string,
    trimStartMs?: number | null,
    trimEndMs?: number | null,
  ): Promise<string>;
  addDesignedVoice(params: {
    id: string;
    displayName: string;
    instruct: string;
  }): Promise<VoiceProfile>;
  freezeDesignedVoice(params: {
    sourceId: string;
    newId: string;
    displayName: string;
    sampleAudioPath: string;
    referenceText: string;
  }): Promise<VoiceProfile>;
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
    speaker: string | null;
    spokenText: string;
    directives: SegmentDirectives;
  }) {
    return invoke<WorkbenchSnapshot>("update_segment", params);
  }
  addSegment(projectId: string, speaker: string | null, spokenText: string) {
    return invoke<WorkbenchSnapshot>("add_segment", { projectId, speaker, spokenText });
  }
  deleteSegment(projectId: string, segmentId: string) {
    return invoke<WorkbenchSnapshot>("delete_segment", { projectId, segmentId });
  }
  assignSpeaker(projectId: string, speaker: string | null, voiceId: string) {
    return invoke<WorkbenchSnapshot>("assign_speaker", { projectId, speaker, voiceId });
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
  removeInlineOverride(projectId: string, segmentId: string, span: PronunciationSpan) {
    return invoke<WorkbenchSnapshot>("remove_inline_override", {
      projectId,
      segmentId,
      span,
    });
  }
  renderProject(projectId: string, onlySegmentId: string | null, forceRetake: boolean) {
    return invoke<WorkbenchSnapshot>("render_project", {
      projectId,
      onlySegmentId,
      forceRetake,
    });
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
  addDesignedVoice(params: { id: string; displayName: string; instruct: string }) {
    return invoke<VoiceProfile>("add_designed_voice", params);
  }
  freezeDesignedVoice(params: {
    sourceId: string;
    newId: string;
    displayName: string;
    sampleAudioPath: string;
    referenceText: string;
  }) {
    return invoke<VoiceProfile>("freeze_designed_voice", params);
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
): PronunciationAnalysis {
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
      source: "dictionary" | "autoRule";
      ruleName: string;
      priority: number;
    };
    const cands: Cand[] = [];
    const sorted = [...config.entries].sort((a, b) => b.term.length - a.term.length);
    for (const e of sorted) {
      if (!e.term || !e.spoken) continue;
      let idx = slice.indexOf(e.term);
      while (idx !== -1) {
        cands.push({
          start: idx,
          end: idx + e.term.length,
          spoken: e.spoken,
          source: "dictionary",
          ruleName: e.note || "全局词典",
          priority: 1,
        });
        idx = slice.indexOf(e.term, idx + e.term.length);
      }
    }
    if (config.autoRules.versions) {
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
          priority: 2,
        });
      }
    }
    if (config.autoRules.percentages) {
      for (const m of slice.matchAll(/\d+(?:\.\d+)?%/g)) {
        const body = m[0].slice(0, -1);
        const spoken = `百分之${body.includes(".") ? decimalToCn(body) : intToCn(Number(body))}`;
        cands.push({
          start: m.index!,
          end: m.index! + m[0].length,
          spoken,
          source: "autoRule",
          ruleName: "百分比",
          priority: 3,
        });
      }
    }
    if (config.autoRules.years) {
      for (const m of slice.matchAll(/\b(?:19|20)\d{2}(?=\s*年)/g)) {
        cands.push({
          start: m.index!,
          end: m.index! + m[0].length,
          spoken: digitsToCn(m[0]),
          source: "autoRule",
          ruleName: "年份",
          priority: 4,
        });
      }
    }
    if (config.autoRules.decimals) {
      for (const m of slice.matchAll(/\b\d+\.\d+\b/g)) {
        cands.push({
          start: m.index!,
          end: m.index! + m[0].length,
          spoken: decimalToCn(m[0]),
          source: "autoRule",
          ruleName: "小数",
          priority: 5,
        });
      }
    }
    cands.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - b.start - (a.end - a.start));
    const accepted: Cand[] = [];
    let occ = 0;
    for (const c of cands) {
      if (c.start >= occ) {
        accepted.push(c);
        occ = c.end;
      }
    }
    let pos = 0;
    for (const c of accepted) {
      if (c.start > pos) {
        const txt = slice.slice(pos, c.start);
        spans.push({
          id: nextId++,
          display: txt,
          spoken: txt,
          source: "plain",
          rawByteStart: baseOffset + pos,
          rawByteEnd: baseOffset + c.start,
          displayCharStart: dispCursor,
          displayCharEnd: dispCursor + txt.length,
        });
        dispCursor += txt.length;
      }
      const disp = slice.slice(c.start, c.end);
      spans.push({
        id: nextId++,
        display: disp,
        spoken: c.spoken,
        source: c.source,
        ruleName: c.ruleName,
        rawByteStart: baseOffset + c.start,
        rawByteEnd: baseOffset + c.end,
        displayCharStart: dispCursor,
        displayCharEnd: dispCursor + disp.length,
      });
      dispCursor += disp.length;
      pos = c.end;
    }
    if (pos < slice.length) {
      const txt = slice.slice(pos);
      spans.push({
        id: nextId++,
        display: txt,
        spoken: txt,
        source: "plain",
        rawByteStart: baseOffset + pos,
        rawByteEnd: baseOffset + slice.length,
        displayCharStart: dispCursor,
        displayCharEnd: dispCursor + txt.length,
      });
      dispCursor += txt.length;
    }
  };

  for (const m of rawText.matchAll(inlineRe)) {
    const start = m.index!;
    if (start > cursor) pushPlainWithRules(rawText.slice(cursor, start), cursor);
    const display = m[1];
    const spoken = m[2];
    spans.push({
      id: nextId++,
      display,
      spoken,
      source: "inlineOverride",
      ruleName: "行内指定",
      rawByteStart: start,
      rawByteEnd: start + m[0].length,
      displayCharStart: dispCursor,
      displayCharEnd: dispCursor + display.length,
    });
    dispCursor += display.length;
    cursor = start + m[0].length;
  }
  if (cursor < rawText.length) pushPlainWithRules(rawText.slice(cursor), cursor);

  return {
    spans,
    displayText: spans.map((s) => s.display).join(""),
    spokenText: spans.map((s) => s.spoken).join(""),
  };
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
      scope: "global",
      defaultSpeed: 1.0,
      language: "zh",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    },
    {
      id: "narrator-warm",
      displayName: "知性纪录片女声",
      source: {
        designed: {
          instruct: "温和克制、吐字清晰、略带磁性、语速平稳的中文纪实旁白女声",
        },
      },
      scope: "global",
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
      scope: "global",
      defaultSpeed: 1.0,
      language: "zh",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    },
  ];

  private snapshots: Record<string, WorkbenchSnapshot>;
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
    this.snapshots = {
      "ep-14-local-tts": this.buildPrimarySnapshot(),
      "takeone-launch": this.buildSecondarySnapshot(),
    };
  }

  private buildPrimarySnapshot(): WorkbenchSnapshot {
    const raw1 = "欢迎回来，今天我们实测 [5.20|五点二零] 版本 Qwen3 本地配音引擎，2026 年推理速度提升 30%。";
    const raw2 = "最省心的变化是改一句台词只需要重录这一句，其余分镜的音轨和字幕完全不动。";
    const raw3 = "这一段我们在 v2.5.1 架构下对比了原声与克隆音色的自然度，注意听停顿与换气细节。";
    const raw4 = "这一句故意留作待合成段落，用来演示增量配音按钮上的待处理角标与筛选条。";
    const a1 = analyzePronunciationLocal(raw1, this.settings.pronunciation);
    const a2 = analyzePronunciationLocal(raw2, this.settings.pronunciation);
    const a3 = analyzePronunciationLocal(raw3, this.settings.pronunciation);
    const a4 = analyzePronunciationLocal(raw4, this.settings.pronunciation);

    const cards: SegmentCardDto[] = [
      {
        id: "seg-001",
        index: 0,
        sectionTitle: "开场引入",
        speaker: "主持人",
        speakerColorIndex: 0,
        spokenText: raw1,
        displayText: a1.displayText,
        resolvedTtsText: a1.spokenText,
        directives: { pauseAfterMs: 400 },
        resolvedVoiceId: "host-lin",
        syncState: { kind: "upToDate" },
        selectedTakeId: "take-02",
        takes: [
          {
            id: "take-01",
            audioFile: "takes/seg-001/take-01.wav",
            durationMs: 4120,
            source: { recordedOriginal: { sourceAudioFile: "imports/raw.wav", startMs: 0, endMs: 4120 } },
            contentFingerprint: "fp-1",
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
            contentFingerprint: "fp-1",
            qcWarnings: [],
            createdAt: "2026-12-02T09:05:00Z",
          },
        ],
        alignedWords: [
          { word: "欢迎回来", startMs: 120, endMs: 740 },
          { word: "五点二零", startMs: 820, endMs: 1560 },
          { word: "千问三", startMs: 1620, endMs: 2380 },
          { word: "百分之三十", startMs: 2450, endMs: 3500 },
        ],
        waveformPeaks: makePeaks(1),
        hasQcWarnings: false,
        pronunciation: a1,
      },
      {
        id: "seg-002",
        index: 1,
        sectionTitle: "开场引入",
        speaker: "嘉宾",
        speakerColorIndex: 1,
        spokenText: raw2,
        displayText: a2.displayText,
        resolvedTtsText: a2.spokenText,
        directives: { pauseAfterMs: 300, speed: 1.06 },
        resolvedVoiceId: "serena-studio",
        syncState: { kind: "upToDate" },
        selectedTakeId: "take-01",
        takes: [
          {
            id: "take-01",
            audioFile: "takes/seg-002/take-01.wav",
            durationMs: 3420,
            source: {
              synthesized: {
                modelID: "qwen3_tts_1_7b_customvoice_q8_0",
                voiceID: "serena-studio",
                seed: 7,
                metrics: { wallMs: 410, audioDurationMs: 3420, rtf: 0.12 },
              },
            },
            contentFingerprint: "fp-2",
            qcWarnings: [],
            createdAt: "2026-12-02T09:06:00Z",
          },
        ],
        alignedWords: [],
        waveformPeaks: makePeaks(2),
        hasQcWarnings: false,
        pronunciation: a2,
      },
      {
        id: "seg-003",
        index: 2,
        sectionTitle: "实测对比",
        speaker: "主持人",
        speakerColorIndex: 0,
        spokenText: raw3,
        displayText: a3.displayText,
        resolvedTtsText: a3.spokenText,
        directives: { emotion: "沉稳" },
        resolvedVoiceId: "host-lin",
        syncState: { kind: "upToDate" },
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
            contentFingerprint: "fp-3",
            qcWarnings: [{ lowWordCoverage: { ratio: 0.74 } }, { excessiveTailSilence: { ms: 820 } }],
            createdAt: "2026-12-02T09:08:00Z",
          },
        ],
        alignedWords: [],
        waveformPeaks: makePeaks(3),
        hasQcWarnings: true,
        pronunciation: a3,
      },
      {
        id: "seg-004",
        index: 3,
        sectionTitle: "实测对比",
        speaker: "嘉宾",
        speakerColorIndex: 1,
        spokenText: raw4,
        displayText: a4.displayText,
        resolvedTtsText: a4.spokenText,
        directives: {},
        resolvedVoiceId: "serena-studio",
        syncState: { kind: "missing" },
        selectedTakeId: null,
        takes: [],
        alignedWords: [],
        waveformPeaks: [],
        hasQcWarnings: false,
        pronunciation: a4,
      },
    ];

    return {
      projectDirectory: "~/Documents/TakeOne/ep-14-local-tts",
      config: {
        schemaVersion: 1,
        id: "ep-14-local-tts",
        name: "第 14 期 · 本地 AI 配音实测",
        defaultVoiceID: "host-lin",
        cast: {
          主持人: { voiceID: "host-lin" },
          嘉宾: { voiceID: "serena-studio" },
        },
        privateVoices: [],
        defaultPauseMs: 300,
        mastering: { enabled: true, trimSilence: true, fadeMs: 10, targetLUFS: -16 },
        createdAt: "2026-12-02T09:00:00Z",
        updatedAt: "2026-12-02T09:10:00Z",
      },
      rawScript: `# 开场引入\n\n主持人：${raw1} [停顿 400ms]\n\n嘉宾：${raw2} [停顿 300ms] [语速 1.06]\n\n# 实测对比\n\n主持人：${raw3} [情绪 沉稳]\n\n嘉宾：${raw4}\n`,
      cards,
      parseWarnings: [],
      unmappedSpeakers: [],
      readyCount: 3,
      pendingCount: 1,
      qcWarningCount: 1,
      estimatedTotalDurationMs: 12820,
      masterWavPath: null,
    };
  }

  private buildSecondarySnapshot(): WorkbenchSnapshot {
    const raw1 = "欢迎了解 TakeOne，跨平台运行在 macOS 与 Windows 的剧本级口播配音工作台。";
    const a1 = analyzePronunciationLocal(raw1, this.settings.pronunciation);
    return {
      projectDirectory: "~/Documents/TakeOne/takeone-launch",
      config: {
        schemaVersion: 1,
        id: "takeone-launch",
        name: "TakeOne 1.0 宣传片",
        defaultVoiceID: "serena-studio",
        cast: {},
        privateVoices: [],
        defaultPauseMs: 300,
        mastering: { enabled: true, trimSilence: true, fadeMs: 10, targetLUFS: -16 },
        createdAt: "2026-12-01T08:00:00Z",
        updatedAt: "2026-12-01T08:00:00Z",
      },
      rawScript: `# 产品发布\n\n${raw1}\n`,
      cards: [
        {
          id: "seg-001",
          index: 0,
          sectionTitle: "产品发布",
          speaker: null,
          speakerColorIndex: 0,
          spokenText: raw1,
          displayText: a1.displayText,
          resolvedTtsText: a1.spokenText,
          directives: {},
          resolvedVoiceId: "serena-studio",
          syncState: { kind: "missing" },
          selectedTakeId: null,
          takes: [],
          alignedWords: [],
          waveformPeaks: [],
          hasQcWarnings: false,
          pronunciation: a1,
        },
      ],
      parseWarnings: [],
      unmappedSpeakers: [],
      readyCount: 0,
      pendingCount: 1,
      qcWarningCount: 0,
      estimatedTotalDurationMs: 0,
      masterWavPath: null,
    };
  }

  private refreshPronunciationOnSnapshots() {
    for (const snap of Object.values(this.snapshots)) {
      for (const card of snap.cards) {
        const a = analyzePronunciationLocal(card.spokenText, this.settings.pronunciation);
        card.pronunciation = a;
        card.displayText = a.displayText;
        card.resolvedTtsText = a.spokenText;
      }
      snap.readyCount = snap.cards.filter((c) => c.syncState.kind === "upToDate").length;
      snap.pendingCount = snap.cards.length - snap.readyCount;
      snap.qcWarningCount = snap.cards.filter((c) => c.hasQcWarnings).length;
    }
  }

  async getBootstrapState(): Promise<BootstrapPayload> {
    this.refreshPronunciationOnSnapshots();
    return {
      projects: Object.values(this.snapshots).map((s) => ({
        id: s.config.id,
        name: s.config.name,
        directory: s.projectDirectory,
        isExternalBookmark: false,
        readyCount: s.readyCount,
        totalCount: s.cards.length,
        qcWarningCount: s.qcWarningCount,
        updatedAt: s.config.updatedAt,
      })),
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
    this.refreshPronunciationOnSnapshots();
    return structuredClone(this.snapshots[projectId] || Object.values(this.snapshots)[0]);
  }

  async createProject(params: { name: string; defaultVoiceId: string; initialScript?: string }) {
    const id = `proj-${Date.now()}`;
    const text = params.initialScript?.trim() || "欢迎来到新项目。";
    const a = analyzePronunciationLocal(text, this.settings.pronunciation);
    const snap: WorkbenchSnapshot = {
      projectDirectory: `~/Documents/TakeOne/${id}`,
      config: {
        schemaVersion: 1,
        id,
        name: params.name,
        defaultVoiceID: params.defaultVoiceId,
        cast: {},
        privateVoices: [],
        defaultPauseMs: 300,
        mastering: { enabled: true, trimSilence: true, fadeMs: 10, targetLUFS: -16 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      rawScript: `# 开场\n\n${text}\n`,
      cards: [
        {
          id: "seg-001",
          index: 0,
          sectionTitle: "开场",
          speaker: null,
          speakerColorIndex: 0,
          spokenText: text,
          displayText: a.displayText,
          resolvedTtsText: a.spokenText,
          directives: {},
          resolvedVoiceId: params.defaultVoiceId,
          syncState: { kind: "missing" },
          selectedTakeId: null,
          takes: [],
          alignedWords: [],
          waveformPeaks: [],
          hasQcWarnings: false,
          pronunciation: a,
        },
      ],
      parseWarnings: [],
      unmappedSpeakers: [],
      readyCount: 0,
      pendingCount: 1,
      qcWarningCount: 0,
      estimatedTotalDurationMs: 0,
      masterWavPath: null,
    };
    this.snapshots[id] = snap;
    return structuredClone(snap);
  }

  async mountExternalProject() {
    return this.loadProjectSnapshot("ep-14-local-tts");
  }
  async unmountExternalProject() {}

  async saveRawScript(projectId: string, rawScript: string) {
    const snap = this.snapshots[projectId];
    snap.rawScript = rawScript;
    return structuredClone(snap);
  }

  async updateSegment(params: {
    projectId: string;
    segmentId: string;
    speaker: string | null;
    spokenText: string;
    directives: SegmentDirectives;
  }) {
    const snap = this.snapshots[params.projectId];
    const card = snap.cards.find((c) => c.id === params.segmentId)!;
    const textChanged = card.spokenText !== params.spokenText;
    card.speaker = params.speaker;
    card.spokenText = params.spokenText;
    card.directives = params.directives;
    const a = analyzePronunciationLocal(params.spokenText, this.settings.pronunciation);
    card.pronunciation = a;
    card.displayText = a.displayText;
    card.resolvedTtsText = a.spokenText;
    if (textChanged && card.takes.length > 0) {
      card.syncState = { kind: "stale" };
    }
    this.refreshPronunciationOnSnapshots();
    return structuredClone(snap);
  }

  async addSegment(projectId: string, speaker: string | null, spokenText: string) {
    const snap = this.snapshots[projectId];
    const nextIdx = snap.cards.length;
    const a = analyzePronunciationLocal(spokenText, this.settings.pronunciation);
    snap.cards.push({
      id: `seg-${String(nextIdx + 1).padStart(3, "0")}`,
      index: nextIdx,
      sectionTitle: snap.cards[nextIdx - 1]?.sectionTitle ?? "新章节",
      speaker,
      speakerColorIndex: speaker ? 1 : 0,
      spokenText,
      displayText: a.displayText,
      resolvedTtsText: a.spokenText,
      directives: {},
      resolvedVoiceId: snap.config.defaultVoiceID,
      syncState: { kind: "missing" },
      selectedTakeId: null,
      takes: [],
      alignedWords: [],
      waveformPeaks: [],
      hasQcWarnings: false,
      pronunciation: a,
    });
    this.refreshPronunciationOnSnapshots();
    return structuredClone(snap);
  }

  async deleteSegment(projectId: string, segmentId: string) {
    const snap = this.snapshots[projectId];
    snap.cards = snap.cards.filter((c) => c.id !== segmentId);
    this.refreshPronunciationOnSnapshots();
    return structuredClone(snap);
  }

  async assignSpeaker(projectId: string, speaker: string | null, voiceId: string) {
    const snap = this.snapshots[projectId];
    if (speaker) {
      snap.config.cast[speaker] = { voiceID: voiceId };
    } else {
      snap.config.defaultVoiceID = voiceId;
    }
    for (const c of snap.cards) {
      if ((c.speaker ?? null) === speaker) c.resolvedVoiceId = voiceId;
    }
    return structuredClone(snap);
  }

  async selectTake(projectId: string, segmentId: string, takeId: string) {
    const snap = this.snapshots[projectId];
    const card = snap.cards.find((c) => c.id === segmentId)!;
    card.selectedTakeId = takeId;
    const take = card.takes.find((t) => t.id === takeId);
    card.hasQcWarnings = (take?.qcWarnings.length ?? 0) > 0;
    this.refreshPronunciationOnSnapshots();
    return structuredClone(snap);
  }

  async deleteTake(projectId: string, segmentId: string, takeId: string) {
    const snap = this.snapshots[projectId];
    const card = snap.cards.find((c) => c.id === segmentId)!;
    card.takes = card.takes.filter((t) => t.id !== takeId);
    if (card.selectedTakeId === takeId) {
      card.selectedTakeId = card.takes[card.takes.length - 1]?.id ?? null;
    }
    const nextTake = card.takes.find((t) => t.id === card.selectedTakeId) ?? null;
    card.hasQcWarnings = (nextTake?.qcWarnings.length ?? 0) > 0;
    if (!nextTake) {
      card.syncState = { kind: "missing" };
      card.waveformPeaks = [];
      card.alignedWords = [];
    }
    snap.readyCount = snap.cards.filter((c) => c.syncState.kind === "upToDate").length;
    snap.pendingCount = snap.cards.length - snap.readyCount;
    snap.qcWarningCount = snap.cards.filter((c) => c.hasQcWarnings).length;
    this.refreshPronunciationOnSnapshots();
    return structuredClone(snap);
  }

  async applyInlineOverride(
    projectId: string,
    segmentId: string,
    span: PronunciationSpan,
    newSpoken: string,
  ) {
    const snap = this.snapshots[projectId];
    const card = snap.cards.find((c) => c.id === segmentId)!;
    const updated =
      card.spokenText.slice(0, span.rawByteStart) +
      `[${span.display}|${newSpoken.trim()}]` +
      card.spokenText.slice(span.rawByteEnd);
    return this.updateSegment({
      projectId,
      segmentId,
      speaker: card.speaker ?? null,
      spokenText: updated,
      directives: card.directives,
    });
  }

  async removeInlineOverride(projectId: string, segmentId: string, span: PronunciationSpan) {
    const snap = this.snapshots[projectId];
    const card = snap.cards.find((c) => c.id === segmentId)!;
    const updated =
      card.spokenText.slice(0, span.rawByteStart) +
      span.display +
      card.spokenText.slice(span.rawByteEnd);
    return this.updateSegment({
      projectId,
      segmentId,
      speaker: card.speaker ?? null,
      spokenText: updated,
      directives: card.directives,
    });
  }

  async renderProject(projectId: string, onlySegmentId: string | null, forceRetake: boolean) {
    const snap = this.snapshots[projectId];
    for (const card of snap.cards) {
      if (onlySegmentId && card.id !== onlySegmentId) continue;
      if (!forceRetake && card.syncState.kind === "upToDate") continue;
      const nextId = `take-${String(card.takes.length + 1).padStart(2, "0")}`;
      card.takes.push({
        id: nextId,
        audioFile: `takes/${card.id}/${nextId}.wav`,
        durationMs: 3200,
        source: {
          synthesized: {
            modelID: "qwen3_tts_1_7b_base_q8_0",
            voiceID: card.resolvedVoiceId || "host-lin",
            seed: Math.floor(Math.random() * 9999),
            metrics: { wallMs: 380, audioDurationMs: 3200, rtf: 0.11 },
          },
        },
        contentFingerprint: "fp-new",
        qcWarnings: [],
        createdAt: new Date().toISOString(),
      });
      card.selectedTakeId = nextId;
      card.syncState = { kind: "upToDate" };
      card.hasQcWarnings = false;
      card.waveformPeaks = makePeaks(card.index + card.takes.length);
    }
    this.refreshPronunciationOnSnapshots();
    return structuredClone(snap);
  }

  async exportProject(projectId: string): Promise<ExportResult> {
    const snap = this.snapshots[projectId];
    snap.masterWavPath = `${snap.projectDirectory}/export/master.wav`;
    return {
      masterWavPath: snap.masterWavPath,
      srtPath: `${snap.projectDirectory}/export/captions.srt`,
      wordsJsonPath: `${snap.projectDirectory}/export/words.json`,
      timelineJsonPath: `${snap.projectDirectory}/export/timeline.json`,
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
      scope: "global",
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
  }) {
    const v: VoiceProfile = {
      id: params.id,
      displayName: params.displayName,
      source: {
        cloned: {
          referenceAudioFile: params.sourceAudioPath,
          referenceText: params.referenceText,
        },
      },
      scope: "global",
      defaultSpeed: 1,
      language: "zh",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.voices.push(v);
    return v;
  }

  async addDesignedVoice(params: { id: string; displayName: string; instruct: string }) {
    const v: VoiceProfile = {
      id: params.id,
      displayName: params.displayName,
      source: { designed: { instruct: params.instruct } },
      scope: "global",
      defaultSpeed: 1,
      language: "zh",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.voices.push(v);
    return v;
  }

  async freezeDesignedVoice(params: {
    sourceId: string;
    newId: string;
    displayName: string;
    sampleAudioPath: string;
    referenceText: string;
  }) {
    const v: VoiceProfile = {
      id: params.newId,
      displayName: params.displayName,
      source: {
        cloned: {
          referenceAudioFile: params.sampleAudioPath,
          referenceText: params.referenceText,
          frozenFromDesign: params.sourceId,
        },
      },
      scope: "global",
      defaultSpeed: 1,
      language: "zh",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.voices.push(v);
    return v;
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
    this.refreshPronunciationOnSnapshots();
    return structuredClone(this.settings);
  }

  async addPronunciationEntry(term: string, spoken: string, note?: string) {
    this.settings.pronunciation.entries.push({
      id: `entry-${Date.now()}`,
      term: term.trim(),
      spoken: spoken.trim(),
      note: note?.trim() || null,
    });
    this.refreshPronunciationOnSnapshots();
    return structuredClone(this.settings);
  }

  async deletePronunciationEntry(entryId: string) {
    this.settings.pronunciation.entries = this.settings.pronunciation.entries.filter(
      (e) => e.id !== entryId,
    );
    this.refreshPronunciationOnSnapshots();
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
}

export const backend: TakeOneBackend = isTauriRuntime()
  ? new TauriBackend()
  : new BrowserFixtureBackend();
