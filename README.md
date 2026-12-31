<p align="center">
  <img src="paseo-plugin/assets/icon.png" width="84" height="84" alt="aisw icon" />
</p>

<h1 align="center">aisw</h1>

<p align="center">
  <strong>Lightweight, cross-platform CLI and Paseo plugin for managing multiple AI subscription accounts using only the official CLIs.</strong>
</p>

<p align="center">
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

---

`aisw` lets you store, inspect quotas for, and manually switch between multiple **Antigravity (`agy`)** and **OpenAI Codex (`codex`)** subscription accounts on the same machine—without calling vendor APIs directly or modifying official client binaries.

It consists of two parts in one repository:

- **`aisw` CLI** (single-binary Go tool, zero third-party runtime dependencies)
- **[AI Account Switcher](paseo-plugin/)** (Paseo plugin — an upgraded Usage floating window and sidebar summary with multi-account management, per-device quota pinning, in-window official sign-in, and multi-host switching)

<p align="center">
  <img src="paseo-plugin/assets/screenshots/en-usage.png" width="760" alt="AI Account Switcher in Paseo" />
</p>

## Design Philosophy

`aisw` and **AI Account Switcher** follow a deliberate philosophy: **stay as lightweight, simple, and effortless as possible, using only native tools and official interfaces.**

- **Minimal by design**: `aisw` compiles to a single Go binary with zero third-party runtime dependencies—no background daemon, no local database, no heavy wrapper layers. The Paseo plugin is a thin TypeScript UI that delegates all CLI work to `aisw --json`.
- **100% native tools & official interfaces**: Every login, token refresh, and quota check is performed by the official `agy` and `codex` CLIs (`agy usage`, `agy acp --login`, `codex app-server`, `codex login`). Inside Paseo, every integration uses official plugin APIs, native config patching, and Paseo's own Usage interaction model.
- **Simple, transparent, reversible**: Credentials remain plain local files managed by atomic swaps with automatic backups. Nothing runs behind your back, and every account switch is explicitly initiated by you.

## Supported Providers

| Provider ID | Official CLI | Aliases | Credential Files Managed | Quota Mechanism |
| --- | --- | --- | --- | --- |
| `agy` | Antigravity CLI (`agy`) | `antigravity`, `gemini` | `~/.gemini/antigravity-cli/antigravity-oauth-token[-unified]` + `~/.gemini/antigravity-unified-session` | `agy usage` |
| `codex` | OpenAI Codex CLI (`codex`) | `openai`, `chatgpt` | `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) | `codex app-server` (`account/read`, `account/rateLimits/read`) |

---

## Safety & Compliance First

Avoiding Terms-of-Service violations and account bans is the primary design constraint of `aisw`:

1. **Official CLIs handle 100% of network traffic.** Sign-in, token refresh, and quota queries are executed exclusively by the official `agy` and `codex` binaries. `aisw` never calls vendor HTTP endpoints, never spoofs client headers, never intercepts traffic, and never implements custom OAuth flows.
2. **Isolated local file switching only.** `aisw` only copies official local credential files between a private local store (`0700` directories, `0600` files, atomic writes) and the active home directory. No telemetry, no cloud sync, no credentials sent outside your machine.
3. **Single active use of credentials (refresh-token safety).** OpenAI rotates refresh tokens on refresh—reusing a stale copy can invalidate an entire login session. Before every mutating command, `aisw` syncs the refreshed live credentials back into the matching saved slot; when checking quota for the currently active account, `aisw` queries it directly in the live home instead of creating a duplicate copy.
4. **Manual switching only.** There is no automatic failover, no quota-based auto-rotation, and no load balancing. `aisw` is built to organize multiple subscriptions you legitimately hold (e.g., personal vs. work), not to bypass per-account rate limits.
5. **Serial quota queries.** Accounts are checked strictly one at a time, never in parallel.
6. **Stop active agents before switching.** Before switching an account, interrupt/stop any running agents or CLI sessions belonging to the previous account, then **reload** or **fork** those conversations after switching. Continuing to run old background agent processes while switching can cause concurrent token refreshes or credential overwrites.

---

## How It Works

### Architecture Overview

```text
+-------------------------------------------------------------------+
|  Paseo UI (Sidebar Summary · Floating Usage Window · Multi-Host)  |
|  - Calls `aisw --json ...` only; never reads credential files     |
|  - Serial queue + 60s dedup + disk quota cache (no tokens stored) |
+-------------------------------+-----------------------------------+
                                | subprocess (JSON stdout)
                                v
