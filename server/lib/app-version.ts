// The commit the server was started from, stored with each service so a change in quality can be traced.
import { execFileSync } from 'child_process';
import { join } from 'path';
import { DATA_DIR } from './app-root';

let version: string | undefined;

export function appVersion(): string {
  if (version !== undefined) return version;
  try {
    version = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: join(DATA_DIR, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    version = '';
  }
  return version;
}
