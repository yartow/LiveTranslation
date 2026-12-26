// Keeps the visitor on a page that would lose work if it went away (a recording). While a page is
// held, the app's router keeps showing it whatever the address bar says, so nothing unmounts before
// the visitor has answered. Closing or reloading the tab is a different event: see beforeunload in
// useLeaveRecording.ts.

import { navigate, usePathname } from 'wouter/use-browser-location';

let held: { path: string; ask: (to: string) => void } | null = null;

const pathOf = (to: string) => to.split(/[?#]/)[0];

/** Back and Forward: put the address of the held page back, then ask. */
function onPopState() {
  if (!held || location.pathname === held.path) return;
  const to = location.pathname + location.search;
  history.pushState(null, '', held.path);
  held.ask(to);
}

/** Hold the current page; `ask` gets the place the visitor tried to go to. Returns the release. */
export function holdLocation(ask: (to: string) => void): () => void {
  const mine = { path: location.pathname, ask };
  held = mine;
  window.addEventListener('popstate', onPopState);
  return () => {
    if (held !== mine) return;
    held = null;
    window.removeEventListener('popstate', onPopState);
  };
}

/** Links inside the app. */
export function guardedNavigate(to: string, options?: Parameters<typeof navigate>[1]): void {
  if (held && pathOf(to) !== held.path) { held.ask(to); return; }
  navigate(to, options);
}

/** The router's location hook (App.tsx). */
export function useGuardedLocation(options?: Parameters<typeof usePathname>[0]): [string, typeof guardedNavigate] {
  const path = usePathname(options);
  return [held?.path ?? path, guardedNavigate];
}
