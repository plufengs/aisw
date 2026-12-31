<p align="center">
  <img src="paseo-plugin/assets/icon.png" width="84" height="84" alt="aisw 图标" />
</p>

<h1 align="center">aisw</h1>

<p align="center">
  <strong>跨平台、轻量的多 AI 订阅账号切换命令行工具与 Paseo 插件——所有联网操作仅通过官方 CLI 完成。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

---

`aisw` 用于在同一台机器上保存、查询额度并手动切换多个 **Antigravity（`agy`）** 与 **OpenAI Codex（`codex`）** 订阅账号，不直接调用厂商接口，也不修改官方客户端。

本仓库包含两部分：

- **`aisw` 命令行工具**（Go 编写的单一可执行文件，零第三方运行时依赖）
- **[AI 账号切换](paseo-plugin/)**（Paseo 插件——升级版「使用情况」浮窗与侧边栏摘要，支持多账号管理、按设备钉选额度窗口、浮窗内官方登录向导与多主机切换）

<p align="center">
  <img src="paseo-plugin/assets/screenshots/zh-usage.png" width="760" alt="Paseo 中的 AI 账号切换插件" />
</p>

## 开发哲学

`aisw` 与 **AI 账号切换** 插件遵循一条清晰的原则：**尽可能轻量化、简单、便捷，全部采用原生工具与官方接口。**

- **极简轻量**：`aisw` 仅依赖 Go 标准库，编译为单一可执行文件，无需后台常驻服务、无需数据库、没有臃肿封装；Paseo 插件保持为薄薄一层 TypeScript 界面，所有执行均交给 `aisw --json`。
- **全原生工具与官方接口**：所有登录、token 刷新与额度查询均直接由官方 `agy` 和 `codex` CLI 完成（`agy usage`、`agy acp --login`、`codex app-server`、`codex login`）；Paseo 侧完全遵循原生插件 API、原生配置接口与原生「使用情况」交互形态。
- **透明可控、随取随用**：凭据只是按官方目录结构保存的本地文件，切换采用原子替换并自动留备份；没有隐藏后台行为，所有账号切换都由你主动触发。

## 支持的服务

| Provider ID | 官方 CLI | 别名 | 管理的登录文件 | 额度查询方式 |
| --- | --- | --- | --- | --- |
| `agy` | Antigravity CLI（`agy`） | `antigravity`、`gemini` | `~/.gemini/antigravity-cli/antigravity-oauth-token[-unified]` + `~/.gemini/antigravity-unified-session` | `agy usage` |
| `codex` | OpenAI Codex CLI（`codex`） | `openai`、`chatgpt` | `$CODEX_HOME/auth.json`（默认 `~/.codex/auth.json`） | `codex app-server`（`account/read`、`account/rateLimits/read`） |

---

## 安全与合规原则（第一要务）

`aisw` 以**不违反官方用户协议、最大限度降低封号与登录失效风险**为首要设计目标：

1. **100% 仅通过官方 CLI 联网。** 登录、token 刷新和额度查询全部由官方 `agy` / `codex` 程序自身完成。`aisw` 不直接请求任何厂商 HTTP 接口、不伪造客户端头、不抓包、不自建 OAuth 流程。
2. **仅做本地文件隔离与切换。** `aisw` 只在本机私有目录（目录权限 `0700`，文件权限 `0600`，原子替换写入）与当前生效 HOME 之间复制官方登录文件。无遥测、无云同步，凭据永不离开本机。
3. **同一账号的凭据同一时刻只在一处使用（保护 refresh token 轮换）。** OpenAI 的 refresh token 每次刷新都会轮换，用旧副本重复刷新可能导致整组登录失效。因此每次写操作前，`aisw` 都会把 live 登录中已刷新的凭据同步回存储；查询当前生效账号额度时直接在 live HOME 中运行，不复制出第二份。
4. **严格手动切换，不自动轮换。** 不提供“额度用完自动换号”或负载均衡功能。`aisw` 用于管理你本人合法持有的多个订阅（如个人号与工作号），而非绕过单账号配额限制。
5. **额度查询严格串行。** 逐个账号依次执行查询，绝不并发请求。
6. **切换前中断原账号的运行中 agent。** 切换账号前，请先中断/停止与原账号相关的正在运行的 agent 或 CLI 会话，切换完成后再对原对话执行 **reload（重新加载）** 或 **fork（分叉）**，避免旧进程在后台刷新 token 或交叉覆盖登录文件。

