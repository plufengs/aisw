# aisw 设计说明

## 模型

每个 provider 只需要说明三件事：

1. **凭据槽位（slot）**：官方 CLI 保存登录状态的文件名。
2. **live 环境与沙箱环境**：live 是用户真实的 HOME / CODEX_HOME；沙箱是一个临时 HOME，里面只放某一个账号的凭据。
3. **官方 CLI 的调用方式**：交互登录用什么参数，额度怎么查。

核心逻辑（`internal/core`）不区分 provider：

| 命令 | 行为 |
| --- | --- |
| `add` | 建一个空沙箱，在里面前台运行官方 CLI 的登录流程，结束后收回沙箱里出现的凭据。live 登录完全不动。 |
| `save` | 把 live 凭据复制到存储。 |
| `use` | 先 sync live 凭据，再把 live 凭据备份到 `.backups`，然后把目标账号写入 live（目标没有的槽位会被删除），最后调用 provider 的 `Finalize`。 |
| `usage` | 逐个账号串行查询。live 账号直接在 live 环境中查询，之后再 sync 一次；其他账号在各自的沙箱里查询，官方 CLI 刷新过的凭据会写回存储。 |
| sync | live 凭据的身份（email + account id）如果和某个已保存账号一致，就把 live 内容写回该账号；如果 live 凭据有效、尚未入库且未被用户显式 `remove`，则按邮箱前缀自动命名并纳管到存储（实现新机器安装即用）。`list`、`current`、`usage`、`use` 开始前都会先 sync。 |

并发方面，每个 provider 一个基于 `O_EXCL` 的锁文件（`<store>/<provider>/.lock`）。`add` 的交互登录阶段不持锁。

## Antigravity（agy ≥ 1.6）行为记录

- **两个凭据槽位**：旧版登录为 `antigravity-oauth-token`，新版 "Continue with Google" 登录为
  `antigravity-oauth-token-unified`。
- **标记文件决定读哪个槽位**：`~/.gemini/antigravity-unified-session`（空文件）存在时，agy 只读 unified 槽位，
  忽略 legacy 槽位；不存在时只读 legacy 槽位。所以 `Finalize` 会按目标账号是否有 unified 槽位来创建或删除这个标记。
- **`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 会让 unified 槽位失效**：沙箱里会主动 unset 这个变量。
- **系统 keyring 与 macOS Keychain**：
  - 在**沙箱**里，为了避免跨 HOME 共享的系统 keyring 读到或覆盖 live 账号，aisw 在沙箱内写入 `cache/antigravity-keyring-unavailable`（RFC3339 UTC 时间），让沙箱只走文件存储；用户真实的 agy 状态不会被修改。
  - 在 **macOS** 的 **live 环境**里，`agy` 通过 `zalando/go-keyring` 将凭据存放在系统 Keychain（服务 `gemini`，账号 `antigravity` / `antigravity-unified`，格式为 `go-keyring-base64:<base64>`）。aisw 在 macOS 上通过系统自带的 `/usr/bin/security`（写入走 `security -i` 标准输入，避免秘密进入命令行参数）原生读写这两个 Keychain 条目，并同步维护文件与 unified 标记文件。
- **额度与订阅级别查询**：额度用 `agy usage`（TSV 输出：`组 \t 标签 \t 剩余% \t 重置时间`）；订阅级别（如 `Google AI Pro`、`Google AI Ultra`）通过官方 `agy acp`（`initialize` → `session/new` → `session/close`，读取 `_meta.antigravity.tier.name` 并清理该次空探针会话文件）获取，缓存在 `<store>/agy/<name>/.meta.json`（24 小时内复用，不拖慢后续查询）。

## OpenAI Codex CLI 行为记录

- **凭据位置**：`$CODEX_HOME/auth.json`。`CODEX_HOME` 是官方支持的环境变量，所以沙箱只需要设置它，不需要改 `HOME`。
- **沙箱配置**：沙箱里的 `config.toml` 只有一行 `cli_auth_credentials_store = "file"`。不复制用户的配置，以免启动
  MCP server、hook 等。
- **额度查询**：通过官方 `codex app-server`（stdio JSON-RPC，每行一个 JSON）依次调用 `initialize`、`initialized`、
  `account/read` 和 `account/rateLimits/read`。这和 Codex IDE 扩展使用的是同一个官方接口。`usedPercent` 会换算成
  剩余百分比。结束时先关闭 stdin，让 app-server 自己退出，保证刷新中的 token 能完整写盘；10 秒内没有退出才 kill。
- **身份识别**：在本地解码 `tokens.id_token` 的 JWT payload，取 `email`、`chatgpt_plan_type`，以及
  `tokens.account_id`。只用来标注账号，不做任何安全判断。
- **refresh token 会轮换**：这正是 "sync live → 存储" 和 "live 账号在 live 环境中查询" 这两条规则存在的原因。

## 非交互登录（供图形界面使用）

`aisw <provider> add <name> -- <官方登录参数>` 会把参数原样交给官方 CLI，仍在隔离沙箱里运行。图形界面使用：

- agy：`-- acp --login`。打印 Google 登录链接，然后从标准输入读取授权码（或跳转后的完整网址）。
- codex 设备码：`-- --device-auth`。打印链接和一次性设备码，等待用户在浏览器里完成登录。
- codex 浏览器登录：不加参数（`codex login`）。codex 在 daemon 主机的 127.0.0.1:1455 起回调服务；浏览器不在该主机时，用户把跳转后的回调地址粘贴回来，插件只接受 `http://localhost|127.0.0.1:1455/auth/callback...`，在本机请求它，等同于本机浏览器完成跳转。
- codex API key：`-- --with-api-key`，key 经标准输入传给 codex 后立即关闭输入，插件不保存。
- agy 的 Gemini API key 与 Agent Platform 由环境变量 / gcloud 凭据提供，不写入 agy 的登录文件，aisw 无法保存和切换，界面中列出但不可选。

