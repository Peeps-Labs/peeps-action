/**
 * The three sets of a run (PQA-3201 A7, S2; FINAL §4 Q5), as Peeps reads them in
 * `src/lib/repo-backed/three-sets.ts`: the unfiltered inventory on the announce, then the
 * effective plan and the terminal identities on each batch's completion. Sent only when the
 * negotiated codec is 3 or more. A list past Peeps' bounds is not sent, since Peeps would read
 * it as none. Pure; the reporter and `report.ts` build and send them.
 */
import { createHash } from "node:crypto";

import type { HarnessDigest } from "./evidence/server/bound-types";
import type { PlaywrightList, PlaywrightSuite } from "./inventory";

/** One test execution's identity, as Peeps' `hashIdentityToken` keys it. */
export interface TestIdentity {
  /** The spec's repo-relative path. */
  path: string;
  /** Each describe's title, then the test's: never joined. */
  titlePath: string[];
  /** The Playwright project's name; empty for the unnamed one. */
  project: string;
  /** Playwright's `repeatEachIndex`. */
  repeat: number;
}

export type TerminalStatus = "passed" | "failed" | "timedOut" | "skipped" | "interrupted";
export type ExpectedStatus = "passed" | "failed" | "skipped";

/** Playwright's final outcome for one identity. */
export interface TerminalIdentity extends TestIdentity {
  status: TerminalStatus;
  /** `skipped` is an expected skip (`test.skip`, `fixme`), not a missing result. */
  expectedStatus: ExpectedStatus;
  /** Its last attempt's `retry`. */
  retries: number;
}

/** Peeps' `THREE_SETS_LIMITS`, the same numbers. */
export const THREE_SETS_LIMITS = {
  identities: 20_000,
  path: 600,
  titlePath: 2_000,
  project: 200,
  repeat: 1_000,
  retries: 100,
} as const;

/** The announce's own title join (`report.ts`, `reporter.ts`). */
const TITLE_SEPARATOR = " › ";

export const identityKey = (identity: TestIdentity): string => JSON.stringify([identity.path, identity.titlePath, identity.project, identity.repeat]);