+-------------------------------------------------------------------+
|  aisw CLI (Go, standard library only)                             |
|  - Per-provider O_EXCL lock (<store>/<provider>/.lock)            |
|  - Live-to-store sync before mutations                            |
|  - Atomic file swap + rolling .backups/ (last 20 snapshots)       |
+---------------+-----------------------------------+---------------+
                |                                   |
                v                                   v
   +-------------------------+         +-------------------------+
   | Antigravity (`agy`)     |         | OpenAI Codex (`codex`)  |
   | - HOME=<sandbox>        |         | - CODEX_HOME=<sandbox>  |
   | - `agy usage`           |         | - `codex app-server`    |
   | - `agy` / `acp --login` |         | - `codex login`         |
   +-------------------------+         +-------------------------+
```

### Core Lifecycle

Every provider defines three things: its **credential slots**, how to build a **live vs. sandbox home**, and how to invoke the **official CLI** for sign-in and quota checks.

| Operation | Internal Behavior |
| --- | --- |
| `sync` | Inspects the live credential's identity (`email` + `account_id`). If it matches a saved account, copies the latest live files back to the store so refreshed tokens are never lost. If a recognizable live login is not yet saved (and was not explicitly removed with `remove`), automatically adopts it under an email-based name so existing logins work immediately on a new machine. Runs automatically before `list`, `current`, `usage`, and `use`. |
| `save <name>` | Copies the current live credential files into `<store>/<provider>/<name>/`. |
| `add <name>` | Creates an empty temporary sandbox home, runs the official CLI sign-in inside it, and collects the resulting credential files into the store. Your live login is untouched. Forwarded `SIGTERM` cleanly stops the child CLI and removes the sandbox. |
| `use <name>` | Runs `sync`, backs up the current live credentials to `.backups/<timestamp>/`, atomically writes the target account's slots into live (removing slots absent from the target), and runs the provider's `Finalize` hook. |
| `usage` | Runs strictly serially. For the active live account, queries directly in the live home and runs `sync` afterward. For inactive accounts, copies credentials into a temporary sandbox, runs the official CLI, writes any refreshed credential files back to the store, and deletes the sandbox. |

### Provider Internals

#### Antigravity (`agy` >= 1.6)
- **Two credential slots**: legacy OAuth (`antigravity-oauth-token`) and unified Google login (`antigravity-oauth-token-unified`).
- **Session mode marker**: `agy` checks `~/.gemini/antigravity-unified-session` (an empty marker file outside `antigravity-cli/`) to decide which slot to read. When present, `agy` reads only `-unified`; when absent, it reads only the legacy file. `aisw` creates or removes this marker automatically during `use` and in sandboxes.
- **macOS Keychain & sandbox isolation**: On macOS, `agy` stores live logins in macOS Keychain (`gemini` / `antigravity` or `antigravity-unified`, using `go-keyring-base64:` encoding). `aisw` natively reads and updates those Keychain items via `/usr/bin/security` (writing through `security -i` stdin so tokens never appear in process arguments) alongside local slot files and the session marker. Inside temporary sandboxes, `aisw` writes a timestamp to `<sandbox>/.gemini/antigravity-cli/cache/antigravity-keyring-unavailable` so sandboxed `agy` never reads or modifies the live Keychain. `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is always unset so unified logins work reliably.
- **Official invocations**: `agy usage` (quota), `agy acp` (`initialize` -> `session/new` -> `session/close` to read `_meta.antigravity.tier.name` such as `Google AI Pro` / `Google AI Ultra`, cached for 24h in `.meta.json`), and `agy` / `agy acp --login` (interactive or code-paste sign-in).

#### OpenAI Codex (`codex`)
- **Official `CODEX_HOME` isolation**: Codex natively honors `CODEX_HOME`, so `aisw` switches `$CODEX_HOME/auth.json` without overriding `HOME`.
- **Minimal sandbox config**: Each temporary sandbox contains only a one-line `config.toml` (`cli_auth_credentials_store = "file"`). Your personal `config.toml`, MCP servers, and hooks are never copied into sandboxes.
- **Official JSON-RPC quota query**: `aisw` spawns `codex app-server` (the same official stdio JSON-RPC interface used by Codex IDE extensions) and calls `initialize` -> `initialized` -> `account/read` -> `account/rateLimits/read`. On completion, `aisw` closes `stdin` first and waits up to 10 seconds for `codex app-server` to exit naturally so any in-flight token refresh finishes flushing to disk.
- **Local identity display**: `aisw` decodes the JWT payload of `tokens.id_token` locally to display `email`, `chatgpt_plan_type`, and `account_id` (display/matching metadata only, no security verification).

