// Local transcription via mlx-whisper (Apple Silicon only), run as a
// long-lived Python sidecar so the model stays loaded between chunks.
//
// The sidecar (server/python/mlx_worker.py) speaks JSON-lines over
// stdin/stdout: one request in, one {id, text} or {id, error} response out,
// correlated by id. See that file for the exact protocol.
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { setPriority } from 'os';
import { createInterface } from 'readline';
import { join } from 'path';
import { existsSync } from 'fs';
import { parseUncertain, type UncertainWord } from './low-confidence';

// In dev (tsx running server/index.ts directly), import.meta.dirname here is
// server/lib, so '../python/...' resolves to server/python. In a production
// build, esbuild bundles everything into dist/index.js and import.meta.dirname
// is dist — '../python/...' would resolve outside the repo entirely unless
// the build step copies server/python next to dist (see package.json's
// `build` script), which lands it at dist/python instead. Try both rather
// than hard-coding one layout.
function resolveWorkerPath(): string {
  const devLayout = join(import.meta.dirname, '..', 'python', 'mlx_worker.py');
  if (existsSync(devLayout)) return devLayout;
  const prodLayout = join(import.meta.dirname, 'python', 'mlx_worker.py');
  if (existsSync(prodLayout)) return prodLayout;
  return devLayout; // neither exists — fail with a path in the error message that at least points at the expected dev location
}

// MLX_WORKER_PATH / MLX_REQUEST_TIMEOUT_MS / MLX_STUCK_KILL_MS are test hooks (a fake
// worker + short timeouts in tests/unit/mlx-whisper.test.ts); leave them unset in real use.
const WORKER_PATH = process.env.MLX_WORKER_PATH || resolveWorkerPath();
// Per-request budget, measured from the moment the request is handed to the
// worker (not from when it was queued behind another) — whisper-large-v3 takes
// ~1-2.5 s per chunk normally, so this only trips when the GPU is badly contended.
const REQUEST_TIMEOUT_MS = Number(process.env.MLX_REQUEST_TIMEOUT_MS) || 60_000;
// A request we gave up on is still being computed by the worker (it can't be
// cancelled). If it still hasn't answered this long after we gave up, the worker is
// wedged — kill it so the restart logic gives us a fresh one.
const STUCK_KILL_MS = Number(process.env.MLX_STUCK_KILL_MS) || 90_000;
// The worker's first waitUntilReady() call may need to download the model
// (multi-GB from Hugging Face) in addition to warm-up inference — a much
// longer allowance than any individual transcription request should ever need.
const STARTUP_TIMEOUT_MS = 10 * 60_000;
const RESTART_BACKOFF_MS = 2_000;
const MAX_RESTART_BACKOFF_MS = 60_000;
const MAX_CONSECUTIVE_RESTART_FAILURES = 10;
// The worker runs at a lower CPU priority than the browser, the window server and text expanders such as
// Typinator, so a long decode cannot starve them (Whisper itself runs mostly on the GPU). MLX_NICE=0 turns it off.
const DEFAULT_MLX_NICE = 10;

/** MLX_NICE as a nice value 0-19; anything unreadable falls back to the default. 0 = leave the priority alone. */
export function parseMlxNice(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_MLX_NICE;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(19, Math.round(n))) : DEFAULT_MLX_NICE;
}

export interface MlxSegmentDiag {
  start: number;
  end: number;
  text: string;
  compression_ratio: number;
  avg_logprob: number;
  no_speech_prob: number;
  /** Decoding temperature; above 0 means Whisper fell back and decoded this window again (slow). Absent from older workers. */
  temperature?: number;
  /** Why our post-filter dropped it, or null when kept. */
  dropped: string | null;
}

/** What the worker saw for one chunk — see mlx_worker.py's build_diag. */
export interface MlxDiag {
  duration: number | null;
  segments: MlxSegmentDiag[];
  /** [start, end] spans (s) longer than 2 s that no kept segment covers. */
  uncovered: Array<[number, number]>;
}

export interface MlxResult {
  text: string;
  diag: MlxDiag | null;
  /** Words Whisper was unsure about (probability < 0.6), most doubtful first — see low-confidence.ts. */
  uncertain?: UncertainWord[];
  /** Wall time of the Whisper decode alone, in seconds (the worker's own clock, so no queueing in it). */
  decodeSecs?: number;
}

