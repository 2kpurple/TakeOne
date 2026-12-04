# TakeOne 文本导入与 `script.json` 剧本真源设计规格

本文档定义通过 `/grill-me` 访谈与代码库核查确认的 TakeOne 剧本存储升级与文本导入设计方案。核心决策是将项目内部剧本真源从 `script.md` 升级为结构化的 `script.json`，彻底消除 Markdown 排版符号与控制标记的语法冲突，同时通过「全局 AI 模块 + 统一导入弹窗」支持普通文本导入与 AI 智能分角导入。

## 设计目标与核心取舍

1. **内部真源升级为 `script.json`（保留项目目录，不采用压缩包工作区）。**
   - 每个项目目录保留 `project.json`、`script.json`、`manifest.json` 与 `takes/`，保证大音频零拷贝读取、文件锁并发安全与增量合成指纹。
   - `script.json` 存储结构化段落数组（`id`、`sectionTitle`、`speaker`、`spokenText`、`directives` 等），彻底告别 `[@角色]`、`[停顿]`、`**加粗**`、`[链接](url)` 之间的语法歧义，并为后续多轨道、对齐锚点、自定义字段保留扩展空间。
   - 项目未发布，直接以 `script.json` 替换旧版 `script.md` 真源，不保留旧项目的自动迁移兼容层。
2. **普通手动编辑收口到卡片工作台，纯文本/Markdown 退居导入导出边界。**
   - 普通用户日常新增、删改、排序、切换说话人与右键改读音全部在工作台卡片 UI 完成，无需手写任何标记语法。
   - `.txt`、`.md`、`.srt`、`.vtt`、`.ass` 统一作为外部导入格式，由 `crates/takeone-core` 解析清洗后写入 `script.json`。
3. **全局 AI 模块与业务解耦。**
   - OpenAI 兼容客户端与配置抽象为 `crates/takeone-core/src/ai/mod.rs` 全局模块，挂载在 `TakeOneSettings.ai`，文本导入、后续多音字校对、台词润色等均可复用。
4. **第一期不做时间轴锚点与情绪/停顿自动标注。**
   - 字幕导入仅提取正文与说话人，不保留绝对时间轴，也不自动插入 `[停顿]`。鉴于 Qwen3 当前不支持情绪控制，AI 导入第一期专注做好章节切分、角色归属与口播断句，不生成 `[情绪]` 或 `[停顿]` 标签。

## 一、`script.json` 数据模型

定义在 `crates/takeone-core/src/domain/models.rs`：

- `ScriptDocument`：
  - `schema_version: u32`（当前为 `1`）
  - `segments: Vec<ScriptSegmentRecord>`
- `ScriptSegmentRecord`：
  - `id: String`（唯一且不复用的稳定段落 ID，如 `seg-<8位hex>`；仅新建或覆盖导入时生成，追加导入与局部增删不重算已有段落 ID，防止 `takes/` 与 `manifest.json` 音频错位）
  - `section_title: Option<String>`
  - `speaker: String`
  - `spoken_text: String`（允许保留行内 `[原文|读法]` 发音覆写，由 `PronunciationNormalizer` 解析）
  - `directives: SegmentDirectives`（`pause_after_ms`、`speed`、`emotion`）

内容指纹 `content_fingerprint`、`display_text` 与 `resolved_tts_text` 继续在加载快照时由 `PronunciationNormalizer` 与 `cast` 配置实时派生。

## 二、两条导入路径

### 1. 普通用户确定性导入

适合已经有结构或半结构化文本的场景，零配置、纯本地即时完成。

- **触发入口**
  - 新建项目弹窗中支持直接拖入文件、选择文件或粘贴文本，创建时即完成解析并写入初始 `script.json` 与 `cast`。
  - 工作台顶部工具栏新增「导入文本」按钮，且主工作区支持直接拖入文本或字幕文件。
- **支持格式与编码**
  - 文件扩展名支持 `.txt`、`.md`、`.srt`、`.vtt`、`.ass`（含 `.ssa`），以及剪贴板直接粘贴纯文本。
  - 读取文件时自动剥离 UTF-8 BOM（`\u{FEFF}`）。若文件不是有效 UTF-8，直接返回明确错误提示，避免静默乱码。
