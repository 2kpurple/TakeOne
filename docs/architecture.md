# TakeOne 系统架构说明

本文档属于说明文档（Explanation），解释 TakeOne 为何采用纯 Swift 与 `audio.cpp` 组合、核心领域数据形状、CLI 与 MCP 与 SwiftUI 如何共享同一推理引擎，以及分阶段验证计划。引擎协议与参数细节见 [audio.cpp 引擎参考手册](file:///Users/purplek/Programming/creator/TakeOne/docs/audiocpp-reference.md)，全部已确认的产品规格见 [TakeOne v1 产品规格与决策记录](file:///Users/purplek/Programming/creator/TakeOne/docs/product-decisions.md)。

## 为什么选择纯 Swift 与 `audio.cpp`

TakeOne 只面向 macOS，不计划支持 Windows，且首期同时覆盖 TTS、ASR、ForcedAligner 和 VAD。这套约束决定了两个基础技术选型。

1. **界面与宿主用纯 Swift（SwiftUI 与 AppKit），不用 Tauri。** 放弃 Tauri 的主要原因不是包体（Tauri 2 复用系统 `WKWebView`，空壳仅 5 到 10 MB），而是纯 Swift 可直接调用 `AVAudioEngine`、`AVAudioConverter` 和 `AudioToolbox` 处理录音、波形、16 kHz 重采样与导出，避免 Rust 与 WebView 之间的序列化层。
2. **推理层直接接入 `0xShug0/audio.cpp`（Apache 2.0）。** 在同时需要 Qwen3-TTS、Qwen3-ASR、Qwen3-ForcedAligner 和 Silero VAD 且计划后续接入更多开源音频模型的前提下，`audio.cpp` 将全部模型收口在单个无 Python 依赖的 C++ 二进制与一套 HTTP 接口中，并具备官方 HuggingFace 与 ModelScope 双源单文件 GGUF 权重。

## 主动裁减的三类过度设计

为避免抽象膨胀，本架构明确砍掉三类常见的中间层。

- **不写 Swift 侧自定义 `MemoryCoordinator`。** `audiocpp_server` 已在 `server.json` 中原生提供 `lazy_load`、`max_loaded_models`、`idle_unload_ms` 和 `min_free_memory_mb`，并开放无需 `--ui-management` 的 `/v1/tasks/unload_all_models`。直接由 `server.json` 声明内存策略，比跨进程维护影子状态更可靠。
- **首期不建空洞的多引擎 `EngineProtocol`。** `model_specs/*.json` 本身就是权威模型元数据。Swift 侧用数据驱动的 `ModelRegistry` 解析规约并补充内置 `silero_vad` 即可扩展新模型，等未来真的需要引入第二套推理后端（如 MLX Swift）时再抽象协议。
- **不把进程、配置、探活和 HTTP 拆成多层薄包装。** 全部合并为单个高深度 `actor AudioEngine`，隐藏进程生命周期、端口分配、Wire DTO 和 Metal 降级逻辑。

## 核心领域模型与编译期约束

所有已知的 `audio.cpp` 运行时陷阱在 `TakeOneDomain` 中转化为值类型与枚举约束，阻止非法请求进入网络边界。

- **检查点分型。** 将 `TTSVoiceMode` 拆分为 `cloneICL(modelID, referenceAudio, referenceText: NonEmptyString)`、`cloneXVector(modelID, referenceAudio)`、`customVoice(modelID, voice: CustomVoiceID, instruct)` 和 `voiceDesign(modelID, instruct: NonEmptyString)`。ICL 模式漏传参考文本或把 `CustomVoice` 误用于克隆在编译期即被拒绝。
- **严格正数类型。** 使用 `PositiveFiniteDouble` 包装 `speed`、`temperature`、`subtalkerTemperature`、`repetitionPenalty` 和 `audioChunkDurationSec`，阻断 JSON `min: 0` 与运行时要求大于 `0` 之间的冲突。
- **离线时间戳互斥与语种子集。** 使用 `ASRMode.offline(timestamps: TimestampOptions?)` 与 `ASRMode.streaming` 阻止流式模式携带时间戳；`TimestampOptions.recommended` 默认开启 `preservePunctuation: true` 与 `clampToAudio: true`；对齐接口参数限定为 11 语种的 `AlignerLanguage` 枚举。
- **统一的台词与多 Take 模型。** 每个视频项目包含一份可读的口播稿（`script.md`，纯 Markdown 空行分段，支持单人口播无前缀、多角色 `角色名：台词` 与 `[停顿 400ms]` 轻标记）、派生索引（`manifest.json`）以及按段落目录隔离的多个候选（`takes/seg-XXX/take-NN.wav` 与 `take-NN.align.json`）。`TakeSource` 区分 `.recordedOriginal`（导入音视频经 VAD 与 ASR 切分）与 `.synthesized`（TTS 生成），使纯配音、纯转写对齐与真人局部补录共享同一套模型。每段记录输入指纹，重跑项目时指纹未变的段落直接跳过。
- **轻量生成质检与非破坏性母带导出。** 合成完成后检查硬故障（时长失控、纯静音、异常首尾空白）并自动换 seed 最多重试 2 次，同时利用 ForcedAligner 词覆盖率提示疑似漏字。导出 `master.wav` 时默认执行非破坏性母带处理（裁剪首尾冗余静音并同步修正 `words.json` 与 `captions.srt` 时间轴偏移、短淡入淡出防爆音、-16 LUFS 响度均衡），支持同步导出按段或按角色拆分的分轨 WAV。

## 多入口共享架构（SwiftUI、CLI 与 MCP）

TakeOne 不是把 MCP 塞进桌面 App 进程，而是以共享库 `TakeOneCore` 为中心挂载三个薄入口：

```mermaid
flowchart TB
	GUI["TakeOne.app (SwiftUI)"] --> Core["TakeOneCore (Swift Package)"]
	CLI["takeone CLI (--json / 文本)"] --> Core
	MCP["takeone mcp (stdio JSON-RPC 2.0)"] --> Core
	Core --> Proj["视频项目目录 (明文文件 + 项目级文件锁)"]
	Core --> Lock["engine.lock.json (flock 复用或拉起)"]
	Lock --> Server["单例 audiocpp_server (127.0.0.1 + Metal)"]
```

### 单例本地引擎守护机制

为了避免 GUI 与 CLI 或 MCP 同时运行导致 Metal 重复加载多份模型权重，所有入口共用 `~/Library/Application Support/TakeOne/engine.lock.json`（记录 `pid`、`port`、`configHash` 与 `backend`）。

1. 任意入口发起推理前读取 `engine.lock.json` 并请求 `GET /health`。
2. 若健康且配置哈希一致，直接复用该端口。`audiocpp_server` 默认串行路由自带互斥排队，可安全承接多客户端顺序请求。
3. 若引擎未启动或 PID 已失效，通过 `flock` 获取排他锁，生成显式指定 `"backend": "metal"`、`lazy_load: true`、`max_loaded_models: 1`、`idle_unload_ms: 180000` 的 `server.json`，拉起唯一一份 `audiocpp_server`，并用一段 0.5 秒 16 kHz 静音 WAV 跑 `silero_vad` 探活。
4. 若 Metal 探活失败，自动切换 `"backend": "cpu"` 重启并对外报告降级状态。若推理请求因 Metal 卡死超时（`--busy-timeout-ms` 无法打断卡死算子），直接向子进程发 `SIGTERM` 并在宽限后 `SIGKILL`，由下次请求按 300 秒内最多重启 3 次的熔断窗口拉起干净进程。

### CLI 与 MCP 一体化命令面

`takeone` 是独立的纯 Swift CLI 可执行文件，同时通过 `takeone mcp` 子命令暴露标准 MCP stdio 服务，两者复用完全相同的用例函数。

| CLI 命令 | 对应 MCP 工具 | 职责 |
| :--- | :--- | :--- |
| `takeone init <target> --voice <id>` | `project_init` | 创建视频项目并初始化 `project.json` 与 `script.md` |
| `takeone status <target>` | `project_status` | 对比 `script.md` 与 `manifest.json`，输出过期、待配与定稿段落 |
| `takeone render <target> [--seg <id>]` | `project_render` | 增量合成过期段落并调用 ForcedAligner 生成词级时间轴 |
| `takeone retake <target> <seg-id> [--seed <n>]` | `segment_retake` | 换随机种子生成新候选 take 并保留历史 take |
| `takeone select <target> <seg-id> <take-id>` | `segment_select` | 选定某段的定稿 take |
| `takeone export <target>` | `project_export` | 拼接 `master.wav`，同时输出 `captions.srt`、`words.json` 与 `timeline.json` |
| `takeone transcribe <audio> [--align]` | `audio_transcribe` | 运行 Qwen3-ASR、Silero VAD 与 ForcedAligner 输出文稿与时间轴 |
| `takeone align <audio> <script>` | `audio_align` | 对已有录音与口播稿做强制对齐 |
| `takeone voices list / add <wav>` | `voices_list` / `voices_add` | 管理全局音色库，导入参考音色时自动用 ASR 补全参考文本 |

## 模块边界与四阶段交付顺序

工程采用单个 Swift Package，通过访问控制隔离内部实现：

- `Sources/TakeOneDomain/` 零依赖值类型、规约解析、`script.md` 解析、指纹计算与字幕导出纯函数。
- `Sources/TakeOneEngine/` 单例 `engine.lock.json` 协调、`actor AudioEngine`、Metal 探活与 `private` Wire DTO。
- `Sources/TakeOneStore/` 项目目录原子读写（临时文件后 `rename`）、全局模型断点续传下载与全局 Voice Bank 存储。
- `Sources/takeone/` CLI 与 `takeone mcp` stdio 服务。
- `Sources/TakeOneApp/` 薄 SwiftUI 工作台，监听项目目录变化实现与 AI 实时同步。

构建按 4 个可实机验证的单元依次推进：

1. **单元一，领域模型与规约解析（`TakeOneDomain`）。** 验收门禁为 `swift test` 覆盖检查点互斥、`PositiveFiniteDouble` 校验、流式时间戳互斥、`script.md` 解析与枚举预设展开。
2. **单元二，单例引擎与真实探活（`TakeOneEngine`）。** 验收门禁为集成测试真实拉起 `audiocpp_server`，验证 Metal 探活、故障回退 CPU、并发双客户端复用同一引擎、真实人声 VAD 检测以及退出零孤儿进程。
3. **单元三，模型下载与 CLI/MCP 全链路（`TakeOneStore` + `takeone`）。** 验收门禁为下载真实 Qwen3 GGUF 权重并跑通 `init -> render -> retake -> select -> export`、独立对齐和带时间戳离线 ASR，同时验证 `max_loaded_models: 1` 切换释放内存。
4. **单元四，SwiftUI 审听工作台（`TakeOneApp`）。** 验收门禁为三段文稿全量配音与对齐后仅改第二段重跑，验证一三段命中指纹不发请求，且外部 CLI 改动实时反映在界面。
