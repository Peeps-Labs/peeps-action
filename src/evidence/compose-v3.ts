/**
 * A recording's v3 footprint parts (PQA-3201 A12, BUILD-PLAN §10 "recording composition gap"),
 * from what the recording gathered. Pure: no I/O, no clock.
 *
 * - bounds and producers: A4's attribution, each member's by where its test is written;
 * - the keyed inventory: A7's, every identity the repository config's `--list` discovers;
 * - the contract runs: A11's contract files, their identities, as the member runs that ran them;
 * - per-member isolation: A11's bits over each invocation's request log and attempt windows;
 * - per-member effects: A9's, over the routes each test's bound reaches and the route states.
 *
 * A part that can't be read is left out, never written empty: the composer (`footprintsV3`)
 * then writes version 2, so nothing missing is read as complete.
 */
import type { AttemptRecord } from "./members";
import type { FootprintsV3Input } from "./recording";
import type { AttemptIsolation, InventoryIdentity, RouteState, TestBound, TestEffects } from "./server/bound-types";
import type { AttributionResult } from "./server/attribution";
import { attemptIsolation, confinedBy, resetIsTotal, windowsOf } from "./server/isolation";
import type { RequestLog } from "./server/request-log";
import { testEffects } from "./server/test-effects";

export interface ComposeInput {
  records: AttemptRecord[];
  attributed: {
    result: Pick<AttributionResult, "qualification" | "invocations">;
    locate: (record: { file?: string; line?: number }) => { bound: TestBound; producers: string[] } | undefined;
  };
  /** A7: the identities of the repository config's whole `--list`; null when it couldn't be read. */
  inventory: InventoryIdentity[] | null;
  /** A11: the spec files whose own code calls the total reset; null when they couldn't be read. */
  contractFiles: string[] | null;
  /** Each invocation of the recording: its request log and the tests it ran. */
  invocations: ReadonlyArray<{ log: RequestLog | null; tests: string[]; buildChanged?: boolean }>;
  /** A11: the project's total-reset route, whether its fixture's teardown is proven, and the resolved workers; null when unknown. */
  isolation: { resetPath: string | null; workers: number | null; teardownProven?: boolean } | null;
  /** A9/A10: each route's stores and guards, as the build's enrichment read them; null when none. */
  states: Array<{ route: string } & RouteState & { lateRegistration?: boolean }> | null;
}

const EVERY_STORE: TestEffects = { writes: ["store:*"], reads: ["store:*"] };
const sameIdentity = (a: InventoryIdentity, b: InventoryIdentity) => a.path === b.path && a.project === b.project && a.repeat === b.repeat && a.titlePath.length === b.titlePath.length && a.titlePath.every((t, i) => t === b.titlePath[i]);

export function composeV3Parts(input: ComposeInput): FootprintsV3Input {
  // A4: each member's bound and producers.
  const bounds = new Map<string, TestBound>();
  const producers = new Map<string, string[]>();
  const planned = input.records.filter((r) => r.runId !== "");
  for (const record of planned) {
    const found = input.attributed.locate(record);
    bounds.set(record.runId, found?.bound ?? { state: "all_routes", cause: "address" });
    producers.set(record.runId, (found?.producers ?? []).map((f) => `file:${f}`));
  }

  // A9: what each member's test can write and read, through the routes its bound reaches.
  const effects = new Map<string, TestEffects>();
  if (input.states) {
    const table = input.states.map(({ route, stores }) => ({ route, stores }));
    const known = new Set(table.map((r) => r.route));
    for (const [run, bound] of bounds) {
      if (bound.state !== "verified") {
        effects.set(run, EVERY_STORE);
        continue;
      }
      // A bound path no route serves (a 404, a public file) runs no route's code.
      const reached = bound.routes.map((p) => `route:${p}`).filter((id) => known.has(id));
      effects.set(run, testEffects(table, reached));
    }
  }

  // A11: each attempt's isolation bits, invocation by invocation, by member run.
  const isolation = new Map<string, AttemptIsolation[]>();
  if (input.isolation) {
    const runOf = new Map(planned.map((r) => [r.testId, r.runId]));
    for (const invocation of input.invocations) {
      if (!invocation.log) continue;
      const tests = new Set(invocation.tests);
      const windows = windowsOf(planned.filter((r) => tests.has(r.testId)));
      // An attempt Playwright skipped ran nothing: it has no bits to read, and its member, if that is all it ran, the empty list.
      for (const r of planned) if (tests.has(r.testId) && r.status === "skipped" && !isolation.has(r.runId)) isolation.set(r.runId, []);
      const options = { ...input.isolation, resetIsTotal: resetIsTotal(input.states, input.isolation.resetPath), teardownProven: input.isolation.teardownProven === true, confined: confinedBy(input.states) };
      for (const attempt of attemptIsolation(windows, invocation.log, options)) {
        const run = runOf.get(attempt.testId);
        if (!run) continue;
        const list = isolation.get(run) ?? [];
        list.push({ retry: attempt.retry, repeatEachIndex: attempt.repeatEachIndex, flags: attempt.flags });
        isolation.set(run, list);
      }
    }
  }

  // A11: the contract tests, as the member runs that ran them.
  let contracts: string[] | undefined;
  if (input.inventory && input.contractFiles) {
    // `contract.ts`'s contractTests, here without its parser: the inventory's identities in a contract file.
    const files = new Set(input.contractFiles);
    const identities = input.inventory.filter((identity) => files.has(identity.path));
    contracts = [...new Set(planned.filter((r) => r.identity && identities.some((i) => sameIdentity(i, r.identity!))).map((r) => r.runId))].sort();
  }

  const { cause, run } = input.attributed.result.qualification;
  return {
    bounds,
    producers,
    isolation,
    effects,
    ...(input.inventory ? { inventory: input.inventory } : {}),
    ...(contracts ? { contracts } : {}),
    // The ambient invocation ran no test: no runs to name (the codec refuses one), and its verdict is already the qualification's.
    invocations: input.attributed.result.invocations.filter((i) => i.runs.length > 0),
    qualification: { cause, run, file: null },
  };
}
