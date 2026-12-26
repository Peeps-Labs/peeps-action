/**
 * Sending a test's events to Peeps, shared by the Playwright and WebdriverIO reporters.
 *
 * A request gets three tries, 1 s and 2 s apart: about three seconds when the network refuses it at
 * once, up to 33 when no answer comes (`REQUEST_TIMEOUT_MS` a try). A reporter runs inside the
 * customer's tests and must not hold them. What still can't be sent is kept in a file (`EventDelivery.keep`),
 * and the job's last step sends it again before it closes the batch (`closing.ts`). A run Peeps
 * has no result for when its batch closes reads as failed, so dropping events here would turn a
 * few seconds without network into failures of tests that passed.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PeepsHttpError } from "./peeps";

export interface RunCredential {
  exp: number;
  sig: string;
}

/** One request's worth of a run's events. Also a line of an undelivered file, which the pytest plugin writes too. */
export interface EventBatch {
  runId: string;
  credential: RunCredential;
  events: Array<{ type: string; timestamp: number }>;
}

/** In the attach state directory: what attach-finish sends again (as `PlanFile.undeliveredDir` elsewhere). */
export const UNDELIVERED_DIR = "undelivered";

const TRIES = 3;
const REQUEST_TIMEOUT_MS = 10_000;

/** An error with what caused it: Node's `fetch` says only "fetch failed", and the reason (ECONNRESET, ENOTFOUND, …) is its `cause`. */
export function describeError(error: unknown): string {
  const cause = (error as { cause?: unknown } | null)?.cause;
  if (cause === undefined || cause === null) return String(error);
  const { code, message } = cause as { code?: unknown; message?: unknown };
  const why = [code, message].filter((part) => typeof part === "string" && part !== "").join(": ");
  return `${String(error)} (${why || String(cause)})`;
}

/** An answer that may change if asked again. Any other 4xx is final. */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/** The network failed (undici's TypeError has a cause, a bug's has none) or Peeps gave an answer that may change. Anything else is final. */
export function isTransient(error: unknown): boolean {
  if (error instanceof PeepsHttpError) return isRetryableStatus(error.status);
  return (error instanceof TypeError && error.cause !== undefined) || (error as { name?: unknown } | null)?.name === "TimeoutError";
}

/** Resolves after `ms`, or at once when `signal` ends. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}

/** One request. Throws when it is worth another try; false when Peeps refused it for good. */
export async function postEvents(peepsUrl: string, batch: EventBatch, timeoutMs = REQUEST_TIMEOUT_MS): Promise<boolean> {
  const response = await fetch(`${peepsUrl}/api/v1/runs/${batch.runId}/events`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer v1.${batch.credential.exp}.${batch.credential.sig}`,
      "User-Agent": "peeps-action/0.1",
    },
    body: JSON.stringify({ events: batch.events }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.ok) return true;
  if (isRetryableStatus(response.status)) throw new Error(`Peeps answered ${response.status}`);
  console.log(`[peeps] events for ${batch.runId} rejected: ${response.status} ${await response.text()}`);
  return false;
}

export class EventDelivery {
  /** Sent and not yet answered for: neither delivered, refused nor kept. */
  private readonly inFlight = new Set<EventBatch>();
  /** Each run's latest request. Its next one waits for it: a `run_end` that overtook its `test_end` would settle the run without it. */
  private readonly latest = new Map<string, Promise<void>>();

  constructor(
    private readonly peepsUrl: string,
    /** Where undelivered events are kept for the job's last step (the plan's `undeliveredDir`). */
    private readonly undeliveredDir: string | undefined,
  ) {}

  get idle(): boolean {
    return this.inFlight.size === 0;
  }

  /** Never rejects: a result that can't be sent is kept, or said to be lost. */
  send(batch: EventBatch): Promise<void> {
    this.inFlight.add(batch);
    const sending = (this.latest.get(batch.runId) ?? Promise.resolve()).then(() => this.deliver(batch));
    this.latest.set(batch.runId, sending);
    return sending;
  }

  private async deliver(batch: EventBatch): Promise<void> {
    const marker = this.keptMarker(batch.runId);
    if (marker && existsSync(marker) && this.inFlight.has(batch)) {
      this.keep(batch, "earlier events of this run are waiting");
      return;
    }
    let failure: unknown;
    for (let attempt = 1; attempt <= TRIES && this.inFlight.has(batch); attempt++) {
      try {
        await postEvents(this.peepsUrl, batch);
        this.inFlight.delete(batch);
        return;
      } catch (error) {
        failure = error;
      }
      if (attempt < TRIES) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
    if (this.inFlight.has(batch)) this.keep(batch, describeError(failure));
  }

  /** The process is about to end: keep what no answer came for. */
  keepInFlight(why: string): void {
    for (const batch of [...this.inFlight]) this.keep(batch, why);
  }

  /**
   * Exists once a run has kept events: its later ones are kept behind them. A file, because
   * WebdriverIO runs a spec file's retry in a new process.
   */
  private keptMarker(runId: string): string | undefined {
    return this.undeliveredDir && path.join(this.undeliveredDir, `kept-${runId}`);
  }

  private keep(batch: EventBatch, why: string): void {
    // Synchronous, so nothing is half written when the process exits.
    try {
      if (!this.undeliveredDir) throw new Error("nowhere to keep them");
      mkdirSync(this.undeliveredDir, { recursive: true, mode: 0o700 });
      const { runId, credential, events } = batch;
      // 0600: the line carries the run's credential, as the plan file does.
      appendFileSync(path.join(this.undeliveredDir, `events-${process.pid}.jsonl`), `${JSON.stringify({ runId, credential, events })}\n`, { mode: 0o600 });
      writeFileSync(this.keptMarker(runId)!, "", { mode: 0o600 });
      console.log(`[peeps] events for ${batch.runId} not delivered yet, sending them again when the run is over: ${why}`);
    } catch (error) {
      console.log(`[peeps] events for ${batch.runId} failed: ${why}; not kept: ${String(error)}`);
    }
    // Last, so whoever waits for `idle` finds the line written.
    this.inFlight.delete(batch);
  }
}
