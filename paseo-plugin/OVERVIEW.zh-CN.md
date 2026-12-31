AI 账号切换为 Paseo 提供多账号额度查看与安全切换能力，支持在各台 daemon 主机上管理多个 Antigravity（`agy`）与 OpenAI Codex（`codex`）订阅账号。

## 设计理念

`aisw` 命令行工具与本插件坚持轻量、简单、便捷的开发哲学，全部能力均基于原生工具与官方接口构建。项目不引入自定义代理、第三方接口客户端或复杂的后台服务，而是通过 `aisw` 调用官方 `agy` 与 `codex` CLI 完成全部认证与额度查询，并通过 Paseo 原生插件 API、原生配置接口和贴合原生使用情况的交互界面完成集成。

## 工作方式

本插件是运行在 daemon 主机上的 `aisw` 命令行工具的轻量图形界面。所有联网请求、登录认证、token 刷新和额度查询均由官方 `agy` 与 `codex` CLI 自身完成（`agy usage`、`agy acp --login`、`codex app-server`、`codex login`）。`aisw` 只在本机私有目录与当前生效的 HOME 目录之间复制官方登录文件，并在独立的临时 HOME（`HOME` 或 `CODEX_HOME`）中执行非当前账号的查询与登录。

插件和 `aisw` 均不直接调用厂商私有接口、不伪造官方客户端，也不会把凭据读入 Paseo 或发送到外部服务。

## 配置前提

- 需要 Paseo daemon `>=0.22.4`。
- 每台需要管理的 daemon 主机上都需安装 `aisw` 命令行工具，以及对应的官方 `agy` 和/或 `codex` CLI（若 `aisw` 不在 daemon 的 `PATH` 中，可在插件设置里指定路径）。
- 首次运行时，主机上已有的 `agy`（含 macOS Keychain 登录）与文件模式 `codex` 登录会按邮箱前缀自动纳管，安装后即可直接看到账号、套餐级别与额度；也可以在“使用情况”浮窗内直接给账号改名或添加更多账号。
- 支持 Linux 与 macOS（macOS 上的 Codex 需在 `~/.codex/config.toml` 中配置 `cli_auth_credentials_store = "file"`）；Windows 提供交叉编译但尚未真机测试。
- 默认情况下，插件首次运行时会通过 Paseo 配置接口关闭一次 daemon 的“Check usage”，避免与自带额度重复。侧边栏里 Paseo 自带的 Usage 行是按设备保存的显示项，插件无法修改；如果仍然显示，请在 Usage 设置中关闭“Show in sidebar”。

## 主要功能

- **侧边栏摘要**：样式与 Paseo 原生额度行一致，展示各服务图标及当前账号已钉选窗口的额度百分比，额度偏低时以黄/红色提示。
- **使用情况浮窗**：点击侧边栏摘要在页面上方浮出，标题为“使用情况”加主机名。连接多台 Paseo 主机时，可在顶部切换主机，分别查看和管理各主机上的账号（目标主机需安装本插件与 `aisw`）。
- **按设备钉选**：展开当前账号后，可为每个额度窗口（以及 Codex Credits）单独钉选或取消钉选，决定侧边栏摘要显示哪些项；切换账号后自动跟随新账号生效。
- **浮窗内官方登录向导**：与终端执行 `aisw <provider> add` 一致，按官方提供的登录方式在隔离 HOME 中完成登录（Antigravity：使用 Google 登录；Codex：使用 ChatGPT 登录、设备码或 API key），支持按邮箱自动命名、改名、重复账号提示，同时保留可复制的终端命令。
- **安全切换提醒**：在当前设备首次点击“切换”时，会弹出安全提醒，建议先中断与原账号相关的正在运行的 agent 工作，切换后再对原对话执行 reload 或 fork，以降低潜在的封号或凭据冲突风险。所有账号切换均由用户手动触发，不会自动换号。

## 设置项

- **替代 Paseo 自带额度**（默认开）：首次启用时关闭 daemon 的“Check usage”一次，关闭此开关后恢复原设置。
- **自动查询当前账号**（默认开）：Paseo 打开期间每 10 分钟通过官方 CLI 自动刷新一次当前生效账号；其他账号仅在手动触发时查询。
- **额度显示为**：按“已用”（默认，与 Paseo 一致）或“剩余”百分比展示。
- **在 Paseo 额度面板中显示已保存的账号**（默认关）：开启后将非当前账号作为手动刷新来源接入 Paseo 原生额度面板。
- **aisw 路径**：daemon 主机上 `aisw` 可执行文件的名称或绝对路径（默认 `aisw`）。

## 数据访问与存储

- 仅在 daemon 主机上调用 `aisw --json ...` 与 `aisw <provider> add ...`。
- 读取 daemon 的 `server-id` 文件，用于在多主机模式下将请求路由到所选主机。
- 在“替代 Paseo 自带额度”开关切换时，通过 Paseo 配置接口修改 `daemon.usage.enabled`。
- 在 `~/.paseo/plugin-data/aisw/` 保存最近一次额度结果与接管标记（不含任何凭据或 token），用于 daemon 重启后保留展示。
- 在 Paseo 设备设置中保存当前设备的侧边栏钉选项和首次切换提醒已读状态。
- 当你在异地浏览器完成 Codex ChatGPT 登录并粘贴 `http://localhost:1455/auth/callback?...` 回调地址时，插件仅验证并向 daemon 本机回环端口转发该回调；使用 API key 登录时，密钥仅通过标准输入传给 `codex login --with-api-key` 一次，插件不会保存。

## 已知限制

- 额度查询按单队列串行执行，60 秒内已查询过的结果直接复用。
- Antigravity 每个账号查询额度通常需要 10 到 14 秒。
- 切换账号仅对新会话生效。正在运行的 agent 与 CLI 会话会继续使用旧账号，需先中断并在切换后 reload 或 fork 原对话。
- Antigravity 中不写入本地登录文件的认证方式（Gemini API key 与 Gemini Enterprise Agent Platform）在向导中显示为不可用，因为 `aisw` 无法保存和切换此类凭据。
