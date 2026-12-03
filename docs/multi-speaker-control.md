# TakeOne 多角色配音控制机制说明

本文档属于说明文档（Explanation），基于当前 Tauri v2 与 Rust 工作区代码，说明 TakeOne 如何从剧本解析、角色绑定、TTS 合成路由、前端工作台到多轨导出控制多角色配音，并记录已核实的功能缺陷、未接线字段、性能瓶颈与改进顺序。界面交互设计见 [TakeOne UI 与交互设计规格说明](./ui-design-spec.md)，整体产品决策见 [TakeOne v1 产品规格与决策记录](./product-decisions.md)。

## 总体判断

TakeOne 当前采用三层机制控制多角色配音。第一层是 `script.md`，通过段首 `角色名：台词` 声明说话人，并用 `[停顿]`、`[语速]` 与 `[情绪]` 做段级覆盖。第二层是 `project.json` 中的 `cast` 映射表，负责将具名角色绑定到音色库中的 `VoiceProfile`。第三层是导出阶段的 `StemExportMode::PerSpeaker`，为每个角色生成与全片等长的对齐 WAV 音轨。

核心主链路已经打通，但整体停留在最小可用阶段。角色级参数覆盖与项目私有音色仅停留在类型定义层，前端缺少角色表管理与角色名编辑入口，且新建项目的默认模板语法与解析器不匹配。在多角色交替合成场景下，当前单模型槽位与单槽克隆缓存设置会引发频繁重载。

## 四个核心数据层

