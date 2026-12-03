import type { VoiceDesignAuditionResult } from "../types/takeone";

export interface DesignCandidateTake {
  takeId: string;
  instruct: string;
  text: string;
  spokenText: string;
  language: string | null;
  speed: number;
  audioPath: string;
  durationMs: number;
  waveformPeaks: number[];
  seed: number;
}

export interface VoiceDesignWorkshopDraft {
  instruct?: string;
  language?: string;
  saveName?: string;
  text?: string;
}

export interface VoiceDesignWorkshopState {
  sessionSeq: number;
  instruct: string;
  text: string;
  language: string;
  speed: number;
  saveName: string;
  referenceText: string;
  candidates: DesignCandidateTake[];
  selectedTakeId: string | null;
  generation: { status: "idle" | "pending" } | { status: "error"; message: string };
  playback: { status: "idle" } | { status: "playing"; takeId: string; progress: number };
  saving: { status: "idle" | "pending" } | { status: "error"; message: string };
}

export type VoiceDesignWorkshopAction =
  | { type: "RESET_SESSION"; initial?: VoiceDesignWorkshopDraft; defaultText: string }
  | { type: "SET_INSTRUCT"; instruct: string }
  | { type: "SET_TEXT"; text: string }
  | { type: "SET_LANGUAGE"; language: string }
  | { type: "SET_SPEED"; speed: number }
  | { type: "SET_SAVE_NAME"; saveName: string }
  | { type: "SET_REFERENCE_TEXT"; referenceText: string }
  | { type: "GENERATION_STARTED" }
  | {
      type: "GENERATION_SUCCEEDED";
      sessionSeq: number;
      takeId: string;
      result: VoiceDesignAuditionResult;
    }
  | { type: "GENERATION_FAILED"; sessionSeq: number; message: string }
  | { type: "SELECT_TAKE"; takeId: string }
  | { type: "REMOVE_TAKE"; takeId: string }
  | { type: "PLAYBACK_STARTED"; takeId: string; progress?: number }
  | { type: "PLAYBACK_PROGRESS"; takeId: string; progress: number }
  | { type: "PLAYBACK_STOPPED" }
  | { type: "SAVE_STARTED" }
  | { type: "SAVE_FAILED"; message: string }
  | { type: "SAVE_SUCCEEDED" };

export function createInitialWorkshopState(
  initial: VoiceDesignWorkshopDraft | undefined,
  defaultText: string,
  sessionSeq = 1,
): VoiceDesignWorkshopState {
  return {
    sessionSeq,
    instruct: initial?.instruct ?? "",
    text: initial?.text ?? defaultText,
    language: initial?.language ?? "zh",
    speed: 1.0,
    saveName: initial?.saveName ?? "",
    referenceText: "",
    candidates: [],
    selectedTakeId: null,
    generation: { status: "idle" },
    playback: { status: "idle" },
    saving: { status: "idle" },
  };
}

export function voiceDesignWorkshopReducer(
  state: VoiceDesignWorkshopState,
  action: VoiceDesignWorkshopAction,
): VoiceDesignWorkshopState {
  switch (action.type) {
    case "RESET_SESSION":
      return createInitialWorkshopState(action.initial, action.defaultText, state.sessionSeq + 1);
    case "SET_INSTRUCT":
      return { ...state, instruct: action.instruct };
    case "SET_TEXT":
      return { ...state, text: action.text };
    case "SET_LANGUAGE":
      return { ...state, language: action.language };
    case "SET_SPEED":
      return { ...state, speed: action.speed };
    case "SET_SAVE_NAME":
      return { ...state, saveName: action.saveName };
    case "SET_REFERENCE_TEXT":
      return { ...state, referenceText: action.referenceText };
    case "GENERATION_STARTED":
      return { ...state, generation: { status: "pending" }, saving: { status: "idle" } };
    case "GENERATION_SUCCEEDED": {
      if (action.sessionSeq !== state.sessionSeq) return state;
      const take: DesignCandidateTake = {
        takeId: action.takeId,
        instruct: action.result.instruct,
        text: action.result.text,
        spokenText: action.result.spokenText,
        language: action.result.language ?? null,
        speed: action.result.speed,
        audioPath: action.result.audioPath,
        durationMs: action.result.durationMs,
        waveformPeaks: action.result.waveformPeaks,
        seed: action.result.seed,
      };
      return {
        ...state,
        candidates: [...state.candidates, take],
        selectedTakeId: take.takeId,
        referenceText: take.spokenText || take.text,
        generation: { status: "idle" },
      };
    }
    case "GENERATION_FAILED": {
      if (action.sessionSeq !== state.sessionSeq) return state;
      return { ...state, generation: { status: "error", message: action.message } };
    }
    case "SELECT_TAKE": {
      const target = state.candidates.find((c) => c.takeId === action.takeId);
      if (!target) return state;
      return {
        ...state,
        selectedTakeId: target.takeId,
        referenceText: target.spokenText || target.text,
      };
    }
    case "REMOVE_TAKE": {
      const idx = state.candidates.findIndex((c) => c.takeId === action.takeId);
      if (idx === -1) return state;
      const nextCandidates = state.candidates.filter((c) => c.takeId !== action.takeId);
      const nextPlayback =
        state.playback.status === "playing" && state.playback.takeId === action.takeId
          ? ({ status: "idle" } as const)
          : state.playback;
      if (state.selectedTakeId !== action.takeId) {
        return {
          ...state,
          candidates: nextCandidates,
          playback: nextPlayback,
        };
      }
      const nextSelected =
        nextCandidates[Math.min(idx, nextCandidates.length - 1)] ?? null;
      return {
        ...state,
        candidates: nextCandidates,
        selectedTakeId: nextSelected?.takeId ?? null,
        referenceText: nextSelected ? nextSelected.spokenText || nextSelected.text : "",
        playback: nextPlayback,
      };
    }
    case "PLAYBACK_STARTED":
      return {
        ...state,
        playback: { status: "playing", takeId: action.takeId, progress: action.progress ?? 0 },
      };
    case "PLAYBACK_PROGRESS":
      if (state.playback.status !== "playing" || state.playback.takeId !== action.takeId) {
        return state;
      }
      return {
        ...state,
        playback: { status: "playing", takeId: action.takeId, progress: action.progress },
      };
    case "PLAYBACK_STOPPED":
      return { ...state, playback: { status: "idle" } };
    case "SAVE_STARTED":
      return { ...state, saving: { status: "pending" } };
    case "SAVE_FAILED":
      return { ...state, saving: { status: "error", message: action.message } };
    case "SAVE_SUCCEEDED":
      return { ...state, saving: { status: "idle" } };
  }
}
