// Compares models (and the old/new prompt) for a listener language on rows of your saved transcripts:
// translates each row through the app's real path (providerTranslate: prompt, context, glossary) and has
// a strong Claude model judge the versions blind (unlabelled, random order). Without human references —
// for Dutch -> English with your own English see translate-eval.ts.
//
//   npm run eval:listener -- --lang ta --run openai:gpt-6-luna#old --run openai:gpt-6-luna --run openai:gpt-5.6-sol
//
//   --run provider[:model][#old]  what to test (repeatable). "#old" = the Tamil prompt as it was before 28 Dec 2026.
//                                 "sarvam[:model]" (eval only, not in the app; SARVAM_API_KEY) is a translation
//                                 service: it gets no prompt, context or glossary. Default sarvam-translate:v1.
//   --lang hi|ta|zh|zh-TW         default ta
//   --rows n                      rows to test (default 60)
//   --seed n                      which rows and in what order (default 1)
//   --glossary x.csv              glossary in GLOSSARY_DIR (default the multilang CSV)
//   --judge model                 default claude-sonnet-5-6 (claude-opus-5-6 costs several times more)
//   --effort low|medium|high      how long the judge thinks, default low
//   --dry                         print what would run; call nothing
//   --verbose                     show the worst lines of each run
//   --sheet                       also write a 20-line blind A/B sheet for a native reader (first two runs)
//   --from results.json           report (and --sheet) from a saved run; no model calls
//
// An AI judge can be wrong about Tamil. A few lines are damaged on purpose ("control") to show whether it
// notices errors at all; treat the result as provisional until a native reader has filled in the sheet.
// A live run is real API usage (your .env keys).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  JUDGE_SCHEMA, buildSheet, damage, judgeSystemPrompt, judgeUserMessage, parseVerdict, penalty, per1000,
  seededRandom, selectItems, shuffle, transcriptRows, wordCount, type Item, type JudgedError,
} from './lib/listener-eval';
import { parseRunSpec, summarize, type RunSpec } from './lib/translate-metrics';
import { sarvamCostUsd, sarvamTranslate } from './lib/sarvam';
import type { ExtraListenerLang } from '../server/lib/listener-lang';

const ROOT = join(import.meta.dirname, '..');
const OUT_DIR = join(ROOT, 'data/listener-eval');
const CONCURRENCY = 3;
const SHEET_ROWS = 20;
/** One damaged control per this many rows. */
const CONTROL_EVERY = 8;

/** The hints as they were, so "#old" runs can show whether the new wording helps. */
const OLD_HINTS: Partial<Record<ExtraListenerLang, string>> = {
  ta: 'Write in Tamil script. Use established Tamil Christian terms as in the Tamil Bible: God = தேவன், the Lord = கர்த்தர், Jesus Christ = இயேசு கிறிஸ்து, the Holy Spirit = பரிசுத்த ஆவி.',
};

type Run = { label: string; old: boolean } & (RunSpec | { provider: 'sarvam'; model?: string });
interface Args {
  lang: ExtraListenerLang; runs: Run[]; rows: number; seed: number; glossary: string; judge: string; effort: string;
  dry: boolean; verbose: boolean; sheet: boolean; from?: string;
}

/** `text` null = the translation failed. */
interface Version { run: string; text: string | null; errors: JudgedError[] | null; latencyMs: number }
interface Result { item: Item; versions: Version[] }
interface Saved { at: string; lang: string; judge: string; labels: string[]; costs: Record<string, number | null>; results: Result[] }