多角色状态在 `crates/takeone-core` 中定义，并镜像到 [takeone.ts](../src/types/takeone.ts#L50-L224)。

- **剧本段落层 (`ScriptSegment` 与 `SegmentDirectives`).** 定义于 [script.rs](../crates/takeone-core/src/domain/script.rs#L8-L40)。每段台词携带 `speaker: Option<String>` 与 `directives`（包含 `pause_after_ms`、`speed`、`emotion`）。`speaker` 为 `None` 表示默认旁白，为 `Some(name)` 表示具名角色。`content_fingerprint` 对 `speaker`、`resolved_tts_text` 与全部三个指令字段做 SHA-256 哈希，见 [script.rs](../crates/takeone-core/src/domain/script.rs#L168-L190)。
- **项目角色映射层 (`ProjectConfig` 与 `CastAssignment`).** 定义于 [models.rs](../crates/takeone-core/src/domain/models.rs#L128-L194)。`default_voice_id` 服务于所有无前缀旁白段落。`cast: BTreeMap<String, CastAssignment>` 对具名角色做精确键查找，查不到时返回 `None`，不会回退到 `default_voice_id`，见 [models.rs](../crates/takeone-core/src/domain/models.rs#L188-L193)。`CastAssignment` 声明了 `speed` 与 `instruct`，但当前合成逻辑并未读取这两个字段。
- **音色资产层 (`VoiceProfile` 与 `VoiceSource`).** 定义于 [models.rs](../crates/takeone-core/src/domain/models.rs) 与 [voices.rs](../crates/takeone-core/src/store/voices.rs)。每个音色包含 `default_speed`、`language` 与三种音源形态，分别是 `Cloned`（参考音频与参考文本）、`Preset`（内置 CustomVoice 说话人与 `default_instruct`）和 `Designed`（自然语言音色描述 `instruct`）。
- **工作台同步状态层 (`SegmentSyncState` 与 `WorkbenchSnapshot`).** 定义于 [models.rs](../crates/takeone-core/src/domain/models.rs#L287-L292) 与 [projects.rs](../crates/takeone-core/src/store/projects.rs#L298-L436)。具名角色在 `cast` 中缺失时，该段状态变为 `UnmappedSpeaker(speaker)` 并汇总进 `unmapped_speakers`。角色重绑音色后，已有 Take 的 `TakeSource::Synthesized.voice_id` 与新 `resolved_voice_id` 不一致，段落自动变为 `Stale`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L337-L350)。

## 端到端控制流程

```mermaid
flowchart TD
	A["script.md (角色前缀与行内指令)"] --> B["ScriptParser::parse"]
	B --> C["ScriptSegment (speaker, directives, fingerprint)"]
	D["project.json (defaultVoiceID, cast, privateVoices)"] --> E["ProjectStore::load_snapshot"]
	C --> E
	E --> F{"speaker 绑定检查"}
	F -->|"未绑定"| G["UnmappedSpeaker 状态并阻断合成"]
	F -->|"已绑定"| H["ProjectOrchestrator::render_project"]
	H --> I{"VoiceSource 路由"}
	I -->|"Cloned"| J["base_tts + CloneIcl (参考音频变速缓存, 忽略 emotion)"]
	I -->|"Preset"| K["custom_voice_tts + CustomVoice (emotion 覆盖 default_instruct, 输出后变速)"]
	I -->|"Designed"| L["voice_design_tts + VoiceDesign (instruct 拼接 emotion, 输出后变速)"]
	J --> M["qwen3_forced_aligner 词级对齐与 QC"]
	K --> M
	L --> M
	M --> N["export_project (master.wav, PerSpeaker Stems, timeline.json)"]
```

### 1. 剧本解析与回写

`ScriptParser::parse` 按空行与 `#` 标题切分段落，见 [script.rs](../crates/takeone-core/src/domain/script.rs#L87-L166)。`extract_speaker` 用正则 `^([^\s:：\[\]#]{1,24})\s*[:：]\s*(.+)$` 提取行首角色名，并排除 `http` 与 `https`，见 [script.rs](../crates/takeone-core/src/domain/script.rs#L79-L82) 与 [script.rs](../crates/takeone-core/src/domain/script.rs#L192-L202)。匹配失败时归为 `speaker: None`。

`extract_directives` 扫描 `[...]` 并跳过含 `|` 的读法标记 `[原文|读法]`，解析 `停顿`、`pause`、`语速`、`speed`、`情绪`、`语气` 与 `emotion`。无法识别的方括号内容原样留在台词文本中，见 [script.rs](../crates/takeone-core/src/domain/script.rs#L204-L288)。结构化修改后由 `ScriptMarkdownRebuilder::rebuild` 回写为 `角色：台词 [停顿 ...] [语速 ...] [情绪 ...]`，见 [script.rs](../crates/takeone-core/src/domain/script.rs#L299-L343)。

### 2. 角色绑定与状态计算

`ProjectOrchestrator::assign_speaker` 是唯一的角色绑定入口，通过 Tauri 命令 `assign_speaker` 暴露，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L668-L694) 与 [lib.rs](../src-tauri/src/lib.rs#L894)。传入非空角色名时写入 `config.cast[name]`，传入 `None` 或空串时更新 `config.default_voice_id`。`ProjectStore::load_snapshot` 负责为每段解析 `resolved_voice_id`、计算 `SegmentSyncState`，并用 DJB2 哈希生成 `speaker_color_index`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L387-L391) 与 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1253-L1259)。

### 3. 合成路由与参数优先级

`ProjectOrchestrator::render_project` 先全量校验 `unmapped_speakers`，随后按剧本顺序逐段合成，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L767-L872)。音色查找先匹配 `config.private_voices`，再回退到全局 `VoiceBankStore`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L823-L829)。

语速当前只走两级优先级，即 `seg.directives.speed` 覆盖 `voice.default_speed`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1044)。因为 Qwen3-TTS 不支持原生 `speed` 请求字段，三种音色在 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1133-L1204) 中分别走不同路径：

- **`Cloned` 音色.** 路由到 `models.base_tts` 并构建 `TtsVoiceMode::CloneIcl`。当语速不为 `1.0` 时，系统对参考音频做变速不变调并缓存在 `runtime/stretched-refs/`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1206-L1250)。该分支忽略 `seg.directives.emotion`。
- **`Preset` 音色.** 路由到 `models.custom_voice_tts` 并构建 `TtsVoiceMode::CustomVoice`。`seg.directives.emotion` 直接替换音色自带的 `default_instruct`，语速在合成完成后对输出 WAV 做后置变速，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1051-L1078) 与 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1174-L1176)。
- **`Designed` 音色.** 路由到 `models.voice_design_tts` 并构建 `TtsVoiceMode::VoiceDesign`。`emotion` 以中文逗号拼接到 `instruct` 尾部，语速同样采用输出后置变速，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1191-L1194)。

