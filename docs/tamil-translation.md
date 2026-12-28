# Tamil translation on the listener phones

Last updated: 28 December 2026. Committed on branch `mac-local`, not pushed, nothing on live.

## The problem

A Tamil listener said the translation "wasn't very good", without examples, and we can't ask him during a service.
Tamil is translated from the finished English, one row at a time, by `gpt-6-luna` unless Settings says otherwise
(the saved setting is in the browser and has not been checked). No Tamil output from a service is logged here.

## What we found (research)

- [Intento 2026, English → Tamil](https://inten.to/state-of-translation-automation/languages/english-to-tamil-translation.html)
  (general texts, judged by AI, not sermons). Weighted errors per 1,000 words, lower is better: GPT-5.6 Sol 10.5,
  Gemini 3.1 Pro 21.8, Claude Fable 5 23.7, Gemini 3.5 Flash 33.3, Claude Opus 4.8 33.6. Claude Haiku 4.5 scored
  poorly on the automatic measures. GPT-6 models are not in it.
- [A 2026 open-model comparison](https://arxiv.org/html/2610.26006), chrF++ for Tamil, higher is better:
  IndicTrans2 56.5, Sarvam-Translate 53.8, Gemma 4 31B 53.2, TranslateGemma 27B 49.6, Qwen3.6-27B 46.3.
- **So: don't use qwen3.6 to revise the Tamil.** It is weaker than the alternatives, would compete with Whisper
  for the Mac, and is not installed (only `qwen2.5:14b` is).

## Done

- `npm run eval:listener` (`scripts/listener-eval.ts`, pure part `scripts/lib/listener-eval.ts`, tests
  `tests/unit/listener-eval.test.ts`): translates rows from `data/transcripts/` through the app's real path,
  has `claude-opus-5-6` judge the versions unlabelled, checks the judge with damaged lines, and can write a blind
  A/B sheet for the listener (`--sheet`). Results go to `data/listener-eval/` (not in git).
- New Tamil prompt (`LANGUAGE_HINTS.ta` in `server/lib/listener-translate.ts`): terms for grace, righteousness,
  salvation and faith, today's church Tamil, Tamil sentence order, respectful forms. The old wording is kept in the
  script, so `#old` after a run compares them. **Not yet shown to be better** (see below).
- Prices for `gpt-5.6-sol`, `claude-opus-5-6` and `claude-sonnet-5-6` added to `server/lib/llm/prices.ts`.
- The judge is now `claude-sonnet-5-6` at low effort (`--judge`, `--effort`), about $0.01 per line.
- **Glossary** (`data/preek_woordenlijst_NL_EN_1-multilang.csv`): 18 empty Tamil cells filled, marked `ai-draft`,
  written by Claude, not checked by a reader. The live service reads this file, so it has them already. Backup:
  the same name plus `.bak-2026-12-28`. The other empty rows were left empty on purpose (archaic and psalm words,
  words with two meanings).
- Parser fix (`glossary-parse.ts`): a fixed row whose Dutch word is also context-dependent (Genade,
  Gerechtigheid) now reaches the phone lookup. **Not on live yet**, so live does not use those two cells.
- `npm run check` and all unit tests (1238) pass.

## Full run: 60 rows, 28 December 2026 (2,838 English words)

| run | errors / 1000 words | critical | major | minor | clean rows | latency p50 / p95 | cost |
|---|---|---|---|---|---|---|---|
| `gpt-6-luna`, old prompt | 54.3 | 2 | 15 | 59 | 14 | 1.8 s / 3.3 s | $0.006 |
| `gpt-6-luna`, new prompt | 47.6 | 1 | 15 | 50 | 21 | 1.8 s / 2.7 s | $0.007 |
| `gpt-5.6-sol`, new prompt | 18.3 | 0 | 3 | 37 | 34 | 2.6 s / 4.0 s | $0.397 |

- The judge flagged 8 of 8 damaged lines (cost $0.68). It is an AI: no Tamil reader has confirmed any of this.
- `gpt-5.6-sol` is clearly better. The new prompt is a little better than the old one; keep it.
- `gpt-5.6-sol` is slower than the 3 s p95 target (typical line 2.6 s, slowest 1 in 20 above 4 s).
- Both luna runs used the new glossary cells, so the glossary's own effect was not measured.
- Results: `data/listener-eval/results-2026-12-28T15-00-51-547Z.json` (`--from` reports it again for free).

## Trial: 5 rows only, too few to decide anything

| run | errors / 1000 words | critical | major | minor | latency p50 / p95 |
|---|---|---|---|---|---|
| `gpt-6-luna`, old prompt | 48.9 | 0 | 1 | 11 | 3.1 s / 4.1 s |
| `gpt-6-luna`, new prompt | 67.3 | 1 | 1 | 7 | 2.3 s / 6.2 s |
| `gpt-5.6-sol`, new prompt | 15.3 | 0 | 0 | 5 | 3.7 s / 5.2 s |

- The judge flagged the 1 damaged line. It is an AI: none of this is confirmed by a Tamil reader.
- The critical error: on a four-verse hymn row (`[1]` … `[4]`) the new-prompt run showed only verse 1.
- `gpt-5.6-sol` cost $0.042 for the 5 rows. It was above the 3 s p95 limit set for live use, but the 5 rows
  include two very long ones.

## Second run: cheaper models and Sarvam, 28 December 2026 (59 of 60 rows judged)

| run | errors / 1000 words | critical | major | minor | latency p50 / p95 | per service (estimate) |
|---|---|---|---|---|---|---|
| `gpt-6-luna` | 44.7 | 2 | 12 | 45 | 1.8 s / 2.7 s | $0.02 |
| `gpt-6.1-terra` | 22.9 | 0 | 7 | 29 | 3.6 s / 5.5 s | $0.23 |
| `gpt-6.2-sol` | 16.8 | 1 | 4 | 17 | 3.7 s / 5.4 s | $0.46 |
| `sarvam-translate:v1` | 237.8 | 18 | 73 | 120 | 1.2 s / 1.7 s | $1.10 |

- Judge `claude-sonnet-5-6`; it flagged 7 of 7 damaged lines ($0.91). No Tamil reader has checked anything.
- **Sarvam is out**: far more errors, and no cheaper. It got no prompt, context or glossary (its API takes none).
- **`gpt-6.1-terra` is the pick**: half the errors of luna, works on live as it is (live still has the old prompt,
  not tested with terra). `gpt-6.2-sol` is slightly better, needs the `openai-models.ts` change on live.
- Results: `data/listener-eval/results-2026-12-28T15-29-26-911Z.json`.

## Open, in this order

1. **Set the model:** Settings → Sermon mode → Listeners → Tamil → `gpt-6.1-terra`. No code needed; the app's
   default stays. `gpt-5.6-sol` and `gpt-6.2-sol` are the dearer back-ups.
2. **Give the newest sheet to the Tamil listener** (`gpt-6-luna` against `gpt-6.1-terra`, in `data/listener-eval/`;
   the `-key.md` file is not for them). Ask also which church terms are wrong.
3. **The lost verses** (seen once in the first trial, not in the 60-row run, not reproduced). Suspicion: the model
   writes `[[2]]` for a verse number and `parseMarkedReply` drops it, which would hit phones too. A safe fix is to
   keep the whole reply when only one line was asked for.
4. Salvation, faith and sin have no glossary row of their own (only the prompt names the first two). A new row also
   changes the Dutch → English glossary check, so decide per word.
5. **Push**, then a pull request and a live update, each only when asked.
