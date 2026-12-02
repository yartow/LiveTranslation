// When the microphone was really recording: the periods between Record (or Resume) and Pause (or Stop). Pure, so it
// is unit-tested; useSermonIngest feeds it. "Duration of recording" in the stats is the sum of these periods — a pause
// or the time between two recordings is not counted — and the sermon's length is the part of its time span that lies
// inside them (server/lib/sermon-analysis.ts, activeOverlapSeconds).

export interface ActiveInterval { from: number; to: number }

export class ActivityTracker {
  private done: ActiveInterval[] = [];
  private openSince: number | null = null;
  private sessionId = '';

  /** Forget everything when the page starts a new service (its session id changed). */
  forSession(sessionId: string): void {
    if (sessionId !== this.sessionId) { this.sessionId = sessionId; this.done = []; this.openSince = null; }
  }

  /** True when the recorded periods belong to this page session (a new service starts empty). */
  matches(sessionId: string): boolean { return this.sessionId === sessionId; }

  /** Recording started or resumed. Ignored while a period is already open. */
  begin(now: number): void {
    if (this.openSince === null) this.openSince = now;
  }

  /** Recording paused or stopped. Ignored when no period is open. */
  end(now: number): void {
    if (this.openSince === null) return;
    if (now > this.openSince) this.done.push({ from: this.openSince, to: now });
    this.openSince = null;
  }

  /** The periods so far; one still open runs up to `now`. */
  intervals(now: number): ActiveInterval[] {
    const open = this.openSince !== null && now > this.openSince ? [{ from: this.openSince, to: now }] : [];
    return [...this.done, ...open];
  }

  seconds(now: number): number {
    return this.intervals(now).reduce((sum, it) => sum + (it.to - it.from), 0) / 1000;
  }
}