/** What the monitor logs about the sidecar. */
export interface MlxWorkerStats {
  pid: number | null;
  ready: boolean;
  /** A request is with the worker right now (including one we already gave up on). */
  busy: boolean;
  /** Requests waiting for the worker. */
  queued: number;
  /** Times the process was started, so 2+ means it was restarted. */
  spawns: number;
}

/** Decode overrides forwarded to the worker (see DEFAULT_OPTS in mlx_worker.py). null disables a check. */
export interface MlxDecodeOpts {
  hallucination_silence_threshold?: number | null;
  no_speech_threshold?: number | null;
  segment_filter?: boolean;
}

interface PendingRequest {
  resolve: (result: MlxResult) => void;
  reject: (err: Error) => void;
  timeout: NodeJS.Timeout;
}

/** A request waiting for the worker to be free. Not on the clock until it is dispatched. */
interface QueuedRequest {
  id: number;
  payload: string;
  resolve: (result: MlxResult) => void;
  reject: (err: Error) => void;
}

export class MlxTimeoutError extends Error {
  constructor() {
    super('MLX transcription timed out');
    this.name = 'MlxTimeoutError';
  }
}

class MlxWorkerManager {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private readyWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private pending = new Map<number, PendingRequest>();
  // The worker handles one request at a time, so we send it one at a time and
  // only start a request's timeout clock when it is actually handed over.
  // Otherwise a request that timed out (but is still being computed by the
  // worker) would leave the next one waiting behind it with its own clock
  // already running — one timeout cascading into a run of dropped chunks.
  private queue: QueuedRequest[] = [];
  private busyId: number | null = null;
  private stuckTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private nextId = 1;
  private lastSpawnError: string | null = null;
  private restarting = false;
  private consecutiveRestartFailures = 0;
  private spawns = 0;

  stats(): MlxWorkerStats {
    return { pid: this.proc?.pid ?? null, ready: this.ready, busy: this.busyId !== null, queued: this.queue.length, spawns: this.spawns };
  }

  private pythonBin(): string {
    return process.env.MLX_PYTHON || 'python3';
  }

  private spawnWorker(): void {
    const bin = this.pythonBin();
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(bin, [WORKER_PATH], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      this.lastSpawnError = err instanceof Error ? err.message : String(err);
      console.error(`MLX worker: failed to spawn (${bin}):`, this.lastSpawnError);
      this.scheduleRestart();
      return;
    }

    this.proc = proc;
    this.ready = false;
    this.spawns++;
    this.lowerPriority(proc);

    const rl = createInterface({ input: proc.stdout });
    rl.on('line', (line) => this.handleLine(line));

    proc.stderr.on('data', (chunk: Buffer) => {
      // Worker diagnostics only — never protocol data. Prefixed for clarity in logs.
      const text = chunk.toString('utf8').trimEnd();
      if (text) console.log(`[mlx-worker] ${text}`);
    });

    proc.on('error', (err) => {
      this.lastSpawnError = err.message;
      console.error(`MLX worker: process error (bin=${bin}):`, err.message);
    });

    proc.on('exit', (code, signal) => {
      console.warn(`MLX worker exited (code=${code}, signal=${signal})`);
      this.proc = null;
      this.ready = false;
      this.busyId = null;
      if (this.stuckTimer) { clearTimeout(this.stuckTimer); this.stuckTimer = null; }
      this.failAllPending(new Error('MLX worker exited unexpectedly'));
      if (!this.shuttingDown) this.scheduleRestart();
    });
  }

  private lowerPriority(proc: ChildProcessWithoutNullStreams): void {
    const nice = parseMlxNice(process.env.MLX_NICE);
    if (nice === 0 || proc.pid === undefined) return;
    try {
      setPriority(proc.pid, nice);
    } catch (err) {
      // Not worth failing a service over.
      console.warn(`MLX worker: could not lower its priority to nice ${nice}:`, err instanceof Error ? err.message : err);
    }
  }

