# TakeOne 文本导入设计规格

本文档定义通过 `/grill-me` 访谈与代码库可行性核查确认的 TakeOne 文本导入设计方案。目标是在不破坏 `script.md` 明文真源的前提下，同时服务普通用户的确定性导入与 AI 辅助的结构化导入。

## 设计目标与核心取舍

TakeOne 当前仅支持在工作台手写 `script.md`、编辑单句卡片，或通过「导入原声」从音视频转写生成段落。实际配音与口播创作中，用户更多时候拿到的是现成文案、小说章节、对话稿或外挂字幕。

设计收敛为四条原则：

1. **所有外部文本最终收敛为 `script.md` 与 `cast`。** 不引入平行的富文本编辑器结构。普通导入与 AI 导入都把外部文本转换为规范的 `script.md` 草稿，并同步更新 `project.json` 中的 `cast` 角色表。
2. **解析逻辑下沉到 `crates/takeone-core`。** 确定性解析、角色名清洗、分段策略与预览数据结构全部放在 Rust 核心层，供 Tauri GUI 复用，也为后续 `takeone` CLI 与 MCP Server 预留统一入口。
3. **第一期不做时间轴锚点与情绪/停顿自动标注。** 字幕导入仅提取正文与说话人，不保留绝对时间轴，也不自动插入 `[停顿]`。鉴于 Qwen3 当前不支持情绪控制，AI 导入第一期专注做好章节切分、角色归属与口播断句，不生成 `[情绪]` 或 `[停顿]` 标签。
4. **先预览确认，再原子落盘，不自动触发合成。** 无论普通解析还是 AI 解析，均先在弹窗展示识别到的角色与段落，用户确认角色映射与写入模式后再落盘。

## 一、两条导入路径

### 1. 普通用户确定性导入

适合已经有结构或半结构化文本的场景，零配置、纯本地即时完成。

- **触发入口**
  - 新建项目弹窗中支持直接拖入文件、选择文件或粘贴文本，创建时即完成解析与落盘。
  - 工作台顶部工具栏新增「导入文本」按钮，且主工作区支持直接拖入文本或字幕文件。
- **支持格式与编码**
  - 文件扩展名支持 `.txt`、`.md`、`.srt`、`.vtt`、`.ass`（含 `.ssa`），以及剪贴板直接粘贴纯文本。
  - 读取文件时自动剥离 UTF-8 BOM（`\u{FEFF}`）。若文件不是有效 UTF-8，直接返回明确错误提示，避免静默乱码。
- **格式解析规则**
  1. **字幕优先识别。** 命中 `[Events]` 节按 ASS/SSA 解析 `Dialogue` 行，提取正文与 `Name` 列作为说话人。命中时间戳行按 SRT/VTT 解析，剥离 HTML 标签与 `{\...}` 特效标签，其中 WebVTT 额外提取 `<v 说话人>` 标签中的角色名。字幕中若识别出 2 个及以上有效说话人则保留角色归属，否则全部归属项目默认角色。
  2. **Markdown 与纯文本解析。** 保留 `# ` / `## ` 标题作为 `section_title`。同时识别 TakeOne 原生 `[@角色名] 台词` 与常见的 `角色名：台词`（兼容中文全角冒号与英文半角冒号，角色名长度限制 1 到 24 个字符）。
  3. **冒号语法防误判阈值。** 只有同时满足「全文识别出 2 个及以上不同角色」且「带 `角色名：` 前缀的非空行占比达到 50% 及以上」时，才按多角色剧本解析，未带前缀的续行自动拼接到上一句末尾。不满足阈值时整篇按单角色纯文本处理，防止正文中的 `注意：...` 或时间 `10:30` 被误判为角色。
- **角色名边界清洗**
  - `ScriptParser` 的 `validate_speaker_name` 禁止角色名包含空白或方括号，且长度不超过 24 个字符。
  - 导入解析器在边界处统一清洗外部角色名，将连续空白替换为下划线 `_`，移除 `[` 与 `]`，并按字符数截断至 24 个字符以内，确保生成的 `[@角色名]` 可被 `ScriptParser` 无误解析。
- **分段策略**
  - 导入弹窗提供三种分段策略，默认选中「智能分段」：
    1. **智能分段（默认）。** 保留原有空行与对话换行，仅当单段长度超过阈值（默认 100 字符）时，按句末标点 `。！？!?…`（含紧随的后引号与括号）自动切分为适合 TTS 合成的段落。
    2. **按每句分段。** 全文统一按句末标点拆分为单句，适合整段无换行的文章快速拆句。
    3. **严格按原空行。** 完全保留原文换行与空行结构，不做自动切分。

### 2. AI 智能导入与外部 Agent 协作

适合小说章节、公众号长文、采访逐字稿等非结构化文本，自动区分对话与旁白。

- **内置全局 AI 服务模块（OpenAI 兼容）**
  - 在 `crates/takeone-core/src/ai/mod.rs` 抽象独立的全局 AI 客户端模块（复用现有 `reqwest`），统一封装 `AiProviderSettings`、`/v1/chat/completions` 请求、超时与错误映射以及连通性测试。该模块不绑定文本导入业务，后续多音字校对、台词润色、音色人设生成等场景均可直接复用。
  - 在全局设置（[SettingsModal.tsx](../src/components/SettingsModal.tsx) 与 `TakeOneSettings`）新增全局「AI 服务」配置项，包含 `baseUrl`、`apiKey`、`model` 与连通性测试按钮。
  - 导入弹窗提供「AI 智能解析」开关（未配置全局 AI 服务时引导前往设置）。开启后由导入编排层调用全局 AI 模块，通过严格约束格式的系统提示词将文本转换为 `# 章节标题` 与 `[@角色名] 台词` 段落，明确禁止输出 `[情绪]`、`[停顿]` 或额外解释文字。输出结果会再过一遍 `ScriptParser` 校验与角色名清洗，然后进入同一套预览界面。
