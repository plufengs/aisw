aisw accounts is an upgraded usage view for Paseo with multi-account management for Antigravity (`agy`) and OpenAI Codex (`codex`) subscriptions on the daemon host. It is a front end for the aisw command line tool, which must be installed on the daemon host.

## What it adds

- **Sidebar summary** in the style of Paseo's usage row: each provider's icon with the live account's pinned quota values, colored when a window runs low. Pressing it opens the pop-up.
- **Pop-up** in the style of Paseo's usage panel: one card per provider with the live account's windows (used or remaining, reset time) and a pin on each window and on Codex credits to choose what the sidebar summary shows (per device). Below, the provider's other accounts in one line each, with a check and a Use button.
- **Full page and workspace panel** with the same cards plus adding accounts (the + in the pop-up opens it): from the workspace panel, a Paseo terminal runs the official sign-in (`agy`, or `codex login`, optionally with device code) in an isolated home.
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
