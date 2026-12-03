# TakeOne 多角色配音控制设计规格

本文档定义通过 `/grill-me` 访谈确认的 TakeOne 多角色配音目标设计，覆盖统一领域模型、`[@角色名]` 剧本语法、顶部角色条与卡片直切交互、两阶段批量合成流水线、多角色导出以及代码改造清单。整体产品规格见 [TakeOne v1 产品规格与决策记录](./product-decisions.md)，界面架构见 [TakeOne UI 与交互设计规格说明](./ui-design-spec.md)。

## 设计目标与核心取舍

旧版实现把旁白（`speaker: None` + `default_voice_id`）、具名角色（`cast`）、项目私有音色（`private_voices`）和单句指令拆成了多套并行路径，导致界面没有角色管理入口、新建默认模板语法失效、单句合成被无关未绑定角色误伤，且多角色交替合成频繁触发显存重载。

新设计从第一性原理收敛为三条原则：

1. **旁白即角色.** 不再区分默认旁白与具名角色两套机制。每个项目内置默认角色（默认 `"旁白"`），所有段落都显式归属于某个非空角色名，所有音色统一收口到全局 Voice Bank。
2. **控制语法收口到 `[...]` 命名空间.** 剧本 `script.md` 中所有非朗读控制标记统一用方括号表达，段首使用 `[@角色名] 台词`，彻底消除正文冒号、时间、邮箱和 `@账号` 误判。
3. **角色级管理与单句编辑物理分离.** 中栏顶部常驻轻量角色条（Cast Strip）统一管全片角色绑定与人设，卡片芯片直切单句说话人，右侧检查器只管单句台词、指令与抽卡，不再暗改全局 `cast`。

## 一、统一领域模型

新模型直接收敛目标结构，不保留旧版 `defaultVoiceID`、`privateVoices` 与旧 `角色名：` 语法的兼容迁移层。

### 1. 项目配置 (`ProjectConfig`)

定义在 [models.rs](../crates/takeone-core/src/domain/models.rs) 与 [takeone.ts](../src/types/takeone.ts)：

- 移除 `default_voice_id` 与 `private_voices`。
- 新增 `default_speaker: String`，新建项目默认设为 `"旁白"`。
- `cast: BTreeMap<String, CastAssignment>` 存储项目全部角色配置。新建项目时自动在 `cast` 中写入 `default_speaker`，并绑定到用户选择的初始全局音色。
- `CastAssignment` 包含三个生效字段：
	- `voice_id: String`（必填，指向全局 Voice Bank 中的 `VoiceProfile.id`）。
	- `speed: Option<f64>`（可选，角色级默认语速倍率）。
	- `instruct: Option<String>`（可选，角色级默认情绪或风格提示词，仅对非克隆音色生效）。
- 移除 `VoiceScope::ProjectPrivate`，全部音色统一为全局 Voice Bank 资产。

### 2. 剧本段落 (`ScriptSegment`)

定义在 [script.rs](../crates/takeone-core/src/domain/script.rs) 与 [takeone.ts](../src/types/takeone.ts)：

- `speaker` 从 `Option<String>` 收敛为非空 `String`，非法无角色状态在编译期不可表达。
- `SegmentSyncState` 保留 `UpToDate`、`Stale`、`Missing` 与 `UnmappedSpeaker(String)`。当 `seg.speaker` 不在 `config.cast` 中（或绑定的 `voice_id` 不存在于全局 Voice Bank）时，该段进入 `UnmappedSpeaker` 状态。
- 角色色标统一前后端取模基数（统一 8 色或统一 6 色），不再出现后端 `% 8` 而前端 `% 6` 导致的撞色倾斜。

### 3. 三级参数优先级与缓存指纹

每次合成解析最终参数时，严格遵循三级覆盖顺序：

- **语速优先级.** `seg.directives.speed` > `cast[speaker].speed` > `voice.default_speed`。
- **情绪与风格优先级.** `seg.directives.emotion` > `cast[speaker].instruct` > 音色默认提示词。`Preset` 音色直接替换 `default_instruct`，`Designed` 音色以中文逗号拼接到 `instruct` 尾部，`Cloned` 音色忽略情绪指令。

为避免无效重配并确保角色级改动可靠失效，缓存指纹调整为两项明确规则：

- `pause_after_ms` 移出合成指纹。调整段后停顿只在连续通听与导出拼接时生效，不再触发 TTS 重配。
- 合成有效指纹（或 Take 对比元数据）改为基于实际送入引擎的 `speaker`、`resolved_tts_text`、`voice_id`、`effective_speed` 与生效后的 `effective_instruct`（克隆音色固定为 `None`）。修改角色级 `speed`、`instruct` 或重绑音色时，该角色受影响段落自动标记为 `Stale`；修改克隆角色的情绪不会触发无效重配。