---

## 实现原理

### 整体架构

```text
+-------------------------------------------------------------------+
|  Paseo 界面（侧边栏摘要 · 使用情况浮窗 · 多主机切换）                  |
|  - 仅调用 `aisw --json ...`，绝不读取凭据文件                         |
|  - 单队列串行 + 60 秒去重 + 本地额度缓存（不含任何 token）             |
+-------------------------------+-----------------------------------+
                                | 子进程调用（JSON 标准输出）
                                v
+-------------------------------------------------------------------+
|  aisw CLI（Go，仅依赖标准库）                                        |
|  - 按 provider 粒度的 O_EXCL 文件锁（<store>/<provider>/.lock）      |
|  - 写操作前自动执行 live -> 存储同步                                 |
|  - 原子文件替换 + 滚动 .backups/（保留最近 20 份）                    |
+---------------+-----------------------------------+---------------+
                |                                   |
                v                                   v
   +-------------------------+         +-------------------------+
   | Antigravity (`agy`)     |         | OpenAI Codex (`codex`)  |
   | - HOME=<临时沙箱>        |         | - CODEX_HOME=<临时沙箱>  |
   | - `agy usage`           |         | - `codex app-server`    |
   | - `agy` / `acp --login` |         | - `codex login`         |
   +-------------------------+         +-------------------------+
```

### 核心命令流程

每个 provider 只需定义三件事：**凭据槽位（文件）**、**live 环境与隔离沙箱的构造方式**，以及**官方 CLI 的登录/查额度调用方式**。

| 操作 | 内部机制 |
| --- | --- |
| `sync` | 比对当前 live 凭据的身份（`email` + `account_id`）。若匹配到某个已保存账号，则把 live 中已刷新的最新文件写回存储，防止刷新后的 token 丢失；若本机已有可识别的 live 登录且尚未入库（且未被用户显式 `remove`），则按邮箱前缀自动命名并纳管，实现新机器安装即用。`list`、`current`、`usage`、`use` 执行前都会自动触发。 |
| `save <name>` | 将当前 live 登录文件复制到 `<store>/<provider>/<name>/`。 |
| `add <name>` | 创建空白临时沙箱 HOME，在其中运行官方 CLI 登录流程，登录后收回沙箱里生成的凭据文件，全程不碰当前 live 登录。收到 `SIGTERM` 时会转发给子进程，等待退出后清理沙箱。 |
| `use <name>` | 先执行 `sync`，将当前 live 登录备份到 `.backups/<时间戳>/`，再把目标账号的凭据槽位原子写入 live（并清除目标账号不存在的旧槽位），最后执行 provider 的 `Finalize` 收尾逻辑。 |
| `usage` | 逐个账号串行查询。当前生效账号直接在 live 环境中查询并再做一次 `sync`；非当前账号在独立临时沙箱中查询，官方 CLI 刷新过的凭据会写回存储，查询完立即销毁沙箱。 |

### 各服务底层细节