- **格式解析与 Markdown 清洗规则**
  1. **字幕优先识别。** 命中 `[Events]` 节按 ASS/SSA 解析 `Dialogue` 行，提取正文与 `Name` 列作为说话人。命中时间戳行按 SRT/VTT 解析，剥离 HTML 标签与 `{\...}` 特效标签，其中 WebVTT 额外提取 `<v 说话人>` 标签中的角色名。字幕中若识别出 2 个及以上有效说话人则保留角色归属，否则全部归属项目默认角色。
  2. **Markdown 轻量清洗。** 导入 `.md` 或含 Markdown 语法的文本时，保留 `# ` / `## ` 标题作为 `section_title`；跳过 `---` 分隔线与 `![alt](url)` 图片行；将 `[文字](url)` 还原为 `文字`；剥离 `**`、`*`、`>` 引用符、`\` \`` 等排版符号，避免被当成朗读正文。
  3. **角色前缀识别与防误判阈值。** 同时兼容 `[@角色名] 台词` 与 `角色名：台词`（中英文冒号）。对于 `角色名：台词`，只有同时满足「全文识别出 2 个及以上不同角色」且「匹配行占非空行比例达到 50% 及以上」时才按多角色解析（无前缀续行拼到上一句末尾），否则整篇归属默认角色。
- **角色名边界清洗**
  - 统一把外部角色名中的连续空白替换为下划线 `_`，移除 `[` 与 `]`，并按字符数截断至 24 个字符以内，满足 `validate_speaker_name` 约束。
- **分段策略**
  - 导入弹窗提供三种分段策略，默认选中「智能分段」：
    1. **智能分段（默认）。** 保留原有空行与对话换行，仅当单段长度超过阈值（默认 100 字符）时，按句末标点 `。！？!?…`（含紧随的后引号与括号）自动切分为适合 TTS 合成的段落。
    2. **按每句分段。** 全文统一按句末标点拆分为单句。
    3. **严格按原空行。** 完全保留原文换行与空行结构。

### 2. AI 智能导入与外部 Agent 协作

适合小说章节、公众号长文、采访逐字稿等非结构化文本，自动区分对话与旁白。

- **内置全局 AI 服务模块（OpenAI 兼容）**
  - 在 `crates/takeone-core/src/ai/mod.rs` 抽象独立的全局 AI 客户端模块（复用现有 `reqwest`），统一封装 `AiProviderSettings`、`/v1/chat/completions` 请求、超时与错误映射以及连通性测试。
  - 在全局设置（[SettingsModal.tsx](../src/components/SettingsModal.tsx) 与 `TakeOneSettings`）新增全局「AI 服务」配置项，包含 `baseUrl`、`apiKey`、`model` 与连通性测试按钮。
  - 导入弹窗提供「AI 智能解析」开关（未配置全局 AI 服务时引导前往设置）。开启后由导入编排层调用全局 AI 模块，通过严格约束格式的系统提示词输出结构化 JSON（或极简 `[@角色名]` 文本再经确定性解析），明确禁止输出 `[情绪]`、`[停顿]` 或额外解释文字。
  - **长文分批处理**：当输入文本较长时，按自然段边界切分为每批约 3000～4000 字串行请求（将前序批次已出现的角色名传入后续批次保持称呼一致），合并结果后统一进入预览界面。
