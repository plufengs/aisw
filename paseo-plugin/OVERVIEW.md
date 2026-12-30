aisw accounts is an upgraded usage view for Paseo with multi-account management for Antigravity (`agy`) and OpenAI Codex (`codex`) subscriptions on the daemon host. It is a front end for the aisw command line tool, which must be installed on the daemon host.

## What it adds

- **Sidebar summary** in the style of Paseo's usage row: each provider's icon with the live account's pinned quota values, colored when a window runs low.
- **Usage window**: pressing the summary opens a window floating over the page, titled Usage with the host name like Paseo's usage window. With several hosts configured, pick one at the top to see the accounts on that host (aisw must be installed there). Every saved account takes one line (alias, plan, email, compact quota values; the live account first and expanded). Expand an account for each window's bar and reset time, check it again, or switch to it after an inline confirmation. On the live account, a pin beside each window (and Codex credits) chooses what the sidebar summary shows, per device. Add account mirrors the official sign-in, like `aisw <provider> add` in a terminal: choose the service, then one of its official options (Antigravity: Continue with Google; Codex: Sign in with ChatGPT, device code, or API key), finish it in the window, and the account is named after its email automatically; rename it if you like. Options whose credentials are not saved by the CLI (Gemini API key, Agent Platform) are shown but cannot be managed by aisw. The official CLI runs in an isolated home, so the live login is not touched.
- **Replaces Paseo's built-in usage** by default: it turns the daemon's "Check usage" off through Paseo's config API once, when the plugin first runs. Paseo's own Usage row in the sidebar is a per-device choice that plugins cannot change; if it is still shown, turn off Usage settings > Show in sidebar. Turning the plugin setting off restores Check usage.

## Settings

- **Replace Paseo's usage** (on): see above.
- **Check live accounts automatically** (on): every 10 minutes while Paseo is open. Other accounts are checked only when you ask.
- **Show quota as** used (default, like Paseo) or remaining.
- **Show saved accounts in Paseo's usage panel** (off).
- **aisw path**: the executable on the daemon host (default `aisw` on the daemon's PATH).

## How it works and what it touches

The plugin only runs `aisw --json ...` on the daemon host, and changes the daemon's usage setting through Paseo's own config API. aisw copies the official CLIs' local login files between a private store and the live home, and asks the official CLIs themselves for quota (`agy usage`, `codex app-server`). Neither the plugin nor aisw calls vendor APIs, sends data anywhere, or reads credentials into Paseo. The last quota readings (no credentials) are kept in the daemon's plugin data folder so they survive restarts.

Quota checks run one account at a time, and a reading from the last minute is reused. The plugin never switches accounts on its own.

## Limits

- Switching changes the login for new sessions. Running agents and CLI sessions of that provider keep the previous account until they are restarted.
- Antigravity takes about ten seconds per account to report quota.
- Tested on Linux. macOS and Windows depend on aisw support for those systems.
