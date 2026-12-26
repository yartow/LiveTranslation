import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const navigate = vi.fn((to: string) => { loc.pathname = to; });
vi.mock('wouter/use-browser-location', () => ({ navigate, usePathname: () => loc.pathname }));

const loc = { pathname: '/', search: '' };
const listeners = new Set<() => void>();
const { holdLocation, guardedNavigate } = await import('../../client/src/lib/leave-guard');

/** What the browser does on Back: the address changes, then popstate fires. */
const pressBack = (to: string) => { loc.pathname = to; listeners.forEach(l => l()); };

describe('leave guard', () => {
  beforeEach(() => {
    loc.pathname = '/';
    listeners.clear();
    navigate.mockClear();
    vi.stubGlobal('location', loc);
    vi.stubGlobal('history', { pushState: (_s: unknown, _t: string, url: string) => { loc.pathname = url; } });
    vi.stubGlobal('window', { addEventListener: (_e: string, l: () => void) => listeners.add(l), removeEventListener: (_e: string, l: () => void) => listeners.delete(l) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks instead of following a link, and lets it through once released', () => {
    const ask = vi.fn();
    const release = holdLocation(ask);
    guardedNavigate('/live');
    expect(ask).toHaveBeenCalledWith('/live');
    expect(navigate).not.toHaveBeenCalled();
    release();
    guardedNavigate('/live');
    expect(loc.pathname).toBe('/live');
  });

  it('puts the address back on Back, and asks', () => {
    const ask = vi.fn();
    const release = holdLocation(ask);
    pressBack('/live');
    expect(loc.pathname).toBe('/');
    expect(ask).toHaveBeenCalledWith('/live');
    release();
    pressBack('/live');
    expect(loc.pathname).toBe('/live');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('ignores a link to the page it is on', () => {
    const ask = vi.fn();
    const release = holdLocation(ask);
    guardedNavigate('/');
    expect(ask).not.toHaveBeenCalled();
    release();
  });
});
