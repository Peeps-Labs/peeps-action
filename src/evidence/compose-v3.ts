/**
 * A recording's v3 footprint parts (PQA-3201 A12, BUILD-PLAN §10 "recording composition gap"),
 * from what the recording gathered. Pure: no I/O, no clock.
 *
 * - bounds and producers: A4's attribution, each member's by where its test is written;
 * - the keyed inventory: A7's, every identity the repository config's `--list` discovers;
 * - the contract runs: A11's contract files, their identities, as the member runs that ran them;
 * - per-member isolation: A11's bits over each invocation's request log and attempt windows;
 * - per-member effects: A9's, over the routes each test's bound reaches and the route states;
 *   an all-routes member's over its spec's direct effects and the reset fixture's route alone,
 *   as Peeps unions the recorded routes itself (all_routes precision, §10 2026-12-02 12:25).
 *
 * A part that can't be read is left out, never written empty: the composer (`footprintsV3`)
 * then writes version 2, so nothing missing is read as complete.
 */
import type { AttemptRecord } from "./members";
import type { FootprintsV3Input } from "./recording";
import type { AttemptIsolation, InventoryIdentity, RouteState, TestBound, TestEffects } from "./server/bound-types";
import type { AttributionResult } from "./server/attribution";
import { attemptIsolation, confinedBy, ownedCleanly, ranNothing, resetIsTotal, routeMeetsPath, windowsOf } from "./server/isolation";
import { patternsIntersect, surfaceMeetsFetched } from "../reach/match";
import type { RequestLog } from "./server/request-log";
import { testEffects } from "./server/test-effects";

export interface ComposeInput {
  /** This project's attempt records: the runs of its batch. */
  records: AttemptRecord[];
  /** Every attempt record of the job: other projects' and unplanned ones too, whose windows bound this project's isolation. */
  jobRecords: AttemptRecord[];
  attributed: {
    result: Pick<AttributionResult, "qualification" | "invocations"> & { landed?: AttributionResult["landed"] };
    locate: (record: { file?: string; line?: number }) => { bound: TestBound; producers: string[] } | undefined;
  };
  /** A7: the identities of the repository config's whole `--list`; null when it couldn't be read. */
  inventory: InventoryIdentity[] | null;
  /** A11: the spec files whose own code calls the total reset; null when they couldn't be read. */
  contractFiles: string[] | null;
  /** Each invocation of the recording: its request log, the tests it ran and its app's lifecycle problems. */
  invocations: ReadonlyArray<{ log: RequestLog | null; tests: string[]; buildChanged?: boolean; problems?: readonly string[]; index?: number }>;
  /** A11: the project's total-reset route, whether its fixture's teardown is proven, and the resolved workers; null when unknown. */
  /** `resetBlind`: the fixture's reset answer reaches no assertion, branch or retry (rule D); absent is unproven. */
  isolation: { resetPath: string | null; workers: number | null; teardownProven?: boolean; basePath?: string | null; resetBlind?: boolean } | null;
  /** A9/A10: each route's stores and guards, as the build's enrichment read them; null when none. */
  states: Array<{ route: string } & RouteState & { lateRegistration?: boolean; totalReset?: boolean }> | null;
  /** A5: the app's routes as the test bounds name them (patterns); null when unknown. */
  routes: readonly string[] | null;
  /** Each spec's direct store effects (its fixtures, hooks and helpers), by workspace-relative path; null when they couldn't be read. */
  direct: ReadonlyMap<string, TestEffects> | null;
}

const EVERY_STORE: TestEffects = { writes: ["store:*"], reads: ["store:*"] };
const sameIdentity = (a: InventoryIdentity, b: InventoryIdentity) => a.path === b.path && a.project === b.project && a.repeat === b.repeat && a.titlePath.length === b.titlePath.length && a.titlePath.every((t, i) => t === b.titlePath[i]);
/** Next's `%5F` folder is a literal `_` in the URL: the test bounds keep the folder's spelling, the route states decode it. */
const canonical = (route: string) => route.replace(/%5f/gi, "_");
/** A segment that is itself a pattern: `*`, `**`, `*+` or a `:param`. */
const WILDCARD = /(?:^|\/)(?:\*\*?\+?|:[^/]+)(?:\/|$)/;
const attemptKey = (testId: string, retry: number, repeat: number) => `${testId}\0${retry}\0${repeat}`;
/** A record that ran nothing against the app: skipped before it started, its window empty. */
const recordRanNothing = (r: AttemptRecord) => typeof r.workerStartMs === "number" && typeof r.workerEndMs === "number" && ranNothing({ status: r.status, beginMs: r.workerStartMs, endMs: r.workerEndMs });

