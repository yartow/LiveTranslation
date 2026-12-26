# CTT.AY improvement plan

Written 2026-12-09 after PR #37 (status badge, stop countdown, AI-drafted glossary terms) went live.
Source: a read-only review of the app. Nothing here is done yet. Work in the **development** folder
(`mac-local`, port 5002); code reaches live only by a pull request into `main` and an update of the live
folder, both on request (see `docs/two-environments.md`).

Not checked (the command was blocked, ask the user to run it): bundle size (`npm run build`, look at the
chunk sizes) and unused dependencies (`npx depcheck`).

Order: 1 → 2 → 3 first (small, high value), then 4–6 (follow-ups to today's work), then 7–10 (structure).
Each item says what to do, how to verify, and how big it is.

---

## 1. Dependency security fixes — small

`npm audit --omit=dev`: 12 findings (1 critical, 6 high, 5 moderate).

**Safe, no breaking change** (`npm audit fix`, then check what it changed with `git diff package-lock.json`):
- `ws` 8.0–8.22.2: memory-exhaustion DoS through unbounded automatic pongs. **Relevant**: `/ws/sermon-listen`
  is reachable from the church LAN.
- `multer` 2.0–2.4.0: DoS via a pending async `fileFilter`. Used by the audio upload route.
- `body-parser` <1.20.9: DoS via trailing bytes after a compressed body.
- `cross-spawn` 7.0.0–7.1.0: **Windows-only** command injection (reached through `cross-env` and Tailwind).
  Low real risk on the Mac, but it clears the "critical" label.

**Needs a major upgrade, decide first:**
- `drizzle-orm` <0.45.2 (SQL injection via identifiers). First find out whether Drizzle is still used:
  stats use `node:sqlite`, sessions use IndexedDB; `DATABASE_URL`/Neon may be dead code. If unused, remove the
  dependency (and `db:push`, `@neondatabase/serverless`) instead of upgrading.
- `zod` <4.6.6 and `zod-validation-error`: memory exhaustion on huge constrained collections. Upgrade to 4.x only
  if the code needs it; check every `z.` import for 3→4 API changes.

**Verify:** `npm audit --omit=dev` shows only what was deliberately left; `npm run check`; `npm test`;
`npm run build`; start dev and record 30 s with a phone on `/listen` (WebSockets still work).

## 2. Fix the flaky `mlx-whisper` test — small

`tests/unit/mlx-whisper.test.ts` › "drops an aborted request that is still waiting its turn" fails at random,
also on a clean `main` (expected `''`, got `'ok:delay:10:b'`). It aborts a queued request after a fixed
`setTimeout(50)` and assumes the first request (300 ms) is still running by then.

**Do:** reproduce with `for i in 1..20; do npx vitest run tests/unit/mlx-whisper.test.ts; done`. Decide whether it is
a test race (replace the sleeps with a signal from the fake worker, `tests/fixtures/fake-mlx-worker.mjs`, that
request `a` has started) or a real bug in `server/lib/mlx-whisper.ts` (an abort arriving while the queue hands the
request to the worker). A real bug here would drop or double-run audio chunks, so rule it out before touching the test.

**Verify:** 50 consecutive green runs.

## 3. Find out why "Stop server" is slow — small/medium

The countdown added in `client/src/components/settings/pages/general.tsx` only shows the 20 s wait limit
(`STOP_WAIT_MS`); it does not know the real shutdown time.

**Do:** time `POST /api/stop` on a production start (`NODE_ENV=production`; the route refuses under `npm run dev`):
when does the process really exit? Suspects: `shutdownMlxWorker()` waiting for the Python sidecar, open WebSockets
(`/ws/chunk-transcribe`, listener sockets) that keep the event loop alive until `process.exit(0)` 150 ms later,
and the stats flush. Fix the slowest one (e.g. close sockets first, kill the worker with a short grace period).
If stopping becomes ~2 s, keep the bar but shorten `STOP_WAIT_MS`.

**Verify:** stop takes ≤ 3 s with and without a recording having run; the MLX worker process is gone
(`pgrep -f mlx_worker`).

## 4. Make the "Running" badge honest — small

Today `Header.tsx`'s badge says Running whenever the page is loaded, even after the server died. Not shown on `/live`.

**Do:** a light check with no idle polling (the project rule): call `probeServer()` (`client/src/lib/server-control.ts`)
when the tab becomes visible/focused and after any failed request; show a grey "Offline" badge when it fails and
return to Running when it answers. Pass `recordingState` from `Home.tsx` too, or deliberately keep `/live` without it.

**Verify:** stop the server from another terminal; switch tabs away and back → badge turns grey; restart → green.
Add a pure unit test for the state decision.

## 5. Prove the glossary review with the real model — medium

Built in PR #37 but only tested with a fake model. Unknown: prompt quality for Hindi/Tamil/Chinese, cost,
behaviour with 238 rows, the UI at that size.

**Do:**
1. Make a copy of the CSV under another name in `data/` (the live service reads that folder) and try there first.
2. Add 2–3 new words in the app; check the toast, the CSV (`Status: ai-draft`), and a Hindi phone at `/listen?lang=hi`.
3. Run the review on a small slice first: temporarily lower `REVIEW_MAX_ROWS` (or use a 5-row copy). Read every
   proposal with a native reader if possible. Compare cost in Stats → usage (feature `glossary-terms`).
4. Tests for the three routes in `server/routes.ts` (`/api/sermon/glossary/review/count|review|review/apply`):
   403 without the `X-CTT-Restart` header, 400 on a bad csv name, apply with a stale `mtimeMs` → 409. Follow
   `tests/integration/sermon-glossary-api.test.ts`.
5. Tune the prompts in `server/lib/glossary-lang-draft.ts` from what the reading shows; the snapshot-style tests
   in `tests/unit/glossary-lang-draft.test.ts` will need updating.

**Verify:** a real review run on ≥ 20 rows; routes covered by integration tests; `npm test` green.

## 6. A way to mark a term "checked" — small

Only hand-editing the CSV sets `Status: checked`, so the loop from "AI-reviewed" to "a person confirmed it" is open.

**Do:** in `GlossaryReview.tsx` add a list of `ai-reviewed` rows with a "Mark as checked" button (and a bulk
"Mark all shown as checked" with a confirmation). It calls a new `…/review/apply`-style route that only sets
`Status: checked` through `updateCsvRows`. Update the status line in `GlossaryPanel.tsx` accordingly.

**Verify:** unit test for the new decision path; manual: counts move AI-reviewed → checked.

## 7. Split `server/routes.ts` — medium

940 lines and still growing (the glossary routes were added there). **Do:** move related routes into modules under
`server/routes/` (glossary, sermon translate/summary/stats, listener/lan, asr-debug, system: restart/stop/mac input),
each exporting `register…(app, deps)`; keep `rateLimiter`, `isOperatorRequest` and the guards shared. Pure move, no
behaviour change; do it as its own PR.

**Verify:** `npm run check`, `npm test` (integration tests hit the routes), start the dev server and click
through Settings, Add to glossary, Summary, Stats.

## 8. Component tests on the client — medium

Tests cover server code and pure client helpers only (88 files in `tests/unit`). The settings dialogs, header badge
and review panel are verified only by hand and `tsc`.

**Do:** add `@testing-library/react` + `jsdom` (check `vitest.config.ts` environment per file with
`// @vitest-environment jsdom`), then test: `Header` badge states, `GlossaryReview` (accept/keep → request body),
`ServerPage` stop countdown (fake timers + mocked `fetch`). Start with these three; don't aim for coverage.

**Verify:** `npm test` includes them and stays fast (< 10 s total).

## 9. Reduce `any` in the client — medium

25 uses, in `chunk-based-transcription.ts`, `streaming-transcription.ts`, `browser-speech-transcription.ts`,
`local-whisper-worker.ts`, `ListenerMode.tsx`, `AudioNormalizationWizard.tsx`, `ExportDialog.tsx`, `general.tsx`.
**Do:** replace with real types (`SpeechRecognition` event types, worker message unions, WebSocket message
types shared in `chunk-based-transcription.ts`). Turn on `noImplicitAny` per file first if not already strict.

**Verify:** `npm run check`; recording still works in Chrome (mic → text in sermon mode).

## 10. A proper server logger — small

9 plain `console.log` calls (`chunk-transcription.ts`, `assemblyai-streaming.ts`, `routes.ts`, `mlx-whisper.ts`,
`vite.ts`) fill `data/launcher.log` with per-connection noise. **Do:** a tiny `server/lib/log.ts` with levels
(`info`/`warn`/`error`, `LOG_LEVEL` env, default `info`), move per-connection lines to `debug`, keep the
`[sermon/translate]` summary line at `info` (the docs name it). **Verify:** a service day's log is readable.

## 11. Big files (later, only when touched) — large

`chunk-based-transcription.ts` (1,375 lines), `Home.tsx` (995), `chunk-transcription.ts` (933). Don't refactor for
its own sake; when a change lands in one of them, first extract the part being changed into its own module with
tests (the sermon page already follows this: `useSermonIngest`, `useMicFailover`, …).

---

## Suggested PRs
1. `deps`: items 1 (+ drizzle decision)
2. `tests`: item 2
3. `stop`: item 3
4. `status-badge`: item 4
5. `glossary-review-hardening`: items 5, 6
6. `routes-split`: item 7
7. `client-tests`, `types`, `logger`: items 8, 9, 10 (independent)

Rules for every change: `npm run check` after editing TypeScript; add tests with the change; don't touch port 3000
or the live folder; changes to `data/` (glossary, corrections, Bible data) change the live service — ask first.
