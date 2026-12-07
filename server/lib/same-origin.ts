// Refuses changes asked for by another website. Loopback checks cannot tell: any page open in the operator's
// browser reaches localhost from loopback, and a form POST or a WebSocket needs no CORS preflight. A browser always
// names the page it comes from in `Origin` on those, so it must be this server itself. A request without `Origin`
// is not from a web page (curl, scripts, tests) and is let through.

import type { IncomingMessage } from 'http';
import type { NextFunction, Request, Response } from 'express';

export function isForeignOrigin(headers: IncomingMessage['headers']): boolean {
  const { origin, host } = headers;
  if (origin === undefined) return false;
  try {
    return new URL(origin).host !== host?.toLowerCase();
  } catch {
    return true; // "null" (a sandboxed frame, a local file) or nonsense
  }
}

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

export function refuseForeignChanges(req: Request, res: Response, next: NextFunction): void {
  if (!READ_ONLY.has(req.method) && isForeignOrigin(req.headers)) {
    console.warn(`[security] refused ${req.method} ${req.path} from ${String(req.headers.origin).slice(0, 100)}`);
    res.status(403).json({ error: 'Refused: this request came from another website' });
    return;
  }
  next();
}
