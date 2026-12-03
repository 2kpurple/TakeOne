# TakeOne Agent 规范入口

本仓库的完整 Agent 规范维护在 [AGENTS.md](./AGENTS.md)（主流 AI 编程工具会自动加载 `AGENTS.md`）。

核心要求：
- **后面每一个改动完成并验证通过后，都必须立即 `git commit` 提交到本地当前分支。**
- **所有临时文件、缓存与测试产物必须放在项目内的 `./tmp/` 目录，禁止写入外部 `/tmp/`。**
