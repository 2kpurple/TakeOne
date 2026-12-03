use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex as StdMutex, RwLock as StdRwLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{broadcast, mpsc, oneshot, Mutex, RwLock};

use crate::domain::{CoreError, CoreResult};
use crate::engine::AudioInferenceClient;
use crate::store::models::ModelStore;
use crate::store::paths::TakeOnePaths;
use crate::store::projects::{
    PendingAlignmentTask, PlannedRenderTask, ProjectOrchestrator, ProjectStore, WorkbenchSnapshot,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QueueItemStage {
    Tts,
    Align,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QueueItemStatus {
    Queued,
    Synthesizing,
    Aligning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectQueuePhase {
    Idle,
    Synthesizing,
    Aligning,
    Stopping,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderQueueItem {
    pub segment_id: String,
    pub speaker: String,
    pub preview_text: String,
    pub stage: QueueItemStage,
    pub status: QueueItemStatus,
    pub started_at_ms: Option<i64>,
    pub cancellable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRenderQueueState {
    #[serde(rename = "projectID")]
    pub project_id: String,
    pub generation: u64,
    pub phase: ProjectQueuePhase,
    pub items: Vec<RenderQueueItem>,
    pub completed_tts_count: usize,
    pub total_planned_count: usize,
    pub last_error: Option<String>,
}

impl ProjectRenderQueueState {
    fn idle(project_id: impl Into<String>) -> Self {
        Self {
            project_id: project_id.into(),
            generation: 0,
            phase: ProjectQueuePhase::Idle,
            items: Vec::new(),
            completed_tts_count: 0,
            total_planned_count: 0,
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueRenderResult {
    pub queue: ProjectRenderQueueState,
    pub enqueued_segment_ids: Vec<String>,
    pub skipped_unmapped_speakers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum RenderQueueEvent {
    QueueUpdated {
        state: ProjectRenderQueueState,
    },
    SnapshotUpdated {
        #[serde(rename = "projectID")]
        project_id: String,
        generation: u64,
        snapshot: Box<WorkbenchSnapshot>,
    },
    RunCompleted {
        #[serde(rename = "projectID")]
        project_id: String,
        generation: u64,
        skipped_unmapped_speakers: Vec<String>,
        stopped_by_user: bool,
        error: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "mode")]
pub enum RenderEnqueueMode {
    BatchIncremental,
    SingleSegment {
        segment_id: String,
        force_retake: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MutationScope {
    SegmentContent { segment_id: String },
    ProjectStructural,
}

enum ActorCommand {
    Enqueue {
        project_id: String,
        mode: RenderEnqueueMode,
        tasks: Vec<PlannedRenderTask>,
        skipped_unmapped_speakers: Vec<String>,
        reply: oneshot::Sender<CoreResult<EnqueueRenderResult>>,
    },
    CancelQueuedSegment {
        project_id: String,
        segment_id: String,
        reply: oneshot::Sender<CoreResult<ProjectRenderQueueState>>,
    },
    StopProject {
        project_id: String,
        reply: oneshot::Sender<CoreResult<ProjectRenderQueueState>>,
    },
    GetProjectState {
        project_id: String,
        reply: oneshot::Sender<ProjectRenderQueueState>,
    },
    AssertMutationAllowed {
        project_id: String,
        scope: MutationScope,
        reply: oneshot::Sender<CoreResult<()>>,
    },
}

struct TtsStepOutcome {
    align_item: Option<PendingAlignmentTask>,
    snapshot: Option<WorkbenchSnapshot>,
}

struct AlignStepOutcome {
    snapshot: Option<WorkbenchSnapshot>,
}

enum StepDone {
    Tts {
        project_id: String,
        generation: u64,
        result: Box<Result<TtsStepOutcome, String>>,
    },
    Align {
        project_id: String,
        generation: u64,
        result: Box<Result<AlignStepOutcome, String>>,
    },
}

struct QueuedTtsItem {
    task: PlannedRenderTask,
    preview_text: String,
}

struct ActiveTtsItem {
    task: PlannedRenderTask,
    preview_text: String,
    started_at_ms: i64,
}

struct QueuedAlignItem {
    item: PendingAlignmentTask,
    speaker: String,
    preview_text: String,
}

struct ActiveAlignItem {
    item: PendingAlignmentTask,
    speaker: String,
    preview_text: String,
    started_at_ms: i64,
}

struct ProjectRuntime {
    project_id: String,
    generation: u64,
    phase: ProjectQueuePhase,
    tts_queue: VecDeque<QueuedTtsItem>,
    active_tts: Option<ActiveTtsItem>,
    align_queue: VecDeque<QueuedAlignItem>,
    active_align: Option<ActiveAlignItem>,
    completed_tts_count: usize,
    total_planned_count: usize,
    skipped_unmapped_speakers: Vec<String>,
    stop_requested: bool,
    last_error: Option<String>,
}

impl ProjectRuntime {
    fn new(project_id: String) -> Self {
        Self {
            project_id,
            generation: 0,
            phase: ProjectQueuePhase::Idle,
            tts_queue: VecDeque::new(),
            active_tts: None,
            align_queue: VecDeque::new(),
            active_align: None,
            completed_tts_count: 0,
            total_planned_count: 0,
            skipped_unmapped_speakers: Vec::new(),
            stop_requested: false,
            last_error: None,
        }
    }

    fn is_segment_queued_or_active(&self, segment_id: &str) -> bool {
        self.active_tts
            .as_ref()
            .is_some_and(|item| item.task.seg.id == segment_id)
            || self
                .active_align
                .as_ref()
                .is_some_and(|item| item.item.segment_id == segment_id)
            || self
                .tts_queue
                .iter()
                .any(|item| item.task.seg.id == segment_id)
            || self
                .align_queue
                .iter()
                .any(|item| item.item.segment_id == segment_id)
    }

    fn is_segment_active_or_aligning(&self, segment_id: &str) -> bool {
        self.active_tts
            .as_ref()
            .is_some_and(|item| item.task.seg.id == segment_id)
            || self
                .active_align
                .as_ref()
                .is_some_and(|item| item.item.segment_id == segment_id)
            || self
                .align_queue
                .iter()
                .any(|item| item.item.segment_id == segment_id)
    }

    fn has_any_work(&self) -> bool {
        self.active_tts.is_some()
            || self.active_align.is_some()
            || !self.tts_queue.is_empty()
            || !self.align_queue.is_empty()
    }

    fn insert_tts_bucketed(&mut self, item: QueuedTtsItem) {
        if matches!(self.phase, ProjectQueuePhase::Aligning) {
            self.tts_queue.push_back(item);
            return;
        }

        let ck = &item.task.checkpoint_key;
        let speaker = &item.task.seg.speaker;
        if let Some(pos) = self
            .tts_queue
            .iter()
            .rposition(|q| &q.task.checkpoint_key == ck && &q.task.seg.speaker == speaker)
        {
            self.tts_queue.insert(pos + 1, item);
            return;
        }
        if let Some(pos) = self
            .tts_queue
            .iter()
            .rposition(|q| &q.task.checkpoint_key == ck)
        {
            self.tts_queue.insert(pos + 1, item);
            return;
        }
        if self
            .active_tts
            .as_ref()
            .is_some_and(|active| &active.task.checkpoint_key == ck)
        {
            self.tts_queue.push_front(item);
            return;
        }
        self.tts_queue.push_back(item);
    }

    fn to_dto(&self) -> ProjectRenderQueueState {
        let mut items = Vec::new();
        if let Some(active) = &self.active_tts {
            items.push(RenderQueueItem {
                segment_id: active.task.seg.id.clone(),
                speaker: active.task.seg.speaker.clone(),
                preview_text: active.preview_text.clone(),
                stage: QueueItemStage::Tts,
                status: QueueItemStatus::Synthesizing,
                started_at_ms: Some(active.started_at_ms),
                cancellable: false,
            });
        }
        if let Some(active) = &self.active_align {
            items.push(RenderQueueItem {
                segment_id: active.item.segment_id.clone(),
                speaker: active.speaker.clone(),
                preview_text: active.preview_text.clone(),
                stage: QueueItemStage::Align,
                status: QueueItemStatus::Aligning,
                started_at_ms: Some(active.started_at_ms),
                cancellable: false,
            });
        }

        let push_tts_queued = |items: &mut Vec<RenderQueueItem>, queue: &VecDeque<QueuedTtsItem>| {
            for q in queue {
                items.push(RenderQueueItem {
                    segment_id: q.task.seg.id.clone(),
                    speaker: q.task.seg.speaker.clone(),
                    preview_text: q.preview_text.clone(),
                    stage: QueueItemStage::Tts,
                    status: QueueItemStatus::Queued,
                    started_at_ms: None,
                    cancellable: true,
                });
            }
        };
        let push_align_queued =
            |items: &mut Vec<RenderQueueItem>, queue: &VecDeque<QueuedAlignItem>| {
                for q in queue {
                    items.push(RenderQueueItem {
                        segment_id: q.item.segment_id.clone(),
                        speaker: q.speaker.clone(),
                        preview_text: q.preview_text.clone(),
                        stage: QueueItemStage::Align,
                        status: QueueItemStatus::Queued,
                        started_at_ms: None,
                        cancellable: false,
                    });
                }
            };

        if matches!(
            self.phase,
            ProjectQueuePhase::Aligning | ProjectQueuePhase::Stopping
        ) {
            push_align_queued(&mut items, &self.align_queue);
            push_tts_queued(&mut items, &self.tts_queue);
        } else {
            push_tts_queued(&mut items, &self.tts_queue);
            push_align_queued(&mut items, &self.align_queue);
        }

        ProjectRenderQueueState {
            project_id: self.project_id.clone(),
            generation: self.generation,
            phase: self.phase,
            items,
            completed_tts_count: self.completed_tts_count,
            total_planned_count: self.total_planned_count,
            last_error: self.last_error.clone(),
        }
    }
}

pub struct RenderQueueCoordinator<C: AudioInferenceClient + 'static> {
    paths: Arc<RwLock<TakeOnePaths>>,
    client: Arc<C>,
    cmd_tx: mpsc::UnboundedSender<ActorCommand>,
    pending_rx: StdMutex<Option<mpsc::UnboundedReceiver<ActorCommand>>>,
    events_tx: broadcast::Sender<RenderQueueEvent>,
    busy_projects: Arc<StdRwLock<HashSet<String>>>,
    io_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
}

impl<C: AudioInferenceClient + 'static> RenderQueueCoordinator<C> {
    pub fn new(paths: Arc<RwLock<TakeOnePaths>>, client: Arc<C>) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (events_tx, _) = broadcast::channel(256);
        let coordinator = Self {
            paths,
            client,
            cmd_tx,
            pending_rx: StdMutex::new(Some(cmd_rx)),
            events_tx,
            busy_projects: Arc::new(StdRwLock::new(HashSet::new())),
            io_locks: Arc::new(Mutex::new(HashMap::new())),
        };
        if tokio::runtime::Handle::try_current().is_ok() {
            coordinator.ensure_started();
        }
        coordinator
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<RenderQueueEvent> {
        self.events_tx.subscribe()
    }

    pub fn is_project_busy(&self, project_id: &str) -> bool {
        self.busy_projects
            .read()
            .map(|set| set.contains(project_id))
            .unwrap_or(false)
    }

    pub async fn get_project_state(&self, project_id: &str) -> ProjectRenderQueueState {
        self.ensure_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ActorCommand::GetProjectState {
                project_id: project_id.to_string(),
                reply: reply_tx,
            })
            .is_err()
        {
            return ProjectRenderQueueState::idle(project_id);
        }
        reply_rx
            .await
            .unwrap_or_else(|_| ProjectRenderQueueState::idle(project_id))
    }

    pub async fn enqueue(
        &self,
        project_dir: &Path,
        mode: RenderEnqueueMode,
    ) -> CoreResult<EnqueueRenderResult> {
        self.ensure_started();
        let initial_paths = self.paths.read().await.clone();
        let config = ProjectStore::new(initial_paths).load_config(project_dir)?;
        let project_id = config.id;

        let io_lock = self.project_io_lock(&project_id).await;
        let _io_guard = io_lock.lock().await;

        let paths = self.paths.read().await.clone();
        let settings = TakeOnePaths::load_settings(&paths.settings_file);
        let models = ModelStore::new(paths.clone()).resolve_installed_models();
        let orch = ProjectOrchestrator::new(paths);

        let (only_segment_id, force_retake) = match &mode {
            RenderEnqueueMode::BatchIncremental => (None, false),
            RenderEnqueueMode::SingleSegment {
                segment_id,
                force_retake,
            } => (Some(segment_id.as_str()), *force_retake),
        };
        let plan = orch.plan_render_tasks(
            project_dir,
            &models,
            &settings.pronunciation,
            only_segment_id,
            force_retake,
        )?;

        let (reply_tx, reply_rx) = oneshot::channel();
        self.cmd_tx
            .send(ActorCommand::Enqueue {
                project_id: plan.project_id,
                mode,
                tasks: plan.tasks,
                skipped_unmapped_speakers: plan.skipped_unmapped_speakers,
                reply: reply_tx,
            })
            .map_err(|_| CoreError::Engine("渲染队列调度器已停止".into()))?;
        reply_rx
            .await
            .map_err(|_| CoreError::Engine("渲染队列响应通道已关闭".into()))?
    }

    pub async fn cancel_queued_segment(
        &self,
        project_id: &str,
        segment_id: &str,
    ) -> CoreResult<ProjectRenderQueueState> {
        self.ensure_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        self.cmd_tx
            .send(ActorCommand::CancelQueuedSegment {
                project_id: project_id.to_string(),
                segment_id: segment_id.to_string(),
                reply: reply_tx,
            })
            .map_err(|_| CoreError::Engine("渲染队列调度器已停止".into()))?;
        reply_rx
            .await
            .map_err(|_| CoreError::Engine("渲染队列响应通道已关闭".into()))?
    }

    pub async fn stop_project(&self, project_id: &str) -> CoreResult<ProjectRenderQueueState> {
        self.ensure_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        self.cmd_tx
            .send(ActorCommand::StopProject {
                project_id: project_id.to_string(),
                reply: reply_tx,
            })
            .map_err(|_| CoreError::Engine("渲染队列调度器已停止".into()))?;
        reply_rx
            .await
            .map_err(|_| CoreError::Engine("渲染队列响应通道已关闭".into()))?
    }

    pub async fn assert_mutation_allowed(
        &self,
        project_id: &str,
        scope: &MutationScope,
    ) -> CoreResult<()> {
        self.ensure_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        self.cmd_tx
            .send(ActorCommand::AssertMutationAllowed {
                project_id: project_id.to_string(),
                scope: scope.clone(),
                reply: reply_tx,
            })
            .map_err(|_| CoreError::Engine("渲染队列调度器已停止".into()))?;
        reply_rx
            .await
            .map_err(|_| CoreError::Engine("渲染队列响应通道已关闭".into()))?
    }

    pub async fn run_guarded<F, R>(
        &self,
        project_id: &str,
        scope: MutationScope,
        op: F,
    ) -> CoreResult<R>
    where
        F: FnOnce() -> CoreResult<R>,
    {
        let io_lock = self.project_io_lock(project_id).await;
        let _io_guard = io_lock.lock().await;
        self.assert_mutation_allowed(project_id, &scope).await?;
        op()
    }

    fn ensure_started(&self) {
        let mut rx_guard = self.pending_rx.lock().unwrap();
        if let Some(cmd_rx) = rx_guard.take() {
            let (step_done_tx, step_done_rx) = mpsc::unbounded_channel();
            let actor = CoordinatorActor {
                paths: Arc::clone(&self.paths),
                client: Arc::clone(&self.client),
                cmd_rx,
                step_done_tx,
                step_done_rx,
                events_tx: self.events_tx.clone(),
                busy_projects: Arc::clone(&self.busy_projects),
                projects: HashMap::new(),
                project_order: VecDeque::new(),
                in_flight: false,
            };
            tokio::spawn(actor.run());
        }
    }

    async fn project_io_lock(&self, project_id: &str) -> Arc<Mutex<()>> {
        let mut guard = self.io_locks.lock().await;
        guard
            .entry(project_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }
}

struct CoordinatorActor<C: AudioInferenceClient + 'static> {
    paths: Arc<RwLock<TakeOnePaths>>,
    client: Arc<C>,
    cmd_rx: mpsc::UnboundedReceiver<ActorCommand>,
    step_done_tx: mpsc::UnboundedSender<StepDone>,
    step_done_rx: mpsc::UnboundedReceiver<StepDone>,
    events_tx: broadcast::Sender<RenderQueueEvent>,
    busy_projects: Arc<StdRwLock<HashSet<String>>>,
    projects: HashMap<String, ProjectRuntime>,
    project_order: VecDeque<String>,
    in_flight: bool,
}

impl<C: AudioInferenceClient + 'static> CoordinatorActor<C> {
    async fn run(mut self) {
        loop {
            tokio::select! {
                maybe_cmd = self.cmd_rx.recv() => {
                    match maybe_cmd {
                        Some(cmd) => self.handle_command(cmd),
                        None => break,
                    }
                }
                maybe_done = self.step_done_rx.recv() => {
                    if let Some(done) = maybe_done {
                        self.handle_step_done(done);
                    }
                }
            }
        }
    }

    fn handle_command(&mut self, cmd: ActorCommand) {
        match cmd {
            ActorCommand::Enqueue {
                project_id,
                mode,
                tasks,
                skipped_unmapped_speakers,
                reply,
            } => {
                let res = self.handle_enqueue(
                    project_id,
                    mode,
                    tasks,
                    skipped_unmapped_speakers,
                );
                let _ = reply.send(res);
            }
            ActorCommand::CancelQueuedSegment {
                project_id,
                segment_id,
                reply,
            } => {
                let res = self.handle_cancel_queued_segment(&project_id, &segment_id);
                let _ = reply.send(res);
            }
            ActorCommand::StopProject { project_id, reply } => {
                let res = self.handle_stop_project(&project_id);
                let _ = reply.send(res);
            }
            ActorCommand::GetProjectState { project_id, reply } => {
                let state = self
                    .projects
                    .get(&project_id)
                    .map(ProjectRuntime::to_dto)
                    .unwrap_or_else(|| ProjectRenderQueueState::idle(project_id));
                let _ = reply.send(state);
            }
            ActorCommand::AssertMutationAllowed {
                project_id,
                scope,
                reply,
            } => {
                let res = self.check_mutation_allowed(&project_id, &scope);
                let _ = reply.send(res);
            }
        }
    }

    fn handle_enqueue(
        &mut self,
        project_id: String,
        mode: RenderEnqueueMode,
        tasks: Vec<PlannedRenderTask>,
        skipped_unmapped_speakers: Vec<String>,
    ) -> CoreResult<EnqueueRenderResult> {
        let project = self
            .projects
            .entry(project_id.clone())
            .or_insert_with(|| ProjectRuntime::new(project_id.clone()));

        if project.phase != ProjectQueuePhase::Idle {
            match &mode {
                RenderEnqueueMode::BatchIncremental => {
                    return Err(CoreError::RenderLocked(
                        "当前项目正在配音中，请等待完成或停止队列".into(),
                    ));
                }
                RenderEnqueueMode::SingleSegment { segment_id, .. } => {
                    if project.phase == ProjectQueuePhase::Stopping {
                        return Err(CoreError::RenderLocked(
                            "当前队列正在停止中，请等待对齐完成后再试".into(),
                        ));
                    }
                    if project.is_segment_queued_or_active(segment_id) {
                        return Err(CoreError::RenderLocked("该段落已在配音队列中".into()));
                    }
                }
            }
        }

        if tasks.is_empty() {
            return Ok(EnqueueRenderResult {
                queue: project.to_dto(),
                enqueued_segment_ids: Vec::new(),
                skipped_unmapped_speakers,
            });
        }

        let enqueued_segment_ids: Vec<String> = tasks.iter().map(|t| t.seg.id.clone()).collect();
        let was_idle = project.phase == ProjectQueuePhase::Idle;
        if was_idle {
            project.generation += 1;
            project.phase = ProjectQueuePhase::Synthesizing;
            project.tts_queue.clear();
            project.active_tts = None;
            project.align_queue.clear();
            project.active_align = None;
            project.completed_tts_count = 0;
            project.total_planned_count = tasks.len();
            project.skipped_unmapped_speakers = skipped_unmapped_speakers.clone();
            project.stop_requested = false;
            project.last_error = None;
            for task in tasks {
                let preview_text = preview_text_for(&task.seg.display_text);
                project.tts_queue.push_back(QueuedTtsItem { task, preview_text });
            }
        } else {
            project.total_planned_count += tasks.len();
            for task in tasks {
                let preview_text = preview_text_for(&task.seg.display_text);
                project.insert_tts_bucketed(QueuedTtsItem { task, preview_text });
            }
        }

        let dto = project.to_dto();
        if was_idle {
            self.set_project_busy(&project_id, true);
            if !self.project_order.iter().any(|id| id == &project_id) {
                self.project_order.push_back(project_id.clone());
            }
        }
        let _ = self
            .events_tx
            .send(RenderQueueEvent::QueueUpdated { state: dto.clone() });

        self.schedule_next_step();

        let latest_dto = self
            .projects
            .get(&project_id)
            .map(ProjectRuntime::to_dto)
            .unwrap_or(dto);
        Ok(EnqueueRenderResult {
            queue: latest_dto,
            enqueued_segment_ids,
            skipped_unmapped_speakers,
        })
    }

    fn handle_cancel_queued_segment(
        &mut self,
        project_id: &str,
        segment_id: &str,
    ) -> CoreResult<ProjectRenderQueueState> {
        let Some(project) = self.projects.get_mut(project_id) else {
            return Err(CoreError::RenderLocked("该段落当前不在排队中".into()));
        };

        if let Some(pos) = project
            .tts_queue
            .iter()
            .position(|item| item.task.seg.id == segment_id)
        {
            project.tts_queue.remove(pos);
            project.total_planned_count = project.total_planned_count.saturating_sub(1);
            if !project.has_any_work() {
                let dto = self.finish_project(project_id, true);
                self.schedule_next_step();
                return Ok(dto);
            }
            let dto = project.to_dto();
            let _ = self
                .events_tx
                .send(RenderQueueEvent::QueueUpdated { state: dto.clone() });
            return Ok(dto);
        }

        if project.is_segment_active_or_aligning(segment_id) {
            return Err(CoreError::RenderLocked(
                "当前段落正在合成或待对齐，请使用停止队列".into(),
            ));
        }

        Err(CoreError::RenderLocked("该段落当前不在排队中".into()))
    }

    fn handle_stop_project(&mut self, project_id: &str) -> CoreResult<ProjectRenderQueueState> {
        let Some(project) = self.projects.get_mut(project_id) else {
            return Ok(ProjectRenderQueueState::idle(project_id));
        };
        if project.phase == ProjectQueuePhase::Idle {
            return Ok(project.to_dto());
        }

        let dropped = project.tts_queue.len();
        project.tts_queue.clear();
        project.total_planned_count = project.total_planned_count.saturating_sub(dropped);
        project.stop_requested = true;
        project.phase = ProjectQueuePhase::Stopping;

        if !project.has_any_work() {
            let dto = self.finish_project(project_id, true);
            self.schedule_next_step();
            return Ok(dto);
        }

        let dto = project.to_dto();
        let _ = self
            .events_tx
            .send(RenderQueueEvent::QueueUpdated { state: dto.clone() });
        Ok(dto)
    }

    fn check_mutation_allowed(&self, project_id: &str, scope: &MutationScope) -> CoreResult<()> {
        let Some(project) = self.projects.get(project_id) else {
            return Ok(());
        };
        if project.phase == ProjectQueuePhase::Idle {
            return Ok(());
        }
        match scope {
            MutationScope::SegmentContent { segment_id } => {
                if project.is_segment_queued_or_active(segment_id) {
                    Err(CoreError::RenderLocked(
                        "该段落正在排队或合成中，请先取消排队或停止队列".into(),
                    ))
                } else {
                    Ok(())
                }
            }
            MutationScope::ProjectStructural => Err(CoreError::RenderLocked(
                "当前项目有配音任务进行中，请等待完成或停止队列后再修改结构".into(),
            )),
        }
    }

    fn handle_step_done(&mut self, done: StepDone) {
        self.in_flight = false;
        match done {
            StepDone::Tts {
                project_id,
                generation,
                result,
            } => {
                if let Some(project) = self.projects.get_mut(&project_id) {
                    if project.generation != generation {
                        self.schedule_next_step();
                        return;
                    }
                    let active = project.active_tts.take();
                    match *result {
                        Ok(outcome) => {
                            project.completed_tts_count += 1;
                            if let (Some(active_item), Some(align_item)) =
                                (active, outcome.align_item)
                            {
                                project.align_queue.push_back(QueuedAlignItem {
                                    item: align_item,
                                    speaker: active_item.task.seg.speaker,
                                    preview_text: active_item.preview_text,
                                });
                            }
                            if let Some(mut snapshot) = outcome.snapshot {
                                snapshot.skipped_unmapped_speakers =
                                    project.skipped_unmapped_speakers.clone();
                                let _ = self.events_tx.send(RenderQueueEvent::SnapshotUpdated {
                                    project_id: project_id.clone(),
                                    generation,
                                    snapshot: Box::new(snapshot),
                                });
                            }
                            if project.stop_requested {
                                project.phase = ProjectQueuePhase::Stopping;
                            }
                        }
                        Err(err_msg) => {
                            project.last_error = Some(err_msg);
                            let dropped = project.tts_queue.len();
                            project.tts_queue.clear();
                            project.total_planned_count =
                                project.total_planned_count.saturating_sub(dropped);
                        }
                    }
                }
            }
            StepDone::Align {
                project_id,
                generation,
                result,
            } => {
                if let Some(project) = self.projects.get_mut(&project_id) {
                    if project.generation != generation {
                        self.schedule_next_step();
                        return;
                    }
                    project.active_align.take();
                    match *result {
                        Ok(outcome) => {
                            if let Some(mut snapshot) = outcome.snapshot {
                                snapshot.skipped_unmapped_speakers =
                                    project.skipped_unmapped_speakers.clone();
                                let _ = self.events_tx.send(RenderQueueEvent::SnapshotUpdated {
                                    project_id: project_id.clone(),
                                    generation,
                                    snapshot: Box::new(snapshot),
                                });
                            }
                        }
                        Err(err_msg) => {
                            if project.last_error.is_none() {
                                project.last_error = Some(err_msg);
                            }
                        }
                    }
                }
            }
        }
        self.schedule_next_step();
    }

    fn schedule_next_step(&mut self) {
        if self.in_flight {
            return;
        }

        while let Some(project_id) = self.project_order.front().cloned() {
            let Some(project) = self.projects.get_mut(&project_id) else {
                self.project_order.pop_front();
                continue;
            };

            match project.phase {
                ProjectQueuePhase::Idle => {
                    self.project_order.pop_front();
                }
                ProjectQueuePhase::Synthesizing => {
                    if let Some(next_tts) = project.tts_queue.pop_front() {
                        self.dispatch_tts(project_id, next_tts);
                        return;
                    }
                    if let Some(next_align) = project.align_queue.pop_front() {
                        project.phase = ProjectQueuePhase::Aligning;
                        self.dispatch_align(project_id, next_align);
                        return;
                    }
                    let stopped = project.stop_requested;
                    self.finish_project(&project_id, stopped);
                }
                ProjectQueuePhase::Aligning => {
                    if let Some(next_align) = project.align_queue.pop_front() {
                        self.dispatch_align(project_id, next_align);
                        return;
                    }
                    if !project.stop_requested && !project.tts_queue.is_empty() {
                        project.phase = ProjectQueuePhase::Synthesizing;
                        if let Some(next_tts) = project.tts_queue.pop_front() {
                            self.dispatch_tts(project_id, next_tts);
                            return;
                        }
                    }
                    let stopped = project.stop_requested;
                    self.finish_project(&project_id, stopped);
                }
                ProjectQueuePhase::Stopping => {
                    if let Some(next_align) = project.align_queue.pop_front() {
                        self.dispatch_align(project_id, next_align);
                        return;
                    }
                    self.finish_project(&project_id, true);
                }
            }
        }
    }

    fn dispatch_tts(&mut self, project_id: String, queued: QueuedTtsItem) {
        let generation = {
            let project = self.projects.get_mut(&project_id).expect("project exists");
            project.active_tts = Some(ActiveTtsItem {
                task: queued.task.clone(),
                preview_text: queued.preview_text,
                started_at_ms: now_ms(),
            });
            let dto = project.to_dto();
            let _ = self
                .events_tx
                .send(RenderQueueEvent::QueueUpdated { state: dto });
            project.generation
        };

        self.in_flight = true;
        let paths = Arc::clone(&self.paths);
        let client = Arc::clone(&self.client);
        let step_done_tx = self.step_done_tx.clone();
        let task = queued.task;

        tokio::spawn(async move {
            let paths_snapshot = paths.read().await.clone();
            let settings = TakeOnePaths::load_settings(&paths_snapshot.settings_file);
            let models = ModelStore::new(paths_snapshot.clone()).resolve_installed_models();
            let orch = ProjectOrchestrator::new(paths_snapshot.clone());

            let result = match orch
                .synthesize_one_task(&task, client.as_ref(), &models)
                .await
            {
                Ok((_take, align_item)) => {
                    let snapshot = ProjectStore::new(paths_snapshot)
                        .load_snapshot(&task.project_dir, &settings.pronunciation)
                        .ok();
                    Ok(TtsStepOutcome {
                        align_item: models.aligner.as_ref().map(|_| align_item),
                        snapshot,
                    })
                }
                Err(e) => Err(e.to_string()),
            };

            let _ = step_done_tx.send(StepDone::Tts {
                project_id,
                generation,
                result: Box::new(result),
            });
        });
    }

    fn dispatch_align(&mut self, project_id: String, queued: QueuedAlignItem) {
        let generation = {
            let project = self.projects.get_mut(&project_id).expect("project exists");
            project.active_align = Some(ActiveAlignItem {
                item: queued.item.clone(),
                speaker: queued.speaker,
                preview_text: queued.preview_text,
                started_at_ms: now_ms(),
            });
            let dto = project.to_dto();
            let _ = self
                .events_tx
                .send(RenderQueueEvent::QueueUpdated { state: dto });
            project.generation
        };

        self.in_flight = true;
        let paths = Arc::clone(&self.paths);
        let client = Arc::clone(&self.client);
        let step_done_tx = self.step_done_tx.clone();
        let item = queued.item;

        tokio::spawn(async move {
            let paths_snapshot = paths.read().await.clone();
            let settings = TakeOnePaths::load_settings(&paths_snapshot.settings_file);
            let models = ModelStore::new(paths_snapshot.clone()).resolve_installed_models();
            let orch = ProjectOrchestrator::new(paths_snapshot.clone());

            let result = match orch
                .align_one_task(&item.project_dir, &item, client.as_ref(), &models)
                .await
            {
                Ok(updated) => {
                    let snapshot = if updated {
                        ProjectStore::new(paths_snapshot)
                            .load_snapshot(&item.project_dir, &settings.pronunciation)
                            .ok()
                    } else {
                        None
                    };
                    Ok(AlignStepOutcome { snapshot })
                }
                Err(e) => Err(e.to_string()),
            };

            let _ = step_done_tx.send(StepDone::Align {
                project_id,
                generation,
                result: Box::new(result),
            });
        });
    }

    fn finish_project(&mut self, project_id: &str, stopped_by_user: bool) -> ProjectRenderQueueState {
        self.project_order.retain(|id| id != project_id);
        self.set_project_busy(project_id, false);

        let project = self
            .projects
            .get_mut(project_id)
            .expect("project exists when finishing");
        project.phase = ProjectQueuePhase::Idle;
        project.stop_requested = false;

        let dto = project.to_dto();
        let _ = self
            .events_tx
            .send(RenderQueueEvent::QueueUpdated { state: dto.clone() });
        let _ = self.events_tx.send(RenderQueueEvent::RunCompleted {
            project_id: project_id.to_string(),
            generation: project.generation,
            skipped_unmapped_speakers: project.skipped_unmapped_speakers.clone(),
            stopped_by_user,
            error: project.last_error.clone(),
        });
        dto
    }

    fn set_project_busy(&self, project_id: &str, busy: bool) {
        if let Ok(mut set) = self.busy_projects.write() {
            if busy {
                set.insert(project_id.to_string());
            } else {
                set.remove(project_id);
            }
        }
    }
}

fn preview_text_for(display_text: &str) -> String {
    let single_line: String = display_text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = single_line.chars();
    let head: String = chars.by_ref().take(48).collect();
    if chars.next().is_some() {
        format!("{}...", head)
    } else {
        head
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{
        AlignedWord, CustomVoiceId, PronunciationConfig, SegmentDirectives, SegmentSyncState,
        SpeechSegment, SynthesisMetrics,
    };
    use crate::engine::{AlignRequest, AsrRequest, TranscriptionResult, TtsRequest};
    use crate::store::audio::AudioProcessor;
    use crate::store::models::ResolvedModel;
    use crate::store::paths::atomic_write_json;
    use crate::store::voices::VoiceBankStore;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tempfile::tempdir;
    use tokio::sync::Notify;

    struct DelayedFakeInference {
        tts_delay: Duration,
        align_delay: Duration,
        fail_on_text_contains: Option<String>,
        active_calls: AtomicUsize,
        max_concurrency: AtomicUsize,
        call_log: StdMutex<Vec<String>>,
        first_tts_entered: Arc<Notify>,
        first_tts_count: AtomicUsize,
    }

    impl DelayedFakeInference {
        fn new(
            tts_delay: Duration,
            align_delay: Duration,
            fail_on_text_contains: Option<String>,
        ) -> Self {
            Self {
                tts_delay,
                align_delay,
                fail_on_text_contains,
                active_calls: AtomicUsize::new(0),
                max_concurrency: AtomicUsize::new(0),
                call_log: StdMutex::new(Vec::new()),
                first_tts_entered: Arc::new(Notify::new()),
                first_tts_count: AtomicUsize::new(0),
            }
        }

        fn enter_call(&self) {
            let cur = self.active_calls.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_concurrency.fetch_max(cur, Ordering::SeqCst);
        }

        fn exit_call(&self) {
            self.active_calls.fetch_sub(1, Ordering::SeqCst);
        }
    }

    impl AudioInferenceClient for DelayedFakeInference {
        fn synthesize<'a>(
            &'a self,
            request: &'a TtsRequest,
            output_path: &'a Path,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = CoreResult<SynthesisMetrics>> + Send + 'a>,
        > {
            Box::pin(async move {
                self.enter_call();
                if self.first_tts_count.fetch_add(1, Ordering::SeqCst) == 0 {
                    self.first_tts_entered.notify_one();
                }
                self.call_log.lock().unwrap().push(format!(
                    "tts:{}:{}",
                    request.voice_mode.model_id(),
                    request.text
                ));
                tokio::time::sleep(self.tts_delay).await;

                if let Some(ref needle) = self.fail_on_text_contains {
                    if request.text.contains(needle) {
                        self.exit_call();
                        return Err(CoreError::Engine(format!("simulated failure for {}", needle)));
                    }
                }

                let sr = 24_000u32;
                let frames = sr as usize / 2;
                let samples: Vec<f32> = (0..frames)
                    .map(|i| {
                        0.28 * (2.0 * std::f32::consts::PI * 330.0 * i as f32 / sr as f32).sin()
                    })
                    .collect();
                AudioProcessor::write_mono_pcm16(&samples, sr, output_path)?;
                self.exit_call();
                Ok(SynthesisMetrics {
                    wall_ms: 20.0,
                    audio_duration_ms: 500.0,
                    rtf: 0.04,
                })
            })
        }

        fn transcribe<'a>(
            &'a self,
            _request: &'a AsrRequest,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = CoreResult<TranscriptionResult>> + Send + 'a>,
        > {
            Box::pin(async move {
                Ok(TranscriptionResult {
                    text: "ok".into(),
                    language: Some("zh".into()),
                    sample_rate: 16_000,
                    words: vec![],
                })
            })
        }

        fn align<'a>(
            &'a self,
            request: &'a AlignRequest,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = CoreResult<Vec<AlignedWord>>> + Send + 'a>,
        > {
            Box::pin(async move {
                self.enter_call();
                self.call_log.lock().unwrap().push(format!(
                    "align:{}:{}",
                    request.language, request.text
                ));
                tokio::time::sleep(self.align_delay).await;
                self.exit_call();
                Ok(vec![AlignedWord {
                    word: request.text.clone(),
                    start_ms: 20,
                    end_ms: 460,
                }])
            })
        }

        fn detect_speech<'a>(
            &'a self,
            _audio_16k_path: &'a Path,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = CoreResult<Vec<SpeechSegment>>> + Send + 'a>,
        > {
            Box::pin(async move { Ok(vec![]) })
        }
    }

    fn setup_installed_models(paths: &TakeOnePaths) {
        let specs_dir = paths.engine_directory.join("model_specs");
        fs::create_dir_all(&specs_dir).unwrap();

        let tts_spec = serde_json::json!({
            "family": "qwen3_tts",
            "display_name": "Qwen3-TTS",
            "category": "tts",
            "modes": ["offline"],
            "packages": [
                {
                    "id": "qwen3_tts_custom_voice",
                    "display_name": "CustomVoice",
                    "format": "gguf",
                    "precision": "q8_0",
                    "is_default": true,
                    "files": ["model.gguf"]
                },
                {
                    "id": "qwen3_tts_base",
                    "display_name": "Base",
                    "format": "gguf",
                    "precision": "q8_0",
                    "is_default": false,
                    "files": ["model.gguf"]
                }
            ]
        });
        let align_spec = serde_json::json!({
            "family": "qwen3_forced_aligner",
            "display_name": "Qwen3-ForcedAligner",
            "category": "speech_analysis",
            "modes": ["offline"],
            "packages": [
                {
                    "id": "qwen3_align",
                    "display_name": "Aligner",
                    "format": "gguf",
                    "precision": "q8_0",
                    "is_default": true,
                    "files": ["model.gguf"]
                }
            ]
        });
        atomic_write_json(&specs_dir.join("qwen3_tts.json"), &tts_spec).unwrap();
        atomic_write_json(&specs_dir.join("qwen3_forced_aligner.json"), &align_spec).unwrap();

        for (family, pkg) in [
            ("qwen3_tts", "qwen3_tts_custom_voice"),
            ("qwen3_tts", "qwen3_tts_base"),
            ("qwen3_forced_aligner", "qwen3_align"),
        ] {
            let pkg_dir = paths.models_directory.join(family).join(pkg);
            fs::create_dir_all(&pkg_dir).unwrap();
            fs::write(pkg_dir.join("model.gguf"), b"stub").unwrap();
        }

        let resolved = ModelStore::new(paths.clone()).resolve_installed_models();
        assert_eq!(
            resolved.custom_voice_tts,
            Some(ResolvedModel::new("qwen3_tts_custom_voice", "qwen3_tts"))
        );
        assert_eq!(
            resolved.base_tts,
            Some(ResolvedModel::new("qwen3_tts_base", "qwen3_tts"))
        );
        assert_eq!(
            resolved.aligner,
            Some(ResolvedModel::new("qwen3_align", "qwen3_forced_aligner"))
        );
    }

    async fn collect_until_completed(
        rx: &mut broadcast::Receiver<RenderQueueEvent>,
        target_project_id: &str,
    ) -> (Vec<RenderQueueEvent>, RenderQueueEvent) {
        let mut events = Vec::new();
        loop {
            let ev = tokio::time::timeout(Duration::from_secs(5), rx.recv())
                .await
                .expect("timed out waiting for render queue event")
                .expect("event channel closed");
            let is_done = matches!(
                &ev,
                RenderQueueEvent::RunCompleted { project_id, .. } if project_id == target_project_id
            );
            events.push(ev.clone());
            if is_done {
                return (events, ev);
            }
        }
    }

    #[tokio::test]
    async fn serial_execution_bucket_ordering_and_per_step_snapshots() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        setup_installed_models(&paths);

        let sr = 24_000u32;
        let samples: Vec<f32> = (0..sr as usize)
            .map(|i| 0.25 * (2.0 * std::f32::consts::PI * 330.0 * i as f32 / sr as f32).sin())
            .collect();
        let ref_wav = dir.path().join("clone_ref.wav");
        AudioProcessor::write_mono_pcm16(&samples, sr, &ref_wav).unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let ryan = voice_store
            .add_preset("ryan".into(), "Ryan".into(), CustomVoiceId::Ryan, None)
            .unwrap();
        let cloned = voice_store
            .add_cloned(
                "host".into(),
                "Host".into(),
                &ref_wav,
                "参考".into(),
                Default::default(),
            )
            .unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (cfg, proj_dir) = project_store
            .create_project(
                "串行队列测试",
                &serena.id,
                Some("[@旁白] 句一\n\n[@克隆] 句二\n\n[@旁白] 句三\n\n[@嘉宾] 句四"),
                None,
            )
            .unwrap();
        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();
        orch.upsert_cast_assignment(&proj_dir, "克隆".into(), cloned.id, None, None, &pron)
            .unwrap();
        orch.upsert_cast_assignment(&proj_dir, "嘉宾".into(), ryan.id, None, None, &pron)
            .unwrap();

        let fake = Arc::new(DelayedFakeInference::new(
            Duration::from_millis(25),
            Duration::from_millis(20),
            None,
        ));
        let coordinator = RenderQueueCoordinator::new(
            Arc::new(RwLock::new(paths.clone())),
            Arc::clone(&fake),
        );
        let mut rx = coordinator.subscribe_events();

        let enq = coordinator
            .enqueue(&proj_dir, RenderEnqueueMode::BatchIncremental)
            .await
            .unwrap();
        assert_eq!(
            enq.enqueued_segment_ids,
            vec!["seg-001", "seg-003", "seg-004", "seg-002"]
        );
        assert!(coordinator.is_project_busy(&cfg.id));

        let (events, completed) = collect_until_completed(&mut rx, &cfg.id).await;
        match completed {
            RenderQueueEvent::RunCompleted {
                stopped_by_user,
                error,
                ..
            } => {
                assert!(!stopped_by_user);
                assert!(error.is_none());
            }
            other => panic!("expected RunCompleted, got {:?}", other),
        }

        assert_eq!(fake.max_concurrency.load(Ordering::SeqCst), 1);
        assert!(!coordinator.is_project_busy(&cfg.id));

        let log = fake.call_log.lock().unwrap().clone();
        assert_eq!(
            log,
            vec![
                "tts:qwen3_tts_custom_voice:句一",
                "tts:qwen3_tts_custom_voice:句三",
                "tts:qwen3_tts_custom_voice:句四",
                "tts:qwen3_tts_base:句二",
                "align:Chinese:句一",
                "align:Chinese:句三",
                "align:Chinese:句四",
                "align:Chinese:句二",
            ]
        );

        let snapshot_events = events
            .iter()
            .filter(|e| matches!(e, RenderQueueEvent::SnapshotUpdated { .. }))
            .count();
        assert_eq!(snapshot_events, 8, "4 TTS + 4 Align SnapshotUpdated events");
    }

    #[tokio::test]
    async fn lock_enforcement_and_instant_cancel_queued_segment() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        setup_installed_models(&paths);

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let project_store = ProjectStore::new(paths.clone());
        let (cfg, proj_dir) = project_store
            .create_project(
                "锁与取消测试",
                &serena.id,
                Some("[@旁白] 第一句\n\n[@旁白] 第二句\n\n[@旁白] 第三句"),
                None,
            )
            .unwrap();

        let fake = Arc::new(DelayedFakeInference::new(
            Duration::from_millis(80),
            Duration::from_millis(15),
            None,
        ));
        let coordinator = RenderQueueCoordinator::new(
            Arc::new(RwLock::new(paths.clone())),
            Arc::clone(&fake),
        );
        let mut rx = coordinator.subscribe_events();

        coordinator
            .enqueue(&proj_dir, RenderEnqueueMode::BatchIncremental)
            .await
            .unwrap();
        fake.first_tts_entered.notified().await;

        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();

        let queued_edit = coordinator
            .run_guarded(
                &cfg.id,
                MutationScope::SegmentContent {
                    segment_id: "seg-002".into(),
                },
                || {
                    orch.update_segment(
                        &proj_dir,
                        "seg-002",
                        "旁白".into(),
                        "改写".into(),
                        SegmentDirectives::default(),
                        &pron,
                    )
                },
            )
            .await;
        assert!(matches!(queued_edit, Err(CoreError::RenderLocked(_))));

        let structural_edit = coordinator
            .run_guarded(&cfg.id, MutationScope::ProjectStructural, || {
                orch.add_segment(&proj_dir, "旁白".into(), "新增".into(), &pron)
            })
            .await;
        assert!(matches!(structural_edit, Err(CoreError::RenderLocked(_))));

        let cancel_active = coordinator.cancel_queued_segment(&cfg.id, "seg-001").await;
        assert!(matches!(cancel_active, Err(CoreError::RenderLocked(_))));

        let dup_enqueue = coordinator
            .enqueue(
                &proj_dir,
                RenderEnqueueMode::SingleSegment {
                    segment_id: "seg-002".into(),
                    force_retake: true,
                },
            )
            .await;
        assert!(matches!(dup_enqueue, Err(CoreError::RenderLocked(_))));

        let after_cancel = coordinator
            .cancel_queued_segment(&cfg.id, "seg-002")
            .await
            .unwrap();
        assert!(!after_cancel.items.iter().any(|i| i.segment_id == "seg-002"));
        assert_eq!(after_cancel.total_planned_count, 2);

        let unlocked_edit = coordinator
            .run_guarded(
                &cfg.id,
                MutationScope::SegmentContent {
                    segment_id: "seg-002".into(),
                },
                || {
                    orch.update_segment(
                        &proj_dir,
                        "seg-002",
                        "旁白".into(),
                        "取消排队后立即修改".into(),
                        SegmentDirectives::default(),
                        &pron,
                    )
                },
            )
            .await;
        assert!(unlocked_edit.is_ok());

        let (_, completed) = collect_until_completed(&mut rx, &cfg.id).await;
        assert!(matches!(
            completed,
            RenderQueueEvent::RunCompleted {
                stopped_by_user: false,
                error: None,
                ..
            }
        ));

        let snap = project_store.load_snapshot(&proj_dir, &pron).unwrap();
        assert_eq!(snap.cards[0].sync_state, SegmentSyncState::UpToDate);
        assert_eq!(snap.cards[1].sync_state, SegmentSyncState::Missing);
        assert_eq!(snap.cards[1].spoken_text, "取消排队后立即修改");
        assert_eq!(snap.cards[2].sync_state, SegmentSyncState::UpToDate);
    }

    #[tokio::test]
    async fn stop_project_drains_queued_tts_and_still_aligns_synthesized_takes() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        setup_installed_models(&paths);

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let project_store = ProjectStore::new(paths.clone());
        let (cfg, proj_dir) = project_store
            .create_project(
                "停止保留对齐测试",
                &serena.id,
                Some("[@旁白] 第一句\n\n[@旁白] 第二句\n\n[@旁白] 第三句"),
                None,
            )
            .unwrap();

        let fake = Arc::new(DelayedFakeInference::new(
            Duration::from_millis(80),
            Duration::from_millis(20),
            None,
        ));
        let coordinator = RenderQueueCoordinator::new(
            Arc::new(RwLock::new(paths.clone())),
            Arc::clone(&fake),
        );
        let mut rx = coordinator.subscribe_events();

        coordinator
            .enqueue(&proj_dir, RenderEnqueueMode::BatchIncremental)
            .await
            .unwrap();
        fake.first_tts_entered.notified().await;

        let stopped_state = coordinator.stop_project(&cfg.id).await.unwrap();
        assert_eq!(stopped_state.phase, ProjectQueuePhase::Stopping);
        assert_eq!(stopped_state.total_planned_count, 1);

        coordinator
            .assert_mutation_allowed(
                &cfg.id,
                &MutationScope::SegmentContent {
                    segment_id: "seg-002".into(),
                },
            )
            .await
            .unwrap();

        let (_, completed) = collect_until_completed(&mut rx, &cfg.id).await;
        match completed {
            RenderQueueEvent::RunCompleted {
                stopped_by_user,
                error,
                ..
            } => {
                assert!(stopped_by_user);
                assert!(error.is_none());
            }
            other => panic!("expected RunCompleted, got {:?}", other),
        }

        let snap = project_store
            .load_snapshot(&proj_dir, &PronunciationConfig::default())
            .unwrap();
        let seg1_take = snap.cards[0].takes.first().expect("seg-001 has take");
        assert!(
            seg1_take.align_file.is_some(),
            "already-synthesized take must still be aligned after stop"
        );
        assert!(snap.cards[1].takes.is_empty());
        assert!(snap.cards[2].takes.is_empty());
    }

    #[tokio::test]
    async fn mid_batch_tts_failure_records_error_and_still_aligns_prior_takes() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        setup_installed_models(&paths);

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let project_store = ProjectStore::new(paths.clone());
        let (cfg, proj_dir) = project_store
            .create_project(
                "中途失败对齐测试",
                &serena.id,
                Some("[@旁白] 正常首句\n\n[@旁白] 触发失败\n\n[@旁白] 后续跳过"),
                None,
            )
            .unwrap();

        let fake = Arc::new(DelayedFakeInference::new(
            Duration::from_millis(20),
            Duration::from_millis(20),
            Some("触发失败".into()),
        ));
        let coordinator = RenderQueueCoordinator::new(
            Arc::new(RwLock::new(paths.clone())),
            Arc::clone(&fake),
        );
        let mut rx = coordinator.subscribe_events();

        coordinator
            .enqueue(&proj_dir, RenderEnqueueMode::BatchIncremental)
            .await
            .unwrap();

        let (_, completed) = collect_until_completed(&mut rx, &cfg.id).await;
        match completed {
            RenderQueueEvent::RunCompleted {
                stopped_by_user,
                error,
                ..
            } => {
                assert!(!stopped_by_user);
                assert!(error.as_deref().unwrap_or("").contains("触发失败"));
            }
            other => panic!("expected RunCompleted, got {:?}", other),
        }

        let final_state = coordinator.get_project_state(&cfg.id).await;
        assert_eq!(final_state.phase, ProjectQueuePhase::Idle);
        assert!(final_state
            .last_error
            .as_deref()
            .unwrap_or("")
            .contains("触发失败"));

        let snap = project_store
            .load_snapshot(&proj_dir, &PronunciationConfig::default())
            .unwrap();
        let seg1_take = snap.cards[0].takes.first().expect("seg-001 has take");
        assert!(
            seg1_take.align_file.is_some(),
            "prior take must still be aligned when later TTS fails"
        );
        assert!(snap.cards[1].takes.is_empty());
        assert!(snap.cards[2].takes.is_empty());
    }

    #[tokio::test]
    async fn single_segment_enqueue_buckets_during_synthesizing_and_runs_after_aligning() {
        let dir = tempdir().unwrap();
        let paths = TakeOnePaths::isolated(dir.path());
        paths.ensure_directories().unwrap();
        setup_installed_models(&paths);

        let sr = 24_000u32;
        let samples: Vec<f32> = (0..sr as usize)
            .map(|i| 0.25 * (2.0 * std::f32::consts::PI * 330.0 * i as f32 / sr as f32).sin())
            .collect();
        let ref_wav = dir.path().join("clone_ref.wav");
        AudioProcessor::write_mono_pcm16(&samples, sr, &ref_wav).unwrap();

        let voice_store = VoiceBankStore::new(paths.clone());
        let serena = voice_store
            .add_preset("serena".into(), "Serena".into(), CustomVoiceId::Serena, None)
            .unwrap();
        let cloned = voice_store
            .add_cloned(
                "host".into(),
                "Host".into(),
                &ref_wav,
                "参考".into(),
                Default::default(),
            )
            .unwrap();

        let project_store = ProjectStore::new(paths.clone());
        let (cfg, proj_dir) = project_store
            .create_project(
                "动态插队测试",
                &serena.id,
                Some("[@旁白] 句一\n\n[@克隆] 句二\n\n[@旁白] 句三\n\n[@旁白] 句四"),
                None,
            )
            .unwrap();
        let orch = ProjectOrchestrator::new(paths.clone());
        let pron = PronunciationConfig::default();
        orch.upsert_cast_assignment(&proj_dir, "克隆".into(), cloned.id, None, None, &pron)
            .unwrap();

        let pre_fake = DelayedFakeInference::new(Duration::from_millis(5), Duration::from_millis(5), None);
        let models = ModelStore::new(paths.clone()).resolve_installed_models();
        orch.render_project(&proj_dir, &pre_fake, &models, &pron, Some("seg-003"), false)
            .await
            .unwrap();
        orch.render_project(&proj_dir, &pre_fake, &models, &pron, Some("seg-004"), false)
            .await
            .unwrap();

        let fake = Arc::new(DelayedFakeInference::new(
            Duration::from_millis(60),
            Duration::from_millis(50),
            None,
        ));
        let coordinator = RenderQueueCoordinator::new(
            Arc::new(RwLock::new(paths.clone())),
            Arc::clone(&fake),
        );
        let mut rx = coordinator.subscribe_events();

        coordinator
            .enqueue(&proj_dir, RenderEnqueueMode::BatchIncremental)
            .await
            .unwrap();
        fake.first_tts_entered.notified().await;

        let mid_enq = coordinator
            .enqueue(
                &proj_dir,
                RenderEnqueueMode::SingleSegment {
                    segment_id: "seg-003".into(),
                    force_retake: true,
                },
            )
            .await
            .unwrap();
        assert_eq!(mid_enq.queue.total_planned_count, 3);
        let queued_ids: Vec<&str> = mid_enq
            .queue
            .items
            .iter()
            .filter(|i| i.status == QueueItemStatus::Queued)
            .map(|i| i.segment_id.as_str())
            .collect();
        assert_eq!(queued_ids, vec!["seg-003", "seg-002"]);

        loop {
            let ev = tokio::time::timeout(Duration::from_secs(5), rx.recv())
                .await
                .unwrap()
                .unwrap();
            if let RenderQueueEvent::QueueUpdated { state } = ev {
                if state.phase == ProjectQueuePhase::Aligning {
                    let align_enq = coordinator
                        .enqueue(
                            &proj_dir,
                            RenderEnqueueMode::SingleSegment {
                                segment_id: "seg-004".into(),
                                force_retake: true,
                            },
                        )
                        .await
                        .unwrap();
                    assert_eq!(align_enq.queue.total_planned_count, 4);
                    break;
                }
            }
        }

        let (_, completed) = collect_until_completed(&mut rx, &cfg.id).await;
        assert!(matches!(
            completed,
            RenderQueueEvent::RunCompleted {
                stopped_by_user: false,
                error: None,
                ..
            }
        ));
        assert_eq!(fake.max_concurrency.load(Ordering::SeqCst), 1);

        let log = fake.call_log.lock().unwrap().clone();
        assert_eq!(
            log,
            vec![
                "tts:qwen3_tts_custom_voice:句一",
                "tts:qwen3_tts_custom_voice:句三",
                "tts:qwen3_tts_base:句二",
                "align:Chinese:句一",
                "align:Chinese:句三",
                "align:Chinese:句二",
                "tts:qwen3_tts_custom_voice:句四",
                "align:Chinese:句四",
            ]
        );
    }
}
