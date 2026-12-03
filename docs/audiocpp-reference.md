# `audio.cpp` 引擎参考手册

本文档属于参考文档（Reference），只记录已从二进制与规约文件验证的事实。核查来源为 [audiocpp_server](file:///Users/purplek/Programming/creator/TakeOne/ShengMo.app/Contents/Resources/engines/macos-arm64/audiocpp_server)（`audio.cpp`，ShugoAI LLC，Apache 2.0，Darwin arm64，编译后端 `cpu,metal`）以及 [model_specs](file:///Users/purplek/Programming/creator/TakeOne/ShengMo.app/Contents/Resources/engines/macos-arm64/model_specs) 中的 JSON 文件。

## 官方源与许可

- 引擎源码与预编译发布包地址为 `https://github.com/0xShug0/audio.cpp`（协议为 Apache 2.0）。
- 官方 GGUF 权重仓库位于 HuggingFace `audio-cpp/audio.cpp-gguf` 与 ModelScope `audio-cpp/audio.cpp-gguf`。
- Apache 2.0 只覆盖 `audio.cpp` 运行时代码，不覆盖具体模型权重。每个模型保留其原始发布协议（Qwen3-TTS、Qwen3-ASR 与 Qwen3-ForcedAligner 为 Apache 2.0）。

## CLI 启动参数

| 参数 | 类型与默认值 | 说明 |
| :--- | :--- | :--- |
| `--config <path>` | 必填（除非传 `--ui`） | 指定 `server.json` 配置文件路径 |
| `--no-ui` | 开关 | 关闭内置 WebUI |
| `--ui-management` | 开关 | 解锁 `/v1/models/load`、`/v1/models/unload` 与 `/v1/ui/models/*` |
| `--host <ip>` | 默认 `127.0.0.1` | 仅接受 IPv4 地址 |
| `--port <n>` | 默认 `8080` | 范围 `1` 到 `65535` |
| `--backend <name>` | 帮助文本默认 `cuda` | 本机 macOS 二进制仅编译 `cpu` 与 `metal`，必须显式指定 |
| `--device <id>` | 整数 | 目标计算设备编号 |
| `--list-devices` | 开关 | 打印可用设备列表并退出 |
| `--threads <n>` | 正整数 | CPU 线程数 |
| `--busy-timeout-ms <ms>` | 默认 `300000` | 队列等待超时，超时返回 `503 server_busy`，不会打断已在执行的 Metal 推理 |
| `--max-loaded-models <n>` | 默认 `0`（不限） | 设为 `1` 时只驻留一个模型并按 LRU 自动卸载空闲模型 |
| `--idle-unload-ms <ms>` | 默认 `0`（关闭） | 模型空闲超过该毫秒数后自动卸载，下次请求懒加载 |
| `--min-free-memory-mb <mb>` | 默认 `0`（关闭） | 可用内存低于该阈值时拒绝加载并返回 `503 insufficient_memory` |
| `--model-spec-override <path>` | 路径或 `embedded` | 覆盖 `model_specs` 目录或文件 |
| `--log` / `--log-file <path>` | 开关 / 路径 | 开启日志输出或写入指定日志文件 |
| `--load-progress 0\|1` | 布尔 | 输出加载阶段与权重上传进度日志 |
| `--parallel-jobs` | 开关（实验性） | 二进制明确警告在 Metal 上未经验证，生产环境不应启用 |

`audiocpp_server` 处理 `SIGINT` 与 `SIGTERM` 以优雅退出，并忽略 `SIGPIPE`。

## `server.json` 顶层与模型字段

顶层字段包含 `host`、`port`、`backend`、`device`、`threads`、`lazy_load`、`log_request_body`、`max_request_body_bytes`、`busy_timeout_ms`、`max_loaded_models`、`idle_unload_ms`、`min_free_memory_mb`、`ui_management`、`cors_origins`、`model_spec_override`、`default_session_options`（键名必须为 `<family>.<option>`）、`voice_dir` 和 `models`。

`models` 数组中每条记录支持 `id`、`path`、`family`、`task`、`mode`、`backend`、`device`、`threads`、`busy_timeout_ms`、`config`、`weight`、`load_options`、`session_options`、`default_request_options`、`instruct`、`voice_presets` 和 `default_voice_preset`。

## HTTP 端点、响应头与错误格式

### 核心端点

| 端点 | 方法与请求格式 | 响应与约束 |
| :--- | :--- | :--- |
| `/health` | `GET` | 返回 `{"status":"ok","backend":"...","models":<n>,...}` |
| `/v1/models` | `GET` | 返回已配置与已加载模型列表，支持 `include_session_options=true` |
| `/v1/tasks/unload_models` | `POST` JSON `{"model_ids":[...]}` | 卸载指定模型，无需 `--ui-management` |
| `/v1/tasks/unload_all_models` | `POST` | 卸载全部驻留模型，无需 `--ui-management` |
| `/v1/models/load` | `POST` JSON | 动态注册并加载模型，未开 `--ui-management` 时返回 `403 forbidden` |
| `/v1/models/unload` | `POST` JSON `{"id":"..."}` | 卸载模型，未开 `--ui-management` 时返回 `403 forbidden` |
| `/v1/audio/speech` | `POST` JSON | 离线默认返回 `audio/wav` 字节流；`response_format=json\|b64_json` 返回 JSON；流式需 `mode=streaming` |
| `/v1/audio/transcriptions` | `POST` JSON 或 multipart WAV | 返回 `{"text":...,"timing":...}`，流式模型支持 `stream=true` SSE |
| `/v1/audio/transcriptions/details` | `POST` JSON 或 multipart WAV | 拒绝 `stream=true`，返回 `text`、`language`、`sample_rate`、`words`、`speaker_turns`、`timing` |
| `/v1/audio/alignments` | `POST` 仅限 `multipart/form-data` | 字段为 `file`、`model`、`text`、`language`，返回含秒数与采样点的 `words` |
| `/v1/tasks/run` | `POST` JSON `{"model":"...","request":{...}}` | 通用任务入口，支持 VAD（返回 `segments`）、独立对齐（返回 `words`）和探活 |

### 响应头与错误体

- 音频响应头前缀固定为 `X-AudioCPP-`，包含 `X-AudioCPP-Wall-Ms`、`X-AudioCPP-Audio-Duration-Ms` 和 `X-AudioCPP-RTF`。
- JSON 错误体固定为 `{"error":{"message":"...","type":"..."}}`。
- 常见状态码与错误类型为 `400 invalid_request_error`、`403 forbidden`、`404 not_found`、`413 Payload Too Large`、`500 server_error`、`503 server_busy` 和 `503 insufficient_memory`。

## Qwen3 全家桶与 Silero VAD 规约约束

### `qwen3_tts`（[qwen3_tts.json](file:///Users/purplek/Programming/creator/TakeOne/ShengMo.app/Contents/Resources/engines/macos-arm64/model_specs/qwen3_tts.json)）

- 支持 10 种语言（`zh`、`en`、`ja`、`ko`、`de`、`fr`、`ru`、`pt`、`es`、`it`），仅支持 12 Hz tokenizer 检查点。
- 单一家族下存在三个互不兼容的检查点变体。
  1. `Base` 仅支持 `tts` 与 `clone`，每次请求必须传参考音频，当 `x_vector_only_mode=false` 时必须传 `reference_text`。存在 `0.6B` 与 `1.7B` GGUF，其中默认 1.7B 文件名带 `_v2` 后缀（`Qwen3-TTS-12Hz-1.7B-Base-GGUF/qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf`）。
  2. `CustomVoice` 仅支持 `tts`，拒绝 `clone` 与 `design`，必须传检查点内置 `voice_id`（`aiden`、`dylan`、`eric`、`ono_anna`、`ryan`、`serena`、`sohee`、`uncle_fu`、`vivian`），可选 `instruct`。仅有 `1.7B` GGUF。
  3. `VoiceDesign` 仅支持 `tts` 与 `design`，必须传 `instruct`。仅有 `1.7B` GGUF。
- 常用 session 选项包含 `qwen3_tts.mem_saver`（请求后释放 talker 缓存图）、`qwen3_tts.stitch_decode`（跨分块一次性声码解码）和 `qwen3_tts.voice_prompt_cache_slots`（克隆提示缓存槽位数，默认 `1`）。
- 数值约束陷阱为 JSON 中 `temperature`、`subtalker_temperature`、`repetition_penalty` 声明 `min: 0`，但运行时严格要求大于 `0`。

### `qwen3_asr`（[qwen3_asr.json](file:///Users/purplek/Programming/creator/TakeOne/ShengMo.app/Contents/Resources/engines/macos-arm64/model_specs/qwen3_asr.json)）

- 支持 30 种语言加 22 种中文方言，默认推荐包为 `Qwen3-ASR-1.7B-GGUF/qwen3-asr-1.7b-q8_0.gguf`（另有 `0.6B` 版本）。
- 关键 session 选项为 `qwen3_asr.forced_aligner_path`（指向 ForcedAligner GGUF）和 `qwen3_asr.vad_model_path`（默认相对路径 `assets/framework/models/silero_vad`）。
- 开启 `return_timestamps=true` 时有四条硬约束。第一，流式模式下会被直接拒绝。第二，必须已配置 `forced_aligner_path` 且存在指定或检出语言。第三，`audio_chunk_mode="auto"` 会从 30 秒固定切分静默切换为 15 秒 VAD 切分。第四，默认会用对齐词表重建文本并剥离标点，必须显式传 `preserve_punctuation=true` 并在需要时传 `clamp_timestamps_to_audio=true`。

### `qwen3_forced_aligner`（[qwen3_forced_aligner.json](file:///Users/purplek/Programming/creator/TakeOne/ShengMo.app/Contents/Resources/engines/macos-arm64/model_specs/qwen3_forced_aligner.json)）

- 仅支持 `offline` 模式与 `align` 任务，默认推荐包为 `Qwen3-ForcedAligner-0.6B-GGUF/qwen3-forced-aligner-0.6b-q8_0.gguf`。
- 仅支持 11 种语言（`zh`、`en`、`yue`、`fr`、`de`、`it`、`ja`、`ko`、`pt`、`ru`、`es`），是 `qwen3_asr` 语种集合的严格子集。
- 运行时必须同时提供音频、文稿文本和语言，且明确拒绝独立长音频自动切分，调用方必须先按句或按段切分音频。

### `silero_vad`

- 不存在对应的 `model_specs/*.json`，加载器 `SileroVADLoader` 直接编译在 `audiocpp_server` 内，权重位于 [silero_vad_16k.safetensors](file:///Users/purplek/Programming/creator/TakeOne/ShengMo.app/Contents/Resources/engines/macos-arm64/assets/framework/models/silero_vad/silero_vad_16k.safetensors)（1.2 MB）。
- 仅支持 `sample_rate=16000`；流式模式要求单声道且每块精确为 512 个采样点。
- 通过 `/v1/tasks/run` 调用时，返回数组字段名为 `segments`，元素包含 `start_sample`、`end_sample`、`confidence` 和可选 `text`。

### Spec 预设展开规则

部分 JSON 枚举字段使用 `"preset"` 替代内联 `"values"` 数组，解析器需内置两张展开表：

- `weight_type_full` 对应 `native`、`f32`、`f16`、`bf16`、`q8_0`。
- `weight_type_conv` 对应 `native`、`f32`、`f16`。

## Qwen3-TTS 本地 C++ 推理引擎横向对比

| 方案 | 加速后端 | Qwen3-TTS 变体 | 多模型与 ASR/对齐能力 | 交付形态 | 开源协议 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `0xShug0/audio.cpp` | GGML Metal、Accelerate、CPU | Base、CustomVoice、VoiceDesign 全套 | 支持 130+ 模型家族，原生含 Qwen3-ASR、ForcedAligner、Silero VAD | 本地 HTTP 服务 `audiocpp_server` 与 CLI | Apache 2.0 |
| `ServeurpersoCom/qwentts.cpp` | GGML Metal、CPU | Base、CustomVoice、VoiceDesign 全套 | 仅 Qwen3-TTS | CLI、HTTP 服务与纯 C ABI 动态库 `libqwen.dylib` | MIT |
| `predict-woo/qwen3-tts.cpp` | GGML Metal 与 CoreML (ANE) 混合 | Base、VoiceDesign（缺 CustomVoice） | 仅 Qwen3-TTS | CLI 与 C++ 库（需额外 `.mlpackage`） | 早期仓库未附正式 LICENSE |
| `llama.cpp` (`llama-tts`) | GGML Metal | 主打 1.7B-Base 克隆 | 仅少数合入主线的 TTS 模型 | CLI `llama-tts` | MIT |
