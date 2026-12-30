aisw accounts lets you see and switch between several Antigravity (`agy`) and OpenAI Codex (`codex`) subscription accounts on the daemon host. It is a front end for the aisw command line tool, which must be installed on the daemon host.

## What it adds

- **Quick view** from the key icon in the sidebar footer. It shows every saved account, the live one first with its alias, email and plan, with compact quota bars per account. Select an account to expand reset times and notes, check it again, or switch to it. The icon shows a warning badge when a live account has 30% or less left in any window.
- **Full page and workspace panel** with the same list plus adding accounts. From the workspace panel, Add account opens a Paseo terminal that runs the official sign-in (`agy`, or `codex login`, optionally with device code) in an isolated home. From the full page it shows the command to run.
- **Settings**: the aisw executable path, and whether to also list saved accounts in Paseo's built-in usage panel (off by default).

## Using it instead of Paseo's usage panel

Paseo's built-in usage panel only knows the live logins. The quick view covers them and every other saved account, so you can hide the built-in Antigravity and Codex cards with the usage panel's settings (choose sources) and use the key icon instead. Plugins cannot remove the built-in panel themselves.

## How it works and what it touches

The plugin only runs `aisw --json ...` on the daemon host. aisw copies the official CLIs' local login files between a private store and the live home, and asks the official CLIs themselves for quota (`agy usage`, `codex app-server`). Neither the plugin nor aisw calls vendor APIs, sends data anywhere, or reads credentials into Paseo. The last quota readings (no credentials) are kept in the daemon's plugin data folder so they survive restarts.

Quota checks are manual (Check quotas, or Check this account) and run one account at a time. A reading from the last minute is reused. The plugin never switches accounts on its own.

## Limits

- Switching changes the login for new sessions. Running agents and CLI sessions of that provider keep the previous account until they are restarted.
- Antigravity takes about ten seconds per account to report quota.
- Tested on Linux. macOS and Windows depend on aisw support for those systems.
