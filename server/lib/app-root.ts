// The app's folder, found the same way from source and from the build. Counting "two levels up from this
// file" is only right in server/lib/: esbuild bundles the server into dist/index.js, one level shallower,
// so the production build used to read and write a data/ folder NEXT TO the project (no Bible text, an
// empty glossary). Walking up to the nearest package.json works in both layouts and in the Docker image.

import { existsSync } from 'node:fs';
import path from 'node:path';

/** The nearest folder at or above `from` that holds a package.json; the working directory if none does. */
export function findAppRoot(from: string): string {
  let dir = path.resolve(from);
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
}

/** `<app folder>/data` — the default home of the glossary, Bible text, ESV cache and transcripts. */
export const DATA_DIR = path.join(findAppRoot(import.meta.dirname), 'data');
