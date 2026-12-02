/**
 * Per-attempt isolation evidence (PQA-3201 A11; FINAL §3.3 points 1–3): for each attempt
 * the tests made, whether the project's total reset answered 200 as its first request,
 * whether nothing it left behind reached the next reset, and whether it ran alone. Pure:
 * the attempts come from the reporter's begin and end times, the requests from the app's
 * request log (`request-log.ts`), and both are read by the caller.
 *
 * An attempt's window is `[beginMs, endMs]` as the reporter saw it: the auto fixture's
 * setup (the reset) and teardown both fall inside. A request belongs to the window its
 * start falls in. The bits mean something only on one worker: with more, or with a worker
 * count the config doesn't give, every attempt's bits are clear, and so they are when the
 * request log isn't whole. The reset is a POST to its path, answered 200. Requests are ordered
 * by start, then within one process by its own sequence; two processes starting in the same
 * millisecond can't be ordered, so neither is first.
 */
import { ISOLATION_FLAGS, type AttemptIsolation, type IsolationFlag, type RouteState } from "./bound-types";
import type { RequestLine, RequestLog } from "./request-log";

/** One attempt as the reporter saw it. */
export interface AttemptWindow {
  /** Playwright's `TestCase.id`. */
  testId: string;
  retry: number;
  repeatEachIndex: number;
  /** Epoch ms at `onTestBegin` and `onTestEnd`. */
  beginMs: number;
  endMs: number;
  /** Playwright's result status: a skipped attempt never ran its fixtures. */
  status: string;
}

export interface IsolationOptions {
  /** The total-reset route's path (`contract.ts`), or null for a project without one. */
  resetPath: string | null;
  /** The resolved `workers` of the run; null when the config doesn't say. */
  workers: number | null;
  /** Late work Peeps proved confined to the store the reset dropped (A10's guards on its route). */
  confined?: (line: RequestLine) => boolean;
}

export type AttemptEvidence = { testId: string } & AttemptIsolation;

const ordered = (set: Set<IsolationFlag>): IsolationFlag[] => ISOLATION_FLAGS.filter((flag) => set.has(flag));

export function attemptIsolation(attempts: readonly AttemptWindow[], log: RequestLog, options: IsolationOptions): AttemptEvidence[] {
  const ran = attempts.filter((a) => a.status !== "skipped").sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  const usable = options.workers === 1 && log.state === "ok" && options.resetPath !== null;
  if (!usable) return ran.map(({ testId, retry, repeatEachIndex }) => ({ testId, retry, repeatEachIndex, flags: [] }));
  // One worker runs one attempt at a time: an end the runner stamped late stops where the next attempt began.
  ran.forEach((a, i) => {
    const next = ran[i + 1];
    if (next && a.endMs > next.beginMs) ran[i] = { ...a, endMs: next.beginMs };
  });
  const lines = [...log.lines].sort((a, b) => a.startMs - b.startMs || a.pid - b.pid || a.seq - b.seq);
  const inWindow = (a: AttemptWindow) => lines.filter((l) => l.startMs >= a.beginMs && l.startMs <= a.endMs);
  const isReset = (l: RequestLine | undefined) => l !== undefined && l.method === "POST" && l.path === options.resetPath && l.status === 200;
  // The first request of a window, when the log proves it: none started as early in another process.
  const first = (own: RequestLine[]): RequestLine | undefined => {
    const head = own.find((l) => !own.some((m) => m.startMs < l.startMs || (m.startMs === l.startMs && m.pid === l.pid && m.seq < l.seq)));
    if (!head) return undefined;
    return own.some((m) => m !== head && m.startMs === head.startMs && m.pid !== head.pid) ? undefined : head;
  };
  return ran.map((a, index) => {
    const own = inWindow(a);
    const next = ran[index + 1];
    // Where the next attempt's clean state starts: its reset if it opened with one, else its begin.
    const nextOwn = next ? inWindow(next) : [];
    const nextFirst = first(nextOwn);
    const boundary = next ? (isReset(nextFirst) ? nextFirst!.startMs : next.beginMs) : Number.POSITIVE_INFINITY;
    const flags = new Set<IsolationFlag>();
    if (isReset(first(own))) flags.add("reset_first");
    // Nothing starts after the attempt ended and before the next one's reset: no context it left open sent anything.
    if (!lines.some((l) => l.startMs > a.endMs && l.startMs < boundary)) flags.add("teardown_verified");
    // Everything the attempt started had ended by the next reset, or wrote only into the store the reset dropped.
    const drained = own.every((l) => (l.endMs !== null && l.endMs <= boundary) || options.confined?.(l) === true);
    if (drained) flags.add("work_drained");
    if (!ran.some((b) => b !== a && b.beginMs < a.endMs && a.beginMs < b.endMs)) flags.add("non_overlapping");
    return { testId: a.testId, retry: a.retry, repeatEachIndex: a.repeatEachIndex, flags: ordered(flags) };
  });
}