/** The record's spec as a workspace-relative key of `files`: its identity's path, else its file's tail. */
function specOf(record: AttemptRecord, files: ReadonlyMap<string, unknown>): string | null {
  if (record.identity && files.has(record.identity.path)) return record.identity.path;
  const file = (record.file ?? "").split("\\").join("/");
  return [...files.keys()].find((f) => file.endsWith(`/${f}`)) ?? null;
}

/**
 * The route ids a verified bound reaches, for `testEffects`: each path a state's route serves
 * goes in as that route; one the app's routes serve but no state names goes in unknown (every
 * store); only a path no route serves (a 404, a public file) runs no route's code. The app's
 * routes unknown, a path no state serves is unknown too.
 */
function reachedRoutes(paths: readonly string[], states: ReadonlyArray<{ route: string }>, appRoutes: readonly string[] | null): string[] {
  const out = new Set<string>();
  for (const raw of paths) {
    const p = canonical(raw);
    // A bound entry may itself be a pattern (`/api/*+`, `/api/**`, `:id`): it meets every route it could be (Fable N0).
    const meets = (route: string) => (WILDCARD.test(p) ? patternsIntersect(route, p) : surfaceMeetsFetched(route, p));
    const serving = states.filter((state) => canonical(state.route) === `route:${p}` || meets(canonical(state.route).replace(/^route:/, "")));
    if (serving.length > 0) for (const state of serving) out.add(state.route);
    else if (appRoutes === null || appRoutes.some((route) => canonical(route) === p || meets(canonical(route)))) out.add(`route:unknown:${raw}`);
  }
  return [...out];
}

