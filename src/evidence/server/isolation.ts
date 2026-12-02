/**
 * Per-attempt isolation evidence (PQA-3201 A11; FINAL §3.3 points 1–3): for each attempt
 * the tests made, whether the project's total reset answered 200 as its first request,
 * whether nothing it left behind reached the next reset, and whether it ran alone. Pure:
 * the attempts come from the reporter's begin and end times, the requests from the app's
 * request log (`request-log.ts`), and both are read by the caller.
 *
 * An attempt's window is `[beginMs, endMs)` on its worker's clock: the auto fixture's
 * setup (the reset) and teardown both fall inside. A request belongs to the window its
 * start falls in. The bits mean something only on one worker: with more, or with a worker
 * count the config doesn't give, every attempt's bits are clear, and so they are when the
 * request log isn't whole. The reset is a POST to its path, answered 200. Requests are ordered
 * by start, then within one process by its own sequence; two processes starting in the same
 * millisecond can't be ordered, so neither is first.
 */
import { ISOLATION_FLAGS, type AttemptIsolation, type IsolationFlag, type RouteState } from "./bound-types";
import type { RequestLine, RequestLog } from "./request-log";
import { surfaceMeetsPath } from "../../reach/match";
import { isBuildStatic } from "./static-path";

/** One attempt as its worker saw it. */
export interface AttemptWindow {
  /** Playwright's `TestCase.id`. */
  testId: string;
  retry: number;
  repeatEachIndex: number;
  /** Epoch ms on the worker's own clock: its start and its start plus duration. */
  beginMs: number;
  endMs: number;
  /** Playwright's result status: an attempt skipped before it started (duration 0) never ran its fixtures. */
  status: string;
  /** The worker slot that ran it (`TestResult.parallelIndex`); unknown proves nothing. */
  parallelIndex?: number;
  /** Start + Playwright's duration, when `endMs` is the later step end: the end used if that one would reach the next attempt. */
  slotEndMs?: number;
}

export interface IsolationOptions {
  /** The total-reset route's path (`contract.ts`), or null for a project without one. */
  resetPath: string | null;
  /** The resolved `workers` of the run; null when the config doesn't say. */
  workers: number | null;
  /** The reset route's head state is a total reset (`store:process:*`, writer): only then does its 200 reset anything. */
  resetIsTotal?: boolean;
  /** The auto fixture's teardown provably closes the contexts and request contexts a test left open (`contract.ts`). */
  teardownProven?: boolean;
  /** The app's basePath, for its build's static assets (`isBuildStatic`). */
  basePath?: string | null;
  /** Late work Peeps proved confined to the store the reset dropped (A10's guards on its route). */
  confined?: (line: RequestLine) => boolean;
}

export type AttemptEvidence = { testId: string } & AttemptIsolation;

const ordered = (set: Set<IsolationFlag>): IsolationFlag[] => ISOLATION_FLAGS.filter((flag) => set.has(flag));

/**
 * Each attempt's bits (FINAL §3.3 points 1–3), proven or clear:
 * - reset_first: its first request is a POST 200 to a route proven a total reset, which
 *   finished before any other request of the attempt started, all in that reset's process;
 * - teardown_verified: the auto fixture provably closes what a test left open, and nothing
 *   started between the attempt's end and the next attempt's reset;
 * - work_drained: everything it started had finished (a response, not a closed connection)
 *   before the next reset, or wrote only into the store that reset dropped, in its process;
 * - non_overlapping: no other attempt's window meets its own.
 * Windows are half-open `[begin, end)` on the worker's clock; a request inside two windows is
 * no one's, and both attempts lose every bit. Attempts on more than one worker slot, or one
 * whose slot isn't known, clear every bit for the run.
 */
