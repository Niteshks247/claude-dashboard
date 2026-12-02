# claude-dashboard

One board, and a small floating bar, showing every Claude desktop chat on this Mac and what it is doing:
working, waiting for you, or done. Click a chat to bring it to the front in Claude.

Everything stays on your Mac. The server listens on `127.0.0.1` only and has no dependencies to install.

This is an independent project. It is not made by, affiliated with or endorsed by Anthropic.

## Install

On a Mac, paste this one line into Terminal. It needs nothing installed beforehand, not even git:

```sh
cd ~ && curl -fsSL https://github.com/Niteshks247/claude-dashboard/archive/refs/heads/main.tar.gz | tar xz && cd claude-dashboard-main && ./setup.sh
```

Or, with git:

```sh
git clone https://github.com/Niteshks247/claude-dashboard.git && cd claude-dashboard && ./setup.sh
```

`setup.sh` does everything:

1. Installs what is missing: Node 22 or newer (with Homebrew, installing Homebrew first if needed) and
   Apple's command line tools, which the floating bar is built with. A Node 22+ you already have is used as is.
2. Installs the server and the floating bar so both start at every login.
3. Opens the board in a window of its own.

Things to know:

- Installing Homebrew asks for the Mac's password and needs an administrator account. On a Mac where you
  are not an administrator, install Node 22 or newer yourself from <https://nodejs.org>, then run `./setup.sh`.
- The Claude desktop app must be installed and signed in for the board to show anything.
- If macOS says the script cannot be run, use `sh setup.sh` instead.

The board is at <http://127.0.0.1:4777>. The first click on a chat makes macOS ask to let the dashboard control Claude: choose Allow.

Run `./setup.sh` again after pulling new code or changing Node versions. Remove the dashboard with
`./setup.sh remove` (Homebrew and Node stay).

## Accounts

By default the board reads two Claude windows:

| Name | Data folder |
| --- | --- |
| Personal | `~/Library/Application Support/Claude` |
| Work | `~/Library/Application Support/Claude-Work` (Claude started with `--user-data-dir`) |

With one Claude window, the Work column is just empty. To use other names or folders, create
`~/.claude-dashboard/config.json` and run `./setup.sh` again:

```json
{ "instances": [
  { "label": "Personal", "dataDir": "/Users/you/Library/Application Support/Claude" },
  { "label": "Client", "dataDir": "/Users/you/Library/Application Support/Claude-Client" }
] }
```

Claude Code sessions running in a terminal show under "Terminal" while they run.

## Where things are

| Path | What |
| --- | --- |
| `~/.claude-dashboard/app` | The installed copy of the server |
| `~/.claude-dashboard/claude-bar` | The floating bar |
| `~/.claude-dashboard/state.json` | Your nicknames, pins, notes and settings |
| `~/.claude-dashboard/server.log` | Server log |

## Development

```sh
npm test          # node --test
npm run server    # run the server from this folder, without installing
```

## Licence

MIT. Copyright (c) 2026 Nitesh Singh. See [LICENSE](LICENSE).
