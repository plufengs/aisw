aisw accounts 是 Paseo 额度界面的升级版，同时支持在 daemon 所在机器上管理多个 Antigravity（`agy`）与 OpenAI Codex（`codex`）订阅账号。它是 aisw 命令行工具的图形界面，需要先在 daemon 所在机器上安装 aisw。

## 功能

- **侧边栏摘要**：样式与 Paseo 自带的额度行一致，显示每个服务的图标和当前账号已钉选的额度数值，额度偏低时变色。
- **使用情况浮窗**：点击摘要会在页面上方浮出一个窗口，标题为“使用情况”加主机名，和 Paseo 自带的 Usage 窗口一样。配置了多台主机时，可以在顶部选择主机，查看那台主机上的账号（那台主机也需要安装 aisw）。每个已保存账号一行（别名、套餐、邮箱、紧凑额度，当前账号排最前并默认展开）。展开后可以看各窗口的进度条和重置时间、重新查询，或确认后切换。当前账号的每个窗口（以及 Codex Credits）旁有图钉，用来选择侧边栏摘要显示哪些，按设备保存。"添加账号"与在终端执行 `aisw <provider> add` 一致：先选服务，再选官方提供的登录方式（Antigravity：使用 Google 登录；Codex：使用 ChatGPT 登录、设备码或 API key），在浮窗里完成后，账号会按邮箱自动命名，也可以改名。凭据不由 CLI 保存的方式（Gemini API key、Agent Platform）会列出但 aisw 无法管理。官方 CLI 在隔离的 HOME 中运行，不影响当前登录。
- **默认替代 Paseo 自带额度**：插件首次运行时，通过 Paseo 的配置接口关闭 daemon 的"Check usage"（只做一次）。侧边栏里 Paseo 自带的 Usage 行是按设备保存的显示选项，插件无法修改；如果仍然显示，在 Usage 设置里关闭"Show in sidebar"即可。关闭插件的这项设置会恢复"Check usage"。

## 设置

- **替代 Paseo 自带额度**（默认开）：见上。
- **自动查询当前账号**（默认开）：Paseo 打开期间每 10 分钟查询一次；其他账号只在手动查询时才查。
- **额度显示为**：已用（默认，与 Paseo 一致）或剩余。
- **在 Paseo 额度面板中显示已保存的账号**（默认关）。
- **aisw 路径**：daemon 所在机器上的可执行文件，默认使用 daemon PATH 上的 `aisw`。

## 工作方式与访问范围

插件只在 daemon 所在机器上运行 `aisw --json ...`，并通过 Paseo 自己的配置接口修改 daemon 的额度设置。aisw 在私有存储和 live HOME 之间复制官方 CLI 的本地登录文件，额度也由官方 CLI 自己查询（`agy usage`、`codex app-server`）。插件和 aisw 都不调用厂商接口，不向外发送数据，也不会把凭据读进 Paseo。最近一次的额度结果（不含凭据）保存在 daemon 的插件数据目录里，重启后仍然可见。

额度查询逐个账号串行执行，一分钟内的结果会直接复用。插件不会自动切换账号。

## 限制

- 切换只影响新会话。该服务下正在运行的 agent 和 CLI 会话要重启后才会使用新账号。
- Antigravity 每个账号查询额度大约需要十秒。
- 目前只在 Linux 上测试过，macOS 和 Windows 取决于 aisw 在这些系统上的支持情况。