export function attemptIsolation(attempts: readonly AttemptWindow[], log: RequestLog, options: IsolationOptions): AttemptEvidence[] {
  // Only a skip before the attempt started (duration 0) ran nothing: one skipped part way ran its fixture, the reset included (A12 review).
  const sorted = attempts.filter((a) => !ranNothing(a)).sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  // A window never ends after the next attempt's begin on its step end: its slot end stands, and its teardown and drain are unproven (A12 replay; Fable r2 N1).
  const clipped = new Set<AttemptWindow>();
  const ran = sorted.map((a, i) => {
    const next = sorted[i + 1];
    if (!next || a.endMs <= next.beginMs || a.slotEndMs === undefined || a.slotEndMs >= a.endMs || a.slotEndMs > next.beginMs) return a;
    const kept = { ...a, endMs: a.slotEndMs };
    clipped.add(kept);
    return kept;
  });
  const slots = new Set(ran.map((a) => a.parallelIndex));
  const oneSlot = slots.size <= 1 && !slots.has(undefined);
  const usable = options.workers === 1 && oneSlot && log.state === "ok" && options.resetPath !== null;
  const none = (a: AttemptWindow): AttemptEvidence => ({ testId: a.testId, retry: a.retry, repeatEachIndex: a.repeatEachIndex, flags: [] });
  if (!usable) return ran.map(none);
  const lines = [...log.lines].sort((a, b) => a.startMs - b.startMs || a.pid - b.pid || a.seq - b.seq);
  const within = (a: AttemptWindow, l: RequestLine) => l.startMs >= a.beginMs && l.startMs < a.endMs;
  const inWindow = (a: AttemptWindow) => lines.filter((l) => within(a, l));
  const overlaps = (a: AttemptWindow) => ran.some((b) => b !== a && b.beginMs < a.endMs && a.beginMs < b.endMs);
  const isReset = (l: RequestLine | undefined) => options.resetIsTotal === true && l !== undefined && l.method === "POST" && l.path === options.resetPath && l.status === 200 && l.endMs !== null;
  // The first request of a window, when the log proves it: none started as early in another process.
  const first = (own: RequestLine[]): RequestLine | undefined => {
    const head = own.find((l) => !own.some((m) => m.startMs < l.startMs || (m.startMs === l.startMs && m.pid === l.pid && m.seq < l.seq)));
    if (!head) return undefined;
    return own.some((m) => m !== head && m.startMs === head.startMs && m.pid !== head.pid) ? undefined : head;
  };
  // A reset that opened the window, finished before anything else in it began, all in its own process.
  const openingReset = (own: RequestLine[]): RequestLine | undefined => {
    const head = first(own);
    if (!isReset(head)) return undefined;
    return own.every((l) => l === head || (l.pid === head!.pid && l.startMs >= head!.endMs!)) ? head : undefined;
  };
  return ran.map((a, index) => {
    // A window another meets: its requests can't be told apart.
    if (overlaps(a)) return none(a);
    const own = inWindow(a);
    const next = ran[index + 1];
    const nextReset = next ? openingReset(inWindow(next)) : undefined;
    // Where the next attempt's clean state starts: its reset if it opened with one, else its begin.
    const boundary = next ? (nextReset ? nextReset.startMs : next.beginMs) : Number.POSITIVE_INFINITY;
    const flags = new Set<IsolationFlag>(["non_overlapping"]);
    if (openingReset(own)) flags.add("reset_first");
    // The fixture closes what the test left open, and nothing started after the attempt ended and before the next reset.
    // A build static asset the browser loaded late runs no app code (A12 replay #6): left out, by attribution's own predicate.
    if (options.teardownProven === true && !clipped.has(a) && !lines.some((l) => l.startMs >= a.endMs && l.startMs < boundary && !isBuildStatic(l.path, options.basePath))) flags.add("teardown_verified");
    // Everything the attempt started had answered by the next reset, or wrote only into the store that reset dropped, in its process.
    // Or, its connection closed first, the app's handler still ended the response by then: the work finished (A12 replay group A).
    const finished = (l: RequestLine) => (l.status !== null && l.endMs !== null && l.endMs <= boundary) || (l.handlerEndMs !== undefined && l.handlerEndMs <= boundary);
    const confined = (l: RequestLine) => nextReset !== undefined && l.pid === nextReset.pid && options.confined?.(l) === true;
    // A clipped window lost the lines its steps still made past its slot end: their work isn't proven drained (Fable r2 N1).
    if (!clipped.has(a) && own.every((l) => finished(l) || confined(l))) flags.add("work_drained");
    return { testId: a.testId, retry: a.retry, repeatEachIndex: a.repeatEachIndex, flags: ordered(flags) };
  });
}

/**
 * Whether an attempt ran nothing against the app: Playwright skipped it before it started, so
 * its duration is 0 (no fixture, no body). A skip part way through ran its fixtures (A4's
 * `physicalOf` draws the same line).
 */
export function ranNothing(attempt: { status?: string; beginMs: number; endMs: number }): boolean {
  return attempt.status === "skipped" && attempt.endMs === attempt.beginMs;
}

