# Separate live and development environments

**Status: planned, not set up yet** (written 29 November 2026).

**Update, 29 November:** the data-folder fix (B1) is made and tested. The built app
picks it up at its next build. Still open in B1: merging the glossary and correction rows (after a service).

## Context

You want to translate a service while developing, without the two interfering. Today there is one folder
and one port (3000, from `.env`). The CTT.AY app rebuilds from whatever is in that folder, so unfinished
code can reach a live service, and a development server reloads pages while you use them.

### Problem found while planning (fixed, see above)
The built (production) app uses **a different data folder** than `npm run dev`. Default paths are
"two levels above the server file": correct from `server/lib/`, one level too high from `dist/index.js`.
So production uses `~/Documents/GitHub/data` (confirmed in `dist/index.js`; `.env` sets no override):

- Glossary: a 6-line stub is used instead of the 338-line file in `data/`.
- Corrections: 7 lines instead of 52.
- Bible text: no `bible/` folder there, so **verse substitution silently does nothing**.
- Transcripts from 25 November were saved there.

## Setup steps

### B1. Fix the data folder
- Done: `server/lib/app-root.ts` finds the folder holding `package.json`; the default data paths use it
  (`glossary-file.ts`, `bible-books.ts`, `bible-store.ts`, `esv-api.ts`, `transcript-file.ts`), with
  `tests/unit/app-root.test.ts`. Environment overrides work as before.
- Done: the two 25 November transcripts are copied to `data/transcripts/`.
- To do, outside a service: review the 4 glossary terms and 5 corrections that exist only in
  `~/Documents/GitHub/data` and add the good ones. Do not copy `beleid,belijd` blindly: "beleid" (policy)
  is a normal word and would be rewritten everywhere. Delete the stray folder only after you confirm.

### B2. Release
Try delete-rows in the browser, then commit B1 and delete-rows on `mac-local` and merge into `main`
by pull request (only when you ask).

### B3. Create the live folder

| | Live | Development |
|---|---|---|
| Folder | `~/Documents/GitHub/LiveTranslation-live` | `~/Documents/GitHub/LiveTranslation` |
| Branch | `main` | `mac-local` |
| Port | 3000 | 5001 |
| Start | CTT.AY app | `npm run dev` |

1. `git fetch`, `git worktree add ../LiveTranslation-live main`, then `git pull --ff-only` there
   (local `main` is 17 commits behind `origin/main`).
2. Copy `.env` to the live folder. Keep `PORT=3000`; add absolute paths to the existing data:
   `GLOSSARY_DIR=…/LiveTranslation/data`, `BIBLE_DIR=…/LiveTranslation/data/bible`.
   Transcripts and the ESV cache stay in the live folder's own `data/`.
3. Change the development `.env` to `PORT=5001`.
4. `npm install` and `npm run build` in the live folder.
5. Stop the server on port 3000 (ask first), then run the live folder's `scripts/install-launcher.sh`
   so CTT.AY.app points there. No login item is installed at present.

Port 3000 stays live so browser settings, autosave and the phones' address carry over.
Development on 5001 starts with default settings.

### B4. Updating live (between services)
Merge into `main` → `git pull --ff-only` in the live folder → `npm install` if dependencies changed →
Settings → Advanced → Server → Restart. To roll back: `git switch --detach <previous commit>`, restart.

### Running both at once
- Don't record with local Whisper (MLX) in development during a service: two models compete for the Mac.
- macOS microphone volume and API keys (cost, rate limits) are shared.
- The glossary is shared on purpose: terms added in development also reach live.

## Verification (after B)
- `npm run check`, `npm test`.
- Start both: `localhost:3000` and `localhost:5001` load; phones on `:3000/listen` show only live text.
- Live: glossary status shows the full term count; reading John 3:16 gives the exact verse; keys work in
  the built app (enter them in Settings if asked); a transcript lands in the live `data/transcripts/`.
- Edit a client file in development: the live page does not change, even after restarting live.