function parseArgs(argv: string[]): Args {
  const a: Args = { lang: 'ta', runs: [], rows: 60, seed: 1, glossary: 'preek_woordenlijst_NL_EN_1-multilang.csv', judge: 'claude-sonnet-5-6', effort: 'low', dry: false, verbose: false, sheet: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--run') {
      const raw = argv[++i] ?? '';
      const old = raw.endsWith('#old');
      const name = old ? raw.slice(0, -4) : raw;
      const sarvam = /^sarvam(?::(.+))?$/.exec(name);
      const spec = sarvam ? { provider: 'sarvam' as const, model: sarvam[1] } : parseRunSpec(name);
      if (!spec) throw new Error(`Unknown --run "${raw}" (expected openai, claude, ollama or sarvam, optionally ":model" and "#old")`);
      a.runs.push({ ...spec, label: raw, old });
    } else if (t === '--lang') a.lang = argv[++i] as ExtraListenerLang;
    else if (t === '--rows') a.rows = Number(argv[++i]) || a.rows;
    else if (t === '--seed') a.seed = Number(argv[++i]) || a.seed;
    else if (t === '--glossary') a.glossary = argv[++i];
    else if (t === '--judge') a.judge = argv[++i];
    else if (t === '--effort') a.effort = argv[++i];
    else if (t === '--from') a.from = argv[++i];
    else if (t === '--dry') a.dry = true;
    else if (t === '--verbose') a.verbose = true;
    else if (t === '--sheet') a.sheet = true;
    else throw new Error(`Unknown argument "${t}"`);
  }
  if (!a.runs.length) a.runs = [{ provider: 'openai', model: 'gpt-6-luna', label: 'openai:gpt-6-luna', old: false }];
  return a;
}

function loadFiles(): Array<{ name: string; rows: string[] }> {
  const dir = join(ROOT, 'data/transcripts');
  return readdirSync(dir)
    .filter(f => f.endsWith('.md') && !f.includes('-summary'))
    .sort()
    .map(f => ({ name: f.replace(/\.md$/, ''), rows: transcriptRows(readFileSync(join(dir, f), 'utf8')) }))
    // A handful of rows is a test recording, not a sermon.
    .filter(f => f.rows.length >= 20);
}

async function pool<T>(values: T[], size: number, work: (value: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, values.length) }, async () => {
    while (next < values.length) {
      const i = next++;
      await work(values[i], i);
      process.stdout.write('.');
    }
  }));
  process.stdout.write('\n');
}

/** Estimated USD of these calls; null when a model has no price in server/lib/llm/prices.ts. */
const costOf = (rows: Array<{ costUsd: number | null }>): number | null =>
  rows.some(r => r.costUsd === null) ? null : rows.reduce((sum, r) => sum + r.costUsd!, 0);

/** One blind verdict. Plain HTTP like server/lib/anthropic.ts, whose helper only reads a reply's first block. */
async function askJudge(model: string, effort: string, system: string, user: string): Promise<string> {
  const { recordAnthropicUsage } = await import('../server/lib/usage-meter');
  for (let attempt = 1; ; attempt++) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model, max_tokens: 16000, system, fallbacks: 'default',
        output_config: { effort, format: { type: 'json_schema', schema: JUDGE_SCHEMA } },
        messages: [{ role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => response.statusText);
      if (attempt < 3 && (response.status === 429 || response.status >= 500)) {
        await new Promise(r => setTimeout(r, 5000 * attempt));
        continue;
      }
      throw new Error(`Judge: Anthropic API error ${response.status}: ${body.slice(0, 300)}`);
    }
    const data = await response.json() as { content?: Array<{ type: string; text?: string }>; stop_reason?: string; model?: string; usage?: unknown };
    recordAnthropicUsage(data.model || model, data.usage, { serviceId: 'eval-judge', feature: 'analysis' });
    if (data.stop_reason !== 'end_turn') throw new Error(`Judge stopped with "${data.stop_reason}"`);
    return data.content?.filter(b => b.type === 'text').map(b => b.text ?? '').join('') ?? '';
  }
}

