# claude-dashboard

One board, and a small floating bar, showing every Claude desktop chat on this Mac and what it is doing:
working, waiting for you, or done. Click a chat to bring it to the front in Claude.

Everything stays on your Mac. The server listens on `127.0.0.1` only and has no dependencies to install.

This is an independent project. It is not made by, affiliated with or endorsed by Anthropic.

## Before you install

You need three things on the Mac:

1. **The Claude desktop app**, in `/Applications`, opened and signed in at least once.

2. **Node.js 22 or newer.** Check what you have:

   ```sh
   node -v
   ```

   If that prints `v22` or higher, skip ahead. Otherwise install it one of these ways:

   - **Installer (simplest):** download the macOS installer for the LTS version from <https://nodejs.org>
     and run it.
   - **Homebrew:**

     ```sh
     brew install node
     ```

   - **nvm** (if you keep several Node versions):

     ```sh
     nvm install 22
     ```

   Open a new Terminal window afterwards and run `node -v` again to confirm.

3. **Apple's command line tools**, for the floating bar only. Without them the board is installed alone.

   ```sh
   xcode-select --install
   ```

   A window appears; choose Install and wait for it to finish. If it says the tools are already installed,
   you are set.

## Install

Get the code (clone the repository, or unzip the download), then in Terminal:

```sh
cd claude-dashboard
./setup.sh
```

If macOS says the script cannot be run, use `sh setup.sh` instead.

This starts the server and the bar now and at every login, and opens the board at <http://127.0.0.1:4777>.
The first click on a chat makes macOS ask to let the dashboard control Claude: choose Allow.

Run `./setup.sh` again after pulling new code or changing Node versions. Remove everything with
`./setup.sh remove`.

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