插件以临时名 `new-xxxxxx` 运行 add，成功后按邮箱本地部分自动改名（重名加 `-2`），并提示是否与已保存账号重复。

aisw 收到 SIGTERM 时会转发给官方 CLI，等它退出后再收集文件并删除沙箱，所以图形界面可以安全地取消登录。

## Paseo 插件的多主机支持与安全提醒

每台主机上的 aisw 插件只操作那台机器。客户端里每个安装实例都会用 `aisw.identity`（读取 daemon 的 `server-id`）登记自己，并通过官方的插件订阅接口 `client.subscribe(aisw.call)` 提供一个绑定到本主机的调用通道。服务端的每个 RPC 同时直接注册、也挂在 `aisw.call` 下。浮窗里切换主机时，就用对应安装实例的调用通道，所以请求总在被选中的那台主机上执行；没有安装 aisw 的主机会显示说明。

按设备保存的 `aiswDeviceSettings` 记录两项客户端状态：侧边栏钉选列表 `pins` 与首次切换安全提醒确认状态 `switchRiskAck`。在当前设备首次点击切换按钮时，界面会展示完整的风险提示（提醒先中断原账号相关的 agent 工作，切换后再 reload 或 fork 原对话）；确认切换后记为已读，后续切换显示简洁的行内确认。

插件包目录内提供 512×512 PNG 商店图标（`paseo-plugin/assets/icon.png`，声明于 `paseo-plugin.json` 的 `icon` 字段）以及供 usage source 使用的矢量图标（`assets/icon.svg`），并在 `OVERVIEW.md` / `OVERVIEW.zh-CN.md` 中提供符合 Paseo 商店规范的双语介绍。

## 给集成方（Paseo 插件等）

所有命令都支持 `--json`。出错时输出 `{"error": "..."}`，退出码为 1。主要输出结构：

- `list` / `current`：`{"accounts":[{"provider","name","active","slots","email","account_id","kind","plan"}]}`
- `usage`：`{"results":[{"provider","name","active","email","plan","windows":[{"group","label","remaining_percent","resets_at"}],"notes","error"}]}`
- `use` / `add` / `save`：`{"result":"switched to","account":{...}}`
- `doctor`：`{"store": "...", "checks":[{"provider","binary","warnings":[]}]}`