#### Antigravity（`agy` >= 1.6）
- **双凭据槽位**：旧版 OAuth 登录为 `antigravity-oauth-token`，新版“使用 Google 登录”为 `antigravity-oauth-token-unified`。
- **会话模式开关文件**：`agy` 通过 `~/.gemini/antigravity-unified-session`（位于 `antigravity-cli/` 外的空文件）决定读取哪个槽位——文件存在时只读 `-unified`，不存在时只读旧版文件。`aisw` 在 `use` 切换和沙箱运行中会自动按账号类型创建或删除该标记文件。
- **macOS Keychain 与沙箱隔离**：在 macOS 上，`agy` 默认将 live 登录保存在系统 Keychain（`gemini` / `antigravity` 或 `antigravity-unified`，采用 `go-keyring-base64:` 格式）。`aisw` 通过系统自带 `/usr/bin/security`（写入走 `security -i` 标准输入，避免 token 出现在命令行参数中）原生读写对应 Keychain 条目并同步文件与模式标记；在临时沙箱内写入 `<sandbox>/.gemini/antigravity-cli/cache/antigravity-keyring-unavailable`，确保沙箱里的 `agy` 只走文件、绝不碰真实 Keychain。同时始终清除 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`，保证 unified 登录可靠工作。
- **官方调用**：`agy usage`（额度）、`agy acp`（`initialize` → `session/new` → `session/close` 读取 `_meta.antigravity.tier.name`，如 `Google AI Pro` / `Google AI Ultra`，在 `.meta.json` 缓存 24 小时）与 `agy` / `agy acp --login`（交互式或授权码登录）。

#### OpenAI Codex（`codex`）
- **官方 `CODEX_HOME` 隔离**：Codex 原生支持 `CODEX_HOME` 环境变量，`aisw` 直接切换 `$CODEX_HOME/auth.json`，无需改动 `HOME`。
- **最小化沙箱配置**：临时沙箱中仅写入一行 `config.toml`（`cli_auth_credentials_store = "file"`），绝不复制用户的 MCP server、hook 等配置。
- **官方 JSON-RPC 额度查询**：通过 `codex app-server`（与 Codex IDE 扩展完全一致的官方 stdio JSON-RPC 接口）依次调用 `initialize` → `initialized` → `account/read` → `account/rateLimits/read`。查询结束后先关闭 `stdin`，最多等待 10 秒让 `codex app-server` 自行退出，确保刷新中的 token 完整落盘。
- **本地身份解析**：在本地解析 `tokens.id_token` 的 JWT payload 提取 `email`、`chatgpt_plan_type` 与 `account_id`，仅用于界面标注与账号匹配，不做任何安全校验。

更多底层设计与 JSON 契约细节见 [docs/design.md](docs/design.md)。

---

## 安装指南

### 前置条件

- 本机已安装至少一个官方 CLI：
  - Antigravity CLI（`agy`）
  - OpenAI Codex CLI（`codex`，且 `~/.codex/config.toml` 中配置了 `cli_auth_credentials_store = "file"`）
- 如从源码编译，需要 Go `>= 1.24`

### 1. 安装 `aisw` 命令行工具

#### 方式一：下载 GitHub Releases 预编译二进制

前往 [Releases](https://github.com/plufengs/aisw/releases) 下载对应系统与架构（`linux`、`darwin`、`windows` × `amd64`、`arm64`）的二进制文件，并放到 `PATH` 中（例如 Linux/macOS 下的 `~/.local/bin/aisw`）。

#### 方式二：通过 `go install` 安装

```bash
go install github.com/plufengs/aisw/cmd/aisw@latest
```

#### 方式三：从源码编译安装

```bash
git clone https://github.com/plufengs/aisw.git
cd aisw
make install          # 编译并安装到 ~/.local/bin/aisw
```

交叉编译 6 个平台（`linux/darwin/windows` × `amd64/arm64`）发布包到 `dist/`：

```bash
make dist
```

验证安装与本机环境：

```bash
aisw version
aisw doctor
```

### 2. 安装 Paseo 插件（可选）

确保 Paseo daemon 所在机器已安装 `aisw` 且在 daemon 的 `PATH` 中（或稍后在插件设置里填写 `aisw` 的绝对路径）。

#### 通过 Paseo 插件商店安装（上架后）

在 Paseo **设置 → 插件（Settings → Plugins）** 中搜索安装 **AI 账号切换**（英文界面为 **AI Account Switcher**），或运行：

```bash
paseo plugin add plufengs/aisw
```

#### 直接通过 GitHub 仓库安装

```bash
paseo plugin install github:plufengs/aisw:paseo-plugin
```

#### 本地目录安装（开发调试）

```bash
paseo plugin install /path/to/aisw/paseo-plugin
# 修改代码后重载插件：
paseo plugin reload aisw
```

---

## CLI 使用说明

### 快速上手

```bash
# 1. 检查本机环境与官方 CLI 配置
aisw doctor

