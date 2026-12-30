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

- **快速面板**：点侧边栏底部的钥匙图标打开。所有账号（当前账号排最前，带别名、邮箱、套餐）一行一条、配紧凑额度条，点开看详情、单独查询或切换；当前账号额度不超过 30% 时图标显示角标。
- **完整页面 / 工作区面板**：内容相同，另外可以添加账号（工作区面板里直接打开 Paseo 终端运行官方登录）。
- **替代 Paseo 自带额度面板**：自带面板只显示当前登录。可以在它的设置（选择来源）里隐藏自带的 Antigravity / Codex 卡片，改用快速面板。是否同时在自带面板里列出其他账号由插件设置控制，默认关闭。

```bash
paseo plugin install /path/to/aisw/paseo-plugin     # 本地目录安装，改代码后执行 paseo plugin reload aisw
cd paseo-plugin && npm ci && npm run typecheck && npm test
```

用户说明见 [OVERVIEW.zh-CN.md](paseo-plugin/OVERVIEW.zh-CN.md)。
