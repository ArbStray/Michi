<div align="center">

<img src="assets/icons/icon.png" alt="Michi logo" width="128" height="128" />

# Michi

**Branch an AI conversation, explore ideas side by side, and bring the results back together.**

[Download for macOS](https://github.com/michiworks/Michi/releases/latest) · [Windows](#windows) · [Run from source](#run-from-source) · [User guide](docs/user-guide.md)

https://github.com/user-attachments/assets/9f4cd982-0371-4921-9776-79ab58295346

</div>

## Try a branch

Suppose your agent suggests two ways to fix a bug. Select each suggestion in
the reply and ask a follow-up in a new branch. Both branches share the
conversation up to that point. Compare them in adjacent panes, then use
**Weave** or **Digest** to combine the findings into a plan.

Branches share files when they use the same folder. For independent edits,
give each branch its own Git worktree and workspace folder.

## Install

### macOS

On Apple Silicon, open the signed DMG from the
[latest release](https://github.com/michiworks/Michi/releases/latest) and drag Michi into Applications.

To build and install from source on macOS, run:

```bash
curl -fsSL https://raw.githubusercontent.com/michiworks/Michi/main/install.sh | bash
```

### Windows

On Windows x64, run the installer in PowerShell:

```powershell
irm https://raw.githubusercontent.com/michiworks/Michi/main/install.ps1 | iex
```

### Run from source

For the web app on macOS, Linux or Windows, install Git and Node.js 22.19 or later, then run:

```bash
git clone https://github.com/michiworks/Michi.git
cd Michi
npm install
npm run dev
```

Open [localhost:3001](http://localhost:3001). Development data lives in `~/.michi-dev`.
For local frontend overrides, copy [the example](frontend/.env.example) to `frontend/.env.local` and restart the dev server.

## Connect an agent

Open **Settings → Runtime & model** and choose Claude Code, Codex, Kiro,
Kiro Crew, Pi, Antigravity, Cursor or Grok. For CLI runtimes, install the CLI
and sign in on the machine running the backend. For Pi, add your provider
credentials. You supply your own model access. [Runtime setup](backend/src/docs/runtimes.md)

New chats default to **Ask**. Some read-only tools can run automatically.
Even when you store chats locally, your model provider receives the context
and tool results sent by the runtime. [Permissions](backend/src/docs/permissions.md) · [Privacy](backend/src/docs/privacy-and-data.md)

## Guides

[User guide](docs/user-guide.md) · [Configuration](backend/src/docs/configuration.md) · [Remote backend](docs/remote-backend.md) · [Phone access](docs/mobile-access.md) · [Troubleshooting](backend/src/docs/troubleshooting.md)

## License

ISC.