# 2. 查看账号——本机已登录的 agy/codex 账号会自动识别并纳管，安装即用
aisw list

# （可选）给自动纳管的账号改名，或在首次 list 前直接用自定义名字保存
aisw agy rename alex personal
# 或首次前运行：aisw agy save personal && aisw codex save personal

# 3. 在隔离 HOME 中添加第二个账号（不影响当前 live 登录）
aisw agy add work
aisw codex add work
aisw codex add work -- --device-auth      # 无浏览器 / 远程服务器

# 4. 查看所有已保存账号（* 表示当前生效的 live 登录）
aisw list

# 5. 通过官方 CLI 查询额度
aisw usage
aisw usage agy codex/work                 # 仅查询指定 provider 或账号

# 6. 切换当前 live 登录（切换前请先中断原账号的运行中 agent！）
aisw use agy/work
aisw codex use work
```

> **切换账号重要提示**：在执行 `aisw use` 之前，请先中断与原账号相关的正在运行的 agent 或 CLI 会话；切换完成后，再对原对话执行 **reload（重新加载）** 或 **fork（分叉）**，以免旧进程继续刷新 token 带来凭据冲突或潜在封号风险。

### 命令一览

| 命令 | 说明 |
| --- | --- |
| `aisw list [provider...]` | 列出所有已保存账号（`*` = 当前 live 登录）。别名：`ls`。 |
| `aisw current` | 显示各 provider 当前的 live 登录（包括尚未保存的登录）。 |
| `aisw usage [target...]` | 经官方 CLI 串行查询额度（`target` 可为 `provider` 或 `provider/name`）。 |
| `aisw use <provider>/<name>` | 切换当前 live 登录，等价于 `aisw <provider> use <name>`。 |
| `aisw doctor` | 检查官方 CLI、凭据存储模式与潜在配置问题。 |
| `aisw <provider> save <name> [--force]` | 将当前 live 登录保存为 `<name>`。 |
| `aisw <provider> add <name> [--force] [-- <args>]` | 在隔离沙箱中调用官方 CLI 登录并保存。 |
| `aisw <provider> rename <old> <new>` | 重命名已保存账号。别名：`mv`。 |
| `aisw <provider> remove <name>` | 从存储中删除已保存副本（不会登出当前 live）。别名：`rm`。 |
| `aisw agy import-agy-acct [dir] [--force]` | 从旧版 `agy-acct` 存储（`~/.config/agy-accounts`）复制导入账号。 |
| `aisw version` | 输出版本号。 |

### 全局参数与环境变量

- `--json`：输出机器可读的 JSON（出错时输出 `{"error": "..."}` 并返回退出码 `1`）。
- `--store <DIR>`：指定凭据存储目录。
- `AISW_HOME`：通过环境变量覆盖存储目录。
- `AISW_AGY_BIN` / `AISW_CODEX_BIN`：覆盖 `agy` 或 `codex` 可执行文件路径。

### 存储目录结构

默认存储位置：

| 操作系统 | 默认路径 |
| --- | --- |
| Linux | `~/.config/aisw` |
| macOS | `~/Library/Application Support/aisw` |
| Windows | `%AppData%\aisw` |

```text
<store>/
  <provider>/
    <name>/<官方凭据文件>             # 已保存账号凭据（权限 0600）
    .backups/<时间戳>/               # 每次 use 覆盖前的 live 备份（保留最近 20 份）
    .add-logs/<name>-<时间戳>/       # add 失败时保留的官方 CLI 日志（保留最近 10 份）
    .lock                            # provider 级 O_EXCL 互斥锁