/**
 * Whether a run collects the bits: a targeted run (on codec 3, with the app given to the
 * action) may leave tests out because each starts from a reset. A run that fell back to
 * the full suite left nothing out, so it relies on no reset and needs none (S4a).
 */
export function isolationNeeded(run: { codecVersion: number; appGiven: boolean; targeted: boolean; ranFullSuite: boolean }): boolean {
  return run.codecVersion >= 3 && run.appGiven && run.targeted && !run.ranFullSuite;
}

/**
 * The reporter's attempt records as windows. The runner hears of a test after its worker has
 * started it, and has sent its first requests: the window begins at the worker's own start
 * (`TestResult.startTime`) when the record has it. One without a begin time has no window: no
 * record, so no bit.
 */
export function windowsOf(records: ReadonlyArray<{ testId: string; retry: number; repeatEachIndex?: number; status?: string; workerStartMs?: number | null; beginMs?: number | null; endMs?: number }>): AttemptWindow[] {
  const out: AttemptWindow[] = [];
  for (const r of records) {
    const begin = typeof r.workerStartMs === "number" ? r.workerStartMs : r.beginMs;
    if (typeof begin !== "number" || typeof r.endMs !== "number" || typeof r.status !== "string") continue;
    out.push({ testId: r.testId, retry: r.retry, repeatEachIndex: r.repeatEachIndex ?? 0, beginMs: begin, endMs: r.endMs, status: r.status });
  }
  return out;
}

const segmentsOf = (path: string): string[] => path.split("/").filter((segment) => segment !== "");
const decoded = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/**
 * Whether a Next route (`route:/lab/device/[id]`) can serve a request's path: `[x]` one
 * segment, `[...x]` one or more, `[[...x]]` none or more; route groups `(x)` and slots `@x`
 * aren't in the path.
 */
export function routeMeetsPath(route: string, path: string): boolean {
  const want = segmentsOf(route.replace(/^route:/, "")).filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));
  const have = segmentsOf(path).map(decoded);
  const meet = (i: number, j: number): boolean => {
    if (i === want.length) return j === have.length;
    const segment = want[i]!;
    if (/^\[\[\.\.\..+\]\]$/.test(segment)) {
      for (let k = j; k <= have.length; k++) if (meet(i + 1, k)) return true;
      return false;
    }
    if (/^\[\.\.\..+\]$/.test(segment)) {
      for (let k = j + 1; k <= have.length; k++) if (meet(i + 1, k)) return true;
      return false;
    }
    if (j >= have.length) return false;
    if (/^\[.+\]$/.test(segment)) return meet(i + 1, j + 1);
    return decoded(segment) === have[j] && meet(i + 1, j + 1);
  };
  return meet(0, 0);
}

/**
 * Late work confined to the store the reset dropped (FINAL §3.3 point 3): every route that can
 * serve the request touches only process stores, and trips no guard, so it took its store
 * before any await and leaves nothing running. A request no route explains, or no states at
 * all, proves nothing.
 */
export function confinedBy(states: ReadonlyArray<{ route: string } & RouteState> | null | undefined): (line: RequestLine) => boolean {
  if (!states) return () => false;
  return (line) => {
    const serving = states.filter((state) => routeMeetsPath(state.route, line.path));
    return serving.length > 0 && serving.every((state) => state.guards.length === 0 && state.stores.every((store) => store.id.startsWith("store:process:")));
  };
}
