# Separate live and development environments

Set up 29 November 2026, so a service can run while the code is being worked on.

| | Live | Development |
|---|---|---|
| Folder | `~/Documents/GitHub/LiveTranslation-live` | `~/Documents/GitHub/LiveTranslation` |
| Branch | `main` | `mac-local` |
| Port | 3000 | 5002 |
| Start | `~/Applications/CTT.AY.app` (flag icon) | `~/Applications/CTT.AY Dev.app` (dark `</> DEV` icon), or `npm run dev` |
| Stop | Settings → Advanced → Server → Stop server | Ctrl+C in its Terminal window, or close it |

Drag both apps to the Dock. Each starts its server and opens the page as an app window without tabs or sidebar
(`scripts/open-app-window.sh`: the installed Brave web app for that address if there is one, else a Brave app
window). The live app opens the installed `localhost:3000` web app, which shows its own flag icon in the Dock
while open; that web app alone starts nothing, so don't keep it in the Dock in place of `CTT.AY.app`.

The apps are made by `scripts/install-launcher.sh` (for live, run
`CTT_APP_DIR=~/Documents/GitHub/LiveTranslation-live scripts/install-launcher.sh` from the development folder)
and `scripts/install-dev-launcher.sh`; `scripts/make-launcher-icons.py` draws the icons.

Port 5001 is not used: a Docker container (`databace-app-1`) holds it.

The live folder is a git worktree of the same repository. It runs the built app, so editing code in
the development folder changes nothing in live until you update it.

## What is shared

- **Glossary, learned corrections and Bible text**: live reads them from the development folder
  (`GLOSSARY_DIR` and `BIBLE_DIR` in the live `.env`). A term added or edited in development reaches live.
- **Transcripts**: each folder saves its own, in its `data/transcripts/`.
- **Session recordings** ("Saving recording" in the sermon toolbar): each folder saves its own, in its
  `data/asr-debug/`, so live recordings are in `LiveTranslation-live/data/asr-debug/`. About 150 MB per hour.
- **The Mac**: microphone volume, CPU, GPU, memory, and API keys (cost, rate limits).
- **Not shared**: browser settings and autosave. Port 3000 keeps the old ones; port 5002 starts fresh.

`.env` is copied, not linked: a new key or variable has to be added to both files.

## Starting and stopping

- Clicking the Dock icon starts the live server if it isn't running (rebuilding first if its code
  changed) and opens the page. The local Whisper process starts with the first `mlx` recording.
- Closing the tab or quitting the browser does **not** stop the server or unload Whisper.
- **Stop server** ends both and frees their CPU, GPU and memory. Ollama is a separate app and is not
  stopped by it. No login item is installed.

## Fixing code during a service

Work in the development folder. Claude Code has a guard there (`scripts/claude-guard-live.py`, enabled
in `.claude/settings.local.json`): while something listens on port 3000 it blocks commands that would
kill or control the live server, edit the live folder, or load a second Whisper model. It prevents
accidents, not every possible command. Don't record with local Whisper (MLX) in development during a
service.

A fix reaches live only through the update below.

## Updating live

1. Merge into `main` by pull request.
2. Stop the live server (this ends a running recording, so pick the moment).
3. `git -C ~/Documents/GitHub/LiveTranslation-live pull --ff-only`, and `npm ci` there if
   dependencies changed.
4. Click the CTT.AY icon. It rebuilds and starts.

To roll back: `git switch --detach <previous commit>` in the live folder, then stop and start.

## Still open

The built app used to read `~/Documents/GitHub/data`. Review the 4 glossary terms and 5 corrections
that exist only there and add the good ones to `data/`. Do not copy `beleid,belijd` blindly: "beleid"
(policy) is a normal word and would be rewritten everywhere. Delete the stray folder after that.