For deeper technical details and JSON schemas, see [docs/design.md](docs/design.md).

---

## Installation

### Prerequisites

- At least one official CLI installed on your machine:
  - Antigravity CLI (`agy`)
  - OpenAI Codex CLI (`codex`, with `cli_auth_credentials_store = "file"` in `~/.codex/config.toml`)
- Go `>= 1.24` (only needed when building from source)

### 1. Install the `aisw` CLI

#### Option A: Download from GitHub Releases

Download the binary for your OS and architecture (`linux`, `darwin`, `windows` × `amd64`, `arm64`) from [Releases](https://github.com/plufengs/aisw/releases) and place it on your `PATH` (for example `~/.local/bin/aisw` on Linux/macOS).

#### Option B: Install with Go

```bash
go install github.com/plufengs/aisw/cmd/aisw@latest
```

#### Option C: Build from source

```bash
git clone https://github.com/plufengs/aisw.git
cd aisw
make install          # builds and installs to ~/.local/bin/aisw
```

To cross-compile release binaries for all 6 platforms (`linux/darwin/windows` × `amd64/arm64`) into `dist/`:

```bash
make dist
```

Verify installation and local provider setup:

```bash
aisw version
aisw doctor
```

### 2. Install the Paseo Plugin (Optional)

Ensure `aisw` is installed and available on the Paseo daemon's `PATH` (or configure its absolute path in the plugin settings).

#### From the Paseo Plugin Store (once published)

Install **AI Account Switcher** from Paseo **Settings → Plugins**, or via CLI:

```bash
paseo plugin add plufengs/aisw
```

#### Directly from GitHub

```bash
paseo plugin install github:plufengs/aisw:paseo-plugin
```

#### From a local clone (development)

```bash
paseo plugin install /path/to/aisw/paseo-plugin
# After local edits:
paseo plugin reload aisw
```

---

## CLI Usage Guide

### Quick Start

```bash
# 1. Check your environment and official CLIs
aisw doctor

# 2. List accounts — existing live agy/codex logins are auto-adopted immediately!
aisw list

# (Optional) Rename an auto-adopted account, or explicitly save under a custom name first
aisw agy rename alex personal
# or before first list: aisw agy save personal && aisw codex save personal

# 3. Add a second account in an isolated home (does not touch your live login)
aisw agy add work
aisw codex add work
aisw codex add work -- --device-auth      # headless / remote machine

# 4. List all saved accounts (* marks the currently active live login)
aisw list

# 5. Check quotas via the official CLIs
aisw usage
aisw usage agy codex/work                 # filter by provider or provider/name

# 6. Switch live login (stop running agents of that provider first!)
aisw use agy/work
aisw codex use work
```

> **Important when switching accounts:** Stop or interrupt running agent sessions for the previous account before running `aisw use`, then **reload** or **fork** those conversations afterward so they pick up the new login cleanly without conflicting token refreshes.

### Command Reference

| Command | Description |
| --- | --- |
| `aisw list [provider...]` | List saved accounts (`*` = current live login). Alias: `ls`. |
| `aisw current` | Show the live login for every provider (even if unsaved). |
| `aisw usage [target...]` | Query quotas serially via official CLIs (`target`: `provider` or `provider/name`). |
| `aisw use <provider>/<name>` | Switch the live login. Same as `aisw <provider> use <name>`. |
| `aisw doctor` | Check binary availability, credential storage mode, and warnings. |
| `aisw <provider> save <name> [--force]` | Save the current live login under `<name>`. |
| `aisw <provider> add <name> [--force] [-- <args>]` | Run the official CLI login in an isolated sandbox and save it. |
| `aisw <provider> rename <old> <new>` | Rename a saved account. Alias: `mv`. |
| `aisw <provider> remove <name>` | Remove a saved copy from the store (never logs out live). Alias: `rm`. |
| `aisw agy import-agy-acct [dir] [--force]` | Copy accounts from a legacy `agy-acct` directory (`~/.config/agy-accounts`). |
| `aisw version` | Print `aisw` version. |

### Global Flags & Environment Variables

- `--json`: Output machine-readable JSON (on errors, prints `{"error": "..."}` and exits with code `1`).
- `--store <DIR>`: Override the credential store directory.
- `AISW_HOME`: Environment variable override for `--store`.
- `AISW_AGY_BIN` / `AISW_CODEX_BIN`: Override the path to the `agy` or `codex` binary.

### Storage Layout

Default store directory:

| OS | Default Path |
| --- | --- |
| Linux | `~/.config/aisw` |
| macOS | `~/Library/Application Support/aisw` |
| Windows | `%AppData%\aisw` |

```text
<store>/
  <provider>/
    <name>/<official-files>          # Saved account credentials (0600)
    .backups/<timestamp>/            # Pre-switch live backups (keeps latest 20)
    .add-logs/<name>-<timestamp>/    # Official CLI logs kept on failed `add` (keeps latest 10)
    .lock                            # Per-provider O_EXCL lock file
```

---

## Paseo Plugin Guide (AI Account Switcher)

The **AI Account Switcher** Paseo plugin ([paseo-plugin/](paseo-plugin/)) provides an upgraded Usage interface with full multi-account management:

- **Sidebar Summary**: Matches Paseo's native usage row—displays each provider's icon and your pinned quota values for the active account, turning amber (`<=30%` left) or red (`<=10%` left) as limits run low.
- **Floating Usage Window**: Click the sidebar summary to open a responsive floating window (or content-sized bottom sheet on mobile) titled **Usage** with the host name.
  - **Multi-Host Support**: When connected to multiple Paseo hosts, a host bar appears under the title so you can inspect and manage accounts on each host that has `aisw` installed.
  - **Compact Account List**: One row per saved account (active account first and expanded by default), showing alias, plan badge, email, and compact window quotas (`C5h`, `Cwk`, `G5h`, `Gwk`, `5h`, `wk`).
  - **Per-Device Pinning**: Click the pin icon beside any window (or Codex credits) on the active account to choose which metrics appear in that device's sidebar summary. Pins automatically follow whichever account is active.
- **In-Window Add Account Wizard**: Mirrors the official CLI sign-in options in an isolated home:
  - **Antigravity**: Continue with Google (`agy acp --login`, paste code or redirect URL). Environment/gcloud-based modes (Gemini API key, Agent Platform) are listed as unavailable because `agy` does not save them as switchable login files.
  - **OpenAI Codex**: Sign in with ChatGPT (auto-completes locally, or paste the `http://localhost:1455/auth/callback?...` URL from a remote browser), Device Code (`--device-auth`), or API Key (`--with-api-key`, piped once and never stored by the plugin).
  - Automatically names the account from its email (with inline rename and duplicate detection), and also includes collapsible CLI commands.
- **First-Time Switch Safety Reminder**: The first time you click **Use / Switch** on a device, the plugin displays a prominent safety reminder explaining why you should stop running agent tasks on the previous account before switching and **reload** or **fork** conversations afterward.
- **Replacing Paseo's Built-in Usage**: On first run, the plugin disables `daemon.usage.enabled` once via Paseo's official config API (restored if you turn off *Replace Paseo's usage* in plugin settings). Because Paseo's own sidebar Usage row is a per-device client setting, hide it once in Paseo **Usage settings → Show in sidebar** if it is still shown.

For the concise store listing description, see [paseo-plugin/OVERVIEW.md](paseo-plugin/OVERVIEW.md) ([中文版](paseo-plugin/OVERVIEW.zh-CN.md)).

---

## Platform Support & Known Limitations

- **Linux & macOS**: Verified on Linux; macOS natively supports `agy` Keychain storage (`gemini` / `antigravity[-unified]`) and file-based `codex` (`cli_auth_credentials_store = "file"` in `~/.codex/config.toml`).
- **Windows**: Cross-compiled with the same file-switching mechanism, not yet verified on a physical Windows host.
- **Quota Check Latency**: `agy usage` typically takes ~10–14 seconds per account; `codex app-server` takes ~2–3 seconds. Checks are intentionally serial.
- **Running Sessions**: Switching affects newly launched CLI/agent sessions. Existing running sessions keep their previous in-memory credentials until stopped and reloaded/forked.

---

## Development & Testing

```bash
# Go CLI: format check, vet, unit tests (with fake agy/codex CLIs), cross-compile
make vet
make test
make dist

# Paseo plugin: dependencies, typecheck, unit tests
cd paseo-plugin
npm ci
npm run typecheck
npm test
```

---

## License & Disclaimer

Released under the [MIT License](LICENSE).

`aisw` is an independent open-source utility and is not affiliated with, endorsed by, or sponsored by Google or OpenAI. You are responsible for ensuring your use of multiple accounts complies with each service provider's Terms of Service.
