AI Account Switcher adds multi-account quota tracking and account switching to Paseo for Antigravity (`agy`) and OpenAI Codex (`codex`) subscriptions on each daemon host.

## Design philosophy

Both the `aisw` CLI and this plugin are designed to stay lightweight, simple, and convenient by relying exclusively on native tools and official interfaces. Rather than running custom proxies, third-party API clients, or heavy background services, the plugin calls the official `agy` and `codex` CLIs through `aisw` and integrates with Paseo using native plugin APIs, native config controls, and a Usage-style interface.

## How it works

The plugin is a thin Paseo front end for the `aisw` command-line tool running on the daemon host. Every network request, sign-in, token refresh, and quota check is performed by the official `agy` and `codex` CLIs (`agy usage`, `agy acp --login`, `codex app-server`, and `codex login`). `aisw` only copies official local login files between a private local store and the active home directory, and runs non-live checks or sign-ins in temporary isolated homes (`HOME` or `CODEX_HOME`).

Neither the plugin nor `aisw` calls vendor APIs directly, impersonates official clients, or sends credentials into Paseo or external services.

## Setup

- Requires Paseo daemon `>=0.22.4`.
- Requires the `aisw` CLI and the official `agy` and/or `codex` CLIs to be available on each daemon host you want to manage (configure the binary path in plugin settings if `aisw` is not on the daemon's `PATH`).
- Existing `agy` (including macOS Keychain logins) and file-based `codex` logins on the host are automatically adopted under an email-based name on first run, so quotas and plans appear right away; you can rename any account inline inside the Usage window or add more accounts there.
- Supports Linux and macOS (for Codex on macOS, set `cli_auth_credentials_store = "file"` in `~/.codex/config.toml`); Windows binaries are cross-compiled and untested.
- By default, the plugin turns off the daemon's built-in "Check usage" setting once through Paseo's config API so quotas are not duplicated. Paseo's own Usage row in the sidebar is a per-device option that plugins cannot change; if it is still visible, disable it in Usage settings > Show in sidebar.

## Features

- **Sidebar summary**: renders each provider's icon with your pinned quota windows for the active account, highlighting low windows in yellow or red.
- **Floating Usage window**: opens from the sidebar summary with the title "Usage" and the selected host name. When multiple Paseo hosts are connected, a host picker lets you inspect and switch accounts on each host that has the plugin and `aisw` installed.
- **Per-device pins**: expand the active account to pin or unpin individual quota windows (and Codex credits) for the sidebar summary on that device. Pins follow the active account when you switch.
- **In-window sign-in wizard**: add accounts using the official options (Antigravity: Continue with Google; Codex: Sign in with ChatGPT, device code, or API key) inside an isolated home, with automatic email-based naming, inline renaming, duplicate detection, and copyable terminal commands.
- **Safe switching**: the first time you click Switch on a device, the plugin displays a safety reminder advising you to stop running agent work on the previous account before switching and then reload or fork existing conversations afterward. Account switching is always manual.

## Settings

- **Replace Paseo's usage** (on): disables the daemon's built-in "Check usage" once when first enabled, and restores its previous value if turned off.
- **Check live accounts automatically** (on): refreshes only active accounts every 10 minutes while Paseo is open, via the official CLI. Non-active accounts are checked only on demand.
- **Show quota as**: display percentages as used (default) or remaining.
- **Show saved accounts in Paseo's usage panel** (off): optionally exposes non-active saved accounts as manual usage sources in Paseo's built-in usage panel.
- **aisw path**: executable name or absolute path to `aisw` on the daemon host (default `aisw`).

## Data access and storage

- Runs `aisw --json ...` and `aisw <provider> add ...` on the daemon host.
- Reads the daemon's `server-id` file to route multi-host requests to the selected host.
- Updates `daemon.usage.enabled` through Paseo's config API when "Replace Paseo's usage" toggles.
- Stores the latest quota readings and takeover state (without credentials or tokens) in `~/.paseo/plugin-data/aisw/` so quota values persist across daemon restarts.
- Stores sidebar pins and first-switch reminder acknowledgment locally per device in Paseo device settings.
- During browser-based Codex sign-in from a remote browser, pasting a `http://localhost:1455/auth/callback?...` URL forwards only that local loopback callback URL to the running `codex login` process on the daemon host. API keys entered for `codex login --with-api-key` are piped once to `codex` stdin and never stored by the plugin.

## Known limits

- Quota checks run serially, one account at a time, and reuse readings newer than 60 seconds.
- Antigravity typically takes 10 to 14 seconds per account to report quota.
- Switching updates credentials for new sessions only. Running agents and CLI sessions keep the previous account until stopped and reloaded or forked.
- Antigravity sign-in options that do not write local CLI login files (Gemini API key and Gemini Enterprise Agent Platform) are listed as unavailable because `aisw` cannot store or switch them.