/**
 * Whether the action provably owned the app that served an invocation (sol 7): no lifecycle
 * problem at all. Another app already answering, a failed reset, an app that exited, never
 * became ready or had to be killed: its request log can't say which app served an attempt.
 */
export function ownedCleanly(problems: readonly string[]): boolean {
  return problems.length === 0;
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
 * The reporter's attempt records as windows, on the worker's own clock (`TestResult.startTime`
 * and its `duration`): the runner hears of a test after its worker started it, and of its end
 * later still. A record without both has no window: no record, so no bit.
 */
export function windowsOf(records: ReadonlyArray<{ testId: string; retry: number; repeatEachIndex?: number; status?: string; workerStartMs?: number | null; workerEndMs?: number | null; workerSlotEndMs?: number | null; parallelIndex?: number | null }>): AttemptWindow[] {
  const out: AttemptWindow[] = [];
  for (const r of records) {
    if (typeof r.workerStartMs !== "number" || typeof r.workerEndMs !== "number" || typeof r.status !== "string") continue;
    const slot = typeof r.workerSlotEndMs === "number" && r.workerSlotEndMs < r.workerEndMs ? { slotEndMs: r.workerSlotEndMs } : {};
    out.push({ testId: r.testId, retry: r.retry, repeatEachIndex: r.repeatEachIndex ?? 0, beginMs: r.workerStartMs, endMs: r.workerEndMs, status: r.status, ...(typeof r.parallelIndex === "number" ? { parallelIndex: r.parallelIndex } : {}), ...slot });
  }
  return out;
}

/**
 * Whether a route (`route:/d/todo/task/:id`, as A2 writes its id) can serve a request's path: the
 * same matcher A2 uses for its consumer edges (`:id` one segment, `*` one or more, `**` none or more).
 */
export function routeMeetsPath(route: string, path: string): boolean {
  return surfaceMeetsPath(route.replace(/^route:/, ""), path);
}

/**
 * Whether the reset route's head state is a total reset: every route meeting its path calls the
 * registry's proven reset (the action-only `totalReset` fact; a `store:process:*` write alone may
 * be a direct globalThis write, which drops nothing). No state for it proves nothing (review
 * sol 4, Opus A11-3, Fable B4).
 */
export function resetIsTotal(states: ReadonlyArray<{ route: string } & RouteState & { totalReset?: boolean }> | null | undefined, resetPath: string | null): boolean {
  if (!states || resetPath === null) return false;
  const serving = states.filter((state) => routeMeetsPath(state.route, resetPath));
  // The action-only fact, set only where the route calls the registry's proven reset (Fable B4).
  return serving.length > 0 && serving.every((state) => state.totalReset === true);
}

/** Why the reset route isn't a total reset, for the log (S4b review); null when it is. */
export function resetNotTotalWhy(states: ReadonlyArray<{ route: string } & RouteState & { totalReset?: boolean; notTotal?: string }> | null | undefined, resetPath: string | null): string | null {
  if (resetIsTotal(states, resetPath)) return null;
  const serving = (states ?? []).filter((state) => resetPath !== null && routeMeetsPath(state.route, resetPath));
  if (serving.length === 0) return "no route state for it";
  const reason = serving.find((state) => state.totalReset !== true && state.notTotal)?.notTotal;
  return reason ?? "no proven reset in its code";
}

/**
 * Late work confined to the store the reset dropped (FINAL §3.3 point 3): every route that can
 * serve the request touches only process stores, trips no guard and registers no key after an
 * await, so it took its store before any await and leaves nothing running. A request no route explains, or no states at
 * all, proves nothing.
 */
export function confinedBy(states: ReadonlyArray<{ route: string } & RouteState & { lateRegistration?: boolean }> | null | undefined): (line: RequestLine) => boolean {
  if (!states) return () => false;
  return (line) => {
    const serving = states.filter((state) => routeMeetsPath(state.route, line.path));
    // A registration that may come after an await can put its key back after the next reset
    // (BUILD-PLAN §10): membership the reset didn't isolate, so not confined.
    // Named process stores only: `store:process:*` may be a direct globalThis write the reset never drops (Fable B4).
    return serving.length > 0 && serving.every((state) => state.guards.length === 0 && !state.lateRegistration && state.stores.every((store) => store.id.startsWith("store:process:") && store.id !== "store:process:*"));
  };
}
