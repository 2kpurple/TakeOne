# TakeOne v1 产品规格与决策记录

本文档记录通过 `/grill-me` 访谈全部拍板的产品形态与工作流决策。每一项均已确认，作为 `TakeOne` v1 开发的权威产品规格。UI 信息架构、交互细节与两阶段设计规格见 [TakeOne UI 与交互设计规格说明](file:///Users/purplek/Programming/creator/TakeOne/docs/ui-design-spec.md)，技术架构见 [TakeOne 系统架构说明](file:///Users/purplek/Programming/creator/TakeOne/docs/architecture.md)，引擎实证事实见 [audio.cpp 引擎参考手册](file:///Users/purplek/Programming/creator/TakeOne/docs/audiocpp-reference.md)。

## 已确认决策总览

| 编号 | 决策领域 | 已确认方案 |
| :--- | :--- | :--- |
| D1 | 平台与技术栈 | 纯 macOS（Apple Silicon 优先），纯 Swift 6（SwiftUI + AppKit），底层对接 `0xShug0/audio.cpp`（`audiocpp_server`） |
| D2 | 入口与协作 | 共享 `TakeOneCore`，同时交付 `takeone` CLI、`takeone mcp`（stdio）与 `TakeOne.app`（SwiftUI），共用单例 `audiocpp_server` |
| D3 | Voice Bank（音色库） | 全局 Voice Bank 统一管理全部音色（克隆、预设、设计，支持设计音色一键固化为克隆音色），移除项目私有音色，项目内只存角色映射与角色级语速、情绪覆写 |
| D4 | Project（项目形态） | 默认托管工作区（新建零弹窗）加底层统一明文文件夹，同时支持挂载任意外部视频工程目录 |
| D5 | 口播稿真源（`script.md`） | 纯 Markdown 段落，旁白也是普通角色（项目默认内置 `"旁白"`），全部控制语法统一收口在 `[...]` 内：段首用 `[@角色名] 台词` 指定说话人（未写前缀的纯文本自动归属默认角色），停顿与情绪用 `[停顿 400ms]`、`[语速 1.08]`、`[情绪 兴奋]`，改字按有效合成指纹增量更新 |
| D6 | 主工作台界面 | 剧本卡片工作台（左栏项目与音色，中栏顶部常驻轻量角色条管理角色绑定、改名与人设，卡片点击 `@角色` 芯片直切说话人，右侧检查器聚焦单句编辑与多 Take 对比，底部总音频波形试听，支持一键切回原始 `script.md`） |
| D7 | ASR 与对齐结合方式 | 统一进同一套项目与台词卡片模型，新建项目支持「口播稿配音」或「导入音视频（VAD + ASR + 对齐生成可编辑卡片）」，并支持对真人录音单句用 TTS 补录替换 |
| D8 | 抽卡质量控制（QC） | 轻量硬故障自动换 seed 重试（时长失控、纯静音、异常首尾大段空白）加 ForcedAligner 词覆盖率漏字提示，首期不引入 38 MB ONNX 声纹模型，细节靠人工一键 Retake 与多 Take 对比 |
| D9 | 导出物与母带处理 | 默认导出 `master.wav`、`captions.srt`、`words.json`（含 `speaker` 与 `segmentId`）、`timeline.json` 与可选按段或按角色分轨 WAV；导出时默认开启无损非破坏性母带处理（裁首尾冗余静音并同步修正时间轴、极短淡入淡出防爆音、分角色响度平衡至 -16 LUFS，原始 take 保持不动） |
| D10 | 播放模式与交付节奏 | 首期只做离线分段合成（暂缓 SSE 流式），先落地 `TakeOneCore` + CLI + MCP 跑通全链路，再叠加 SwiftUI 界面；本地自编译起步，稳定后做非沙盒公证 DMG 分发 |

## 关键产品细节展开

### 1. 全局 Voice Bank 与项目角色表

- **全局 Voice Bank（`~/Library/Application Support/TakeOne/voices/`）.** 统一纳管全部克隆音色（参考 WAV 与参考文本）、CustomVoice 预设音色与 VoiceDesign 自然语言设计音色。设计音色生成满意样音后支持一键固化为克隆音色，保证长视频跨句音色一致。不再维护项目私有音色。
- **项目内（`project.json`）.** 旁白本身即为普通角色。项目保存 `defaultSpeaker`（默认 `"旁白"`）与 `cast` 映射表，每个角色绑定全局 `voiceID` 并可选覆写角色级语速与情绪提示词。详细多角色控制规格见 [TakeOne 多角色配音控制设计规格](./multi-speaker-control.md)。

### 2. 统一的段级台词与多 Take 模型

无论是从 `script.md` 生成的配音项目，还是从外部音视频导入转写的项目，内部共享同一套 `ScriptSegment` 与 `Take` 结构：

- `TakeSource.recordedOriginal` 来自导入音视频经 Silero VAD 与 Qwen3-ASR 切分后的原始人声片段。
- `TakeSource.synthesized` 来自 Qwen3-TTS 合成的新候选，保留每次重录的种子、模型与参数。

用户改完某段转写错字后既可以直接导出修订后的字幕，也可以对任意一句点击「用克隆音色补录」，在同一个项目里无缝完成真人录音与 AI 配音混编。

### 3. `script.md` 轻语法约定

- 空行自然切分段落。
- 全部非朗读控制标记统一收口在 `[...]` 命名空间内。段首使用 `[@角色名] 台词` 指定说话人（无块级状态机，支持多行段落），未写前缀的纯文本段落自动归属项目 `defaultSpeaker`（如 `"旁白"`），结构化回写时统一补齐每段 `[@角色名] 台词`。未在 `cast` 中绑定音色的角色仅拦截自身段落合成，并在顶部角色条标黄提示绑定。
- 可选行内指令 `[停顿 400ms]`、`[语速 1.08]`、`[情绪 兴奋]` 与读法覆写 `[原文|读法]` 在送入 TTS 前由解析器剥离并转为对应请求参数与段间停顿，绝不把标记本身读出声。`[停顿]` 不计入合成指纹，调整停顿不触发重配。

### 4. 导出与时间轴一致性保证

- 原始 `takes/seg-XXX/take-NN.wav` 与 `take-NN.align.json` 永不覆盖修改。
- 导出 `master.wav` 时若启用自动母带处理，先计算每段裁剪掉的头部静音偏移量 `trimHeadMs`，再将每段的词级时间戳加上 `segmentStartMs - trimHeadMs` 汇总写入全局 `words.json` 与 `captions.srt`，确保裁剪静音与响度均衡后字幕仍保持毫秒级对齐。
