import { describe, it, expect } from 'vitest';
import { probeServer, stopProblem, restartProblem } from '../../client/src/lib/server-control.js';

describe('probeServer', () => {
  it('tells an answer, a refused connection and a hanging one apart', async () => {
    expect(await probeServer(50, async () => new Response('', { status: 500 }))).toBe('up');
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
    expect(problem.steps.join(' ')).toContain('lsof -ti tcp:3000 -sTCP:LISTEN | xargs kill');
    expect(restartProblem('down', '3000').steps[0]).toContain('CTT.AY icon');
  });
});
