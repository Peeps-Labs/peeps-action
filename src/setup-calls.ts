/**
 * The calls that set a job up: its inventory, its announce or plan, its variables, an agent's attach.
 * Each fails the job or costs it its results when it fails, and nothing has run yet, so a network
 * that drops for a few seconds, or an answer that may change, is waited out: for `SETUP_BUDGET_MS`
 * over the whole job, not a call. A job whose calls are all answered waits for nothing.
 *
 * No try is cut short: Peeps goes on with a request its caller gave up on, so a slow answer would
 * only get slower. A try whose answer was lost may have been taken, so only what Peeps takes twice
 * belongs here. An announce is one because it carries its `announceId`: Peeps answers the same one
 * with the batch it already made for it.
 */
import { randomUUID } from "node:crypto";
import { describeError, isTransient } from "./delivery";
import type { PeepsClient } from "./peeps";

export const SETUP_BUDGET_MS = 60_000;
const MAX_WAIT_MS = 5_000;

const spent = new WeakMap<object, number>();

export interface SetupCallOptions {
  budgetMs?: number;
  /** Ends the call, its tries too. */
  signal?: AbortSignal;
  /** Before each try but the first: an earlier one may have been taken. */
  onRetry?: () => void;
  /** Its tries count against its own `budgetMs`, not the job's: a call whose failure costs the job nothing. */
  alone?: boolean;
}

/** Resolves after `ms`, or at once when `signal` ends. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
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

export async function setupCall<T>(peeps: Pick<PeepsClient, "post">, path: string, body: unknown, options: SetupCallOptions = {}): Promise<T> {
  const { budgetMs = SETUP_BUDGET_MS, signal, onRetry, alone = false } = options;
  const account: object = alone ? {} : peeps;
  for (let tries = 1; ; tries++) {
    const started = Date.now();
    try {
      return await peeps.post<T>(path, body, signal);
    } catch (error) {
      const wait = Math.min(MAX_WAIT_MS, 1000 * 2 ** (tries - 1));
      const total = (spent.get(account) ?? 0) + (Date.now() - started) + wait;
      spent.set(account, total);
      if (signal?.aborted || !isTransient(error) || total >= budgetMs) throw error;
      console.log(`[peeps] Peeps did not answer ${path}, trying again: ${describeError(error)}`);
      await sleep(wait, signal);
      signal?.throwIfAborted();
      onRetry?.();
    }
  }
}

/** An announce's own id, the same on each of its tries. */
export const announceIdentity = (): { announceId: string } => ({ announceId: randomUUID() });

/** "I am about to run these": one batch per project, however many tries it takes. */
export function announceRun<T>(peeps: Pick<PeepsClient, "post">, body: Readonly<Record<string, unknown>>, options?: SetupCallOptions): Promise<T> {
  if (typeof body.announceId !== "string") throw new Error("An announce needs its id: Peeps would make a batch of each try");
  return setupCall<T>(peeps, "/api/v1/ci/batches", body, options);
}