## 二、`script.md` 语法规范

`script.md` 继续作为项目明文真源，支持外部编辑器与 AI Agent 直接读写。全部非朗读标记统一落在 `[...]` 控制域内：

- **段首角色前缀.** `[@角色名] 台词`。正则开启 `(?s)` 跨行匹配，仅在段落开头匹配一次，匹配形如 `^\[@([^\s\[\]]{1,24})\]\s*(.+)$`（不允许角色名含空白与方括号）。
- **行内控制指令.** 继续沿用 `[停顿 400ms]`、`[语速 1.08]`、`[情绪 兴奋]` 与读法覆写 `[原文|读法]`。因为只有角色标签紧跟 `@`，与行内指令零冲突。
- **取消块级状态机.** 不支持独占一行的跨段落角色切换，每段自包含说话人信息，任意复制、剪切或重排段落不会串角色。
- **纯文本粘贴兜底.** 未写 `[@角色名]` 前缀的普通段落自动归属 `config.default_speaker`（如 `"旁白"`），让单人口播贴稿零门槛。结构化编辑或保存回写（`ScriptMarkdownRebuilder`）时，每段统一规范输出为 `[@角色名] 台词`。
- **零正文误判边界.** 正文中的 `@账号`、`@Override`、邮箱 `hi@takeone.app`、时间 `12:30` 与冒号句 `注意：别忘了` 均不会触发角色解析。如果段落首字符恰为字面 `[@...]`，在前面加上 `[@旁白] [@...]` 或使用 `\[@...]` 转义即可保留为朗读文本。
- **新建项目默认模板.** [App.tsx](../src/App.tsx#L29-L31) 的默认模板同步改为 `[@旁白] 欢迎来到本期视频，今天我们来实测 TakeOne 本地配音工作台。`（或同步在 `cast` 注册模板中的角色）。

## 三、工作台交互与拦截规范

三栏工作室布局保持不变，但清晰划清角色级操作与单句级操作的界面边界。

### 1. 顶部轻量角色条（Cast Strip）

位于中栏顶部（筛选条上方或同区紧凑排列），常驻显示当前项目全部角色：

- 每个角色显示为一个紧凑胶囊，包含色点、`@角色名` 与当前绑定音色名。未绑定音色（或音色已从全局库删除）的角色胶囊标黄并带告警标识。右侧提供 **新建角色** 按钮。
- 点击任意角色胶囊弹出二级设置浮层，集中承接全部角色级操作：
	1. **绑定或切换音色.** 下拉选择全局 Voice Bank 音色。未绑定状态使用空占位项（`value=""`），保证用户可直接选定任意音色并触发 `onChange`。
	2. **角色级人设覆盖.** 可选设置本片专属语速滑块与情绪提示词（默认继承音色设置）。当绑定音色为 `Cloned` 时，情绪输入框自动隐藏或禁用并标注克隆音色不支持情绪指令。
	3. **重命名角色.** 修改角色名并原子更新 `cast` 键名、`default_speaker`（若为默认角色）与 `script.md` 中所有对应段落前缀。
	4. **删除角色.** 仅当该角色在 `script.md` 中无引用且不是 `default_speaker` 时允许删除。

### 2. 台词卡片芯片直切

每条台词卡片左上角展示 `@角色名` 色标芯片：

- 点击芯片直接弹出本片角色列表，点选即可切换该句说话人，同时支持在下拉底部输入新角色名并即时创建。
- 切换后直接调用 `update_segment` 写回 `script.md` 并刷新快照，无需切换到原文模式。
- 点击 **添加新段落** 时默认沿用当前选中段角色（无选中时使用 `default_speaker`）。

### 3. 右侧检查器职责收敛

右侧检查器只聚焦当前选中单句的精细控制：

- 移除检查器里的全局音色绑定下拉框，避免编辑单句时无意改动整个角色的音色。
- 保留该段角色只读提示（带快捷跳转或打开角色条弹层的入口）、本段读法覆写、段级语音指令（停顿、语速、情绪，其中克隆音色隐藏情绪项）、Take 列表与抽卡重录、质检详情与删除段落。

### 4. 未绑定角色按段精准拦截

- 未绑定音色的角色仅禁用自身段落的 **合成此句** 与 **重录新版本** 按钮，并在顶部角色条高亮待绑定胶囊。
- 其他已绑定角色的单句合成与抽卡完全放行，后端 `render_project` 校验未绑定角色时仅检查目标段落范围（`only_segment_id`）。
- 点击顶部 **增量配音**（全片渲染）时，只合成所有已绑定且待配或过期的段落，跳过未绑定段落，并在结束后提示跳过的未绑定角色名称。
- 同步修复 `ProjectStore::build_summary` 与 `load_snapshot` 的就绪统计口径，确保侧边栏计数实时一致。

## 四、两阶段批量合成流水线

为消除当前 `max_loaded_models: 1` 与每句即时对齐带来的反复模型驱逐，全片增量配音改为两阶段调度，单句合成路径保持低延迟即时完成：

```mermaid
flowchart LR
	A["筛选已绑定且待配/过期段落"] --> B["阶段一: 按 (TTS 检查点, speaker) 分组批量跑 TTS"]
	B --> C["写入 Take WAV 与 QC 重试"]
	C --> D["阶段二: 统一批量调用 qwen3_forced_aligner"]
	D --> E["写入 align.json 并更新 manifest.json"]
```

- **阶段一（分组 TTS）.** 将本次待合成段落按 `(TTS 模型变体, speaker)` 分组依次执行。同一模型检查点内的全部段落连续跑完，避免 `base_tts`、`custom_voice_tts` 与 `voice_design_tts` 之间来回切换。
- **阶段二（集中对齐）.** 待全部 TTS 阶段完成后，统一加载一次 `qwen3_forced_aligner` 为新生成的 Take 写入 `align.json`。对齐语言参数改为读取对应音色的 `voice.language`，不再硬编码 `"Chinese"`。
- **扩大克隆缓存槽位.** 将 [qwen3_tts.json](../.engine/macos-arm64/model_specs/qwen3_tts.json#L285-L291) 中 `voice_prompt_cache_slots` 默认值从 `1` 提高到 `8`，减少双人或多人克隆对话的参考音频重复编码。

## 五、多角色导出规范

- **分角色响度平衡.** `AudioProcessor::master_and_concatenate`（[audio.rs](../crates/takeone-core/src/store/audio.rs#L215-L359)）在拼接母带前，先按角色把各角色的全部有效片段均衡到一致的目标 LUFS，再做整体峰值限制（`-1 dBFS`）与拼接，消除克隆音色和预设音色之间的响度落差。
- **`words.json` 补齐角色元信息.** `SubtitleExporter::build`（[subtitle.rs](../crates/takeone-core/src/domain/subtitle.rs#L43-L92)）输出的每个词级条目补充 `speaker` 与 `segmentId` 字段，供下游剪辑和字幕工具按角色上色。
- **按角色分轨导出防冲突.** `StemExportMode::PerSpeaker` 导出前清空 `export/stems/` 目录下的历史文件。对清洗后出现碰撞的 `slug_id` 追加数字后缀（如 `-2`）去重。因已消除 `speaker: None`，不再存在无角色段与 `"default"` 角色混轨问题。
- **保持克制范围.** 不新增同角色与换人独立停顿开关，也不新增 `captions.srt` 角色前缀开关。

## 六、代码改造清单（待实施）

1. **领域与解析层 (`crates/takeone-core/src/domain/`).** 重构 `ProjectConfig`（`default_speaker` + `cast`，移除 `default_voice_id` 与 `private_voices`）、`ScriptSegment.speaker: String`、`[@角色名]` 跨行无状态解析与回写、新合成指纹计算（移出 `pause_after_ms`，纳入生效参数），以及 `words.json` 补充 `speaker` 与 `segmentId`。
2. **存储与编排层 (`crates/takeone-core/src/store/`).** 在 `ProjectOrchestrator` 实现 `upsert_cast_assignment`（含 `speed` 与 `instruct`）、`rename_speaker`、`delete_speaker`，改为按段范围校验未绑定角色、两阶段分组批量合成、对齐语言读 `voice.language`、修复 `build_summary` 统计、实现分角色响度平衡与 `export/stems/` 清理去重。同步调高 `qwen3_tts.json` 的 `voice_prompt_cache_slots` 至 `8`。
3. **IPC 桥接层 (`src-tauri/src/lib.rs`).** 暴露 `upsert_cast_assignment`、`rename_speaker`、`delete_speaker` 命令并更新 `create_project` 与快照 DTO。
4. **前端工作台 (`src/`).** 更新 `src/types/takeone.ts`、`src/api/backend.ts`（含 `BrowserFixtureBackend`）与 `App.tsx` 新建模板；在 `Workbench.tsx` 实现顶部轻量角色条与二级弹层、卡片 `@角色` 芯片直切、检查器去全局绑定、克隆音色隐藏情绪项与前后端统一色盘。
5. **测试验证.** 补齐 Rust 单测（`[@角色]` 解析回写、纯文本兜底、角色级参数优先级与指纹失效、两阶段渲染分组、分角色响度与分轨去重）与 Playwright E2E 多角色用例。
