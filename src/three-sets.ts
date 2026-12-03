/**
 * The three sets of a run (PQA-3201 A7, S2; FINAL §4 Q5), as Peeps reads them in
 * `src/lib/repo-backed/three-sets.ts`: the unfiltered inventory on the announce, then the
 * effective plan and the terminal identities on each batch's completion. Sent only when the
 * negotiated codec is 3 or more. A list past Peeps' bounds is not sent, since Peeps would read
 * it as none. Pure but for the line saying why a list isn't sent; the reporter and `report.ts`
 * build and send them.
 */
import { createHash } from "node:crypto";

import { ISOLATION_FLAGS, type HarnessDigest } from "./evidence/server/bound-types";
import { canonical } from "./evidence/harness";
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
  /** Segments in one title path. */
  titleSegments: 50,
  /** One list, serialized, in UTF-8 bytes. */
  listBytes: 4 * 1024 * 1024,
  project: 200,
  repeat: 1_000,
  retries: 100,
} as const;

/** Peeps' `CI_BODY_LIMITS.MAX_ENCODED_BYTES`: one request's body on the wire, which `PeepsClient.post` sends as plain JSON. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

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
 * repeat apart (the list holds one test per repeat, in order; Playwright 1.63 lists each repeat
 * as its own spec, so repeats are counted across the whole list). An anonymous describe is a
 * suite titled `""`, kept: the reporter's `setIdentityOf` keeps it too.
 */
export function inventoryOf(list: PlaywrightList, rootDir: string): TestIdentity[] {
  const out: TestIdentity[] = [];
  const seen = new Map<string, number>();
  const walk = (suite: PlaywrightSuite, titles: string[], isFile: boolean) => {
    const here = isFile ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      for (const t of (spec as { tests?: Array<{ projectName?: string }> }).tests ?? []) {
        const identity = { path: repoPath(rootDir, spec.file), titlePath: [...here, spec.title], project: t.projectName ?? "" };
        const key = JSON.stringify([identity.path, identity.titlePath, identity.project]);
        const repeat = seen.get(key) ?? 0;
        seen.set(key, repeat + 1);
        out.push({ ...identity, repeat });
      }
    }
    for (const child of suite.suites ?? []) walk(child, here, false);
  };
  for (const suite of list.suites) walk(suite, [], true);
  return out;
}

const TERMINAL_STATUSES: readonly string[] = ["passed", "failed", "timedOut", "skipped", "interrupted"];
const EXPECTED_STATUSES: readonly string[] = ["passed", "failed", "skipped"];
const FLAGS: readonly string[] = ISOLATION_FLAGS;

const whole = (n: unknown, max: number): boolean => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;

/** Peeps' identity schema; a terminal (it has `retries`) is checked as Peeps' terminal schema too. */
const fits = (identity: TestIdentity): boolean =>
  typeof identity === "object" &&
  identity !== null &&
  typeof identity.path === "string" &&
  identity.path.length >= 1 &&
  identity.path.length <= THREE_SETS_LIMITS.path &&
  Array.isArray(identity.titlePath) &&
  identity.titlePath.length <= THREE_SETS_LIMITS.titleSegments &&
  identity.titlePath.every((title) => typeof title === "string") &&
  identity.titlePath.reduce((n, title) => n + title.length, 0) <= THREE_SETS_LIMITS.titlePath &&
  typeof identity.project === "string" &&
  identity.project.length <= THREE_SETS_LIMITS.project &&
  whole(identity.repeat, THREE_SETS_LIMITS.repeat) &&
  (!("retries" in identity) ||
    (TERMINAL_STATUSES.includes((identity as TerminalIdentity).status) &&
      EXPECTED_STATUSES.includes((identity as TerminalIdentity).expectedStatus) &&
      whole((identity as TerminalIdentity).retries, THREE_SETS_LIMITS.retries)));

