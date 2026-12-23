# CTT.AY

**Contextual Transcriptions & Translations — Andrew Yong**
Pronounced *"stay"*.

A mobile-first web application for real-time audio transcription and multi-language translation. Designed for one-handed use — start it, put your phone down, read the live translation.

> **New here and not a programmer?** Read the step-by-step user manual: [English](docs/manual.md) · [Nederlands](docs/handleiding.md). It covers what you need (Mac with Apple chip, or any computer with an OpenAI API key), installation, a first service, listeners' phones and troubleshooting. To make a PDF with a clickable table of contents and bookmarks:
>
> ```bash
> pandoc -d docs/pandoc.yaml docs/manual.md -o manual.pdf
> pandoc -d docs/pandoc.yaml docs/handleiding.md -o handleiding.pdf
> ```

---

## Quick Start

```bash
git clone <this-repo>
cd LiveTranslation
npm install
cp .env.example .env      # no keys needed for free mode (Browser Speech + None)
npm run dev
```

Using Windows, an Intel Mac or Linux, or want the free on-device speech recognition on an Apple-chip Mac? See [Install on your platform](#install-on-your-platform) first (you also need ffmpeg). Then open **`http://localhost:PORT`** in Chrome or Edge (the free Browser Speech transcription backend, available in Live mode at `/live`, requires one of those) — the terminal running `npm run dev` logs `serving on port XXXX` on startup, so use that number. `PORT` defaults to `5001` (see `.env.example`), but **check your own `.env` file first**: if it already sets a different `PORT` (e.g. `3000`), that value wins and `5001` will not be listening at all. Press Record, allow microphone access, and start talking.

Want Whisper transcription or AI translation instead of the free mode? Add `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY` to `.env`, or paste them into the in-app Settings (⚙︎) — see [API Providers & Free Mode](#api-providers--free-mode) below. Want to run entirely offline on Apple Silicon with the local `mlx` provider? See [Local MLX Transcription](#local-mlx-transcription-apple-silicon-only) — **do not use Docker for that path**, see the note in [Running Locally — Docker](#running-locally--docker).

---

## Install on your platform

CTT.AY is a Node.js web app. The **only** part tied to one platform is the free on-device speech recognition (the `mlx` engine), which needs a Mac with an Apple chip. Everything else runs on Windows, Intel Macs and Linux; there, speech recognition goes through OpenAI Whisper (an API key, roughly 35 US cents per hour of audio).

| | Mac, Apple chip (M1+) | Mac, Intel | Windows 10/11 | Linux |
|---|---|---|---|---|
| Sermon mode + translation | ✅ | ✅ | ✅ | ✅ |
| Speech recognition: OpenAI Whisper (needs `OPENAI_API_KEY`) | ✅ | ✅ | ✅ | ✅ |
| Speech recognition: local `mlx` (free, offline) | ✅ | ❌ | ❌ | ❌ |
| Translation: OpenAI / Claude | ✅ | ✅ | ✅ | ✅ |
| Translation: local Ollama model | ✅ | ✅ | ✅ | ✅ |
| One-click launcher (`CTT.AY.app`) | ✅ | ✅ | ❌ (use `npm run dev`) | ❌ |

> Sermon mode only supports the `whisper` (OpenAI) and `mlx` engines. The free Browser Speech and on-device Transformers.js engines exist in Live mode (`/live`) only.

**All platforms need:** [Node.js](https://nodejs.org) 20 or newer (LTS) and [ffmpeg](https://ffmpeg.org) on your `PATH` (the server converts every audio chunk with it).

### macOS (Apple chip or Intel)

```bash
brew install node ffmpeg          # Homebrew: https://brew.sh
git clone https://github.com/yartow/LiveTranslation.git
cd LiveTranslation
npm install
cp .env.example .env              # then put your OPENAI_API_KEY in .env
npm run dev                       # or: npm run build && npm start
```

Apple chip only, for free on-device speech recognition: see [Local MLX Transcription](#local-mlx-transcription-apple-silicon-only). On an **Intel Mac skip it** and set Settings → General → Speech recognition to **OpenAI Whisper**.

Optional one-click launcher (macOS): `scripts/install-launcher.sh` creates `~/Applications/CTT.AY.app` (drag it to the Dock; it builds if needed, starts the server and opens the page). `scripts/install-launcher.sh --login` also starts the server at login; `--no-login` removes that again. **Settings → Advanced → Server → Restart** restarts a production server from the page.

### Windows 10/11

Open **PowerShell** (not the old `cmd` for the winget lines):

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install Git.Git            # or download the ZIP from GitHub instead
```

Close and reopen PowerShell (so the new programs are found), then:

```powershell
git clone https://github.com/yartow/LiveTranslation.git
cd LiveTranslation
npm install
copy .env.example .env
notepad .env                      # put your OPENAI_API_KEY after OPENAI_API_KEY=
npm run dev
```

Open <http://localhost:5001> in Chrome or Edge. Allow Node through the Windows firewall for **private networks** when asked — otherwise phones cannot reach `/listen`. The local `mlx` engine, the `CTT.AY.app` launcher and the Settings → Restart button are macOS-only; run `npm run dev` (or `npm run build` then `npm start`) in a terminal instead and leave it open.

### Linux

```bash
sudo apt install ffmpeg           # or your distribution's equivalent
# Node 20+: https://nodejs.org or your package manager / nvm
git clone https://github.com/yartow/LiveTranslation.git && cd LiveTranslation
npm install && cp .env.example .env && npm run dev
```

### Free translation on any platform (Ollama)

Not on a Mac with an Apple chip, but don't want to pay for translation? Install [Ollama](https://ollama.com) (it has Windows, macOS and Linux versions), `ollama pull qwen2.5:14b`, and choose **Ollama (local)** as translation provider (see [Ollama setup](#ollama-setup)). Speech recognition still needs an OpenAI key on these platforms; a 14B model also needs a capable GPU or plenty of RAM, so a 7B model is the realistic choice on a modest PC.

---

## Sermon mode setup (one-time data)

The repo does not contain Bible texts or a glossary (`data/` is not committed: the texts are copyrighted or personal). Sermon mode **works without them** (it just translates), but two features need data you add yourself:

### 1. Bible-quote substitution (optional)

When the preacher reads a verse word for word, the app can show the exact English text instead of a machine translation. Build the verse data once:

```bash
# Clone the sources next to the app (default locations: ~/Documents/GitHub/<repo>)
cd ~/Documents/GitHub
git clone https://github.com/seven1m/open-bibles.git      # Dutch Statenvertaling (public domain)
git clone https://github.com/farskipper/kjv.git           # English KJV fallback (public domain)
git clone https://github.com/Beblia/Holy-Bible-XML-Format.git   # optional: ESV, LSB, Dutch HSV/NBG, Hindi, Tamil, Chinese

cd LiveTranslation
npx tsx scripts/build-bible-data.ts
```

Cloned elsewhere (or on Windows)? Point the script at the files with `SV_XML_PATH`, `KJV_JSON_PATH`, `ESV_XML_PATH`, `LSB_XML_PATH`, `HSV_XML_PATH`, `NBG_XML_PATH`, `HI_XML_PATH`, `TA_XML_PATH`, `ZH_XML_PATH`, `ZH_TW_XML_PATH` (see `.env.example`). The output lands in `data/bible/` (gitignored). Only the first two sources are required; with just those the English verse is the KJV. The ESV, LSB, HSV/NBG and Hindi/Tamil/Chinese texts are copyrighted, so check your licence before using them; keep the generated files out of git. Choose the version under Settings → Sermon mode → Scripture quotes. Without the build, verse substitution silently does nothing.

### 2. File-based glossary (optional)

A CSV of fixed Dutch → English terms (and an optional markdown file of context rules) that every translation must respect. Put the files in `data/` (or the directory in `GLOSSARY_DIR`) and choose them under Settings → General → Glossary. Required columns, in this order: `Nederlands,Engels,Categorie,Notitie`. A ready-made starting point is [docs/examples/glossary-sample.csv](docs/examples/glossary-sample.csv): copy it into `data/`. `Bijbelboek` as category marks Bible book names. Optional extra columns `Hindi`, `Tamil`, `Chinese (Simplified)` and `Chinese (Traditional)` are used for the listener languages below (read by header name, so the order is free). Without any glossary the *Vocabulary hints* box in Settings still works.

---

## What It Does

- **Real-time transcription** — Captures spoken audio via the browser microphone and converts it to text using OpenAI Whisper (paid, high accuracy) or the free Browser Speech API.
- **On-device transcription** — Optional local Whisper via Transformers.js (tiny / small / medium models). Downloads once, runs entirely offline thereafter.
- **Automatic translation** — Translates each transcribed chunk into your chosen language using OpenAI (`gpt-6-luna`) or Claude. Can also run translation-free (transcription only).
- **Live language switching** — Change the target language mid-recording; all accumulated text re-translates on the fly.
- **Speaker detection** — Optionally identifies and labels different speakers.
- **Retroactive correction** — Every 5 sentences, the AI reviews the full accumulated text for grammar and coherence.
- **Export** — Download transcripts as plain text or Markdown.
- **Session history** — Every recording is auto-saved to IndexedDB; browse, export, or delete past sessions.
- **PWA** — Installable on Android (Chrome) and iOS (Share → Add to Home Screen); opens fullscreen with no browser chrome.
- **RTL support** — Right-to-left layout for Arabic and Farsi.
- **Dark/light theme** — Automatic detection with manual toggle.

---

## Browser & Device Compatibility

The app runs entirely in the browser — no app install needed. Compatibility depends on the transcription backend you choose:

| Platform | Whisper (chunk-based) | Browser Speech API |
|---|---|---|
| Desktop Chrome / Edge | ✅ | ✅ |
| Desktop Firefox | ✅ | ❌ not supported |
| Desktop Safari | ✅ | ❌ not supported |
| Android Chrome | ✅ | ✅ |
| **iOS Safari** | ✅ (iOS 14.5+) | ❌ not supported |

**Recommendation for iPhone/iPad:** Use the Whisper backend. The free Browser Speech API is not available on iOS Safari. On any platform, Whisper gives significantly better accuracy.

---

## Microphone & Permissions

The browser will request microphone permission the first time you press Record. Two important constraints:

1. **HTTPS is required in production.** The browser's `getUserMedia` API (and therefore both transcription backends) only works on `https://` or `localhost`. If you deploy to HTTP, microphone access will be silently blocked. Use a TLS-terminating reverse proxy (nginx, Caddy) in front of the app.

2. **User gesture required on iOS.** The microphone can only be activated from a button tap — the app already handles this correctly.

### Bluetooth Microphones

Bluetooth mics work automatically at the OS level. By default the app records from the system default audio input; if you have a Bluetooth headset connected and selected as the default mic, the browser will use it. In sermon mode you can also pick a specific microphone in the audio bar (below the toolbar), and the choice applies immediately, even while recording — see "Microphone failover" under Sermon Mode.

> **Note:** When a Bluetooth headset is active on iOS or macOS, the system switches to HFP (Hands-Free Profile) mode, reducing audio quality to ~8 kHz mono. Whisper handles this cleanly, but if audio quality matters, a wired or USB microphone is better.

---

## Supported Languages

English · Spanish · French · German · Dutch · Portuguese · Italian · Chinese (Simplified) · Chinese (Traditional) · Arabic · Farsi · Hindi · Russian · Japanese · Korean

---

## Sermon Mode (`/`)

The app's default view — a UI purpose-built for translating a live sermon block-by-block with human review, distinct from the streaming-subtitle view (now at `/live`).

- **Segment-based review** — incoming transcript is grouped into ~5–20 second blocks (configurable as "Block length" in the toolbar or under Settings → Sermon mode → Timing), each cut on a sentence boundary so a block is never split mid-sentence; each segment is independently editable and re-translatable without disturbing the others.
- **Dual-pane layout** — editable source on one side, translation on the other, row-aligned.
- **Pause / resume** — the Pause button next to Stop stops listening without ending the session (the last words are still transcribed). Press it again to continue; no new microphone prompt. Audio spoken while paused is dropped, not queued.
- **Keyboard-driven workflow** — Return in a Dutch or English box saves it and jumps to the same box in the next row (in the last row it adds a blank row; live text then opens below it); Shift+Return adds a new line; hotkeys re-translate one segment or all pending segments (Cmd/Ctrl+Enter, Cmd/Ctrl+Shift+Enter).
- **Add row** — the toolbar's "Add row" button creates an empty row to type into by hand, for when the microphone gives no input. A row with no Dutch text is never sent to the translator; English typed into it goes to the listeners like any hand-typed line.
- **Switch microphone while recording** — pick another input in the audio bar (or in Settings → Microphone) and the recording moves to it at once, with no gap in the transcript. The audio bar also shows the input level, the macOS input volume, and "No sound from this microphone" after 20 s of silence.
- **Today's service** — the toolbar's "Service" button takes the sermon title, the planned Bible passages, names and terms, and notes. Names and terms sharpen the speech recognition from the next sentence on, all of it goes to the translator, and a planned passage is recognised even when the preacher never announces it. Kept for this browser tab only, so it never leaks into next week's service.
- **Glossary suggestions** — words you correct by hand more than once appear under "Suggestions"; one click adds them to the glossary so they are fixed automatically from then on.
- **"check" chips (local MLX engine)** — words Whisper itself was unsure about are shown as small chips under the Dutch text, so you can review the doubtful words first. They disappear when you correct the word.
- **Learns from your corrections** — the translator is shown your most recent hand-corrected lines as examples, so your preferred wording carries over to the lines that follow. A required glossary term that is left out triggers one automatic retry. An optional "check translations by translating back" setting (off by default, costs a second model call per line) flags lines that drift from what was said.
- **Pipeline health** — the "Pipeline" button in the audio bar shows how far behind transcription and translation are, how many chunks are waiting, and recent errors; its dot turns amber or red when something is wrong.
- **Autosave** — the transcript is saved in the browser every few seconds. After a reload or crash an empty page offers to restore it.
- **Microphone failover** — if the microphone being recorded from stops (unplugged, or a wireless transmitter's battery runs out), recording continues on the system default input (the built-in mic), and a red, flickering warning stays on screen until you click "OK, I've seen this". If the original microphone reappears, the warning offers "Switch back to …". The same warning appears if macOS changes its default input while recording on "System default".
- **File-based theological glossary (optional)** — a CSV of fixed Dutch→English terms plus a markdown doc of context-dependent disambiguation rules, loaded from files in `data/` (directory configurable via `GLOSSARY_DIR` in `.env`). Configure and reload it from Settings → General → Glossary. Segments whose translation appears to be missing an expected glossary term show a non-blocking warning icon — it's a hint for the human reviewer, not a blocker.
- **Scripture quoting (optional)** — detects a spoken Bible reference ("Johannes 3:16") and substitutes the exact English verse text (ESV via API, falling back to the bundled KJV) instead of a model translation when the preacher reads verbatim; a paraphrase is still translated in his own words. Requires a one-time data build — see `scripts/build-bible-data.ts` and `CLAUDE.md`'s "Scripture pipeline". Configure from Settings → Sermon mode → Scripture quotes.
- Uses the same OpenAI / Claude / Ollama translation providers as the main app (see below), configured independently per sermon-mode setting.

Open `http://localhost:PORT/` to use it — live/subtitle mode is at `/live`.

---

## Listener Mode (`/listen`)

Lets people in the room who don't speak Dutch follow the English translation live on their own phone, over the same wifi network as the MBP running the app — no app install, no account.

- Click the **Listeners** button in the sermon-mode toolbar (or open Settings → Sermon mode → Listeners) to see the address to hand out (e.g. `http://192.168.178.42:3000`) — it's read live off the machine's current network, so it's correct whether you're at home or at church.
- A listener types that address into their phone's browser. Typing just the bare address (no path) takes them straight to the listener view — you don't need to tell them to add `/listen`.
- The listener screen shows **only the finished English translation**, auto-scrolling as new lines arrive; scrolling up pauses that and shows a "Jump to live" button. A line that gets corrected after it first appears is re-pushed and shown in *italic*.
- **More languages on the phones.** Besides English, phones can read **Hindi, Tamil, Chinese (Simplified) and Chinese (Traditional)**. Switch each language on under Settings → Sermon mode → Listeners (all off by default) and pick a provider/model for it; a language picker then appears on the phones. These are translated *from the finished English* on the server, so they use the server's `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` from `.env` (not the keys typed in the browser), and only while someone is reading that language. A Bible verse read word for word is shown from that language's own Bible when you built it (see above). The phone interface text for these languages was written by Claude and has not been checked by native readers.
- **Formatting.** The English may use markdown (`> ` quote, `**bold**`, lists, headings); phones render it, and it is carried onto the verse text in the other languages.
- **This is not access control.** Anyone on the same wifi who reaches the server can open the listener view. Don't rely on it to keep the transcript private.
- Church guest wifi sometimes isolates devices from each other ("AP/client isolation"), which blocks this entirely and can't be worked around in software — test it on the actual venue's wifi ahead of time. If it's isolated, run a personal hotspot from the MBP instead and have listeners join that.

---

## API Providers & Free Mode

All API keys are entered in the in-app Settings (⚙︎ icon). Keys are stored only in your browser's `sessionStorage` and are never sent to this server's storage — they travel directly to OpenAI or Anthropic with each request.

| Provider | Cost | What it does |
|---|---|---|
| **OpenAI Whisper** | ~$0.006/min | Highest accuracy transcription |
| **MLX Whisper** | Free (Apple Silicon only) | Local Whisper via mlx-whisper sidecar; fastest option on Mac |
| **Local Whisper** | Free (after model download) | On-device Transformers.js inference |
| **Browser Speech API** | Free | Transcription via the browser — Chrome/Edge only |
| **OpenAI `gpt-6-luna`** | under $0.001/request | Fast translation + grammar correction |
| **Claude** | Free tier available | High-quality translation |
| **Ollama (local)** | Free | Translation via a local Ollama model — fully offline |
| **None** | Free | Raw transcription only, no translation or correction |

**Fully free mode:** Browser Speech API + None translation. No API keys needed. Works best in Chrome or Edge on a desktop.

### Ollama setup

1. Install [Ollama](https://ollama.com) and pull your model:
   ```bash
   ollama pull qwen2.5:14b
   ```
2. Start Ollama (it runs as a background service on `http://localhost:11434`).
3. In CTT.AY Settings, set **Translation provider → Ollama (local)**, enter the base URL (`http://localhost:11434`) and model name (`qwen2.5:14b`).

Any model available in Ollama that supports the chat/JSON completion API works — `qwen2.5:7b`, `llama3.1:8b`, `mistral:7b`, etc. Smaller models are faster but less accurate for Dutch theological content.

---

## Running Locally — npm

Requirements: Node 20+, ffmpeg (see [Install on your platform](#install-on-your-platform)). Runs on macOS, Windows and Linux (the npm scripts set environment variables through `cross-env`, so they work in the Windows command prompt too); only the local `mlx` engine is limited to Apple Silicon. Python is needed only for that engine.

```bash
# 1. Copy the env template and fill in your keys
cp .env.example .env

# 2. Install dependencies
npm install

# 3a. Dev mode — API keys auto-fill in the browser from your .env
npm run dev

# 3b. Production mode — keys must be entered in the in-app Settings panel
npm run build && npm run start
```

Open `http://localhost:PORT` — default `5001`, but **check your `.env`** for a `PORT=` line that overrides it (the server logs `serving on port XXXX` on startup either way).

### Dev mode vs production mode

| | Dev (`npm run dev`) | Production (`npm run build && npm start`) |
|---|---|---|
| API keys | Auto-filled from `.env` — no need to type them in the browser | Must be entered in the Settings panel each session |
| Build | Vite HMR — live reload on file changes | Optimised static bundle |
| Port | 5001 (default) or `$PORT` | 5001 (default) or `$PORT` — same default, no dev/prod split |

In dev mode, the server exposes a `/api/dev-config` endpoint that returns `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` from your `.env`. The browser reads these on startup and pre-fills the Settings fields. This endpoint returns **403 in production** — keys are never exposed in deployed builds.

---

## Running Locally — Docker

Requirements: Docker Desktop.

```bash
cp .env.example .env   # fill in your API keys
docker compose up --build
```

Open [http://localhost:5001](http://localhost:5001).

Unlike `npm run dev`, this port is **fixed at `5001`** even if your `.env` sets a different `PORT` — `docker-compose.yml` hardcodes `PORT: "5001"` in its `environment:` block, which takes precedence over whatever `.env` provides.

The container runs the production build (Vite client + esbuild server bundle). ffmpeg is included in the image.

> **⚠️ The `mlx` (local LLM / on-device Whisper) transcription provider does not work in Docker.** The Docker image (`Dockerfile`) is based on `node:20-alpine`, a Linux container — `mlx-whisper` depends on Apple's MLX framework, which only runs on Apple Silicon macOS, not Linux, and not inside a container even when Docker Desktop is hosted on an Apple Silicon Mac (the container's own kernel/CPU access is Linux/x86-virtualized, not native macOS). If you select `mlx` as the transcription provider while running via Docker, transcription requests will fail. Use `npm run dev` / `npm start` directly on macOS instead if you want the `mlx` provider — see [Local MLX Transcription](#local-mlx-transcription-apple-silicon-only). The other three transcription backends (`whisper` via OpenAI, `browser`, `transformers`) all work fine in Docker.

---

## Learning From Your Edits

Every correction you make in sermon mode tells you where the transcription goes wrong. `scripts/asr-edits.ts` compares what Whisper heard with what was left on screen, so you can see the mistakes it makes repeatedly and fix them at the source (glossary, vocabulary hints).

**1. Record with the session archive on** (works with both the `whisper` and `mlx` engines):

```bash
npm run dev:record
```

This is `npm run dev` plus `ASR_DEBUG_DIR=data/asr-debug`: each recording is written to `data/asr-debug/<timestamp>-<id>/` (gitignored). Open `http://localhost:PORT/`, record, and correct the Dutch text as you go, as usual. To listen back to a recorded service, see [docs/session-audio.md](docs/session-audio.md).

**2. Stop the recording, wait ~5 seconds, and keep the page open.** The page saves what is on screen to the archive every minute and once more after you stop. Edits made after the last save are not included, so don't close the tab straight after your last edit.

**3. Run the comparison** on that session's folder (the newest one is the last in `ls data/asr-debug`):

```bash
npm run edits:asr -- data/asr-debug/<session-folder>
```

You get a summary in the terminal (how many words you changed, and which corrections you made more than once) and the full list in `<session-folder>/edits.md`: for every edit its timestamp, segment number, a bit of context, what Whisper heard and what you made of it.

Options: `--stage raw|stripped|corrected` (default `corrected`, the text as it reached the screen; `raw` is Whisper's output untouched), `--context 6` (words of context shown around each edit), `--gap 2` (changes closer together than this many unchanged words are shown as one edit).

**4. Use it to improve the app:**

- **A correction you make again and again** (it appears under "Recurring substitutions") is a glossary candidate. Add the right word as a row in your glossary CSV (`data/*.csv`, Settings → General → Glossary → reload) or, for the free-text list, to Settings → General → *Vocabulary hints*. That list is what Whisper hears as context, so a name or term it keeps mishearing gets recognised.
- **Mishearings of a Bible reference** (a book or number) show up in `edits.md` too; if a book-name spelling is the problem, add it as a `Bijbelboek` row in the CSV.
- **Not sure whether Whisper or you was right?** Run `npx tsx scripts/asr-session-audio.ts <session-folder>` and listen to `full.wav` at the timestamp from `edits.md`. Step-by-step instructions (joining the pieces, converting to `.m4a`, reading `timeline.txt`, cutting out one fragment) are in [docs/session-audio.md](docs/session-audio.md).
- **Want to know if a change helped?** Turn the service you just corrected into test clips with `npx tsx scripts/build-asr-fixtures.ts <session-folder>` (audio slices plus your corrected text as the reference), then score with `npm run eval:asr` — see `CLAUDE.md`'s "Evaluating ASR changes". The same works for translation: `npx tsx scripts/build-translation-fixtures.ts <session-folder>` collects the English you wrote or corrected, and `npm run eval:translate -- --run openai --run claude` compares models against it (see "Evaluating translation changes").
- **Which doubtful words were really wrong?** With the local MLX engine, `npx tsx scripts/asr-confidence-check.ts <session-folder>` shows how often the words Whisper was unsure about were the ones you corrected, to pick the threshold for the "check" chips.

Notes: `edits.md` compares the final text, so an edit you later undid doesn't appear there — but every edit as it happened (what it replaced and what it became) is also appended to `<session-folder>/edits.jsonl`, and the translation calls (source, context, model, time, result) to `translations.jsonl`. Changes of more than 40 words in a row (a block you deleted, a chunk the page never showed) are listed apart in an "Unexplained" section and are not counted as edits. Punctuation, capitals, spelling variants and digits-versus-words are ignored; only changed words count.

---

## Local MLX Transcription (Apple Silicon only)

The `mlx` transcription provider runs `whisper-large-v3-mlx` fully on-device via a Python sidecar process (`server/python/mlx_worker.py`), using Apple's MLX framework. It is free, requires no API key, and stays fast because the model is kept loaded in memory between audio chunks.

Requirements:
- **macOS on Apple Silicon (M1/M2/M3/M4).** Not available on Intel Macs, Linux, Windows, or in Docker (see the warning above).
- A Python interpreter with `mlx-whisper` installed, pointed to via the `MLX_PYTHON` env var (see `.env.example`). Plain `python3` on PATH is often not the right interpreter if you installed `mlx-whisper` into a conda/venv environment.
- Run the app directly on the host with `npm run dev` or `npm run build && npm start` — not through `docker compose`.

---

## Simulating Mobile Latency in Development

On a local dev machine the audio chunk upload is instant (localhost). On a real phone over 4G, the same upload adds 500–1500 ms of lag on top of the normal API round-trip. To get a realistic feel during development, set `SIMULATE_LATENCY_MS` in your `.env`:

```bash
# .env
SIMULATE_LATENCY_MS=1500
```

This injects a 1.5 s delay at two points:
- **Before every `/api/` HTTP response** — simulates mobile network latency on translation calls.
- **After audio conversion in each WebSocket chunk** — simulates the time a phone takes to upload the audio blob over a real connection.

The server logs `Latency simulation enabled: +1500ms` as a reminder when this is active. Set back to `0` (or remove the line) to disable.

---

## Architecture

```
Browser
  ├── MediaRecorder  ──5 s chunks──►  WebSocket /ws/transcribe (max 10 MB)
  │     (Whisper path)                  ↓ ffmpeg (webm → mp3)
  │                                     ↓ OpenAI Whisper (transcription)
  │                                     ↓ gpt-6-luna / Claude (correct + translate)
  │                                     ↓ ordered delivery back to browser
  │
  ├── Transformers.js  ──on-device──►  Local Whisper (tiny / small / medium)
  │     (Local Whisper path)            ↓ text sent to POST /api/translate
  │
  └── SpeechRecognition API  ──final text──►  POST /api/translate
        (Browser path, Chrome/Edge)            ↓ gpt-6-luna / Claude
                                               ↓ JSON response to browser
```

### Key Technical Details

- **Chunk pipeline**: Each 5 s audio chunk is processed concurrently (ffmpeg → Whisper → LLM). Results are buffered and delivered strictly in recording order, even if a later chunk finishes faster.
- **Audio format**: `audio/webm;codecs=opus` preferred; falls back to `audio/mp4` on iOS Safari.
- **Raw preview**: Whisper's raw transcript is shown immediately as a grey preview while the correction/translation is still running.
- **Retroactive correction**: Every 5 completed sentences the full accumulated text is sent back to the LLM for a coherence and grammar pass.
- **Local Whisper**: Transformers.js models are downloaded once and cached by the browser; model sizes are ~40 MB (tiny), ~244 MB (small), ~769 MB (medium).
- **Session history**: Every recording is auto-saved to IndexedDB; sessions expire after 30 days.

---

## Running Tests

```bash
# Unit + integration tests (fast, no API calls)
npm test

# Regression tests — run explicitly when needed
npm run test:regression
```

The regression suite tests specific bugs that have been fixed (chunk ordering, validation, provider fallback). Run it before merging changes that touch the server pipeline.

---

## Stack

| Layer | Technology |
|---|---|
| Frontend | React 18 + TypeScript, Vite, Tailwind CSS, shadcn/ui |
| Backend | Node.js 20+, Express |
| Routing | Wouter |
| State | TanStack Query |
| Transcription | OpenAI Whisper (chunk-based WS) · Transformers.js (local) · Browser SpeechRecognition |
| Translation | OpenAI gpt-6-luna · Claude (Anthropic) |
| Audio processing | ffmpeg via fluent-ffmpeg |
| Database | PostgreSQL via Drizzle ORM (Neon) |
| Offline / PWA | IndexedDB (session history) · Web App Manifest |
| Testing | Vitest + Supertest |

---

## Estimated Cost

With Whisper + `gpt-6-luna` (both OpenAI):

- **Speech recognition** (`gpt-4o-transcribe`): ~$0.006 per minute of audio, so about $0.36 per hour
- **`gpt-6-luna`** (correction + translation): $0.10 per million input tokens, $0.50 per million output tokens

Sermon mode's **Stats** dialog shows an estimate per service. Local MLX or Whisper with no translation is free.

OpenAI shuts down `gpt-4o-transcribe` on 26 February 2027; the app still uses it for the OpenAI speech option.

## Export Options

- Plain text (`.txt`) or Markdown (`.md`)
- Export original transcription, translation, or both side-by-side
- Optional AI formatting pass before export
- Downloads locally to your device

---

## Contributing

Pull requests are welcome. Run `npm run check` and `npm test` before sending one; `CLAUDE.md` describes the architecture in detail. Please don't commit API keys, `.env`, copyrighted Bible texts or anything under `data/`.

## License

[MIT](LICENSE) © 2026 Andrew Yong: free to use, copy, modify, distribute and sell, with no warranty. Bible texts, glossaries and other data you add under `data/` are **not** part of this licence and keep their own terms; the app never commits or ships them.
