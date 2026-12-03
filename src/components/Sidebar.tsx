import { AudioWaveform, FolderPlus, Mic2, Plus, Settings } from "lucide-react";
import type { EngineStatus, ProjectSummary } from "../types/takeone";

interface SidebarProps {
  projects: ProjectSummary[];
  activeSection: "projects" | "voiceBank";
  selectedProjectId: string | null;
  voiceCount: number;
  engineStatus: EngineStatus;
  onSelectProject: (id: string) => void;
  onSelectVoiceBank: () => void;
  onNewProject: () => void;
  onMountExternal: () => void;
  onOpenSettings: () => void;
}

function ProjectPieRing({ ratio, active }: { ratio: number; active: boolean }) {
  const clamped = Math.max(0, Math.min(1, ratio));
  const r = 6.2;
  const cx = 8;
  const cy = 8;
  let wedgePath = "";
  if (clamped >= 0.995) {
    wedgePath = `M ${cx} ${cy - 4.4} A 4.4 4.4 0 1 1 ${cx - 0.01} ${cy - 4.4} Z`;
  } else if (clamped > 0.01) {
    const angle = clamped * 2 * Math.PI - Math.PI / 2;
    const x = cx + 4.4 * Math.cos(angle);
    const y = cy + 4.4 * Math.sin(angle);
    const largeArc = clamped > 0.5 ? 1 : 0;
    wedgePath = `M ${cx} ${cy} L ${cx} ${cy - 4.4} A 4.4 4.4 0 ${largeArc} 1 ${x.toFixed(2)} ${y.toFixed(2)} Z`;
  }

  const color = active ? "var(--accent)" : "var(--text-tertiary)";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" style={{ flexShrink: 0 }} aria-hidden="true">
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth="1.35" />
      {wedgePath && <path d={wedgePath} fill={active ? "var(--accent)" : "var(--text-secondary)"} opacity={active ? 1 : 0.6} />}
    </svg>
  );
}

function engineMeta(status: EngineStatus): { label: string; dotClass: string } {
  switch (status.state) {
    case "ready":
      if (status.backend === "metal") return { label: "Metal GPU 就绪", dotClass: "green" };
      if (status.backend === "cuda") return { label: "CUDA GPU 就绪", dotClass: "green" };
      return { label: "CPU 模式就绪", dotClass: "amber" };
    case "starting":
      return { label: "引擎启动中...", dotClass: "amber" };
    case "failed":
      return { label: "引擎异常", dotClass: "red" };
    case "stopped":
    default:
      return { label: "本地引擎待命", dotClass: "muted" };
  }
}

export function Sidebar({
  projects,
  activeSection,
  selectedProjectId,
  voiceCount,
  engineStatus,
  onSelectProject,
  onSelectVoiceBank,
  onNewProject,
  onMountExternal,
  onOpenSettings,
}: SidebarProps) {
  const eng = engineMeta(engineStatus);

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="sidebar-brand" data-tauri-drag-region>
        <span className="brand-mark">
          <AudioWaveform size={12} strokeWidth={2.4} />
        </span>
        <span className="brand-name">TakeOne</span>
      </div>

      <div className="sidebar-scroll">
        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <span>项目</span>
            <div className="sidebar-header-actions">
              <button
                className="icon-mini-btn"
                title="挂载外部项目目录"
                onClick={onMountExternal}
                data-testid="sidebar-mount-btn"
              >
                <FolderPlus size={13} />
              </button>
              <button
                className="icon-mini-btn"
                title="新建配音项目 (⌘N)"
                onClick={onNewProject}
                data-testid="sidebar-new-project-btn"
              >
                <Plus size={13} />
              </button>
            </div>
          </div>

          {projects.length === 0 ? (
            <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--text-tertiary)" }}>
              暂无配音项目
            </div>
          ) : (
            projects.map((project) => {
              const isActive = activeSection === "projects" && selectedProjectId === project.id;
              const ratio = project.totalCount > 0 ? project.readyCount / project.totalCount : 0;
              return (
                <button
                  key={project.id}
                  className={`sidebar-item ${isActive ? "active" : ""}`}
                  onClick={() => onSelectProject(project.id)}
                  data-testid={`sidebar-project-${project.id}`}
                >
                  <ProjectPieRing ratio={ratio} active={isActive} />
                  <span className="sidebar-item-text">
                    <span className="sidebar-item-title">{project.name}</span>
                    <span className="sidebar-item-sub">
                      {project.readyCount}/{project.totalCount} 段
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <span>音色资产</span>
          </div>
          <button
            className={`sidebar-item ${activeSection === "voiceBank" ? "active" : ""}`}
            onClick={onSelectVoiceBank}
            data-testid="sidebar-voice-bank"
          >
            <Mic2
              size={14}
              style={{
                color: activeSection === "voiceBank" ? "var(--accent)" : "var(--text-secondary)",
                flexShrink: 0,
              }}
            />
            <span className="sidebar-item-text">
              <span className="sidebar-item-title">音色库</span>
            </span>
            <span className="sidebar-badge">{voiceCount}</span>
          </button>
        </div>
      </div>

      <div className="sidebar-footer">
        <button
          className="engine-anchor"
          onClick={onOpenSettings}
          title="打开设置：引擎与模型、发音词典 (⌘,)"
          data-testid="sidebar-engine-anchor"
        >
          <span className={`status-dot ${eng.dotClass}`} />
          <span style={{ flex: 1, textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {eng.label}
          </span>
          <Settings size={13} style={{ color: "var(--text-tertiary)" }} />
        </button>
      </div>
    </aside>
  );
}