  private scheduleRestart(): void {
    if (this.restarting) return;
    this.consecutiveRestartFailures++;
    if (this.consecutiveRestartFailures > MAX_CONSECUTIVE_RESTART_FAILURES) {
      console.error(`MLX worker: giving up after ${this.consecutiveRestartFailures} consecutive failed restarts — check MLX_PYTHON (currently "${this.pythonBin()}")`);
      this.failAllPending(new Error('MLX worker repeatedly failed to start — check server logs / MLX_PYTHON'));
      return;
    }
    this.restarting = true;
    const backoff = Math.min(RESTART_BACKOFF_MS * 2 ** (this.consecutiveRestartFailures - 1), MAX_RESTART_BACKOFF_MS);
    setTimeout(() => {
      this.restarting = false;
      this.spawnWorker();
    }, backoff);
  }

  private handleLine(line: string): void {
    line = line.trim();
    if (!line) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      console.warn(`MLX worker: non-JSON stdout line ignored: ${line.slice(0, 200)}`);
      return;
    }

    if (msg.type === 'ready') {
      this.ready = true;
      this.consecutiveRestartFailures = 0;
      for (const waiter of this.readyWaiters.splice(0)) waiter.resolve();
      this.pump();
      return;
    }

    // No pending entry = we already gave up on this request (timeout/abort); its answer is
    // discarded, but it still frees the worker for the next queued request.
    const pending = this.pending.get(msg.id);
    if (pending) {
      this.pending.delete(msg.id);
      clearTimeout(pending.timeout);
      if (typeof msg.error === 'string') {
        pending.reject(new Error(msg.error));
      } else {
        pending.resolve({
          text: typeof msg.text === 'string' ? msg.text : '',
          diag: msg.diag ?? null,
          uncertain: parseUncertain(msg.uncertain),
          decodeSecs: typeof msg.decode_secs === 'number' ? msg.decode_secs : undefined,
        });
      }
    }
    this.releaseWorker(msg.id);
  }

  private releaseWorker(id: number): void {
    if (this.busyId !== id) return;
    this.busyId = null;
    if (this.stuckTimer) { clearTimeout(this.stuckTimer); this.stuckTimer = null; }
    this.pump();
  }

  private pump(): void {
    if (this.busyId !== null || !this.ready || !this.proc) return;
    const next = this.queue.shift();
    if (next) this.dispatch(next);
  }

  private dispatch(req: QueuedRequest): void {
    this.busyId = req.id;
    const timeout = setTimeout(() => {
      if (!this.pending.delete(req.id)) return;
      console.warn(`MLX worker: request ${req.id} still running after ${REQUEST_TIMEOUT_MS} ms — giving up on it (the worker stays busy until it answers)`);
      req.reject(new MlxTimeoutError());
      this.stuckTimer = setTimeout(() => {
        if (this.busyId !== req.id) return;
        console.error(`MLX worker: still stuck on request ${req.id} ${STUCK_KILL_MS} ms later — killing it so it restarts`);
        this.proc?.kill();
      }, STUCK_KILL_MS);
    }, REQUEST_TIMEOUT_MS);
    this.pending.set(req.id, { resolve: req.resolve, reject: req.reject, timeout });

    // The worker can exit between waitUntilReady() resolving and this write
    // (e.g. it crashed the instant after reporting ready) — without an error
    // handler a failed/EPIPE write would sit until the timeout instead of failing at once.
    const fail = (err: Error) => {
      const pending = this.pending.get(req.id);
      if (pending) { this.pending.delete(req.id); clearTimeout(pending.timeout); pending.reject(err); }
      this.releaseWorker(req.id);
    };
    try {
      this.proc!.stdin.write(req.payload + '\n', (err) => {
        if (err) fail(new Error(`MLX worker write failed: ${err.message}`));
      });
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** Stops the worker without restarting it. */
  shutdown(): void {
    this.shuttingDown = true;
    this.proc?.kill();
  }

  private failAllPending(err: Error): void {
    this.pending.forEach((pending) => {
      clearTimeout(pending.timeout);
      pending.reject(err);
    });
    this.pending.clear();
    for (const queued of this.queue.splice(0)) queued.reject(err);
    for (const waiter of this.readyWaiters.splice(0)) waiter.reject(err);
  }

  private ensureStarted(): void {
    if (!this.proc && !this.restarting) this.spawnWorker();
  }

  private waitUntilReady(timeoutMs: number): Promise<void> {
    this.ensureStarted();
    if (this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.findIndex((w) => w.resolve === resolveWrapped);
        if (idx !== -1) this.readyWaiters.splice(idx, 1);
        reject(new Error(
          this.lastSpawnError
            ? `MLX worker unavailable — check MLX_PYTHON (currently "${this.pythonBin()}"): ${this.lastSpawnError}`
            : 'MLX worker did not become ready in time'
        ));
      }, timeoutMs);
      const resolveWrapped = () => { clearTimeout(timer); resolve(); };
      this.readyWaiters.push({ resolve: resolveWrapped, reject: (err) => { clearTimeout(timer); reject(err); } });
    });
  }

  async transcribe(
    audioFilePath: string,
    language?: string,
    initialPrompt?: string,
    signal?: AbortSignal,
    opts?: MlxDecodeOpts,
  ): Promise<MlxResult> {
    try {
      return await this.transcribeOnce(audioFilePath, language, initialPrompt, signal, opts);
    } catch (err) {
      if (!(err instanceof MlxTimeoutError) || signal?.aborted) throw err;
      // A timeout drops the chunk's speech from the sermon; one more attempt costs little.
      // It goes to the back of the queue, and its clock starts only when the worker is free.
      console.warn('MLX transcription timed out — retrying once');
      return this.transcribeOnce(audioFilePath, language, initialPrompt, signal, opts);
    }
  }

  private async transcribeOnce(
    audioFilePath: string,
    language?: string,
    initialPrompt?: string,
    signal?: AbortSignal,
    opts?: MlxDecodeOpts,
  ): Promise<MlxResult> {
    if (signal?.aborted) return { text: '', diag: null };

    await this.waitUntilReady(STARTUP_TIMEOUT_MS);
    if (!this.proc) throw new Error('MLX worker unavailable');

    const id = this.nextId++;
    const normalizedLanguage = language && language !== 'auto' ? language.split('-')[0] : null;
    const payload = JSON.stringify({
      id,
      path: audioFilePath,
      language: normalizedLanguage,
      initial_prompt: initialPrompt || null,
      opts: opts ?? null,
    });

    return new Promise<MlxResult>((resolve, reject) => {
      const onAbort = () => {
        const queuedAt = this.queue.findIndex((q) => q.id === id);
        if (queuedAt !== -1) {
          this.queue.splice(queuedAt, 1);
        } else {
          // Already handed to the worker: stop waiting for it (it finishes on its own).
          const pending = this.pending.get(id);
          if (pending) { this.pending.delete(id); clearTimeout(pending.timeout); }
        }
        resolve({ text: '', diag: null });
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push({
        id,
        payload,
        resolve: (result) => { signal?.removeEventListener('abort', onAbort); resolve(result); },
        reject: (err) => { signal?.removeEventListener('abort', onAbort); reject(err); },
      });
      this.pump();
    });
  }
}

