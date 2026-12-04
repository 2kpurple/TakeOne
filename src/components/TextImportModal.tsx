import { Copy, FileText, Sparkles, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { backend, isTauriRuntime } from "../api/backend";
import type {
  SplitStrategy,
  TakeOneSettings,
  TextImportPreview,
  TextImportWriteMode,
  VoiceProfile,
  WorkbenchSnapshot,
} from "../types/takeone";

interface TextImportModalProps {
  mode: "workbench" | "create";
  projectId?: string;
  existingSpeakers?: string[];
  hasExistingSegments?: boolean;
  voices?: VoiceProfile[];
  settings: TakeOneSettings;
  initialFilePath?: string | null;
  onClose: () => void;
  onOpenAiSettings: () => void;
  onApplied: (snapshot: WorkbenchSnapshot) => void;
}

const SPLIT_LABELS: Array<{ value: SplitStrategy; label: string }> = [
  { value: "smart", label: "智能分段" },
  { value: "bySentence", label: "按每句分段" },
  { value: "preserveParagraphs", label: "严格按原空行" },
];

function filenameBase(pathOrName: string): string {
  const base = pathOrName.split(/[/\\]/).pop() ?? "";
  return base.replace(/\.[^.]+$/, "").trim();
}

export function TextImportModal({
  mode,
  projectId,
  existingSpeakers = [],
  hasExistingSegments = false,
  voices = [],
  settings,
  initialFilePath = null,
  onClose,
  onOpenAiSettings,
  onApplied,
}: TextImportModalProps) {
  const [rawText, setRawText] = useState("");
  const [filePath, setFilePath] = useState<string | null>(initialFilePath);
  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>("smart");
  const [writeMode, setWriteMode] = useState<TextImportWriteMode>(
    hasExistingSegments ? "append" : "replace",
  );
  const [projectName, setProjectName] = useState(
    initialFilePath ? filenameBase(initialFilePath) : "",
  );
  const [defaultVoiceId, setDefaultVoiceId] = useState(voices[0]?.id ?? "serena-studio");
  const [preview, setPreview] = useState<TextImportPreview | null>(null);
  const [speakerMappings, setSpeakerMappings] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const aiConfigured = Boolean(settings.ai?.baseUrl?.trim() && settings.ai?.model?.trim());

  const runPreview = async (
    nextText: string,
    nextPath: string | null,
    strategy: SplitStrategy,
  ) => {
    if (!nextPath && !nextText.trim()) {
      setPreview(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await backend.previewTextImport({
        projectId,
        rawText: nextPath ? undefined : nextText,
        filePath: nextPath ?? undefined,
        splitStrategy: strategy,
      });
      setPreview(res);
      setSpeakerMappings({});
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialFilePath) {
      void runPreview("", initialFilePath, splitStrategy);
    }
  }, [initialFilePath]);

  const handlePickFile = async () => {
    setError(null);
    if (isTauriRuntime()) {
      const picked = await backend.pickTextFile("选择文本或字幕文件");
      if (!picked) return;
      setFilePath(picked);
      setRawText("");
      if (mode === "create" && !projectName.trim()) {
        setProjectName(filenameBase(picked));
      }
      await runPreview("", picked, splitStrategy);
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleBrowserFileChange = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setFilePath(null);
    setRawText(text);
    if (mode === "create" && !projectName.trim()) {
      setProjectName(filenameBase(file.name));
    }
    await runPreview(text, null, splitStrategy);
  };

  const handleAiFormat = async () => {
    if (!aiConfigured) {
      onOpenAiSettings();
      return;
    }
    if (!filePath && !rawText.trim()) {
      setError("请先粘贴文本或选择要导入的文件");
      return;
    }
    setAiLoading(true);
    setError(null);
    try {
      const res = await backend.aiFormatImportText({
        projectId,
        rawText: filePath ? undefined : rawText,
        filePath: filePath ?? undefined,
        splitStrategy,
      });
      setPreview(res);
      setSpeakerMappings({});
    } catch (e) {
      setError(String(e));
    } finally {
      setAiLoading(false);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      const prompt = await backend.buildAiImportPrompt(projectId);
      await navigator.clipboard.writeText(prompt);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 1800);
    } catch (e) {
      setError(`复制 Prompt 失败: ${String(e)}`);
    }
  };

  const handleApply = async () => {
    if (!preview || preview.segments.length === 0) return;
    if (mode === "create" && !projectName.trim()) {
      setError("请填写项目名称");
      return;
    }
    setApplying(true);
    setError(null);
    try {
      const snap =
        mode === "create"
          ? await backend.createProjectFromImport({
              name: projectName.trim(),
              defaultVoiceId,
              segments: preview.segments,
              speakerMappings,
            })
          : await backend.applyTextImport({
              projectId: projectId!,
              segments: preview.segments,
              speakerMappings,
              writeMode,
            });
      onApplied(snap);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      data-testid="text-import-modal"
    >
      <div
        className="modal-card"
        style={{ width: 680, maxWidth: "94vw", maxHeight: "88vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) void handleBrowserFileChange(f);
        }}
      >
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FileText size={16} />
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {mode === "create" ? "从文本 / 字幕新建项目" : "导入文本到剧本"}
            </h3>
          </div>
          <button className="icon-mini-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, paddingRight: 2 }}>
          {mode === "create" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 180px", gap: 8 }}>
              <input
                className="field-input"
                placeholder="项目名称（如 第 16 期 · 故事口播）"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                data-testid="import-project-name-input"
              />
              <select
                className="field-input"
                value={defaultVoiceId}
                onChange={(e) => setDefaultVoiceId(e.target.value)}
              >
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.displayName}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={handlePickFile}
                data-testid="import-pick-file-btn"
              >
                <Upload size={13} />
                <span>选择文件 (.txt / .md / .srt / .vtt / .ass)</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md,.srt,.vtt,.ass,.ssa"
                style={{ display: "none" }}
                onChange={(e) => void handleBrowserFileChange(e.target.files?.[0])}
                data-testid="import-file-input"
              />
              {filePath && (
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  已选文件：{filePath.split(/[/\\]/).pop()}
                </span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleCopyPrompt}
                data-testid="import-copy-prompt-btn"
              >
                <Copy size={12.5} />
                <span>{promptCopied ? "已复制 Prompt" : "复制 AI Prompt"}</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={aiLoading || (!filePath && !rawText.trim())}
                onClick={handleAiFormat}
                title={aiConfigured ? "调用全局 AI 服务分角与断句" : "点击前往设置 AI 服务"}
                data-testid="import-ai-format-btn"
              >
                <Sparkles size={12.5} />
                <span>
                  {aiLoading
                    ? "AI 解析中..."
                    : aiConfigured
                    ? "AI 智能解析"
                    : "配置 AI 解析"}
                </span>
              </button>
            </div>
          </div>

          <textarea
            className="field-input"
            rows={5}
            placeholder="在此粘贴文章、对话稿（张三：你好）或字幕内容，也可以直接把 .txt / .md / .srt / .vtt / .ass 文件拖入窗口..."
            value={rawText}
            onChange={(e) => {
              const next = e.target.value;
              setFilePath(null);
              setRawText(next);
            }}
            data-testid="import-raw-textarea"
          />

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>分段：</span>
              {SPLIT_LABELS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={`segmented-btn ${splitStrategy === item.value ? "active" : ""}`}
                  style={{ fontSize: 12, padding: "4px 10px" }}
                  onClick={() => {
                    setSplitStrategy(item.value);
                    void runPreview(rawText, filePath, item.value);
                  }}
                  data-testid={`import-split-${item.value}`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="btn-secondary"
              disabled={loading || (!filePath && !rawText.trim())}
              onClick={() => void runPreview(rawText, filePath, splitStrategy)}
              data-testid="import-preview-btn"
            >
              {loading ? "解析中..." : "解析预览"}
            </button>
          </div>

          {error && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                background: "rgba(220, 38, 38, 0.08)",
                color: "#dc2626",
                fontSize: 12.5,
              }}
              data-testid="import-error-banner"
            >
              {error}
            </div>
          )}

          {preview && (
            <div
              style={{
                border: "1px solid var(--border-subtle)",
                borderRadius: 10,
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 10,
                background: "var(--bg-subtle)",
              }}
              data-testid="import-preview-panel"
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12.5 }}>
                <span>
                  识别格式：<strong>{preview.detectedFormat.toUpperCase()}</strong> · 共{" "}
                  <strong>{preview.segments.length}</strong> 段
                </span>
                {mode === "workbench" && hasExistingSegments && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      className={`segmented-btn ${writeMode === "append" ? "active" : ""}`}
                      style={{ fontSize: 12, padding: "3px 9px" }}
                      onClick={() => setWriteMode("append")}
                      data-testid="import-mode-append"
                    >
                      追加到末尾
                    </button>
                    <button
                      type="button"
                      className={`segmented-btn ${writeMode === "replace" ? "active" : ""}`}
                      style={{ fontSize: 12, padding: "3px 9px" }}
                      onClick={() => setWriteMode("replace")}
                      data-testid="import-mode-replace"
                    >
                      覆盖全部
                    </button>
                  </div>
                )}
              </div>

              {preview.speakers.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    识别到的角色（新角色默认自动建档，也可映射到已有角色）：
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {preview.speakers.map((sp) => (
                      <div
                        key={sp.normalizedName}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          padding: "4px 8px",
                          borderRadius: 8,
                          border: "1px solid var(--border-subtle)",
                          background: "var(--bg-surface)",
                          fontSize: 12,
                        }}
                      >
                        <span>
                          @{sp.normalizedName} ({sp.segmentCount})
                        </span>
                        {!sp.isExistingInCast && existingSpeakers.length > 0 && (
                          <select
                            className="field-input"
                            style={{ padding: "2px 6px", fontSize: 11.5, width: "auto" }}
                            value={speakerMappings[sp.normalizedName] ?? ""}
                            onChange={(e) =>
                              setSpeakerMappings((prev) => ({
                                ...prev,
                                [sp.normalizedName]: e.target.value,
                              }))
                            }
                            data-testid={`import-speaker-map-${sp.normalizedName}`}
                          >
                            <option value="">自动新建角色</option>
                            {existingSpeakers.map((ex) => (
                              <option key={ex} value={ex}>
                                映射到 @{ex}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div
                style={{
                  maxHeight: 190,
                  overflowY: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                {preview.segments.slice(0, 60).map((seg, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: "6px 8px",
                      borderRadius: 6,
                      background: "var(--bg-surface)",
                      fontSize: 12.5,
                      lineHeight: 1.5,
                    }}
                  >
                    {seg.sectionTitle && (
                      <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginBottom: 2 }}>
                        # {seg.sectionTitle}
                      </div>
                    )}
                    <span style={{ fontWeight: 600, marginRight: 6 }}>
                      @{speakerMappings[seg.speaker] || seg.speaker}
                    </span>
                    <span>{seg.spokenText}</span>
                  </div>
                ))}
                {preview.segments.length > 60 && (
                  <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", textAlign: "center" }}>
                    仅预览前 60 段，共 {preview.segments.length} 段
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
          <button type="button" className="btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={
              applying ||
              !preview ||
              preview.segments.length === 0 ||
              (mode === "create" && !projectName.trim())
            }
            onClick={() => void handleApply()}
            data-testid="import-confirm-btn"
          >
            {applying
              ? "写入中..."
              : mode === "create"
              ? "创建项目"
              : writeMode === "append"
              ? "追加到剧本"
              : "覆盖并导入"}
          </button>
        </div>
      </div>
    </div>
  );
}