const repoPath = (rootDir: string, file: string): string => {
  const trimmed = rootDir.trim();
  const root = trimmed === "" || trimmed === "." || trimmed === "./" ? "" : trimmed.replace(/^\.\//, "").replace(/\/+$/, "");
  const rel = file.replace(/^\.\//, "");
  return root === "" ? rel : `${root}/${rel}`;
};

/**
 * Every identity the `--list` of the repository's own config discovers: every project, each
 * repeat apart (the list holds one test per repeat, in order).
 */
export function inventoryOf(list: PlaywrightList, rootDir: string): TestIdentity[] {
  const out: TestIdentity[] = [];
  const walk = (suite: PlaywrightSuite, titles: string[], isFile: boolean) => {
    const here = isFile ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      const seen = new Map<string, number>();
      for (const t of (spec as { tests?: Array<{ projectName?: string }> }).tests ?? []) {
        const project = t.projectName ?? "";
        const repeat = seen.get(project) ?? 0;
        seen.set(project, repeat + 1);
        out.push({ path: repoPath(rootDir, spec.file), titlePath: [...here, spec.title], project, repeat });
      }
    }
    for (const child of suite.suites ?? []) walk(child, here, false);
  };
  for (const suite of list.suites) walk(suite, [], true);
  return out;
}

const fits = (identity: TestIdentity): boolean =>
  identity.path.length >= 1 &&
  identity.path.length <= THREE_SETS_LIMITS.path &&
  identity.titlePath.reduce((n, title) => n + title.length, 0) <= THREE_SETS_LIMITS.titlePath &&
  identity.project.length <= THREE_SETS_LIMITS.project &&
  Number.isInteger(identity.repeat) &&
  identity.repeat >= 0 &&
  identity.repeat <= THREE_SETS_LIMITS.repeat &&
  (!("retries" in identity) || ((identity as TerminalIdentity).retries >= 0 && (identity as TerminalIdentity).retries <= THREE_SETS_LIMITS.retries));

/** The list once per identity, or null when any part is past Peeps' bounds: none is sent then. */
export function bounded<T extends TestIdentity>(identities: readonly T[]): T[] | null {
  const byKey = new Map<string, T>();
  for (const identity of identities) if (!byKey.has(identityKey(identity))) byKey.set(identityKey(identity), identity);
  const unique = [...byKey.values()];
  if (unique.length > THREE_SETS_LIMITS.identities || !unique.every(fits)) return null;
  return unique;
}

/** A test's terminal from its last attempt. */
export function terminalOf(identity: TestIdentity, last: { status: string; retry: number }, expectedStatus: string): TerminalIdentity {
  return { ...identity, status: last.status as TerminalStatus, expectedStatus: expectedStatus as ExpectedStatus, retries: last.retry };
}

/**
 * Each batch's share of a list: the identities of the tests the announce gave it (its runs and
 * its unmatched tests). An identity no batch was given, a test Playwright made at run time,
 * goes to the job's first batch only, so the run fails once with that test named.
 */
export function forBatch<T extends TestIdentity>(
  identities: readonly T[],
  batches: ReadonlyArray<{ batchId: string; tests: ReadonlyArray<{ path: string; titlePath: string; pwProject: string }> }>,
): Map<string, T[]> {
  const owner = new Map<string, string[]>();
  for (const batch of batches) {
    for (const t of batch.tests) {
      const key = JSON.stringify([t.path, t.titlePath, t.pwProject]);
      owner.set(key, [...(owner.get(key) ?? []), batch.batchId]);
    }
  }
  const out = new Map<string, T[]>(batches.map((b) => [b.batchId, []]));
  for (const identity of identities) {
    // An identity no batch was given goes to the job's first batch: the run names it once, not once per batch.
    const owners = owner.get(JSON.stringify([identity.path, identity.titlePath.join(TITLE_SEPARATOR), identity.project])) ?? batches.slice(0, 1).map((b) => b.batchId);
    for (const id of owners) out.get(id)!.push(identity);
  }
  return out;
}

/**
 * One run's set from each Playwright process's file (a server recording runs several), in
 * the order they were written: their union. A file that is `null` (a process past the bounds)
 * or unreadable makes the whole set none, never a part of it.
 */
export function mergeSets<T extends TestIdentity>(parts: ReadonlyArray<T[] | null | undefined>): T[] | null {
  if (parts.length === 0 || parts.some((part) => !Array.isArray(part))) return null;
  const byKey = new Map<string, T>();
  for (const part of parts as T[][]) for (const identity of part) byKey.set(identityKey(identity), identity);
  return bounded([...byKey.values()]);
}

/** One attempt's isolation bits on the completion call (A11): the identity, the attempt, its flags in vocabulary order. */
export interface IsolationEntry extends TestIdentity {
  retry: number;
  flags: string[];
}

/**
 * Each batch's completion fields: its share of the effective plan, the terminals and the
 * attempts' isolation bits. A set none of which could be read is left out, so Peeps keeps
 * today's verdict for it.
 */
export function completionFields(
  batches: ReadonlyArray<{ batchId: string; tests: ReadonlyArray<{ path: string; titlePath: string; pwProject: string }> }>,
  sets: { effective: TestIdentity[] | null; terminals: TerminalIdentity[] | null; isolation: IsolationEntry[] | null },
): Map<string, { effective?: TestIdentity[]; terminals?: TerminalIdentity[]; isolation?: IsolationEntry[] }> {
  const effective = sets.effective ? forBatch(sets.effective, batches) : null;
  const terminals = sets.terminals ? forBatch(sets.terminals, batches) : null;
  const isolation = sets.isolation ? forBatch(sets.isolation, batches) : null;
  return new Map(
    batches.map((b) => [
      b.batchId,
      {
        ...(effective ? { effective: effective.get(b.batchId)! } : {}),
        ...(terminals ? { terminals: terminals.get(b.batchId)! } : {}),
        ...(isolation ? { isolation: isolation.get(b.batchId)! } : {}),
      },
    ]),
  );
}

/**
 * What can leave tests out of a job's full run (Peeps' `PLAYWRIGHT_FILTERS`, BUILD-PLAN §10).
 * Peeps then reads a full run's required coverage as unchecked, never a failure.
 */
export type PlaywrightFilter = "grep" | "grep_invert" | "shard" | "last_failed" | "only_changed" | "project";

/**
 * The announce's `filter`: what this job's command leaves out. The action writes that command
 * itself and adds no filter of the repository's, so only a config that shards leaves tests out
 * (its `--list` and its run hold its own shard). A targeted run's `--grep` is Peeps' own list.
 */
export function filterOf(config: { shard?: { current: number; total: number } | null }): PlaywrightFilter[] {
  return config.shard && config.shard.total > 1 ? ["shard"] : [];
}

/** What makes a job one leg of its workflow, as `legOf` hashes it. */
export interface LegInput {
  /** `GITHUB_JOB`. */
  job: string;
  /** `process.platform` and `process.arch`: the runner's OS and architecture. */
  platform: string;
  arch: string;
  /** `process.versions.node`: its major counts. */
  node: string;
  /** The config's shard (`--list`'s `config.shard`): two shards of one job are two legs. Absent, null and 1/1 are none. */
  shard?: { current: number; total: number } | null;
  /** Each recorded project's harness digests; null (or a project's null) when the scan couldn't read them. */
  harness: ReadonlyArray<{ projectId: string; digests: readonly HarnessDigest[] | null }> | null;
}

/**
 * The announce's `leg` (BUILD-PLAN §10): a hash of the job name, the runner's OS and
 * architecture, Node's major, the config's shard and the harness digest set, in an order that doesn't depend on
 * how they came. Peeps groups a run's attempts by it. Without every project's digests there is
 * none: an attempt whose scan failed would read as another leg, and Peeps infers the leg then.
 * The digests are HMACs under each project's key, so the hash shows nothing of the harness.
 */
export function legOf(input: LegInput): string | null {
  const harness = input.harness;
  if (!harness || harness.length === 0 || harness.some((p) => p.digests === null)) return null;
  const digests = [...harness]
    .sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0))
    .map((p) => [p.projectId, [...p.digests!].map((d) => `${d.component}=${d.digest ?? ""}`).sort()]);
  const major = input.node.replace(/^v/, "").split(".")[0] ?? "";
  // A job that doesn't shard hashes as it always did: only a real shard is a part.
  const shard = input.shard && input.shard.total > 1 ? [[input.shard.current, input.shard.total]] : [];
  return createHash("sha256").update(JSON.stringify(["leg", 1, input.job, input.platform, input.arch, major, digests, ...shard])).digest("hex");
}