const manager = new MlxWorkerManager();

// Mirrors transcribeAudio()'s signature (server/lib/openai.ts) closely enough
// to drop into the same call site in chunk-transcription.ts.
export async function transcribeWithMlx(
  audioFilePath: string,
  language?: string,
  initialPrompt?: string,
  signal?: AbortSignal,
  opts?: MlxDecodeOpts,
): Promise<string> {
  return (await manager.transcribe(audioFilePath, language, initialPrompt, signal, opts)).text;
}

/** Same as transcribeWithMlx, but also returns the worker's per-segment diagnostics. */
export async function transcribeWithMlxDetailed(
  audioFilePath: string,
  language?: string,
  initialPrompt?: string,
  signal?: AbortSignal,
  opts?: MlxDecodeOpts,
): Promise<MlxResult> {
  return manager.transcribe(audioFilePath, language, initialPrompt, signal, opts);
}

/** Snapshot of the sidecar for the machine monitor (server/lib/machine-monitor.ts). */
export function getMlxWorkerStats(): MlxWorkerStats {
  return manager.stats();
}

/** Stops the worker without restarting it — tests only. */
/** Ends the sidecar at once (mid-decode too), so "Stop server" frees the model's memory immediately. */
export function shutdownMlxWorker(): void {
  manager.shutdown();
}

export function _shutdownMlxWorkerForTests(): void {
  manager.shutdown();
}
