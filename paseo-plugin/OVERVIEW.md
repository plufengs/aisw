aisw accounts lets you see and switch between several Antigravity (`agy`) and OpenAI Codex (`codex`) subscription accounts on the daemon host. It is a front end for the aisw command line tool, which must be installed on the daemon host.

## What it adds

- **AI accounts screen** (sidebar footer key icon), also available as a workspace panel. It lists saved accounts per provider, marks the live login, shows each account's quota windows, and switches the live login after a confirmation.
- **Usage sources** named "aisw · Antigravity" and "aisw · OpenAI Codex" in Paseo's usage view. They list the saved accounts that are not live; Paseo's built-in Antigravity and Codex sources already show the live login, so it is not repeated.
- **Add account**: from the workspace panel, opens a Paseo terminal that runs the official sign-in (`agy`, or `codex login`, optionally with device code) in an isolated home. From the screen it shows the command to run.
- **Settings**: the aisw executable path (default `aisw` on the daemon's PATH).

## How it works and what it touches

The plugin only runs `aisw --json ...` on the daemon host. aisw copies the official CLIs' local login files between a private store and the live home, and asks the official CLIs themselves for quota (`agy usage`, `codex app-server`). Neither the plugin nor aisw calls vendor APIs, sends data anywhere, or reads credentials into Paseo.

Quota checks are manual (select Refresh or Check quotas) and run one account at a time. A reading from the last minute is reused. The plugin never switches accounts on its own.

## Limits

- Switching changes the login for new sessions. Running agents and CLI sessions of that provider keep the previous account until they are restarted.
- Antigravity takes about ten seconds per account to report quota.
- Tested on Linux. macOS and Windows depend on aisw support for those systems.