采样参数（`temperature`、`top_p`、`top_k`、`repetition_penalty`）按模型家族全局读取自 `settings.json`，不支持按角色配置，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1054-L1056)。

### 4. 前端工作台交互

[Workbench.tsx](../src/components/Workbench.tsx#L805-L841) 在每条卡片上显示角色色点、角色名（空值显示 **默认旁白**）与 **未绑定音色** 红标。存在未绑定角色时，顶部显示引导条并禁用 **增量配音** 按钮，见 [Workbench.tsx](../src/components/Workbench.tsx#L647-L652) 与 [Workbench.tsx](../src/components/Workbench.tsx#L702-L721)。

右侧检查器展示选中段落的角色名与音色下拉框，切换音色会调用 `onAssignSpeaker` 并更新项目级 `config.cast[speaker]`，对该角色的全部段落生效，见 [Workbench.tsx](../src/components/Workbench.tsx#L1175-L1210)。界面当前没有角色名输入框或角色表，新增、切换或重命名角色只能切到 `script.md` 原文视图手动修改后保存，见 [Workbench.tsx](../src/components/Workbench.tsx#L1100-L1138)。

### 5. 多角色导出

`export_project` 调用 `AudioProcessor::master_and_concatenate` 拼接母带，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L930-L1029) 与 [audio.rs](../crates/takeone-core/src/store/audio.rs#L215-L359)。全片所有角色合并计算单一 `master_gain` 并归一化到目标 LUFS，不做分角色响度平衡，见 [audio.rs](../crates/takeone-core/src/store/audio.rs#L289-L304)。段间停顿统一取 `seg.directives.pause_after_ms` 或 `config.default_pause_ms`，不区分同角色连说与切换角色，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L965-L968)。

启用 `StemExportMode::PerSpeaker` 时，系统按角色在 `export/stems/speaker-<slug>.wav` 输出与全片等长、非发言时段补零的对齐分轨，无角色段归入 `speaker-default.wav`，见 [audio.rs](../crates/takeone-core/src/store/audio.rs#L328-L349)。字幕产物中仅 `timeline.json` 保留 `speaker` 字段，`captions.srt` 与 `words.json` 均不包含角色标识，见 [subtitle.rs](../crates/takeone-core/src/domain/subtitle.rs#L43-L92)。

## 关键文件分布

- [script.rs](../crates/takeone-core/src/domain/script.rs) 负责角色前缀正则、行内指令提取、指纹计算与 Markdown 重建。
- [models.rs](../crates/takeone-core/src/domain/models.rs) 定义 `ProjectConfig`、`CastAssignment`、`SegmentSyncState` 与 `slug_id`。
- [projects.rs](../crates/takeone-core/src/store/projects.rs) 负责快照构建、`assign_speaker`、`render_project`、`build_voice_mode` 与 `export_project`。
- [voices.rs](../crates/takeone-core/src/store/voices.rs) 管理全局音色库与参考音频路径解析。
- [audio.rs](../crates/takeone-core/src/store/audio.rs) 负责母带拼接、响度均衡与按角色分轨导出。
- [subtitle.rs](../crates/takeone-core/src/domain/subtitle.rs) 生成 `captions.srt`、`words.json` 与 `timeline.json`。
- [lib.rs](../src-tauri/src/lib.rs) 配置引擎最大常驻模型数并注册 42 个 Tauri IPC 命令。
- [App.tsx](../src/App.tsx) 与 [Workbench.tsx](../src/components/Workbench.tsx) 承接新建项目默认剧本、卡片色标、未绑定引导条、检查器音色绑定与导出浮层。
- [qwen3_tts.json](../.engine/macos-arm64/model_specs/qwen3_tts.json) 声明 Qwen3-TTS 会话级与请求级参数，包含 `voice_prompt_cache_slots`。

## 已知缺陷与实现缺口

### 1. 明确的功能 Bug

- **新建项目默认模板语法错误.** [App.tsx](../src/App.tsx#L29-L31) 将新建项目默认剧本预填为 `# 开场\n[主持人] 欢迎来到本期视频...`。后端正则 [script.rs](../crates/takeone-core/src/domain/script.rs#L81) 排除了 `[` 与 `]`，且 `extract_directives` 不认识 `[主持人]`。最终该段被解析为 `speaker: None`，字面 `[主持人]` 会留在台词里被送进 TTS 朗读。对照 [backend.ts](../src/api/backend.ts#L1033) 的 mock 数据使用的是正确的 `主持人：...` 语法。
- **一键绑定按钮绑错了默认音色.** [Workbench.tsx](../src/components/Workbench.tsx#L708-L719) 的 **全部绑定默认音色** 按钮调用 `onAssignSpeaker(sp, voices[0].id)`，绑定的是全局音色库第一项，而不是项目的 `snapshot.config.defaultVoiceID`。
- **检查器下拉框无法把未绑定角色直接绑到项目默认音色.** [Workbench.tsx](../src/components/Workbench.tsx#L1198-L1199) 将 `<select>` 的值设为 `selectedCard.resolvedVoiceId ?? snapshot.config.defaultVoiceID`。角色未绑定时下拉框表面已选中默认音色，直接选择该项不会触发 `onChange`，用户必须先选其他音色再切回默认音色。
- **单句合成在未绑定场景下前后端冲突.** 卡片 **合成此句**（[Workbench.tsx](../src/components/Workbench.tsx#L959)）与检查器 **重录新版本**（[Workbench.tsx](../src/components/Workbench.tsx#L1281)）均未禁用。后端 `render_project` 在过滤 `only_segment_id` 之前就校验了全剧本所有角色，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L782-L795)。只要剧本里有一个无关角色未绑定，其他已绑定角色的单句合成也会失败。
- **侧边栏就绪数与工作台不一致.** `ProjectStore::build_summary` 只比对了 `content_fingerprint` 与文件存在性，遗漏了 `voice_matches` 与未绑定角色校验，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L456-L467)。重绑角色音色后，项目列表仍显示旧的就绪数。
- **多行段落与含冒号普通句存在正则误判.** [script.rs](../crates/takeone-core/src/domain/script.rs#L81) 未开启 `(?s)`，多行段落中的 `.+` 无法跨换行匹配，整段退化为 `speaker: None` 并把 `主持人：` 读出声。反过来，单行段落中的 `12:30 开会` 或 `注意：别忘了` 会被误识别为角色名并触发未绑定阻断。
- **按角色分轨导出存在命名碰撞与旧文件残留.** [audio.rs](../crates/takeone-core/src/store/audio.rs#L332-L348) 将无角色段命名为 `"default"`，若剧本存在名为 `default` 的角色，两者会合并到同一轨。不同角色名经 `slug_id`（[models.rs](../crates/takeone-core/src/domain/models.rs#L438-L459)）清洗后可能产出相同文件名并覆盖前者，且重新导出前不会清理 `export/stems/` 下的历史文件。
- **强制对齐硬编码中文语言.** [projects.rs](../crates/takeone-core/src/store/projects.rs#L1088) 调用 `qwen3_forced_aligner` 时写死 `language: "Chinese"`，忽略了 `voice.language`，外语角色的词级时间戳对齐精度会下降（代码推断）。
- **角色色盘取模不均.** 后端 `stable_color_index` 对哈希取 `% 8`（[projects.rs](../crates/takeone-core/src/store/projects.rs#L1258)），前端 `SPEAKER_COLORS` 只有 6 种颜色再取 `% 6`（[Workbench.tsx](../src/components/Workbench.tsx#L74) 与 [Workbench.tsx](../src/components/Workbench.tsx#L777)），前两种颜色的撞色概率翻倍。

### 2. 未接线字段与规格差距

- **`CastAssignment.speed` 与 `CastAssignment.instruct` 完全未接线.** 这两个字段定义于 [models.rs](../crates/takeone-core/src/domain/models.rs#L132-L134) 与 [takeone.ts](../src/types/takeone.ts#L50-L54)，但 `synthesize_segment_with_retry` 从未读取，前端没有编辑入口，且 `assign_speaker` 每次调用都会将它们重置为 `None`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L680-L684)。
- **`private_voices` 只有半截查找逻辑.** `render_project` 虽优先查 `config.private_voices`，但 [lib.rs](../src-tauri/src/lib.rs#L884-L927) 没有项目私有音色的增删改命令，`synthesize_voice_audition` 忽略了它（[projects.rs](../crates/takeone-core/src/store/projects.rs#L882)），且 `resolve_reference_audio` 将相对路径拼到了全局 `voices_directory` 而非 `project_dir`（[voices.rs](../crates/takeone-core/src/store/voices.rs#L63-L78)）。
- **指纹包含了无效或非合成字段.** 克隆音色忽略 `[情绪]`，但 `emotion` 计入了 `content_fingerprint`，修改情绪会触发无实际变化的重配（[script.rs](../crates/takeone-core/src/domain/script.rs#L186-L188) 与 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1141-L1165)）。`pause_after_ms` 只在导出拼接时生效，却也计入指纹，调整停顿会强制重跑 TTS（[script.rs](../crates/takeone-core/src/domain/script.rs#L178-L180)）。
- **界面规格未落地且缺少自动化测试.** [ui-design-spec.md](./ui-design-spec.md#L59-L65) 要求检查器支持编辑角色名，并在未选中段落时显示项目概览，但 [Workbench.tsx](../src/components/Workbench.tsx#L1143-L1194) 将角色名渲染为只读文本并在无选中段时隐藏检查器，且缺少角色重命名、解绑与按角色批量重配命令。`e2e/` 中没有任何多角色 Playwright 用例，Rust 单元测试也未覆盖 `assign_speaker`、多角色 `render_project` 与 `UnmappedSpeaker` 流程。

### 3. 多角色性能瓶颈

- **单槽模型驱逐与对齐器乒乓重载.** [lib.rs](../src-tauri/src/lib.rs#L69) 将 `max_loaded_models` 硬编码为 `1`。`render_project` 按剧本顺序逐段串行渲染，且每句 TTS 后立刻调用 `qwen3_forced_aligner`，见 [projects.rs](../crates/takeone-core/src/store/projects.rs#L1083-L1097)。每合成一句都要卸载 TTS、加载 Aligner、再重载 TTS。多角色混用克隆、预设与设计音色时，不同 Qwen3-TTS 权重交替加载会进一步拉慢整片渲染（代码推断）。
- **克隆参考音频缓存默认仅 1 槽.** [qwen3_tts.json](../.engine/macos-arm64/model_specs/qwen3_tts.json#L285-L291) 中 `voice_prompt_cache_slots` 默认为 `1`。双人克隆对话交替发言时，每一句都会驱逐上一位角色的参考音频 prompt 缓存，导致重复编码（代码推断）。

## 生产化改进顺序

按投入产出比，多角色能力收口建议分四步推进：

1. **修复 P0 阻塞 Bug.** 将 [App.tsx](../src/App.tsx#L30) 的默认模板改为 `主持人：...`。将 [Workbench.tsx](../src/components/Workbench.tsx#L713) 改为绑定 `snapshot.config.defaultVoiceID`。给检查器音色下拉框增加未绑定空占位项。将 `render_project` 的未绑定校验缩小到 `only_segment_id` 目标段。同步修正 `build_summary` 就绪统计与 `extract_speaker` 的 `(?s)` 多行正则。
2. **补齐角色控制闭环.** 在 `Workbench` 增加项目级角色表（Cast Table），统一管理默认旁白音色、全部角色绑定与角色级 `speed`、`instruct` 覆盖，并在 `render_project` 接通 `段落指令 > 角色覆盖 > 音色默认` 三级优先级。同时在检查器开放角色名下拉与编辑，接入已有的 `update_segment` 命令。
3. **修正指纹与导出边界.** 将 `pause_after_ms` 移出 `content_fingerprint`。`PerSpeaker` 导出前清空 `export/stems/` 并对碰撞的 `slug_id` 去重。将对齐器语言改为读取 `voice.language`。为 `captions.srt` 增加可选角色前缀开关。
4. **消除多角色推理抖动.** 将 `render_project` 拆为两阶段流水线，先按模型检查点与角色分组批量跑 TTS，再统一批量跑 Aligner，同时将 `voice_prompt_cache_slots` 默认值调高到 4 或 8。
