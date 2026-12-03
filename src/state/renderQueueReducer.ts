import type {
  ProjectRenderQueueState,
  RenderQueueItem,
  TakeQcDisplayStatus,
  TakeRecord,
} from "../types/takeone";

export type RenderQueueMap = Map<string, ProjectRenderQueueState>;

export type RenderQueueAction =
  | { type: "QUEUE_UPDATED"; state: ProjectRenderQueueState }
  | { type: "RUN_COMPLETED"; projectID: string; generation: number; error?: string | null };

export function renderQueueReducer(
  state: RenderQueueMap,
  action: RenderQueueAction,
): RenderQueueMap {
  if (action.type === "QUEUE_UPDATED") {
    const current = state.get(action.state.projectID);
    if (current && action.state.generation < current.generation) {
      return state;
    }
    const next = new Map(state);
    next.set(action.state.projectID, action.state);
    return next;
  }

  const current = state.get(action.projectID);
  if (current && action.generation < current.generation) {
    return state;
  }
  const next = new Map(state);
  if (!current) {
    if (!action.error) return state;
    next.set(action.projectID, {
      projectID: action.projectID,
      generation: action.generation,
      phase: "idle",
      items: [],
      completedTtsCount: 0,
      totalPlannedCount: 0,
      lastError: action.error,
    });
    return next;
  }
  next.set(action.projectID, {
    ...current,
    generation: Math.max(current.generation, action.generation),
    phase: "idle",
    items: [],
    lastError: action.error ?? current.lastError ?? null,
  });
  return next;
}

export function isProjectRendering(queue?: ProjectRenderQueueState): boolean {
  return Boolean(queue && queue.phase !== "idle");
}

export function getSegmentQueueItem(
  queue: ProjectRenderQueueState | undefined,
  segmentId: string,
): RenderQueueItem | null {
  return queue?.items.find((item) => item.segmentId === segmentId) ?? null;
}

export function deriveTakeQcStatus(
  take: TakeRecord | null,
  hasAlignerModel: boolean,
): TakeQcDisplayStatus {
  if (!take) return "passed";
  if (take.qcWarnings.length > 0) return "warning";
  if (hasAlignerModel && take.alignFile == null) return "pendingAlignment";
  return "passed";
}