- **外部 Agent 协作**
  - 导入弹窗提供「复制 AI 格式化 Prompt」按钮。生成的 Prompt 自动包含 TakeOne `script.md` 语法规范，以及当前项目 `cast` 中已有的角色名列表（引导外部 Agent 优先复用已有角色名）。
  - 用户用外部工具（Claude、ChatGPT、Cursor 等）生成结果后，可直接粘贴回导入弹窗，或由外部 Agent 直接写入项目目录下的 `script.md`，触发 [lib.rs](../src-tauri/src/lib.rs#L61) 现有的文件监听热重载。

## 二、预览、角色映射与原子落盘

无论普通解析还是 AI 解析，最终都汇入统一的预览与落盘流程。

1. **预览内容**
   - 展示解析出的总段数、识别到的角色列表（含每个角色的台词句数），以及转换后的 `script.md` 段落预览。
2. **角色映射与自动建档**
   - 对解析出的每个角色名，若已存在于当前项目的 `cast` 中，默认直接复用。
   - 若为新角色，默认自动在 `cast` 中新建一条 `CastAssignment`（绑定项目默认音色），同时也允许用户在预览区下拉将其映射到项目已有的其他角色（例如把文本里的「我」映射到已有的「旁白」）。
3. **写入模式**
   - **新建项目时**：直接作为初始 `script.md` 与 `cast` 写入。
   - **工作台内导入时**：若项目已有有效段落，提供「覆盖全部」与「追加到末尾」两种模式。
   - 写入命令在 `MutationScope::ProjectStructural` 锁保护下执行，先原子更新 `project.json` 中的 `cast`，再原子写入 `script.md`，最后返回刷新后的 `WorkbenchSnapshot`。追加模式保留原有 `script.md` 内容与已生成音频的段落指纹，不触发任何自动合成。

## 三、核心数据结构与接口设计

### 1. Rust 核心类型（`crates/takeone-core`）

新增全局 AI 模块 `crates/takeone-core/src/ai/mod.rs`：

- `AiProviderSettings`（作为全局 `ai` 字段挂载到 `TakeOneSettings`）：`base_url: String`、`api_key: String`、`model: String`
- `AiChatClient`：封装通用 `chat_completion(system_prompt, user_prompt)` 与 `test_connection()` 方法，供各业务模块复用。

新增导入模块 `crates/takeone-core/src/domain/importer.rs` 与编排方法（落在 `ProjectOrchestrator`）：

- `SplitStrategy`：`Smart`（默认）| `BySentence` | `PreserveParagraphs`
- `TextImportWriteMode`：`Replace` | `Append`
- `ImportedSpeakerSummary`：`raw_name`、`normalized_name`、`segment_count`、`is_existing_in_cast`
- `TextImportPreview`：`segments: Vec<ScriptSegmentDraft>`、`speakers: Vec<ImportedSpeakerSummary>`、`preview_markdown: String`、`detected_format: String`、`warnings: Vec<String>`

### 2. Tauri Commands（`src-tauri/src/lib.rs`）

- `test_ai_connection(settings)`：全局 AI 服务连通性测试。
- `preview_text_import(raw_text, file_path?, split_strategy, existing_speakers)`：读取文本或本地文件，执行确定性解析并返回 `TextImportPreview`。
- `ai_format_import_text(raw_text, existing_speakers, split_strategy)`：读取全局 `AiProviderSettings` 并调用全局 `AiChatClient`，将非结构化文本转为规范 `script.md` 后返回 `TextImportPreview`。
- `apply_text_import(project_id, preview_markdown, speaker_mappings, write_mode)`：在 `MutationScope::ProjectStructural` 锁内同步更新 `project.json` 的 `cast` 与 `script.md`，返回最新 `WorkbenchSnapshot`。
- `build_ai_import_prompt(existing_speakers)`：生成包含 `script.md` 语法与当前角色表的可复制 Prompt。

## 四、实施顺序与验证计划

1. **核心解析与测试（`crates/takeone-core`）**：实现 `.txt` / `.md` / `.srt` / `.vtt` / `.ass` 解析器、防误判阈值、角色名清洗、智能分段与 `apply_text_import` 原子落盘，覆盖单元测试并通过 `cargo test --offline --target-dir ./tmp/cargo-target -p takeone-core`。
2. **全局 AI 模块与 Tauri 接口（`crates/takeone-core` + `src-tauri`）**：新增 `crates/takeone-core/src/ai/mod.rs` 全局 AI 客户端，扩展 `TakeOneSettings` 的 `ai` 字段，实现全局测试命令与导入 Commands，通过 `cargo check --offline --target-dir ./tmp/cargo-target`。
3. **前端弹窗、拖拽与设置页（`src/`）**：在 `SettingsModal.tsx` 增加全局「AI 服务」配置；新建文本导入弹窗并接入新建项目与工作台工具栏，支持文件拖放、分段切换、AI 解析、Prompt 复制、角色映射与预览确认。通过 `./node_modules/.bin/tsc --noEmit`、`./node_modules/.bin/vite build --config vite.config.mjs --configLoader native --outDir ./tmp/dist` 与 Playwright E2E 验证。
