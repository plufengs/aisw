aisw accounts 用来在 daemon 所在机器上查看和切换多个 Antigravity（`agy`）与 OpenAI Codex（`codex`）订阅账号。它是 aisw 命令行工具的图形界面，需要先在 daemon 所在机器上安装 aisw。

## 功能

- **AI 账号页面**：从侧边栏底部的钥匙图标进入，也可以作为工作区面板打开。按服务列出已保存的账号，标出当前 live 登录，显示每个账号的额度窗口，确认后切换 live 登录。
- **额度来源**：在 Paseo 的额度视图里增加 "aisw · Antigravity" 和 "aisw · OpenAI Codex"，列出当前登录以外的已保存账号。当前登录已经由 Paseo 自带的 Antigravity 和 Codex 额度来源显示，这里不再重复。
- **添加账号**：在工作区面板里会打开一个 Paseo 终端，在隔离的 HOME 中运行官方登录流程（`agy`，或 `codex login`，可选设备码登录）；在页面里则显示需要运行的命令。
- **设置**：aisw 可执行文件路径，默认使用 daemon PATH 上的 `aisw`。

## 工作方式与访问范围

插件只在 daemon 所在机器上运行 `aisw --json ...`。aisw 在私有存储和 live HOME 之间复制官方 CLI 的本地登录文件，额度也由官方 CLI 自己查询（`agy usage`、`codex app-server`）。插件和 aisw 都不调用厂商接口，不向外发送数据，也不会把凭据读进 Paseo。

额度查询需要手动触发（点击刷新或"查询额度"），并逐个账号串行执行；一分钟内的结果会直接复用。插件不会自动切换账号。

## 限制

- 切换只影响新会话。该服务下正在运行的 agent 和 CLI 会话要重启后才会使用新账号。
- Antigravity 每个账号查询额度大约需要十秒。
- 目前只在 Linux 上测试过，macOS 和 Windows 取决于 aisw 在这些系统上的支持情况。