export function composeV3Parts(input: ComposeInput): FootprintsV3Input {
  // A4: each member's bound and producers.
  const bounds = new Map<string, TestBound>();
  const producers = new Map<string, string[]>();
  const planned = input.records.filter((r) => r.runId !== "");
  const own = new Set(planned.map((r) => r.runId));
  for (const record of planned) {
    const found = input.attributed.locate(record);
    bounds.set(record.runId, found?.bound ?? { state: "all_routes", cause: "address" });
    producers.set(record.runId, (found?.producers ?? []).map((f) => `file:${f}`));
  }

  // A9: what each member's test can write and read, through the routes its bound reaches.
  const effects = new Map<string, TestEffects>();
  if (input.states) {
    const table = input.states.map(({ route, stores }) => ({ route, stores }));
    // A blind total reset (rule D, Fable q-allroutes 3): its every-store write reads nothing, for a
    // test whose spec isn't a contract file (a contract's own code calls the reset, and may read it).
    const resetPath = input.isolation?.resetPath ?? null;
    const blindReset = input.isolation?.resetBlind === true && resetPath !== null && resetIsTotal(input.states, resetPath) ? new Set(input.states.filter((st) => routeMeetsPath(st.route, resetPath)).map((st) => st.route)) : new Set<string>();
    const contractSpecs = new Set(input.contractFiles ?? []);
    for (const [run, bound] of bounds) {
      // What its spec touches directly could be anything when it wasn't read: no effects part (v2)
      // for a verified member; an all-routes member stays every store, as before. An unqualified
      // member is every store too: Peeps refuses its recording before it reads any effects.
      if (!input.direct || bound.state === "unqualified") {
        if (bound.state !== "verified") effects.set(run, EVERY_STORE);
        continue;
      }
      const record = planned.find((r) => r.runId === run)!;
      const direct = specOf(record, input.direct);
      // A route the table doesn't hold is unbounded (`testEffects`): never dropped (A12 review).
      const blind = direct !== null && input.contractFiles !== null && !contractSpecs.has(direct) ? blindReset : new Set<string>();
      // All_routes precision (BUILD-PLAN §10 2026-12-02 12:25): Peeps keeps a member's own effects and,
      // on a closed world where every attempt landed on a recorded route, unions the recorded routes
      // itself; `store:*` here would defeat that. So an all-routes member reaches only the reset
      // fixture's route (the project's auto fixture, every test runs it), and composes it with its
      // spec's direct effects under the same blind rule; a spec that wasn't read is every store still.
      const reached = bound.state === "verified" ? bound.routes : resetPath !== null ? [resetPath] : [];
      effects.set(run, testEffects(table, reachedRoutes(reached, input.states, input.routes), direct ? input.direct.get(direct) : EVERY_STORE, blind));
    }
  }

  // A11: each attempt's isolation bits, over every attempt that ran against the app, by member run.
  const isolation = new Map<string, AttemptIsolation[]>();
  if (input.isolation) {
    const options = { ...input.isolation, resetIsTotal: resetIsTotal(input.states, input.isolation.resetPath), teardownProven: input.isolation.teardownProven === true, confined: confinedBy(input.states) };
    // A test in more than one invocation (a dependency project) can't be placed in either.
    const seen = new Map<string, number>();
    for (const invocation of input.invocations) for (const id of new Set(invocation.tests)) seen.set(id, (seen.get(id) ?? 0) + 1);
    const entries = new Map<string, AttemptIsolation>();
    for (const invocation of input.invocations) {
      const tests = new Set(invocation.tests);
      if (tests.size === 0) continue;
      // A log from an app the action proved it owned, whole: anything else proves no bit.
      if (!invocation.log || invocation.log.state !== "ok" || !invocation.problems || !ownedCleanly(invocation.problems)) continue;
      if ([...tests].some((id) => (seen.get(id) ?? 0) > 1)) continue;
      // Every attempt it ran, planned, another project's or unplanned: each one that ran needs its window.
      const ran = input.jobRecords.filter((r) => tests.has(r.testId) && (r.invocation === undefined || invocation.index === undefined || r.invocation === invocation.index));
      if ([...tests].some((id) => !ran.some((r) => r.testId === id))) continue;
      const windows = windowsOf(ran);
      if (windows.length !== ran.length) continue;
      for (const attempt of attemptIsolation(windows, invocation.log, options)) entries.set(attemptKey(attempt.testId, attempt.retry, attempt.repeatEachIndex), { retry: attempt.retry, repeatEachIndex: attempt.repeatEachIndex, flags: attempt.flags });
    }
    // A member's isolation is whole only when every attempt it made has its entry, or ran nothing.
    const byRun = new Map<string, AttemptRecord[]>();
    for (const r of planned) byRun.set(r.runId, [...(byRun.get(r.runId) ?? []), r]);
    const placed = new Set(input.invocations.filter((i) => i.log && i.log.state === "ok" && i.problems && ownedCleanly(i.problems)).flatMap((i) => i.tests));
    for (const [run, records] of byRun) {
      // A run Playwright repeated holds two attempts of one retry: the codec's attempts are by retry alone, so it's never written as v3.
      // (Today such a job records nothing at all: the v2 encode refuses the duplicate retry too, Fable N1.)
      const retries = records.map((r) => r.retry);
      if (records.some((r) => (r.repeatEachIndex ?? 0) > 0) || new Set(retries).size !== retries.length) continue;
      const list: AttemptIsolation[] = [];
      let whole = true;
      for (const r of records) {
        const entry = entries.get(attemptKey(r.testId, r.retry, r.repeatEachIndex ?? 0));
        if (entry) list.push(entry);
        else if (!(recordRanNothing(r) && placed.has(r.testId) && (seen.get(r.testId) ?? 0) === 1)) whole = false;
      }
      if (whole) isolation.set(run, list);
    }
  }

  // A11: the contract tests, as the member runs that ran them, told from each record's own file.
  let contracts: string[] | undefined;
  if (input.inventory && input.contractFiles) {
    const files = new Set(input.contractFiles);
    const inContractFile = (r: AttemptRecord) => (r.identity ? files.has(r.identity.path) : [...files].some((f) => (r.file ?? "").split("\\").join("/").endsWith(`/${f}`)));
    const contract = planned.filter(inContractFile);
    // A contract test the inventory doesn't hold, or with no identity, can't be read: no contracts part (v2).
    const whole = contract.every((r) => r.identity && input.inventory!.some((i) => sameIdentity(i, r.identity!)));
    if (whole) contracts = [...new Set(contract.map((r) => r.runId))].sort();
  }

  const { cause, run } = input.attributed.result.qualification;
  // All_routes precision (i): attribution's verdict per member; one it never saw didn't land.
  const verdicts = input.attributed.result.landed ?? {};
  const landed = new Map([...bounds.keys()].map((run) => [run, Object.hasOwn(verdicts, run) && verdicts[run] === true]));
  return {
    bounds,
    producers,
    isolation,
    effects,
    landed,
    ...(input.inventory ? { inventory: input.inventory } : {}),
    ...(contracts ? { contracts } : {}),
    // Each invocation's runs of this batch only (another project's batch has its own footprints);
    // one with none of them (the ambient one, another project's) isn't written: the codec refuses
    // an invocation with no runs, and its verdict is already the qualification's.
    invocations: input.attributed.result.invocations.map((i) => ({ ...i, runs: i.runs.filter((r) => own.has(r)) })).filter((i) => i.runs.length > 0),
    // A refusal another batch's run caused still refuses this one: its cause stays, its run isn't a member here.
    qualification: { cause, run: run !== null && own.has(run) ? run : null, file: null },
  };
}