async function run(args: Args, items: Item[]): Promise<Saved> {
  const { providerTranslate } = await import('../server/lib/listener-translate-provider');
  const { LANGUAGE_HINTS } = await import('../server/lib/listener-translate');
  const { fileGlossary } = await import('../server/lib/listener-glossary');
  const { setListenerServiceId, usageFor } = await import('../server/lib/usage-meter');
  const { languageName } = await import('../server/lib/llm/languages');

  if (!fileGlossary.version(args.glossary, args.lang)) console.warn(`Note: no ${args.lang} terms from "${args.glossary}" — running without a glossary.`);

  const results: Result[] = items.map(item => ({ item, versions: [] }));
  const costs: Record<string, number | null> = {};
  const currentHint = LANGUAGE_HINTS[args.lang];

  // Run by run, not mixed: "#old" swaps the prompt hint, and each run's cost is booked on its own id.
  for (const spec of args.runs) {
    LANGUAGE_HINTS[args.lang] = spec.old ? OLD_HINTS[args.lang] ?? currentHint : currentHint;
    const serviceId = `eval-${args.runs.indexOf(spec)}`;
    setListenerServiceId(serviceId);
    process.stdout.write(`${spec.label} `);
    let firstError = '';
    let sarvamChars = 0;
    // One at a time for Sarvam: its pay-as-you-go limit is 60 requests a minute.
    await pool(results, spec.provider === 'sarvam' ? 1 : CONCURRENCY, async result => {
      const startedAt = Date.now();
      let text: string | null = null;
      try {
        if (spec.provider === 'sarvam') {
          text = await sarvamTranslate(result.item.text, args.lang, spec.model);
          sarvamChars += result.item.text.length;
        } else [text] = await providerTranslate({
          lang: args.lang, texts: [result.item.text], before: result.item.before,
          model: { provider: spec.provider, model: spec.model ?? 'gpt-6-luna' },
          ollamaModel: spec.provider === 'ollama' ? spec.model : undefined,
          terms: fileGlossary.terms(args.glossary, args.lang, [result.item.text]),
        });
      } catch (err) {
        firstError ||= err instanceof Error ? err.message : String(err);
      }
      result.versions[args.runs.indexOf(spec)] = { run: spec.label, text, errors: null, latencyMs: Date.now() - startedAt };
    });
    if (firstError) console.log(`  first error: ${firstError.slice(0, 200)}`);
    costs[spec.label] = spec.provider === 'sarvam' ? sarvamCostUsd(sarvamChars) : costOf(usageFor(serviceId));
  }
  LANGUAGE_HINTS[args.lang] = currentHint;

  const random = seededRandom(args.seed + 1);
  const system = judgeSystemPrompt(languageName(args.lang, args.lang));
  process.stdout.write(`judge (${args.judge}) `);
  let judgeError = '';
  await pool(results, CONCURRENCY, async (result, i) => {
    const candidates = result.versions.filter(v => v.text !== null);
    const source = candidates[0];
    if (!source) return;
    if (i % CONTROL_EVERY === 0) {
      const control: Version = { run: 'control', text: damage(source.text!), errors: null, latencyMs: 0 };
      result.versions.push(control);
      candidates.push(control);
    }
    const order = shuffle(candidates, random);
    try {
      const verdict = parseVerdict(await askJudge(args.judge, args.effort, system, judgeUserMessage(result.item, order.map(v => v.text!))), order.length);
      order.forEach((v, k) => { v.errors = verdict[k]; });
    } catch (err) {
      judgeError ||= err instanceof Error ? err.message : String(err);
    }
  });
  if (judgeError) console.log(`  first error: ${judgeError}`);
  costs.judge = costOf(usageFor('eval-judge'));

  return { at: new Date().toISOString(), lang: args.lang, judge: args.judge, labels: args.runs.map(r => r.label), costs, results };
}

