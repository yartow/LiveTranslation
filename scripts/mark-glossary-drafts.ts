// One-time: marks every glossary row that has Hindi/Tamil/Chinese terms but no Status as "ai-draft", so the
// Settings → Glossary review covers the terms that were written before the Status column existed.
//   npx tsx scripts/mark-glossary-drafts.ts <file.csv> [--dry]
// The file is looked up in GLOSSARY_DIR (default data/). NOTE: the live service reads that folder — run it
// when nobody is mid-service. Rows with a Status already are not touched; only those rows are rewritten.
import { readGlossaryFile, updateCsvRows } from '../server/lib/glossary-file';
import { readGlossaryRecords, STATUS_COLUMN } from '../server/lib/glossary-parse';
import { EXTRA_LISTENER_LANGUAGES } from '../server/lib/listener-lang';

const [name, ...flags] = process.argv.slice(2);
if (!name) { console.error('usage: npx tsx scripts/mark-glossary-drafts.ts <file.csv> [--dry]'); process.exit(1); }

const file = readGlossaryFile(name, 'csv');
const todo = readGlossaryRecords(file.text).records.filter(r => !r.status && EXTRA_LISTENER_LANGUAGES.some(l => r.lang[l]));
console.log(`${todo.length} rows have language terms and no Status.`);
if (flags.includes('--dry') || todo.length === 0) process.exit(0);

const result = updateCsvRows(
  name,
  todo.map(r => ({ match: { nl: r.nl, en: r.en, category: r.category }, set: { [STATUS_COLUMN]: 'ai-draft' } })),
  { expectedMtimeMs: file.mtimeMs },
);
console.log(`Marked ${result.updated} rows ai-draft${result.notFound ? `; ${result.notFound} could not be matched (hand-repaired rows are skipped)` : ''}.`);
