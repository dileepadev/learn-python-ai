/**
 * Main-thread client for the Pyodide worker.
 *
 * One worker is shared by every editor on the page: booting Pyodide costs
 * ~10 MB and a couple of seconds, so paying that once per page (not once per
 * code block) is the difference between usable and not.
 */

export type RunStream = "stdout" | "stderr";
export type RuntimePhase = "idle" | "downloading" | "starting" | "installing" | "ready" | "error";

export interface RunHandlers {
  onOutput: (stream: RunStream, text: string) => void;
  /** A matplotlib figure the program left open, as a PNG data URL. */
  onFigure?: (src: string) => void;
}

export interface RunResult {
  ok: boolean;
  error?: string;
  elapsed: number;
  /** The reader pressed Stop; the program neither finished nor failed. */
  stopped?: boolean;
  tests?: { ok: boolean; error?: string } | null;
}

export interface RunRequest {
  code: string;
  stdin?: string;
  tests?: string;
}

type StatusListener = (phase: RuntimePhase, detail: string) => void;

let worker: Worker | null = null;
let nextId = 1;
let phase: RuntimePhase = "idle";
let detail = "";
/** Shown whenever the interpreter is idle, e.g. "Python 314.0.8". */
let readyDetail = "";

const statusListeners = new Set<StatusListener>();
const pending = new Map<number, { resolve: (r: RunResult) => void; handlers: RunHandlers }>();

function setPhase(next: RuntimePhase, nextDetail = "") {
  phase = next;
  detail = nextDetail;
  for (const listener of statusListeners) listener(phase, detail);
}

/** Resolves every run still waiting, so no editor is left spinning. */
function settleAll(result: RunResult) {
  const waiting = [...pending.values()];
  pending.clear();
  for (const entry of waiting) entry.resolve(result);
}

function workerUrl(): string {
  // BASE_URL is "/learn-python-ai/" in production and "/" in dev.
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  return `${base}/pyodide-worker.js`;
}

function spawn(): Worker {
  const w = new Worker(workerUrl(), { type: "module" });

  w.onmessage = (event: MessageEvent) => {
    const msg = event.data;
    switch (msg?.type) {
      case "status":
        setPhase(msg.phase, msg.detail);
        break;
      case "ready":
        readyDetail = `Python ${msg.version}`;
        setPhase("ready", readyDetail);
        break;
      case "out":
        pending.get(msg.id)?.handlers.onOutput(msg.stream, msg.text);
        break;
      case "figure":
        pending.get(msg.id)?.handlers.onFigure?.(msg.src);
        break;
      case "done": {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        setPhase("ready", readyDetail);
        entry?.resolve({
          ok: msg.ok,
          error: msg.error,
          elapsed: msg.elapsed,
          tests: msg.tests ?? null,
        });
        break;
      }
      case "fatal":
        setPhase("error", msg.error);
        settleAll({ ok: false, error: msg.error, elapsed: 0 });
        break;
    }
  };

  w.onerror = (event) => {
    // The worker is gone or in an unknown state. Drop it, so the next Run boots
    // a fresh one, and settle whatever was waiting on it.
    const message = event.message || "The Python worker failed to start.";
    w.terminate();
    if (worker === w) worker = null;
    setPhase("error", message);
    settleAll({ ok: false, error: message, elapsed: 0 });
  };

  return w;
}

/** Start downloading Pyodide now so the first Run feels instant. */
export function preload(): void {
  if (worker) return;
  worker = spawn();
  worker.postMessage({ type: "boot" });
}

export function subscribe(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(phase, detail);
  return () => statusListeners.delete(listener);
}

export function run(request: RunRequest, handlers: RunHandlers): Promise<RunResult> {
  if (!worker) preload();
  const id = nextId++;
  return new Promise<RunResult>((resolve) => {
    pending.set(id, { resolve, handlers });
    worker!.postMessage({ type: "run", id, ...request });
  });
}

/**
 * Hard-stop a runaway program. WebAssembly has no safe way to interrupt a
 * synchronous `while True:` without SharedArrayBuffer (which GitHub Pages
 * cannot enable), so we kill the worker and boot a fresh one.
 */
export function stop(): void {
  if (!worker) return;
  worker.terminate();
  worker = null;
  settleAll({ ok: false, stopped: true, elapsed: 0 });
  setPhase("idle", "");
  preload();
}