- **外部 Agent 协作**
  - 导入弹窗提供「复制 AI 格式化 Prompt」按钮，自动包含输出格式要求与当前项目 `cast` 角色名列表。
  - 外部 Agent 生成后可直接粘贴回导入弹窗，或由外部 Agent 直接更新项目目录下的 `script.json`（触发 [lib.rs](../src-tauri/src/lib.rs#L61) 文件监听热重载，后续也可通过 `takeone` CLI / MCP 接入）。

## 三、预览、角色映射与原子落盘

无论普通解析还是 AI 解析，最终都汇入统一的预览与落盘流程。

1. **预览内容**
   - 展示解析出的总段数、识别到的角色列表（含每个角色的台词句数），以及结构化段落列表预览（支持预览区快速微调）。
2. **角色映射与默认音色继承**
   - 对解析出的每个角色名，若已存在于当前项目的 `cast` 中，默认直接复用。
   - 若为新角色，默认自动在 `cast` 中新建一条 `CastAssignment`：优先继承 `cast[default_speaker].voice_id`（新建项目时继承用户选定的初始音色；若 `cast` 为空则回退全局 Voice Bank 首个可用音色）。同时也允许用户在预览区下拉将其映射到项目已有的其他角色。
3. **写入模式**
   - **新建项目时**：`create_project` 直接接收可选的初始 `ScriptDocument` 与 `cast` 映射一步落盘，不再先生成默认模板再覆盖。
   - **工作台内导入时**：若项目已有有效段落，提供「覆盖全部」与「追加到末尾」两种模式。写入命令在 `MutationScope::ProjectStructural` 锁保护下执行，先原子更新 `project.json` 中的 `cast`，再原子写入 `script.json`，最后返回最新 `WorkbenchSnapshot`（不自动触发 TTS 合成）。

## 四、核心数据结构与接口设计

### 1. Rust 核心类型（`crates/takeone-core`）

- 全局 AI 模块 `crates/takeone-core/src/ai/mod.rs`：
  - `AiProviderSettings`（挂载到 `TakeOneSettings.ai`）：`base_url`、`api_key`、`model`
  - `AiChatClient`：`chat_completion(system_prompt, user_prompt)`、`test_connection()`
- 剧本真源与导入模块（`domain/models.rs` & `domain/importer.rs`）：
  - `ScriptDocument`、`ScriptSegmentRecord`
  - `SplitStrategy`：`Smart` | `BySentence` | `PreserveParagraphs`
  - `TextImportWriteMode`：`Replace` | `Append`
  - `ImportedSpeakerSummary`、`TextImportPreview`

### 2. Tauri Commands（`src-tauri/src/lib.rs`）

- `test_ai_connection(settings)`：全局 AI 服务连通性测试。
- `preview_text_import(project_id?, raw_text?, file_path?, split_strategy)`：读取文本或本地文件，结合项目已有角色（若有 `project_id`）执行确定性解析并返回 `TextImportPreview`。
- `ai_format_import_text(project_id?, raw_text?, file_path?, split_strategy)`：读取全局 `AiProviderSettings` 并分批调用 `AiChatClient` 进行结构化解析，返回 `TextImportPreview`。
- `apply_text_import(project_id, segments, speaker_mappings, write_mode)`：在 `MutationScope::ProjectStructural` 锁内同步更新 `project.json` 的 `cast` 与 `script.json`，返回最新 `WorkbenchSnapshot`。
- `build_ai_import_prompt(project_id?)`：生成带当前项目角色表的可复制 Prompt。

## 五、实施顺序与验证计划

1. **`script.json` 真源替换（`crates/takeone-core` + `src-tauri` + `src/`）**：将 `ProjectStore` 与 `ProjectOrchestrator` 全链路（含 `import_media`、单句增删改、重命名角色、发音覆写）的读写真源直接替换为 `script.json`，更新文件监听列表（`script.json`、`project.json`、`manifest.json`）。同步保留工作台顶栏双视图切换，右侧文本视图作为纯文本剧本编辑器，从 `script.json` 生成可读剧本并在保存时解析写回 `script.json`。通过 `cargo test --offline --target-dir ./tmp/cargo-target -p takeone-core`。
2. **文本与字幕确定性导入器（`crates/takeone-core`）**：实现 `.txt` / `.md` / `.srt` / `.vtt` / `.ass` 解析、Markdown 清洗、防误判阈值、角色名清洗与三种分段策略，覆盖单元测试。
3. **全局 AI 模块与 Tauri 接口（`crates/takeone-core` + `src-tauri`）**：实现 `ai/mod.rs` 全局客户端、`TakeOneSettings.ai`（确保日志与报错不输出 `api_key`）、长文分批 AI 解析与 Tauri Commands，通过 `cargo check --offline --target-dir ./tmp/cargo-target`。
4. **前端界面、Mock 同步与 E2E（`src/` + `e2e/`）**：在 `SettingsModal.tsx` 增加全局「AI 服务」配置（密钥掩码输入）；新建文本导入弹窗并接入新建项目与工作台工具栏，使用 Tauri `onDragDropEvent` 监听文件拖放；同步更新 `src/api/backend.ts` 内存 Mock 以支持 Playwright E2E。通过 `./node_modules/.bin/tsc --noEmit`、`./node_modules/.bin/vite build --config vite.config.mjs --configLoader native --outDir ./tmp/dist` 与 Playwright E2E 验证。