/**
 * The list as Peeps' `readList` reads it, or null when Peeps would read it as none: past the
 * count, an identity past the bounds, an identity twice, or past the bytes. None is sent then,
 * never a deduplicated or partial list.
 */
export function bounded<T extends TestIdentity>(identities: readonly T[], keyOf: (each: T) => string = identityKey, fit: (each: T) => boolean = fits): T[] | null {
  const why =
    identities.length > THREE_SETS_LIMITS.identities
      ? `${identities.length} identities, past ${THREE_SETS_LIMITS.identities}`
      : !identities.every(fit)
        ? "an identity past Peeps' bounds"
        : new Set(identities.map(keyOf)).size !== identities.length
          ? "an identity twice"
          : Buffer.byteLength(JSON.stringify(identities)) > THREE_SETS_LIMITS.listBytes
            ? `past ${THREE_SETS_LIMITS.listBytes} bytes`
            : null;
  if (why === null) return [...identities];
  console.log(`[peeps] not sending a list of ${identities.length} test(s): ${why}, so Peeps would read it as none`);
  return null;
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
      // Once per batch: an identity twice in a batch's list makes Peeps read it as none.
      if (!owner.get(key)?.includes(batch.batchId)) owner.set(key, [...(owner.get(key) ?? []), batch.batchId]);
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

/** An outcome Playwright expected: a pass, or a `test.fail()` that failed as it should; an effective identity has none. */
const asExpected = (identity: TestIdentity): boolean => {
  const { status, expectedStatus } = identity as Partial<TerminalIdentity>;
  return status === undefined || status === (expectedStatus ?? "passed");
};

/**
 * One run's set from each Playwright process's file (a server recording runs several), in
 * the order they were written: their union. A file that is `null` (a process past the bounds)
 * or unreadable makes the whole set none, never a part of it. A test several processes ended
 * (a setup every invocation runs) keeps a terminal that didn't pass over a later pass, and
 * otherwise the latest.
 */
export function mergeSets<T extends TestIdentity>(parts: ReadonlyArray<T[] | null | undefined>): T[] | null {
  if (parts.length === 0 || parts.some((part) => !Array.isArray(part))) return null;
  // A part Peeps would read as none (a file past the bounds, or not identities at all) is no set.
  if ((parts as T[][]).some((part) => bounded(part) === null)) return null;
  const byKey = new Map<string, T>();
  for (const part of parts as T[][]) {
    for (const identity of part) {
      const earlier = byKey.get(identityKey(identity));
      // An unexpected outcome stands over a later expected one; otherwise the latest.
      if (!earlier || !asExpected(identity) || asExpected(earlier)) byKey.set(identityKey(identity), identity);
    }
  }
  return bounded([...byKey.values()]);
}

/** One attempt's isolation bits on the completion call (A11): the identity, the attempt, its flags in vocabulary order. */
export interface IsolationEntry extends TestIdentity {
  retry: number;
  flags: string[];
}

/** Peeps' isolation schema: the identity's, the attempt's retry, its flags in `ISOLATION_FLAGS` order, each once. */
const isolationFits = (entry: IsolationEntry): boolean =>
  fits(entry) &&
  whole(entry.retry, THREE_SETS_LIMITS.retries) &&
  Array.isArray(entry.flags) &&
  entry.flags.every((flag, at) => FLAGS.includes(flag) && (at === 0 || FLAGS.indexOf(entry.flags[at - 1]!) < FLAGS.indexOf(flag)));

/** The isolation list as Peeps' `readIsolation` reads it, keyed by identity and retry; null when it would read as none. */
export function boundedIsolation(entries: readonly IsolationEntry[]): IsolationEntry[] | null {
  return bounded(entries, (entry) => JSON.stringify([identityKey(entry), entry.retry]), isolationFits);
}

/**
 * The body within Peeps' wire cap: each group of optional fields, in order, is left out while
 * the body is past it. What isn't optional always goes, so a completion still closes its batch.
 */
export function withinWireCap<T extends object>(body: T, optional: ReadonlyArray<ReadonlyArray<string>>): { body: Partial<T>; dropped: string[] } {
  const out = { ...body } as Record<string, unknown>;
  const dropped: string[] = [];
  for (const group of optional) {
    if (Buffer.byteLength(JSON.stringify(out)) <= MAX_BODY_BYTES) break;
    for (const key of group) {
      if (!(key in out)) continue;
      delete out[key];
      dropped.push(key);
    }
  }
  return { body: out as Partial<T>, dropped };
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
  /** The matrix entry, as a hash of `toJSON(matrix)` (`matrixLegOf`); absent for a job without one. */
  matrix?: string;
  /** The customer's own `leg-key`, hashed; absent when not given. */
  key?: string;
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
  // A job without a matrix or a key hashes as it always did: only a real one is a part (A13).
  const entry = [...(input.matrix ? [["matrix", input.matrix]] : []), ...(input.key ? [["key", input.key]] : [])];
  return createHash("sha256").update(JSON.stringify(["leg", 1, input.job, input.platform, input.arch, major, digests, ...shard, ...entry])).digest("hex");
}

/**
 * Which matrix entry this job is (PQA-3201 A13, S4a review): `GITHUB_JOB`, the platform and the
 * harness are the same for every entry of a matrix, so two entries would share a leg and one's
 * retry would supersede the other's batch. The runner evaluates action.yml's hidden input
 * defaults (`leg-matrix: ${{ toJSON(matrix) }}`, `leg-job-total: ${{ strategy.job-total }}`,
 * `leg-workflow-ref: ${{ job.workflow_ref }}`); a customer's `leg-key` joins them, and settles the
 * ambiguity below, but never replaces the job's own matrix.
 * Only a hash of them goes to Peeps (a plain SHA-256: values with little entropy could be guessed
 * from it), and the inputs are taken out of the environment before anything spawns
 * (`takeMatrixLeg`). The entry's own values, not its index: a re-run
 * is the same leg, and an entry added to the matrix moves no other.
 *
 * Ambiguous, so version 3 is refused for the job (`capForLeg`), never a leg the server would guess:
 * - a matrix job (`job-total` above 1) whose matrix didn't arrive;
 * - a job in a called workflow (`job.workflow_ref`'s owner/repo/path isn't the run's
 *   `GITHUB_WORKFLOW_REF`'s): the caller's matrix is out of its sight;
 * - a GitHub job whose `job.workflow_ref` is empty (GitHub Enterprise Server, an older runner):
 *   it can't be told from a called workflow.
 */
export function matrixLegOf(env: Readonly<Record<string, string | undefined>>): { parts: { matrix?: string; key?: string }; ambiguous: string | null } {
  const read = (name: string) => (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  // The entry's values, canonical (keys sorted): the runner's text of them, its key order or spacing, moves no leg.
  const matrixText = read("leg-matrix");
  let matrixValue: unknown = null;
  try {
    matrixValue = matrixText ? JSON.parse(matrixText) : null;
  } catch {
    return { parts: {}, ambiguous: "a matrix the action couldn't read; give it a leg-key" };
  }
  const isEmpty = matrixValue === null || (typeof matrixValue === "object" && !Array.isArray(matrixValue) && Object.keys(matrixValue).length === 0);
  // A customer's leg-key adds a distinction and never removes one: the job's own matrix stays a part beside it (A13 review).
  const key = read("leg-key");
  const parts: { matrix?: string; key?: string } = { ...(isEmpty ? {} : { matrix: hash(canonical(matrixValue)) }), ...(key ? { key: hash(key) } : {}) };
  if (key) return { parts, ambiguous: null };
  const total = Number(read("leg-job-total"));
  if (!parts.matrix && Number.isFinite(total) && total > 1) return { parts, ambiguous: "a matrix job whose matrix didn't reach the action; give it a leg-key" };
  // Only the workflow file names the workflow: the @ref part differs by event (a pull request's merge ref, a merge queue's), and GitHub folds case.
  const fileOf = (ref: string) => ref.replace(/@.*$/, "").toLowerCase();
  const ref = read("leg-workflow-ref");
  const runRef = (env.GITHUB_WORKFLOW_REF ?? "").trim();
  if (!runRef) return { parts, ambiguous: null };
  if (!ref) return { parts, ambiguous: "a job whose workflow file the runner didn't name (GitHub Enterprise Server, or an older runner), so a called workflow can't be told apart; give it a leg-key" };
  if (fileOf(ref) !== fileOf(runRef)) return { parts, ambiguous: "a job in a called workflow, whose caller may be a matrix; give it a leg-key" };
  return { parts, ambiguous: null };
}

/** The action.yml inputs `matrixLegOf` reads. */
export const LEG_INPUTS = ["INPUT_LEG-MATRIX", "INPUT_LEG-JOB-TOTAL", "INPUT_LEG-WORKFLOW-REF", "INPUT_LEG-KEY"] as const;

/**
 * `matrixLegOf`, then the inputs removed from `env`, as the github token is (`preview.ts`): the
 * app, the tests and agent tools copy the action's environment, and the matrix's values or a
 * customer's key need go no further. Call it before anything spawns.
 */
export function takeMatrixLeg(env: NodeJS.ProcessEnv): ReturnType<typeof matrixLegOf> {
  const leg = matrixLegOf(env);
  for (const name of LEG_INPUTS) delete env[name];
  return leg;
}

/**
 * `capForLeg`, saying so only when it costs something: a project negotiated version 3. Older
 * versions are recorded as before, so the line says what still happens.
 */
export function legGate<T extends { collect?: ReadonlyArray<{ codecVersion: number }> }>(negotiated: T, ambiguous: string | null, log: (line: string) => void): T {
  if (ambiguous && negotiated.collect?.some((c) => c.codecVersion >= 3)) log(`recording at version 2 for verified selection because this job's leg can't be told apart: ${ambiguous}`);
  return capForLeg(negotiated, ambiguous);
}

/**
 * The codec a job announces with (A13 review, sol 5): version 3's fields (the inventory, the
 * filter, the tree, the leg) go up only with a leg the job names. With none (a project's harness
 * unread, no fingerprint uploaded), it announces as version 2, never leaving Peeps to infer one.
 */
export function namedLegCodec(codecVersion: number, leg: string | null): { codecVersion: number; log: string | null } {
  if (codecVersion < 3 || leg) return { codecVersion, log: null };
  return { codecVersion: 2, log: "recording at version 2 for verified selection because this job's leg couldn't be named (a project's harness wasn't read, or no fingerprint went up)" };
}

/** A job whose leg is ambiguous runs as version 2: every project's codec capped, so no leg, no sets and no v3 recording go up. */
export function capForLeg<T extends { collect?: ReadonlyArray<{ codecVersion: number }> }>(negotiated: T, ambiguous: string | null): T {
  if (!ambiguous || !negotiated.collect) return negotiated;
  return { ...negotiated, collect: negotiated.collect.map((c) => ({ ...c, codecVersion: Math.min(c.codecVersion, 2) })) };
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

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The tested merge commit's tree SHA, for the announce's `treeSha` at codec 3 (BUILD-PLAN §4
 * A7, S3b): what git names `<sha>^{tree}`. Only a commit SHA is asked about, and only a SHA
 * comes back; a git that fails, or answers anything else, gives none.
 */
export async function testedTreeSha(git: (...args: string[]) => Promise<string>, sha: string): Promise<string | null> {
  if (!SHA.test(sha)) return null;
  try {
    const tree = (await git("rev-parse", "--verify", "--quiet", `${sha}^{tree}`)).trim();
    return SHA.test(tree) ? tree : null;
  } catch {
    return null;
  }
}
