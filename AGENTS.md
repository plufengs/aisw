# aisw Agent Guide

- 目标：跨平台、轻量的多 AI 订阅账号切换 CLI（Go，只用标准库）及配套 Paseo 插件。
- 第一原则：只通过官方 CLI（`agy`、`codex`）联网，aisw 只负责复制登录文件、切换 HOME。禁止直接调用厂商接口，
  禁止自动轮换账号，禁止并发批量请求。详见 [README](README.md#safety--compliance-first)、[中文说明](README.zh-CN.md#安全与合规原则第一要务) 和 [设计说明](docs/design.md)。
- 新增 provider：实现 `internal/provider.Provider` 接口并注册到 `registry`，在 `internal/core/manager_test.go`
  里用假 CLI 覆盖 add/use/usage 流程，同时把官方 CLI 的行为记录补进 `docs/design.md`。
- Paseo 插件在 `paseo-plugin/`（TypeScript，由 Paseo 宿主加载，不需要构建）。它只通过 `aisw --json` 工作，
  不直接读写凭据，也不调用厂商接口；额度查询必须走 `server/state.ts` 里的串行队列。插件的 JSON 契约以
  `docs/design.md` 的"给集成方"一节为准，修改 CLI 输出时要同步修改 `paseo-plugin/shared/contracts.ts`。
- 验证命令：`make vet && make test`；插件为 `cd paseo-plugin && npm run typecheck && npm test`，只读的真实冒烟测试为
  `npx tsx tests/live-smoke.ts`。真实账号的冒烟测试只做只读操作（`aisw list`、`aisw usage`），不要替用户执行
  `use`、`add`、`remove`。
- 凭据、token 和日志都不得进入 Git 或测试 fixture。
