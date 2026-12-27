/**
 * Playwright reporter for `peeps report` / `peeps run`.
 *
 * One Peeps run per Playwright test. The CLI writes a plan file mapping each
 * test's identity — repo-relative file, title path, project — to a Peeps run
 * id and a per-run credential; this reporter streams the same events
 * peeps-runner's reporter streams (`run_start`, `test_start`, `test_end`,
 * `run_end`) to `POST /api/v1/runs/{runId}/events`. Tests without a plan entry
 * are reported to the job log and otherwise ignored.
 *
 * Bundled to its own file (dist/reporter.js) so Playwright can load it with
 * `--reporter=<path>`; it must stay dependency-free.
 *
 * Attach mode (`{ attachDir }`, added by attach-start's wrapper config): the run is the
 * customer's own, so there is no plan file. The reporter plans the run with Peeps itself
 * from the tests Playwright is about to execute, buffering events until the plan arrives,
 * and leaves the batches and the HTML report's location for attach-finish. In attach mode it
 * never throws into Playwright: Peeps being down must not change the customer's run.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  FullConfig,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";
import { describeError, EventDelivery, UNDELIVERED_DIR } from "./delivery";
import { readRunnerEnv } from "./env";
import { eventBatches, sentFootprint, type SentFootprint } from "./footprint/rules";
import { takeFootprint } from "./footprint/trace-file";
import { gitBlobSha } from "./inventory";
import { PeepsClient } from "./peeps";
import { announceIdentity, announceRun } from "./setup-calls";
import { bounded, terminalOf, type TerminalIdentity, type TestIdentity } from "./three-sets";

/**
 * The test file a test belongs to: its file suite, which Playwright's file filters select.
 * A test a shared helper registers is located in the helper, but runs with its file.
 */
export function testFileOf(test: TestCase): string {
  for (let suite: Suite | undefined = test.parent; suite; suite = suite.parent) if (suite.type === "file" && suite.location) return suite.location.file;
  return test.location.file;
}

export interface PlanEntry {
  runId: string;
  path: string;
  titlePath: string;
  pwProject: string;
  credential: { exp: number; sig: string };
}

export interface PlanFile {
  peepsUrl: string;
  /** Repo-relative directory Playwright's rootDir corresponds to. */
  rootDir: string;
  runs: PlanEntry[];
  /** Peeps narrowed this pull request run: `narrowedOutcome` and `isLastAttempt` apply. */
  narrowed?: boolean;
  /** Peeps asked for footprints on this run: `footprint.ts`, and the further origins that count. */
  footprints?: { origins: string[]; hiddenRequests: string[] };
  /** Peeps asked to record what the tests ran: each attempt's record goes to this scratch directory (`evidence/members.ts`). */
  /** `physical`: keep each attempt's physical HAR requests, for v3 attribution (PQA-3201 A4). */
  evidence?: { dir: string; physical?: boolean };
  /** Negotiated codec 3 (PQA-3201 A7): the effective plan and every terminal go to this directory, for the completion call. */
  sets?: { dir: string };
  /** Events that couldn't be delivered go to files here; the job's last step sends them again (`closing.ts`). */
  undeliveredDir?: string;
}

interface PeepsEvent {
  type: "run_start" | "test_start" | "test_end" | "run_end";
  timestamp: number;
  testName?: string;
  status?: string;
  duration?: number;
  error?: string;
  errorStack?: string;
  /**
   * `test_end` only: which attempt this was, Playwright's `result.retry`
   * (0 for the first). Peeps reads a pass with `retry > 0` as a pass after a
   * retry, not a clean one; a server that predates the field ignores it.
   */
  retry?: number;
  /**
   * `test_end` only, when Peeps asked: a server that predates the field strips it.
   */
  footprint?: SentFootprint;
}

export const TITLE_PATH_SEPARATOR = " › ";

