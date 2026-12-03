# TakeOne Agent 协作规范

本文件约定在 `TakeOne` 仓库中工作的 AI Agent 必须遵守的长期规则。

## 1. 每次改动必须提交（Git Commit）

- **每完成一个独立改动并通过对应验证后，必须立即执行 `git commit` 提交到当前本地分支**，不要把多个无关改动堆积在未提交工作区。
- 提交前先检查 `git status` 与 `git diff --stat`，确保不包含临时文件、诊断音频或无关修改。
- 默认仅提交到本地分支；除非用户明确要求，不要自动 `git push`。

## 2. 临时文件与缓存统一收敛在 `./tmp/`

- 所有临时测试脚本、诊断音频、截图、构建缓存与测试产物必须写入项目根目录下的 `./tmp/`（已在 `.gitignore` 中忽略），**严禁写入系统 `/tmp/` 目录**。
- 常用命令路径：
  - Cargo 测试与检查：`cargo test --offline --target-dir ./tmp/cargo-target -p takeone-core`、`cargo check --offline --target-dir ./tmp/cargo-target`
  - 前端类型检查与构建：`./node_modules/.bin/tsc --noEmit`、`./node_modules/.bin/vite build --config vite.config.mjs --configLoader native --outDir ./tmp/dist`
  - Playwright E2E：`./node_modules/.bin/playwright test`（输出自动落在 `./tmp/pw-results`）
- 诊断性临时目录（如 `./tmp/pw-shots`、`./tmp/speed-test`）验证完毕后及时清理。

## 3. 引擎与模型参数约定

- 模型家族列表由 `crates/takeone-core/src/store/models.rs` 的 `ENABLED_MODEL_FAMILIES` 与 `.engine/*/model_specs/*.json` 驱动。
- Qwen3-TTS 不原生支持 `speed` 请求字段，语速通过变速不变调母带拉伸模拟；请求级采样参数随单次 HTTP 请求热生效，会话级参数变更才触发重启提示。
