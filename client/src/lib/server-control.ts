// What Settings → Advanced → Server says when a stop or restart does not go as expected: what happened,
// and what to do about it.

/** 'up' = it answered; 'silent' = the connection hangs; 'down' = nothing is listening. */
export type ServerState = 'up' | 'silent' | 'down';

export async function probeServer(timeoutMs = 2000, fetcher: typeof fetch = fetch): Promise<ServerState> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Only a running server can send this number back. A reply from anywhere else (a cache, a browser worker)
  // used to count as "still there", so a stopped server was reported as not stopping.
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    const res = await fetcher(`/api/alive?n=${nonce}`, { cache: 'no-store', signal: controller.signal });
    const body = await res.json().catch(() => null);
    if (controller.signal.aborted) return 'silent';
    return body?.n === nonce ? 'up' : 'down';
  } catch {
    return controller.signal.aborted ? 'silent' : 'down';
  } finally {
    clearTimeout(timer);
  }
}

export interface ServerProblem {
  what: string;
  steps: string[];
  /** The server still answers, so it can be told to kill itself ("Force stop"). */
  canForce?: boolean;
}

// A page cannot run a terminal command. A server that answers can kill itself (the Force stop button); a
// frozen one is dealt with by the CTT.AY app (scripts/launch.sh), which asks before force quitting it.
const FORCE_BUTTON = 'Still stuck? Press "Force stop".';
const FORCE_BY_APP = 'Click the CTT.AY icon: it asks whether to force quit the frozen server and start a new one.';

export function stopProblem(state: 'up' | 'silent', port: string): ServerProblem {
  return {
    what: state === 'up'
      ? `The server did not stop: it was asked to, but 20 seconds later it still answers on port ${port}.`
      : `The server has not fully stopped: port ${port} still accepts connections but gives no answer, so it may be frozen.`,
    steps: ['Wait a minute, then press "Check again".', state === 'up' ? FORCE_BUTTON : FORCE_BY_APP, 'Details are in data/launcher.log in the app folder.'],
    canForce: state === 'up',
  };
}

export function restartProblem(state: ServerState, port: string): ServerProblem {
  return {
    what: state === 'down'
      ? 'The server stopped but did not come back within 90 seconds.'
      : `The server did not come back properly within 90 seconds (port ${port}).`,
    steps: [
      state === 'down' ? 'Click the CTT.AY icon to start it, then reload this page.'
        : state === 'up' ? 'Reload this page. If it does not load, press "Force stop", then click the CTT.AY icon.'
        : FORCE_BY_APP,
      'If it fails again, see data/launcher.log in the app folder (a failed build is reported there).',
    ],
    canForce: state === 'up',
  };
}

export function requestProblem(action: 'Stop' | 'Restart', reason: string): ServerProblem {
  return {
    what: `${action} was not carried out: ${reason}`,
    steps: ['Reload this page and try again.', 'If it fails again, see data/launcher.log in the app folder.'],
  };
}