/** The identity Peeps keys on, from a Playwright test. */
export function identityOf(
  test: TestCase,
  rootDirAbs: string,
  rootDirRepo: string,
): { path: string; titlePath: string; pwProject: string } {
  const rel = path.relative(rootDirAbs, test.location.file).split(path.sep).join("/");
  // Only a `./` prefix is stripped: `.e2e` is a directory name, not a prefix.
  const trimmedRoot = rootDirRepo.trim();
  const root =
    trimmedRoot === "" || trimmedRoot === "." || trimmedRoot === "./"
      ? ""
      : trimmedRoot.replace(/^\.\//, "").replace(/\/+$/, "");
  const repoPath = root === "" ? rel : `${root}/${rel}`;
  // titlePath(): [root suite "", project, file, ...describes, title]
  const titles = test.titlePath().filter((t) => t !== "");
  const projectName = test.parent.project()?.name ?? "";
  const withoutFileAndProject = titles.slice(projectName ? 2 : 1);
  return {
    path: repoPath,
    titlePath: withoutFileAndProject.join(TITLE_PATH_SEPARATOR),
    pwProject: projectName,
  };
}

/**
 * A test's identity as the three sets name it, as the `--list` JSON does (`inventoryOf`): each
 * describe's title apart, an anonymous one's `""` kept, then its own; its repeat. Playwright's
 * `titlePath()` leaves an anonymous describe out, so the titles come from its describe suites.
 */
export function setIdentityOf(test: TestCase, rootDirAbs: string, rootDirRepo: string): TestIdentity {
  const id = identityOf(test, rootDirAbs, rootDirRepo);
  const titles = [test.title];
  for (let suite: Suite | undefined = test.parent; suite?.type === "describe"; suite = suite.parent) titles.unshift(suite.title);
  return { path: id.path, titlePath: titles, project: id.pwProject, repeat: test.repeatEachIndex ?? 0 };
}

/** A plan entry's key: project, path and title path joined by NUL (written as an escape, so git reads this file as text). */
export function planKey(id: { path: string; titlePath: string; pwProject: string }) {
  return `${id.pwProject}\0${id.path}\0${id.titlePath}`;
}

/**
 * Attach mode's bounds. Planning and the last flushes are all Peeps adds to the customer's
 * run, and a Peeps that hangs (none of PeepsClient's calls time out) must not hold it open.
 */

/** The recording invocation this Playwright process is (`PEEPS_INVOCATION_INDEX`, 1-based), or null outside one. */
function invocationIndex(): number | null {
  const n = Number(process.env.PEEPS_INVOCATION_INDEX);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * An attempt's window on its worker's clock (A11): its start before its fixtures, its end, its
 * status and the worker slot that ran it. Every attempt that ran against the app has one,
 * planned or not: an unplanned attempt between two planned ones bounds their isolation (A12
 * review: sol 2). Playwright's `duration` is the time charged to its timeout slots, truncated,
 * not wall time: fixture work in other slots falls outside it (A12 replay #7–#10). So the end is
 * the later of start + duration and the last step's end (each step's own wall start and
 * duration, on the same clock), never anything the worker didn't measure; the slot end is kept
 * beside it, for an end that would reach the next attempt.
 */
export function windowOf(test: Pick<TestCase, "repeatEachIndex">, result: Pick<TestResult, "status" | "startTime" | "duration" | "parallelIndex"> & { steps?: TestResult["steps"] }) {
  const start = result.startTime instanceof Date ? result.startTime.getTime() : null;
  const slotEnd = start !== null && typeof result.duration === "number" ? start + result.duration : null;
  let stepEnd = Number.NEGATIVE_INFINITY;
  const walk = (steps: ReadonlyArray<{ startTime?: unknown; duration?: unknown; steps?: unknown }> | undefined) => {
    for (const step of steps ?? []) {
      if (step.startTime instanceof Date && typeof step.duration === "number" && step.duration >= 0) stepEnd = Math.max(stepEnd, step.startTime.getTime() + step.duration);
      walk(step.steps as typeof steps);
    }
  };
  walk(result.steps as never);
  return {
    repeatEachIndex: test.repeatEachIndex,
    status: result.status,
    workerStartMs: start,
    workerEndMs: slotEnd === null ? null : Math.max(slotEnd, stepEnd),
    workerSlotEndMs: slotEnd,
    parallelIndex: typeof result.parallelIndex === "number" ? result.parallelIndex : null,
  };
}

export function physicalOf(footprint: { requests?: Array<{ path: string; method?: string; cached?: boolean }>; captured?: boolean } | undefined, result: { status: string; duration: number }, repeated: boolean, hidden: boolean): { requests: Array<{ path: string; method?: string; cached?: boolean }>; captured: boolean } {
  if (result.status === "skipped" && result.duration === 0) return { requests: [], captured: true };
  return { requests: footprint?.requests ?? [], captured: footprint?.captured === true && !repeated && !hidden };
}

export const ATTACH_PLAN_DEADLINE_MS = 60_000;
export const ATTACH_FLUSH_DEADLINE_MS = 60_000;
/** A short suite waits for its plan before it ends, so a Peeps that can't be reached costs the customer's step this much and no more. */
const ATTACH_ANNOUNCE_BUDGET_MS = 15_000;

/** PEEPS_ATTACH_DEADLINE_MS shortens both, so the tests can hang Peeps without waiting a minute. */
function attachDeadline(fallback: number): number {
  const override = Number(process.env.PEEPS_ATTACH_DEADLINE_MS);
  return Number.isFinite(override) && override > 0 ? override : fallback;
}

/** Rejects after `ms`; the timer never keeps the process alive. */
function deadline(ms: number, what: string): Promise<never> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s`)), ms).unref();
  });
}

interface AttachBatches {
  batches: Array<{ batchId: string; batchNumber: number; runs: PlanEntry[] }>;
}

export default class PeepsCiReporter implements Reporter {
  private plan: PlanFile;
  private delivery!: EventDelivery;
  private entries = new Map<string, PlanEntry>();
  private rootDirAbs = "";
  private queues = new Map<string, PeepsEvent[]>();
  private started = new Set<string>();
  /** When each attempt began, by `TestCase.id` and retry. */
  private began = new Map<string, number>();
  /** Each identity's latest attempt, planned or not (PQA-3201 A7). */
  private terminals = new Map<string, TerminalIdentity>();
  private pending: Promise<void>[] = [];
  /** Attach mode: where attach-finish looks, and the plan request in flight. */
  private readonly attachDir: string | null;
  private planned: Promise<void> | null = null;
  /** Attach mode: events that arrived before the plan did, replayed once it lands. */
  private buffered: Array<() => void> | null = null;
  private batches: Array<{ batchId: string; batchNumber: number }> = [];
  private reportDir: string | null = null;
  /** Attach mode: planning missed its deadline, so a late answer must change nothing. */
  private gaveUp = false;
  /** A narrowed run's runs whose attempt ended with a retry still to come. */
  private awaitingRetry = new Set<string>();

  constructor(options: { attachDir?: string } = {}) {
    this.attachDir = options.attachDir ?? null;
    if (this.attachDir) {
      this.plan = { peepsUrl: "", rootDir: ".", runs: [] };
      return;
    }
    const planPath = process.env.PEEPS_PLAN_FILE;
    if (!planPath) throw new Error("PEEPS_PLAN_FILE is not set");
    this.plan = JSON.parse(readFileSync(planPath, "utf8")) as PlanFile;
    this.delivery = new EventDelivery(this.plan.peepsUrl, this.plan.undeliveredDir);
    for (const entry of this.plan.runs) this.entries.set(planKey(entry), entry);
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.rootDirAbs = config.rootDir;
    // What Playwright will run, after grep, file filters and fallback, dependency projects included.
    if (this.plan?.sets) this.writeSet("effective.json", suite.allTests().map((test) => this.setIdentity(test)));
    if (this.attachDir) {
      try {
        this.reportDir = htmlReportDir(config);
        this.buffered = [];
        const planning = new AbortController();
        this.planned = Promise.race([
          this.planAttachedRun(config, suite, planning.signal),
          deadline(attachDeadline(ATTACH_PLAN_DEADLINE_MS), "planning the run with Peeps"),
        ]).then(
          () => this.replayBuffered(),
          (error: unknown) => {
            // Nothing planned: the run goes on exactly as it would without Peeps.
            this.gaveUp = true;
            this.buffered = null;
            // Its tries end here too: one Peeps took now would leave a batch no result reaches.
            planning.abort();
            console.log(`[peeps] attach: could not plan this run with Peeps; it runs unreported: ${describeError(error)}`);
          },
        );
      } catch (error) {
        console.log(`[peeps] attach: ${String(error)}`);
      }
      return;
    }
    console.log(`[peeps] reporting ${this.entries.size} planned run(s) to ${this.plan.peepsUrl}`);
  }

  // The time is taken here, not on replay, so a buffered event keeps when it happened.
  onTestBegin(test: TestCase, result?: TestResult): void {
    const at = Date.now();
    // When each attempt began: its record's window, for the isolation evidence (PQA-3201 A11).
    this.began.set(`${test.id}\0${result?.retry ?? 0}`, at);
    if (this.buffered) this.buffered.push(() => this.testBegan(test, at));
    else this.guard(() => this.testBegan(test, at));
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const at = Date.now();
    if (this.buffered) this.buffered.push(() => this.testEnded(test, result, at));
    else this.guard(() => this.testEnded(test, result, at));
  }

  private replayBuffered(): void {
    const buffered = this.buffered ?? [];
    this.buffered = null;
    for (const replay of buffered) this.guard(replay);
  }

  /** In attach mode nothing the reporter does may throw into the customer's run. */
  private guard(step: () => void): void {
    if (!this.attachDir) return step();
    try {
      step();
    } catch (error) {
      console.log(`[peeps] attach: ${String(error)}`);
    }
  }

  private async planAttachedRun(config: FullConfig, suite: Suite, signal: AbortSignal): Promise<void> {
    const env = readRunnerEnv(process.env);
    if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
    // Playwright's rootDir is a real path; the workspace may reach it through a symlink.
    let workspace = env.workspace;
    try {
      workspace = realpathSync(workspace);
    } catch {}
    const rootDir = path.relative(workspace, config.rootDir).split(path.sep).join("/") || ".";
    const tests = suite.allTests().map((t) => identityOf(t, config.rootDir, rootDir));
    const unique = [...new Map(tests.map((t) => [planKey(t), t])).values()];
    const files = [];
    for (const file of new Set(suite.allTests().map((t) => t.location.file))) {
      const bytes = await readFile(file);
      files.push({
        path: path.relative(workspace, file).split(path.sep).join("/"),
        blobSha: gitBlobSha(bytes),
        content: bytes.toString("utf8"),
      });
    }
    const peeps = new PeepsClient(env);
    // The token first, inside the announce's budget: its own tries would otherwise run past it.
    const announcing = Date.now();
    await peeps.token(AbortSignal.any([signal, AbortSignal.timeout(ATTACH_ANNOUNCE_BUDGET_MS)]));
    const response = await announceRun<AttachBatches>(
      peeps,
      { sha: env.sha, jobUrl: env.runUrl, baseUrl: process.env.BASE_URL ?? null, tests: unique, files, ...announceIdentity() },
      { budgetMs: ATTACH_ANNOUNCE_BUDGET_MS - (Date.now() - announcing), signal },
    );
    if (this.gaveUp) return;
    this.plan = { peepsUrl: env.peepsUrl, rootDir, runs: response.batches.flatMap((b) => b.runs) };
    this.delivery = new EventDelivery(env.peepsUrl, path.join(this.attachDir!, UNDELIVERED_DIR));
    for (const entry of this.plan.runs) this.entries.set(planKey(entry), entry);
    this.batches = response.batches.map((b) => ({ batchId: b.batchId, batchNumber: b.batchNumber }));
    console.log(`[peeps] attach: reporting ${this.entries.size} run(s) to ${env.peepsUrl}`);
    await this.writeAttachState();
  }

  private async writeAttachState(): Promise<void> {
    if (!this.attachDir || this.batches.length === 0) return;
    await writeFile(
      path.join(this.attachDir, "state.json"),
      JSON.stringify({ batches: this.batches, reportDir: this.reportDir }),
      { mode: 0o600 },
    );
  }

  private testBegan(test: TestCase, now: number): void {
    const entry = this.entryFor(test);
    if (!entry) return;
    this.awaitingRetry.delete(entry.runId);
    if (!this.started.has(entry.runId)) {
      this.started.add(entry.runId);
      this.enqueue(entry, { type: "run_start", timestamp: now });
    }
    this.enqueue(entry, { type: "test_start", timestamp: now, testName: test.title });
  }

  /** A test's identity as the three sets name it (`setIdentityOf`). */
  private setIdentity(test: TestCase): TestIdentity {
    return setIdentityOf(test, this.rootDirAbs, this.plan.rootDir);
  }

  /** A set, once per identity, within Peeps' bounds; past them, none is written, and the action sends none. */
  private writeSet(name: string, identities: TestIdentity[]): void {
    if (!this.plan.sets) return;
    // Past the bounds: `null`, so the action sends none rather than the other invocations' part.
    const list = bounded(identities);
    try {
      // One file per Playwright process: a server recording runs several, and the action reads them all.
      writeFileSync(path.join(this.plan.sets.dir, `${name.replace(/\.json$/, "")}-${process.pid}-${Date.now()}.json`), JSON.stringify(list), { mode: 0o600, flag: "wx" });
    } catch (error) {
      console.log(`[peeps] could not record ${name}: ${String(error)}`);
    }
  }

  /**
   * The one record of an attempt, planned or not (A4, A7, A11): its v2 footprint as today; on a
   * physical recording its requests and their capture (review Fable B11, B12); its window,
   * worker slot and identity for isolation and the three sets.
   */
  private recordAttempt(test: TestCase, result: TestResult, now: number, runId: string, footprint: ReturnType<typeof takeFootprint> | undefined, hidden: boolean): void {
    if (!this.plan.evidence) return;
    const sent = footprint
      ? sentFootprint(footprint, this.plan.footprints?.origins ?? [], { retry: result.retry, repeatEachIndex: test.repeatEachIndex, repeatEach: test.parent.project()?.repeatEach ?? 1, hiddenRequests: hidden })
      : undefined;
    const physical = this.plan.evidence.physical ? physicalOf(footprint, result, test.repeatEachIndex > 0 || (test.parent.project()?.repeatEach ?? 1) > 1, hidden) : null;
    // A planned attempt keeps v2's footprint as today; an unplanned one has none unless physical.
    const v2 = runId !== "" && sent ? { paths: sent.paths, complete: sent.complete } : null;
    const record = {
      testId: test.id,
      runId,
      ...(runId === "" ? { unplanned: true } : {}),
      retry: result.retry,
      passed: result.status === "passed",
      har: physical ? { paths: sent?.paths ?? [], complete: sent?.complete ?? false, ...physical } : v2,
      file: testFileOf(test),
      line: test.location?.line,
      beginMs: this.began.get(`${test.id}\0${result.retry}`) ?? null,
      // Its identity as the three sets name it, for the completion's isolation entries (A7).
      identity: this.setIdentity(test),
      ...windowOf(test, result),
      endMs: now,
      // Which recording invocation ran it: a setup project's test runs in every one (Fable B1).
      ...(invocationIndex() !== null ? { invocation: invocationIndex() } : {}),
    };
    // One record per Playwright process: a test that runs in several invocations leaves one in each (Fable B1).
    const name = `att-${createHash("sha256").update(test.id).digest("hex").slice(0, 16)}-${result.retry}-${process.pid}.json`;
    try {
      writeFileSync(path.join(this.plan.evidence.dir, name), JSON.stringify(record), { mode: 0o600, flag: "wx" });
    } catch (error) {
      // No record is no member: Peeps reads that test as not recorded, and runs it.
      console.log(`[peeps] could not record what this attempt ran: ${String(error)}`);
    }
  }

  private testEnded(test: TestCase, result: TestResult, now: number): void {
    // Every test Playwright ends has a terminal, planned or not: the latest attempt stands.
    if (this.plan.sets) {
      const identity = this.setIdentity(test);
      this.terminals.set(JSON.stringify(identity), terminalOf(identity, { status: result.status, retry: result.retry }, test.expectedStatus));
    }
    // Before anything else: a test Peeps didn't plan was recorded too.
    // Footprints asked, or v3's physical capture: either way the trace Peeps recorded is read, then pruned to the customer's own policy.
    const footprint = this.plan.footprints || this.plan.evidence?.physical
      ? takeFootprint(
          { attachments: result.attachments ?? [], status: result.status, retry: result.retry, expectedStatus: test.expectedStatus },
          test.parent.project()?.use ?? {},
          this.plan.footprints?.origins ?? [],
        )
      : undefined;
    const entry = this.entryFor(test);
    // An attempt Peeps never planned (a setup project, an unmatched or run-time test) still ran
    // against the app: its window lets A11 check what it left running (Fable B2), and on a
    // physical recording its requests are checked as all-routes (review sol 11). One record.
    if (!entry && this.plan.evidence) this.recordAttempt(test, result, now, "", footprint, false);
    if (!entry) {
      // An attached run Peeps never planned has said so once already; it reports nothing.
      if (this.attachDir && this.batches.length === 0) return;
      console.log(`[peeps] not planned, not reported: ${test.titlePath().join(" › ")} (${result.status})`);
      return;
    }
    // The physical requests stay local (A4's attribution): a test_end sends what it always sent.
    const sent = footprint
      ? sentFootprint(footprint, this.plan.footprints?.origins ?? [], {
          retry: result.retry,
          repeatEachIndex: test.repeatEachIndex,
          repeatEach: test.parent.project()?.repeatEach ?? 1,
          hiddenRequests: this.plan.footprints?.hiddenRequests.includes(entry.path) ?? false,
        })
      : undefined;
    if (this.plan.evidence) this.recordAttempt(test, result, now, entry.runId, footprint, this.plan.footprints?.hiddenRequests.includes(entry.path) ?? false);
    const narrowed = this.plan.narrowed === true;

    const outcome = narrowed ? narrowedOutcome(test, result) : null;
    const error = outcome ? outcome.error : result.errors[0];
    this.enqueue(entry, {
      type: "test_end",
      timestamp: now,
      testName: test.title,
      status: outcome ? outcome.status : result.status,
      duration: Math.round(result.duration),
      error: error?.message?.slice(0, 4000),
      errorStack: error?.stack?.slice(0, 8000),
      retry: result.retry,
      ...(sent ? { footprint: sent } : {}),
    });
    // Retries: only the final attempt closes the run.
    if (narrowed ? isLastAttempt(test, result) : result.retry >= test.retries || result.status === "passed") {
      this.enqueue(entry, { type: "run_end", timestamp: now });
      this.pending.push(this.flush(entry));
    } else if (narrowed) {
      this.awaitingRetry.add(entry.runId);
    }
  }

  async onEnd(): Promise<void> {
    if (this.planned) await this.planned;
    if (this.plan?.sets) this.writeSet("terminals.json", [...this.terminals.values()]);
    // The run ended first (maxFailures, a global timeout): those retries won't come.
    for (const runId of this.awaitingRetry) {
      const entry = this.plan.runs.find((r) => r.runId === runId);
      if (entry) this.enqueue(entry, { type: "run_end", timestamp: Date.now() });
    }
    for (const [runId, events] of this.queues) {
      if (events.length === 0) continue;
      const entry = this.plan.runs.find((r) => r.runId === runId);
      if (entry) this.pending.push(this.flush(entry));
    }
    const flushed = Promise.allSettled(this.pending);
    if (!this.attachDir) {
      await flushed;
      return;
    }
    await Promise.race([flushed, deadline(attachDeadline(ATTACH_FLUSH_DEADLINE_MS), "sending the results to Peeps")]).catch(
      () => this.delivery.keepInFlight("no answer before the end of the run"),
    );
  }

  private entryFor(test: TestCase): PlanEntry | null {
    return this.entries.get(planKey(identityOf(test, this.rootDirAbs, this.plan.rootDir))) ?? null;
  }

  private enqueue(entry: PlanEntry, event: PeepsEvent): void {
    const queue = this.queues.get(entry.runId) ?? [];
    queue.push(event);
    this.queues.set(entry.runId, queue);
  }

  private async flush(entry: PlanEntry): Promise<void> {
    const events = this.queues.get(entry.runId) ?? [];
    if (events.length === 0) return;
    this.queues.set(entry.runId, []);
    for (const batch of this.plan.footprints ? eventBatches(events) : [events]) {
      await this.delivery.send({ runId: entry.runId, credential: entry.credential, events: batch });
    }
  }
}

/**
 * A `test.fail()` is healthy when it fails and broken when it passes, which
 * Playwright's raw status says the other way round. Peeps stores the status it
 * is sent, so send what the attempt means. A timeout or interruption stays what it is.
 */
export function narrowedOutcome(
  test: Pick<TestCase, "expectedStatus">,
  result: Pick<TestResult, "status" | "errors">,
): { status: string; error?: { message?: string; stack?: string } } {
  if (test.expectedStatus === "failed" && result.status === "failed") return { status: "passed" };
  if (test.expectedStatus === "failed" && result.status === "passed") {
    return { status: "failed", error: { message: "Expected to fail, but passed." } };
  }
  return { status: result.status, error: result.errors[0] };
}

/**
 * Playwright retries only an attempt that did not end as expected, so one that
 * did is the last, including a `test.skip()` with retries left. Not in a serial
 * group: any later failure runs the whole group again, whatever this attempt did.
 * An interrupted attempt is never retried: the run is stopping. `onEnd` closes
 * any other attempt no retry followed.
 */
export function isLastAttempt(
  test: Pick<TestCase, "expectedStatus" | "retries" | "parent">,
  result: Pick<TestResult, "status" | "retry">,
): boolean {
  if (result.retry >= test.retries || result.status === "interrupted") return true;
  return result.status === test.expectedStatus && !inSerialGroup(test);
}

/** No public API says this; without the field the test reads as not serial. */
function inSerialGroup(test: Pick<TestCase, "parent">): boolean {
  for (let suite: Suite | undefined = test.parent; suite; suite = suite.parent) {
    if ((suite as Suite & { _parallelMode?: string })._parallelMode === "serial") return true;
  }
  return false;
}

/**
 * Where the run's HTML report lands, in Playwright's own order (its html reporter): the
 * PLAYWRIGHT_HTML_OUTPUT_DIR / PLAYWRIGHT_HTML_REPORT override, else the reporter's
 * `outputFolder` against the config's directory, else `playwright-report` beside the nearest
 * package.json (or the working directory). Null without an html reporter.
 */
export function htmlReportDir(config: FullConfig): string | null {
  const html = config.reporter.find(([name]) => name === "html");
  if (!html) return null;
  const fromEnv = process.env.PLAYWRIGHT_HTML_OUTPUT_DIR || process.env.PLAYWRIGHT_HTML_REPORT;
  if (fromEnv) return path.resolve(fromEnv);
  const configDir = config.configFile ? path.dirname(config.configFile) : config.rootDir;
  const options = (html[1] ?? {}) as { outputFolder?: string };
  if (options.outputFolder) return path.resolve(configDir, options.outputFolder);
  for (let dir = configDir; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "package.json"))) return path.join(dir, "playwright-report");
    if (path.dirname(dir) === dir) return path.resolve("playwright-report");
  }
}