```

---

## Paseo 插件使用说明（AI 账号切换）

**AI 账号切换** 插件（[paseo-plugin/](paseo-plugin/)）提供与原生风格一致、支持多账号管理的升级版「使用情况」界面：

- **侧边栏摘要**：样式与 Paseo 原生额度行一致，展示各服务图标与当前账号已钉选窗口的额度百分比，剩余 `<=30%` 变黄、`<=10%` 变红。
- **使用情况浮窗**：点击侧边栏摘要弹出居中浮窗（手机端为随内容自适应高度的底部弹窗），标题为「使用情况」加主机名。
  - **多主机切换**：接入多台 Paseo 主机时，标题下方会出现主机切换栏，点击即可查看并操作对应主机上的账号（目标主机需安装插件与 `aisw`）。
  - **紧凑账号列表**：每个账号占一行（当前账号置顶并默认展开），展示别名、套餐、邮箱与紧凑额度（`C5h`、`Cwk`、`G5h`、`Gwk`、`5h`、`wk`）。
  - **按设备钉选**：展开当前账号后，点击任意窗口或 Codex Credits 旁的图钉即可决定侧边栏摘要展示哪些项，按设备保存，切换账号后自动跟随新账号。
- **浮窗内官方登录向导**：在隔离 HOME 中复现官方 CLI 登录选项：
  - **Antigravity**：使用 Google 登录（`agy acp --login`，打开链接并粘贴授权码或跳转网址）。不写入本地登录文件的选项（Gemini API key、Agent Platform）会明确标为不可用。
  - **OpenAI Codex**：使用 ChatGPT 登录（本机浏览器自动完成；异地浏览器可粘贴 `http://localhost:1455/auth/callback?...` 回调地址转发给本机）、设备码登录（`--device-auth`）或 API key 登录（`--with-api-key`，仅传一次且插件不保存）。
  - 登录成功后按邮箱自动命名，支持直接改名与重复账号检测，底部也保留可折叠的终端命令。
- **首次切换安全提醒**：在当前设备首次点击「切换」按钮时，插件会展示醒目的安全提醒，提示先中断原账号相关的运行中 agent 工作，待切换后再对原对话执行 **reload** 或 **fork**，以降低潜在的封号与凭据冲突风险。
- **替代原生额度**：插件首次运行时通过 Paseo 官方配置接口关闭一次 daemon 的「Check usage」（关闭插件设置中的「替代 Paseo 自带额度」即可恢复原值）。侧边栏里原生 Usage 行属于客户端按设备保存的显示项，如仍可见，在原生 **Usage 设置 → Show in sidebar** 关闭即可。

面向 Paseo 插件商店的精简介绍见 [paseo-plugin/OVERVIEW.zh-CN.md](paseo-plugin/OVERVIEW.zh-CN.md)（[English](paseo-plugin/OVERVIEW.md)）。

---

## 平台支持与已知限制

- **Linux / macOS**：已在 Linux 验证；macOS 原生支持 `agy` 系统 Keychain 存储（`gemini` / `antigravity[-unified]`）与文件模式的 `codex`（`~/.codex/config.toml` 配置 `cli_auth_credentials_store = "file"`）。
- **Windows**：同一套机制并支持交叉编译，尚未在真机上实测。
- **查询耗时**：`agy usage` 每个账号通常耗时 10–14 秒，`codex app-server` 约 2–3 秒；出于安全原因，多账号查询严格串行。
- **运行中会话**：切换账号仅对新会话生效，正在运行的 agent 与 CLI 会话需先中断并在切换后 reload 或 fork 才会使用新账号。

---

## 开发与测试

```bash
# Go CLI：格式检查、静态检查、单元测试（使用模拟 agy/codex）、全平台交叉编译
make vet
make test
make dist

# Paseo 插件：安装依赖、类型检查、单元测试
cd paseo-plugin
npm ci
npm run typecheck
npm test
```

---

## 许可证与免责声明

本项目基于 [MIT License](LICENSE) 开源。

`aisw` 是独立的开源工具，与 Google 或 OpenAI 无任何隶属、背书或赞助关系。使用者应自行确保多账号的使用方式遵守各服务提供商的用户协议。