function report(saved: Saved, verbose: boolean): void {
  // Only rows judged for every run count, so all runs are scored on the same English.
  const fair = saved.results.filter(r => saved.labels.every(l => r.versions.find(v => v.run === l)?.errors));
  const words = fair.reduce((n, r) => n + wordCount(r.item.text), 0);
  console.log(`\n${fair.length} of ${saved.results.length} rows judged for every run (${words} English words). Errors: minor 1, major 5, critical 10. Lower is better.\n`);
  console.log('run                                errors/1000  critical  major  minor  clean rows  latency p50 / p95   cost');
  for (const label of saved.labels) {
    const versions = fair.map(r => r.versions.find(v => v.run === label)!);
    const errors = versions.flatMap(v => v.errors!);
    const count = (s: string) => String(errors.filter(e => e.severity === s).length);
    const latency = summarize(saved.results.map(r => r.versions.find(v => v.run === label)).filter(v => v?.text != null).map(v => v!.latencyMs));
    const cost = saved.costs[label];
    console.log(
      `${label.padEnd(34).slice(0, 34)} ${per1000(penalty(errors), words).toFixed(1).padStart(11)}  ${count('critical').padStart(8)}  ${count('major').padStart(5)}  ${count('minor').padStart(5)}  ` +
      `${String(versions.filter(v => v.errors!.length === 0).length).padStart(10)}  ${(latency.median / 1000).toFixed(1)} s / ${(latency.p95 / 1000).toFixed(1)} s`.padEnd(32) +
      `  ${cost == null ? 'unknown' : `$${cost.toFixed(3)}`}`,
    );
  }
  const controls = saved.results.flatMap(r => {
    const control = r.versions.find(v => v.run === 'control');
    return control?.errors ? [control.errors.some(e => e.severity !== 'minor')] : [];
  });
  console.log(`\nJudge check: it flagged ${controls.filter(Boolean).length} of ${controls.length} lines damaged on purpose as major or critical.`);
  console.log(`Judge cost: ${saved.costs.judge == null ? 'unknown' : `$${saved.costs.judge.toFixed(2)}`} (estimates from the price list in server/lib/llm/prices.ts)`);
  if (!verbose) return;
  for (const label of saved.labels) {
    console.log(`\n── worst lines: ${label}`);
    fair.map(r => ({ r, v: r.versions.find(x => x.run === label)! }))
      .filter(x => x.v.errors!.length)
      .sort((a, b) => penalty(b.v.errors!) - penalty(a.v.errors!))
      .slice(0, 5)
      .forEach(({ r, v }) => {
        console.log(`  EN: ${r.item.text}\n  ${saved.lang}: ${v.text}`);
        v.errors!.forEach(e => console.log(`      ${e.severity} ${e.type}: ${e.quote} — ${e.explanation}`));
      });
  }
}

function writeSheet(saved: Saved, seed: number): void {
  const [first, second] = saved.labels;
  if (!second) { console.log('\nNo sheet: it needs two runs.'); return; }
  const text = (r: Result, label: string) => r.versions.find(v => v.run === label)?.text;
  const usable = saved.results.filter(r => text(r, first) && text(r, second) && text(r, first) !== text(r, second));
  const rows = shuffle(usable, seededRandom(seed)).slice(0, SHEET_ROWS)
    .map(r => ({ english: r.item.text, first: text(r, first)!, second: text(r, second)! }));
  const { sheet, key } = buildSheet(rows, [first, second], seed);
  const stamp = saved.at.replace(/[:.]/g, '-');
  writeFileSync(join(OUT_DIR, `sheet-${stamp}.md`), sheet);
  writeFileSync(join(OUT_DIR, `sheet-${stamp}-key.md`), key);
  console.log(`\nSheet for the reader: ${join(OUT_DIR, `sheet-${stamp}.md`)}\nKey (not for them):   ${join(OUT_DIR, `sheet-${stamp}-key.md`)}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(OUT_DIR, { recursive: true });
  let saved: Saved;
  if (args.from) {
    saved = JSON.parse(readFileSync(args.from, 'utf8'));
  } else {
    const items = selectItems(loadFiles(), args.rows, args.seed);
    if (!items.length) throw new Error('No rows found in data/transcripts.');
    console.log(`${items.length} rows (${items.reduce((n, i) => n + wordCount(i.text), 0)} English words) → ${args.lang}; runs: ${args.runs.map(r => r.label).join(', ')}`);
    console.log(`${items.length * args.runs.length} translation call(s) + ${items.length} judge call(s) (${args.judge})${args.dry ? ' — none made: --dry' : ''}\n`);
    if (args.dry) return;
    // Before anything is paid for: a missing key would leave that run empty and no row judged for every run.
    if (args.runs.some(r => r.provider === 'sarvam') && !process.env.SARVAM_API_KEY) throw new Error('SARVAM_API_KEY is not set in .env');
    saved = await run(args, items);
    const out = join(OUT_DIR, `results-${saved.at.replace(/[:.]/g, '-')}.json`);
    writeFileSync(out, JSON.stringify(saved, null, 2) + '\n');
    console.log(`\nSaved ${out}`);
  }
  report(saved, args.verbose);
  if (args.sheet) writeSheet(saved, args.seed);
  process.exit(0); // the OpenAI client can keep sockets open
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
