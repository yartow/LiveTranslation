import { describe, it, expect } from 'vitest';
import { probeServer, stopProblem, restartProblem } from '../../client/src/lib/server-control.js';

describe('probeServer', () => {
  it('tells an answer, a refused connection and a hanging one apart', async () => {
    const server: typeof fetch = async url => Response.json({ n: new URL(String(url), 'http://x').searchParams.get('n') });
    expect(await probeServer(50, server)).toBe('up');
    // an answer that did not come from the running server does not count
    expect(await probeServer(50, async () => Response.json({ n: 'old' }))).toBe('down');
    expect(await probeServer(50, async () => new Response('<html>cached page</html>'))).toBe('down');
    expect(await probeServer(50, async () => { throw new TypeError('Failed to fetch'); })).toBe('down');
    const hang: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
    expect(await probeServer(20, hang)).toBe('silent');
  });
});

describe('server problems', () => {
  it('says what is wrong and what to do, with the port', () => {
    const problem = stopProblem('up', '3000');
    expect(problem.what).toContain('did not stop');
    expect(problem.canForce).toBe(true);
    expect(problem.steps.join(' ')).toContain('Force stop');
    // a frozen server cannot be asked anything: the launcher app handles it
    expect(stopProblem('silent', '3000').canForce).toBe(false);
    expect(stopProblem('silent', '3000').steps.join(' ')).toContain('CTT.AY icon');
    expect(restartProblem('down', '3000').steps[0]).toContain('CTT.AY icon');
  });
});