/**
 * The leg's harness: every project Peeps asked to record, with the digests its prepared
 * fingerprint read. One whose upload got no receipt isn't prepared, so it reads as unread:
 * a leg over fewer projects would differ from an attempt whose uploads all went up.
 */
export function legHarnessOf(
  asked: ReadonlyArray<{ projectId: string }>,
  prepared: ReadonlyArray<{ projectId: string; harness: HarnessDigest[] | null }> | null,
): LegInput["harness"] {
  if (!prepared) return null;
  return asked.map(({ projectId }) => ({ projectId, digests: prepared.find((p) => p.projectId === projectId)?.harness ?? null }));
}

/**
 * The announce's three-sets fields (A7): the inventory from the whole list (the repository
 * config's discovery, with a sharding config's shard lifted), what filters this job's own
 * list, and its leg. Leg and filter go only with the inventory, and none goes below version 3
 * or when the whole list couldn't be read or is past Peeps' bounds.
 */
export function announceSetsOf(input: {
  codecVersion: number;
  /** The job's own `--list`: a sharding config's holds its own shard. */
  list: PlaywrightList;
  /** The same `--list` with `--shard=1/1`, or `list` itself when nothing shards it; null when it couldn't be read. */
  whole: PlaywrightList | null;
  rootDir: string;
  leg: string | null;
}): { inventory?: TestIdentity[]; filter?: PlaywrightFilter[]; leg?: string } {
  if (input.codecVersion < 3 || !input.whole) return {};
  const inventory = bounded(inventoryOf(input.whole, input.rootDir));
  if (!inventory) return {};
  return { inventory, filter: filterOf(input.list.config), ...(input.leg ? { leg: input.leg } : {}) };
}
