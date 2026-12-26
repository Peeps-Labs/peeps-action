/**
 * The end of a job: send again what the reporters couldn't deliver (`delivery.ts`), then close
 * the batches. In that order, because closing a batch marks every run without a result as failed.
 *
 * Both wait out a Peeps that can't be reached, for at most `CLOSING_BUDGET_MS` over the whole
 * job. A job whose events all arrived and whose batches close at the first try waits for nothing.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describeError, isRetryableStatus, postEvents, type EventBatch } from "./delivery";
import { PeepsHttpError, type PeepsClient } from "./peeps";

export const CLOSING_BUDGET_MS = 60_000;
/** Runs sent again at once. */
const PARALLEL_RUNS = 8;
const MAX_WAIT_MS = 5_000;
/** One try at closing a batch: a connection that died without a word never answers. Closing twice is safe. */
const COMPLETE_TIMEOUT_MS = 30_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const waitAfter = (tries: number) => Math.min(MAX_WAIT_MS, 1000 * 2 ** (tries - 1));

/** The network failed (undici's TypeError has a cause, a bug's has none) or Peeps gave an answer that may change. Anything else is final. */
function isTransient(error: unknown): boolean {
  if (error instanceof PeepsHttpError) return isRetryableStatus(error.status);
  return (error instanceof TypeError && error.cause !== undefined) || (error as { name?: unknown } | null)?.name === "TimeoutError";
}

/** The kept requests by run, each run's in the order they happened: its `run_end` settles it from what came before. */
async function readUndelivered(dir: string): Promise<EventBatch[][]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const runs = new Map<string, EventBatch[]>();
  for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
    for (const line of (await readFile(path.join(dir, name), "utf8")).split("\n")) {
      if (line === "") continue;
      try {
        const batch = JSON.parse(line) as EventBatch;
        runs.set(batch.runId, [...(runs.get(batch.runId) ?? []), batch]);
      } catch {
        // A line cut short by a killed process.
      }
    }
  }
  const startOf = (batch: EventBatch) => batch.events[0]?.timestamp ?? 0;
  return [...runs.values()].map((batches) => batches.sort((a, b) => startOf(a) - startOf(b)));
}

export class Closing {
  private leftMs: number;
  /** Read at the first `complete`, once no reporter can write any more. */
  private undelivered: EventBatch[][] | null = null;

  constructor(
    private readonly peeps: PeepsClient,
    private readonly kept: { peepsUrl: string; dir: string } | null = null,
    budgetMs = CLOSING_BUDGET_MS,
    private readonly completeTimeoutMs = COMPLETE_TIMEOUT_MS,
  ) {
    this.leftMs = budgetMs;
  }

  /** Close one batch. Throws when Peeps refused, or the budget ran out before it answered. */
  async complete(batchId: string, body: unknown): Promise<void> {
    await this.sendUndelivered().catch((error: unknown) => {
      console.log(`[peeps] could not send the undelivered results again: ${describeError(error)}`);
    });
    for (let tries = 1; ; tries++) {
      const started = Date.now();
      try {
        await this.peeps.post(`/api/v1/ci/batches/${batchId}/complete`, body, AbortSignal.timeout(this.completeTimeoutMs));
        return;
      } catch (error) {
        const wait = waitAfter(tries);
        this.leftMs -= Date.now() - started + wait;
        if (!isTransient(error) || this.leftMs <= 0) throw error;
        console.log(`[peeps] could not complete batch ${batchId} yet, trying again: ${describeError(error)}`);
        await sleep(wait);
      }
    }
  }

  private async sendUndelivered(): Promise<void> {
    if (!this.kept) return;
    this.undelivered ??= await readUndelivered(this.kept.dir);
    if (this.undelivered.length === 0) return;
    const { peepsUrl } = this.kept;
    const started = Date.now();
    // A later batch gets a short go even with the budget spent: its uploads took time the network may have come back in.
    const deadline = started + Math.max(this.leftMs, 5_000);
    const waiting = this.undelivered;
    const total = waiting.length;
    const left: EventBatch[][] = [];
    let failure: unknown;
    console.log(`[peeps] sending the results of ${total} run(s) again that Peeps could not be reached for`);
    const worker = async () => {
      for (let run = waiting.shift(); run; run = waiting.shift()) {
        for (let tries = 1; run.length > 0; ) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          try {
            await postEvents(peepsUrl, run[0]!, Math.min(10_000, remaining));
            run.shift();
          } catch (error) {
            failure = error;
            await sleep(Math.min(waitAfter(tries++), Math.max(0, deadline - Date.now())));
          }
        }
        if (run.length > 0) left.push(run);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_RUNS, total) }, worker));
    this.undelivered = left;
    this.leftMs = Math.max(0, this.leftMs - (Date.now() - started));
    if (left.length > 0) {
      console.log(`[peeps] the results of ${left.length} run(s) did not reach Peeps, which will show them as errors: ${describeError(failure)}`);
    }
  }
}
