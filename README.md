# aisw

跨平台、轻量的多 AI 订阅账号切换命令行工具。当前支持：

| provider | 官方 CLI | 别名 | 登录文件 |
| --- | --- | --- | --- |
| `agy` | Antigravity CLI（`agy`） | `antigravity`、`gemini` | `~/.gemini/antigravity-cli/antigravity-oauth-token[-unified]` |
| `codex` | OpenAI Codex CLI（`codex`） | `openai`、`chatgpt` | `$CODEX_HOME/auth.json`（默认 `~/.codex`） |

## 安全原则（第一要务）

aisw 的设计目标是**不违反官方用户协议、不给账号带来封禁风险**：

1. **只用官方 CLI 联网。** 登录、刷新 token、查额度都由 `agy` / `codex` 自己完成。aisw 不调用任何厂商接口、
   不伪造客户端、不抓包、不读写服务端数据，它只在本机复制官方 CLI 的登录文件，并切换官方 CLI 使用的 HOME
   （`HOME` / `CODEX_HOME`）。
2. **凭据不出本机。** 存储目录权限为 `0700`，文件为 `0600`，写入使用原子替换；没有遥测、没有同步。
3. **同一账号的 token 同一时刻只在一个地方使用。** OpenAI 的 refresh token 会轮换，拿旧副本再刷新可能导致整组
   登录失效。aisw 每次操作前都会把 live 登录里刷新过的 token 同步回已保存的副本；查询当前 live 账号的额度时
   直接用 live HOME，不复制出第二份。
4. **不自动轮换账号。** aisw 没有"额度用完自动换号"或负载均衡功能，所有切换都由你手动发起。它用来管理你本人
   合法持有的多个订阅（如个人号、工作号），而不是绕过单个账号的限额。请自行确认用法符合各厂商条款。
5. **额度查询串行执行。** 不会并发地对多个账号发起请求。

## 安装

需要 Go 1.24 及以上版本：

```bash
make install            # 编译并安装到 ~/.local/bin/aisw
make dist               # 交叉编译 linux/darwin/windows × amd64/arm64 到 dist/
```

## 用法

```bash
aisw list                         # 所有已保存账号（* = 当前 live 登录）
aisw usage                        # 所有账号的额度（通过官方 CLI 查询）
aisw usage agy codex/work         # 只查某个 provider 或某个账号
aisw current                      # 各 provider 当前的 live 登录
aisw doctor                       # 检查本机配置

aisw codex save personal          # 保存 codex 当前已登录的账号
aisw codex add work               # 在隔离 HOME 里运行 `codex login` 添加新账号，不影响当前登录
aisw codex add work -- --device-auth   # 无浏览器/远程机器
aisw codex use work               # 切换 live 登录（之后重启正在运行的 codex 会话）
aisw use agy/zobboat              # 等价于 aisw agy use zobboat

aisw agy add jp                   # 在隔离 HOME 里启动 agy，登录后 /exit
aisw agy import-agy-acct          # 导入旧 agy-acct 的存储（~/.config/agy-accounts，只复制）
aisw agy rename jp tokyo
aisw agy remove tokyo             # 只删除保存的副本，不会登出 live

aisw --json usage                 # 机器可读输出（给 Paseo 插件等集成用）
```

### 存储位置

默认在 `<用户配置目录>/aisw`，可以用 `AISW_HOME` 或 `--store` 覆盖：

| 系统 | 默认路径 |
| --- | --- |
| Linux | `~/.config/aisw` |
| macOS | `~/Library/Application Support/aisw` |
| Windows | `%AppData%\aisw` |

目录结构如下：

```
aisw/<provider>/<name>/<官方文件名>     # 已保存账号
aisw/<provider>/.backups/<时间戳>/      # use 覆盖前的 live 登录（保留最近 20 份）
aisw/<provider>/.add-logs/<name>-<ts>/  # add 失败时保留的官方 CLI 日志（保留最近 10 份）
```

## 平台说明

- **Linux**：两个 provider 都已用真实账号验证。
- **macOS / Windows**：同一套机制，但还没有在真机上验证。macOS 上如果 agy 把登录存进了 Keychain，
  `aisw doctor` 会给出提示；codex 如果配置为 `cli_auth_credentials_store = "keyring"`，aisw 无法切换，需要
  改成 `"file"`。

实现细节和各官方 CLI 的行为记录见 [docs/design.md](docs/design.md)。

## Paseo 插件

[paseo-plugin/](paseo-plugin/) 是基于 aisw 的 Paseo 插件，它只调用 `aisw --json ...`，提供以下功能：

- **升级版额度界面**：默认替代 Paseo 自带额度。插件首次运行时通过 Paseo 配置接口关闭 daemon 的 "Check usage"（只做一次，关闭插件设置会恢复），侧边栏改为显示 aisw 摘要，样式和原生额度行一致：各服务图标加当前账号的额度。
- **使用情况浮窗**：点击侧边栏摘要在页面上方浮出，标题为“使用情况 + 主机名”；多台主机时可在顶部切换主机，查看各主机上的账号（各主机需安装 aisw）。所有账号一行一条（当前账号排最前并展开），可展开详情、单独查询、确认后切换；当前账号的窗口旁有图钉，决定侧边栏摘要显示哪些。添加账号在浮窗内完成，流程与终端 `aisw <provider> add` 一致：选服务 → 选官方登录方式（agy：Google；codex：ChatGPT 浏览器登录 / 设备码 / API key）→ 完成后按邮箱自动命名、可改名；也给出终端命令。
- **查询策略**：当前账号每 10 分钟自动查询（可关闭），其他账号手动查询；全部经官方 CLI 串行执行。

```bash
paseo plugin install /path/to/aisw/paseo-plugin     # 本地目录安装，改代码后执行 paseo plugin reload aisw
cd paseo-plugin && npm ci && npm run typecheck && npm test
```

用户说明见 [OVERVIEW.zh-CN.md](paseo-plugin/OVERVIEW.zh-CN.md)。
