/**
 * `peeps report`: run this workflow's Playwright tests and stream the results
 * to Peeps. Steps: list the tests, ask Peeps for a plan (one run per test it
 * knows, with a credential each), run Playwright with the Peeps reporter and
 * an HTML report attached, upload the report (traces, screenshots, videos live
 * in its `data/` folder) to the batch, then tell Peeps the job is done.
 *
 * `peeps run` (Peeps-dispatched) is the same with the test selection coming
 * from Peeps instead of from Playwright's list; it reuses everything below.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { prepareCaptureConfig } from "./capture-config";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Closing } from "./closing";
import { describeError } from "./delivery";
import type { AppInput, RunnerEnv } from "./env";
import { listTests, specFilePayload, specFilesOf, testFilesOf, type PlaywrightList, type PlaywrightSuite } from "./inventory";
import {
  answeredNarrowed,
  exactGrepFor,
  isNarrowed,
  MAX_GREP_BYTES,
  selectionDifference,
  unshardedRepeats,
  withReporterTitles,
  type GrepTarget,
} from "./narrow";
import { PeepsHttpError, type PeepsClient } from "./peeps";
import { workspaceTestSources } from "./footprint/test-sources";
import type { AttemptFile } from "./evidence/browser/worker";
import { prepareImpact, type HarnessJob, type PreparedImpact, type PreparedProject } from "./evidence/job";
import { RECORDING_CODEC_VERSION } from "./evidence/codec";
import { attribute, attributionInputOf, attributionLines } from "./evidence/server/attribution";
import type { FootprintsV3Input } from "./evidence/recording";
import type { TestBound } from "./evidence/server/bound-types";
import type { TestBoundResult } from "./footprint/test-bound";
import { runBundled } from "./reach/process";
import { hostsOf } from "./reach/adapters/hosts";
import { coverageConflictIn } from "./evidence/browser/conflict";
import { firstAttempts, membersOf, type AttemptRecord, type ContextMarker, type ServerEvidence } from "./evidence/members";
import { collectTables } from "./evidence/pg/collector";
import { openScratch } from "./evidence/scratch";
import { FILES_PER_RUN, recordServer, runAmbient, specFilter, type AmbientRun } from "./evidence/server/record";
import { runInvocation } from "./evidence/server/lifecycle";
import { attemptIsolation, confinedBy, isolationNeeded, ownedCleanly, resetIsTotal, resetNotTotalWhy, windowsOf, type AttemptEvidence } from "./evidence/server/isolation";
import type { RouteState } from "./evidence/server/bound-types";
import { workspaceContracts, workspaceFixtureFacts } from "./evidence/server/reset-route";
import { composeV3Parts } from "./evidence/compose-v3";
import {
  announceSetsOf,
  bounded,
  legGate,
  namedLegCodec,
  type matrixLegOf,
  testedTreeSha,
  boundedIsolation,
  completionFields,
  filterOf,
  identityKey,
  inventoryOf,
  mergeSets,
  withinWireCap,
  type IsolationEntry,
  type TerminalIdentity,
  type TestIdentity,
} from "./three-sets";
import { peepsTransport, uploadEvidence } from "./evidence/upload";
import { computeReach } from "./reach";
import { localRepository } from "./reach/git";
import { announceFieldsOf, negotiateTargetedRuns } from "./reach/preflight";
import { maskedCopy } from "./mask-artifacts";
import type { PlanFile } from "./reporter";
import { announceIdentity, announceRun } from "./setup-calls";

export interface PlannedTest {
  path: string;
  titlePath: string;
  pwProject: string;
}

/** Files larger than this are skipped with a note; the report itself stays usable. */
const MAX_UPLOAD_BYTES = 128 * 1024 * 1024;

/** A narrowed run's retries when the customer's config leaves them unset. */
const NARROWED_DEFAULT_RETRIES = 1;

/** Flatten Playwright's list into the identities Peeps keys on. */
export function plannedTestsOf(list: PlaywrightList, rootDir: string): PlannedTest[] {
  return listedTestsOf(list, rootDir).map(({ path, titlePath, pwProject }) => ({ path, titlePath, pwProject }));
}

/** Each test of Playwright's list: its identity, and what `exactGrepFor` needs beside it. */
export function listedTestsOf(list: PlaywrightList, rootDir: string): Array<PlannedTest & GrepTarget> {
  const out: Array<PlannedTest & GrepTarget> = [];
  // Only a `./` prefix is stripped: `.e2e` is a directory name, not a prefix.
  const trimmed = rootDir.trim();
  const root =
    trimmed === "" || trimmed === "." || trimmed === "./"
      ? ""
      : trimmed.replace(/^\.\//, "").replace(/\/+$/, "");
  const walk = (suite: PlaywrightSuite, titles: string[], isFile: boolean) => {
    const next = isFile ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      const file = spec.file.replace(/^\.\//, "");
      const specPath = root === "" ? file : `${root}/${file}`;
      const projects = ((spec as { tests?: Array<{ projectName?: string }> }).tests ?? []).map(
        (t) => t.projectName ?? "",
      );
      for (const pwProject of projects.length ? [...new Set(projects)] : [""]) {
        const specTitles = [...next, spec.title];
        // Playwright's JSON strips each tag's `@`.
        const tags = (spec.tags ?? []).map((tag) => `@${tag}`);
        out.push({ path: specPath, titlePath: specTitles.join(" › "), pwProject, file, titles: specTitles, tags });
      }
    }
    for (const child of suite.suites ?? []) walk(child, next, false);
  };
  for (const suite of list.suites) walk(suite, [], true);
  return out;
}

interface BatchResponse {
  batches: Array<{
    projectId: string;
    batchId: string;
    batchNumber: number;
    runs: PlanFile["runs"];
    unmatched: PlannedTest[];
    /** Peeps cut this batch to the pull request's smoke tests; absent otherwise. */
    narrowed?: boolean;
    /** Record each test's footprint on this run, and the further origins that count as the application's. */
    collectFootprints?: boolean;
    footprintOrigins?: string[];
  }>;
  failures?: unknown[];
}

/** What this job really ran, for a job that sent a reach: Peeps reads `full` as not narrowed. */
export interface Executed {
  mode: "targeted" | "full";
  tests: number;
}

/**
 * How this job runs its tests, for the harness digests (PQA-3201 A2, BUILD-PLAN §2.1): the
 * app start, the environment the tests see, the suite's config, fixtures and setup, and what
 * the `--list` resolved. A job can't see its matrix values, only its leg (`GITHUB_JOB`).
 */
/** Playwright's webServer command when there is exactly one, run in the config's own directory: else null. */
function singleWebServer(webServer: unknown): string | null {
  if (typeof webServer !== "object" || webServer === null || Array.isArray(webServer)) return null;
  const { command, cwd } = webServer as { command?: unknown; cwd?: unknown };
  return typeof command === "string" && cwd === undefined ? command : null;
}

export function harnessJobOf(env: RunnerEnv, list: PlaywrightList, rootDirAbs: string, specFiles: string[]): HarnessJob {
  const abs = (file: string) => path.resolve(rootDirAbs, file);
  const projects = list.config.projects ?? [];
  const hooks = list.config.globalSetups && list.config.globalTeardowns ? [...list.config.globalSetups, ...list.config.globalTeardowns] : null;
  return {
    appStart: env.app ? { start: env.app.start, readyUrl: env.app.readyUrl } : null,
    webServer: singleWebServer(list.config.webServer),
    webServerDir: list.config.configFile ? path.dirname(abs(list.config.configFile)) : null,
    extraEnv: [],
    env: { ...process.env, CI: "1" },
    // Absolute: the job makes them relative to the repository's root, wherever the workspace sits (review opus #6).
    suite: {
      config: list.config.configFile ? abs(list.config.configFile) : null,
      specs: specFiles.map((file) => path.resolve(env.workspace, file)),
      globalSetups: (hooks ?? [list.config.globalSetup ?? [], list.config.globalTeardown ?? []].flat()).map(abs),
    },
    hooksUnreadable: hooks === null,
    projects: projects.length > 0 ? projects.map((p) => ({ name: p.name, dependencies: p.dependencies, use: p.use })) : undefined,
    workers: list.config.workers,
    retries: projects.every((p) => typeof p.retries === "number") && projects.length > 0 ? projects.map((p) => ({ project: p.name, retries: p.retries! })) : undefined,
    matrix: { leg: process.env.GITHUB_JOB ?? "", values: null },
  };
}

export async function runReport(
  env: RunnerEnv,
  peeps: PeepsClient,
  options: {
    /** The job's leg inputs, taken by main before anything spawns (`takeMatrixLeg`): required, so no caller reads an environment they're gone from. */
    matrixLeg: ReturnType<typeof matrixLegOf>;
    /** Seams for the A13 wiring test: the negotiation and the fingerprint (`prepareImpact`). */
    negotiate?: typeof negotiateTargetedRuns;
    prepareImpact?: typeof prepareImpact;
  },
): Promise<void> {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const list = await listTests(env);
  const rootDirAbs = list.config.rootDir ?? env.workingDirectory;
  const rootDir = path.relative(env.workspace, rootDirAbs).split(path.sep).join("/") || ".";
  const tests = plannedTestsOf(list, rootDir);
  console.log(`[peeps] report: ${tests.length} tests at ${env.sha.slice(0, 7)} (${env.ref ?? "?"})`);

  const jobUrl = env.runUrl;
  // The spec sources travel with the plan request so a run on a branch pins
  // the blob that executes here, not the default branch's mirror.
  const files = await specFilePayload(env, list);
  const specFiles = specFilesOf(list).map((file) => path.relative(env.workspace, path.join(rootDirAbs, file)).split(path.sep).join("/"));
  const started = Date.now();
  // A13: which matrix entry this job is; one the action can't tell apart runs as version 2.
  const matrixLeg = options.matrixLeg;
  const negotiated = legGate(await (options.negotiate ?? negotiateTargetedRuns)(env, peeps), matrixLeg.ambiguous, (line) => console.log(`[peeps] ${line}`));
  const computed = negotiated.scan ? await computeReach(env, { specFiles }) : undefined;
  if (computed) console.log(`[peeps] reach in ${Date.now() - started} ms: ${computed.global ? `everything (${computed.why})` : `${computed.surfaces.length} surface(s)`}`);
  // The negotiated codec (the highest a project's Peeps reads and this action writes): version 3
  // sends the three sets (A7) and collects per-attempt isolation evidence (A11).
  let codecVersion = Math.max(0, ...(negotiated.collect ?? []).map((c) => c.codecVersion));
  // A config that shards lists its own shard: the announce's tests stay that shard's, Peeps
  // plans from them, and a targeted run's selection isn't sharded again (`selectionArgs`).
  const sharded = filterOf(list.config).length > 0;
  // Every test the repository's own config discovers, unfiltered (its shard lifted); past Peeps' bounds, none.
  const whole = codecVersion < 3 ? null : sharded ? await wholeList(env) : list;
  let setsFields = announceSetsOf({ codecVersion, list, whole, rootDir, leg: null });
  if (codecVersion >= 3 && !setsFields.inventory) console.log("[peeps] not sending the test inventory: it couldn't be listed whole, or it is past what Peeps reads");
  // Only when Peeps asked: the head build's fingerprint, whose receipt the announce cites.
  // The ambient run (its reset, start, global setup and stop) runs beside the fingerprint and the announce.
  // The fingerprint reads `.next`, so the early ambient app waits for it (its reset needn't).
  let fingerprinted!: () => void;
  const fingerprintRead = new Promise<void>((resolve) => (fingerprinted = resolve));
  const earlyAmbient = negotiated.collect ? startEarlyAmbient(env, negotiated.collect, list, fingerprintRead) : undefined;
  try {
    let impact = negotiated.collect
      ? await (options.prepareImpact ?? prepareImpact)({
          appDir: env.workingDirectory,
          sha: env.sha,
          eventName: env.eventName,
          leg: process.env.GITHUB_JOB ?? "",
          collect: negotiated.collect,
          repository: await localRepository(env.workspace),
          transport: peepsTransport(env.peepsUrl, () => peeps.token()),
          harness: harnessJobOf(env, list, rootDirAbs, specFiles),
          legParts: { job: process.env.GITHUB_JOB ?? "", platform: process.platform, arch: process.arch, node: process.versions.node, shard: list.config.shard, ...matrixLeg.parts },
        })
      : null;
    fingerprinted();
    // The leg Peeps groups this job's attempts by, and the recording's upload label at version 3:
    // from every project's harness digests, taken before any upload, or none (review sol 12).
    const leg = impact?.leg ?? null;
    // A13 review (sol 5): version 3's fields go up only with a leg they name; with none, the job announces as version 2.
    const named = namedLegCodec(codecVersion, leg);
    if (named.log) console.log(`[peeps] ${named.log}`);
    if (named.codecVersion !== codecVersion) {
      codecVersion = named.codecVersion;
      setsFields = announceSetsOf({ codecVersion, list, whole, rootDir, leg: null });
    }
    const treeSha = codecVersion >= 3 ? await testedTreeSha((await localRepository(env.workspace)).git, env.sha) : null;
    const announce = {
      sha: env.sha,
      jobUrl,
      baseUrl: process.env.BASE_URL ?? null,
      tests,
      files,
      ...announceFieldsOf(negotiated),
      ...setsFields,
      // The leg whenever there is one: the fingerprint went up under it, so the exact base finds it (Fable N11).
      ...(codecVersion >= 3 && leg ? { leg } : {}),
      // The tested tree, for S3b (review sol 15).
      ...(treeSha ? { treeSha } : {}),
      ...announceIdentity(),
    };
    let reach = computed;
    // Past Peeps' wire cap, the three sets' fields go, never the announce: they go together, as `announceSetsOf` says.
    let saidTooLarge = false;
    const sized = <T extends object>(body: T) => {
      const fit = withinWireCap(body, [["inventory", "filter"]]);
      if (fit.dropped.length > 0 && !saidTooLarge) console.log("[peeps] not sending the test inventory: the announce would be past what Peeps takes in one request");
      saidTooLarge ||= fit.dropped.length > 0;
      return fit.body;
    };
    let response: BatchResponse;
    try {
      response = await announceRun<BatchResponse>(peeps, sized({ ...announce, ...(reach ? { reach } : {}), ...(impact ? { impact: { receipts: impact.projects.slice(0, MAX_RECEIPTS).map(({ receipt }) => receipt) } } : {}) }));
    } catch (error) {
      // A reach or an impact receipt the server won't take costs that run its narrowing and recording, never the job.
      if ((!reach && !impact) || !(error instanceof PeepsHttpError) || error.status >= 500 || error.status === 401 || error.status === 403) throw error;
      console.log(`[peeps] Peeps refused what this ${reach ? "pull request reaches" : "job recorded"} (${error.status}), so everything runs and nothing is recorded`);
      reach = undefined;
      impact = null;
      response = await announceRun<BatchResponse>(peeps, sized(announce));
    }
    // Each project Peeps took a receipt for: its footprints follow after the run, under its own batch, for its runs.
    const recorded = impact?.projects
      .slice(0, MAX_RECEIPTS)
      .map((project) => ({ project, batch: response.batches.find((b) => b.projectId === project.projectId) }))
      .filter((p): p is { project: PreparedProject; batch: BatchResponse["batches"][number] } => p.batch !== undefined)
      .map(({ project, batch }) => ({ ...project, batchId: batch.batchId, runIds: batch.runs.map((run) => run.runId) }));
    // Fail safe: a suite that may run precise coverage itself resets ours (see `conflict.ts`).
    const conflict = recorded?.some((p) => p.collect.coverage) ? await coverageConflictIn([rootDirAbs, env.workingDirectory]) : null;
    if (conflict) console.log(`[peeps] not recording browser coverage: ${conflict}`);
    const planned = recorded && recorded.length > 0 ? serverPlanOf(env, recorded, rootDirAbs, testFilesOf(list), list.config.shard, shardHoldsWholeFiles(list, whole, rootDir)) : null;
    // The ambient run already started beside the fingerprint: this recording's, or one to finish first.
    const server = planned && earlyAmbient ? { ...planned, ambient: earlyAmbient } : planned;
    if (earlyAmbient && !server) await earlyAmbient;
    // PQA-3201 A4: the tests' bounds, read now, from the tracked tree as it is before any test
    // runs (review sol 13), and only when some project reads v3 and this action writes it.
    const wantsV3 = (recorded ?? []).some((p) => Math.min(p.collect.codecVersion, RECORDING_CODEC_VERSION) >= 3);
    // A12: the contract files, the reset route and each spec's direct effects, read beside the bounds, before any test runs (review sol 4).
    const [read, contracts] = await Promise.all([boundsBeforeTests(wantsV3, () => boundsOf(env, specFiles, list)), wantsV3 ? workspaceContracts(env.workspace, specFiles) : Promise.resolve(null)]);
    const bounds = read ? Promise.resolve(read.bounds) : undefined;
    // A12: what the v3 footprints need beside the bounds: the whole inventory, the route states, the resolved workers, the contracts.
    const v3: RecordingV3Context | undefined = bounds ? { inventory: whole ? bounded(inventoryOf(whole, rootDir)) : null, states: impact?.states ?? null, workers: list.config.workers ?? null, contracts } : undefined;
    const recording = impact && recorded && recorded.length > 0 ? { impact: { fingerprint: impact.fingerprint, projects: recorded, coverage: conflict === null, ...(server ? { server } : {}), ...(bounds ? { bounds } : {}), ...(v3 ? { v3 } : {}) } } : {};
    const runs = response.batches.flatMap((b) => b.runs);
    const unmatched = response.batches.flatMap((b) => b.unmatched);
    console.log(
      `[peeps] planned ${runs.length} run(s) in ${response.batches.length} batch(es); ${unmatched.length} test(s) unknown to Peeps`,
    );
    for (const u of unmatched.slice(0, 10)) console.log(`[peeps]   unknown: ${u.path} › ${u.titlePath}`);

    const batches = response.batches.map((b) => ({ batchId: b.batchId, batchNumber: b.batchNumber }));
    // Each batch's tests, for its share of the effective plan and the terminals (version 3 only).
    const sets = codecVersion >= 3 ? response.batches.map((b) => ({ batchId: b.batchId, tests: [...b.runs, ...b.unmatched] })) : undefined;
    let footprints: { origins: string[]; hiddenRequests: string[]; record: boolean } | undefined;
    // Only a server that negotiated the protocol is trusted to ask: an older one's request isn't recorded.
    if (negotiated.protocol && response.batches.some((b) => b.collectFootprints === true)) {
      const globalSetups = [list.config.globalSetup ?? []].flat().map((file) => path.relative(env.workspace, path.resolve(rootDirAbs, file)).split(path.sep).join("/"));
      const sources = await workspaceTestSources(env.workspace, specFiles, globalSetups);
      for (const { file, why } of sources.reasons.slice(0, 5)) console.log(`[peeps] not recording footprints: ${file}: ${why}`);
      if (sources.reasons.length > 0) console.log("[peeps] so every test here reads unknown, and always runs");
      footprints = { origins: response.batches.flatMap((b) => b.footprintOrigins ?? []), hiddenRequests: sources.hiddenRequests, record: sources.reasons.length === 0 };
    }
    // The reporter's own titles for each run: an anonymous describe's empty title is dropped there.
    const listed = listedTestsOf(list, rootDir);
    const reporterRuns = withReporterTitles(runs, listed);
    if (!answeredNarrowed(response)) {
      await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, footprints, executed: reach && { mode: "full", tests: tests.length } });
      return;
    }
    if (!isNarrowed(response)) {
      console.log("[peeps] not narrowing, running the full suite: Peeps did not narrow every project's batch");
      await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, ranFullSuite: true, executed: reach && { mode: "full", tests: tests.length } });
      return;
    }
    // An unmatched test has no run to report to, but it is still attempted.
    const selected = [...runs, ...unmatched];
    if (selected.length === 0) {
      console.log("[peeps] narrowed to 0 test(s) for this pull request");
      // Never start Playwright without a selection: with none it runs the whole suite.
      await completeBatches(peeps, batches, reach && { mode: "targeted", tests: 0 }, sets);
      return;
    }
    const grep = await verifiedGrep(env, selected, listed, rootDir, sharded ? list : null);
    if (grep === null) {
      await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, ranFullSuite: true, executed: reach && { mode: "full", tests: tests.length } });
      return;
    }
    console.log(`[peeps] narrowed to ${selected.length} test(s) for this pull request`);
    const workers = typeof (list.config as { workers?: unknown }).workers === "number" ? ((list.config as { workers: number }).workers) : null;
    await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, selection: { files: [], grep, ...(sharded ? { unshard: true } : {}) }, narrowed: true, executed: reach && { mode: "targeted", tests: selected.length }, isolation: { codecVersion, workers, specFiles, states: impact?.states ?? null, allTests: tests.length } });
  } finally {
    fingerprinted();
    // Whatever ended this, the early ambient run's app stops before the job goes on.
    await earlyAmbient;
  }
}

const named = (tests: Array<{ path: string; titlePath: string }>) =>
  tests.slice(0, 10).map((test) => `${test.path} › ${test.titlePath}`).join("; ");

/** Each test of a list once per repeat, under the announce's identity. */
const instancesOf = (list: PlaywrightList, rootDir: string): PlannedTest[] =>
  inventoryOf(list, rootDir).map((test) => ({ path: test.path, titlePath: test.titlePath.join(" › "), pwProject: test.project }));

/**
 * The grep that runs exactly the selected tests, or null when the run must fall
 * back to the full suite, having said why. Playwright itself lists what the grep
 * selects, which answers for anything `exactGrepFor` can't see: what a tag holds,
 * how this Playwright builds the title it matches, a command too long for npx's shell.
 */
export async function verifiedGrep(
  env: RunnerEnv,
  selected: PlannedTest[],
  listed: Array<PlannedTest & GrepTarget>,
  rootDir: string,
  /** The config shards: this job's own `--list`. The grep's list lifts the shard, as the run will (`selectionArgs`). */
  own: PlaywrightList | null = null,
): Promise<string | null> {
  const fallBack = (why: string) => {
    console.log(`[peeps] not narrowing, running the full suite: ${why}`);
    return null;
  };
  const unlisted = selectionDifference(selected, listed).missing;
  if (unlisted.length > 0) {
    return fallBack(`${unlisted.length} selected test(s) not in Playwright's list: ${named(unlisted)}`);
  }
  const grep = exactGrepFor(selected, listed);
  const bytes = Buffer.byteLength(grep);
  if (bytes > MAX_GREP_BYTES) return fallBack(`its grep is ${bytes} bytes, over the limit of ${MAX_GREP_BYTES}`);
  let foundList: PlaywrightList;
  try {
    // `--no-deps`: otherwise a dependency project is listed whole, whatever the grep says. The run keeps its dependencies.
    foundList = await listTests(env, [...(own ? [UNSHARD] : []), "--grep", grep, "--no-deps"]);
  } catch (error) {
    // Its stderr, if it got that far: the error's own message repeats the whole command.
    const why = (error as { stderr?: string }).stderr || String(error);
    return fallBack(`Playwright could not list the grep's tests: ${why.slice(0, 500)}`);
  }
  const { missing, extra } = selectionDifference(selected, listedTestsOf(foundList, rootDir));
  if (missing.length > 0) return fallBack(`${missing.length} test(s) not selected by its grep: ${named(missing)}`);
  if (extra.length > 0) return fallBack(`${extra.length} other test(s) also selected by its grep: ${named(extra)}`);
  // Unsharded, the grep would also run another shard's repeats of a selected test.
  const repeated = own ? unshardedRepeats(selected, instancesOf(own, rootDir), instancesOf(foundList, rootDir)) : [];
  if (repeated.length > 0) return fallBack(`${repeated.length} selected test(s) repeat, and the config's shards may split their repeats: ${named(repeated)}`);
  return grep;
}

export async function completeBatches(peeps: PeepsClient, batches: Array<{ batchId: string }>, executed?: Executed, sets?: unknown[]): Promise<void> {
  const closing = new Closing(peeps);
  for (const b of batches) {
    try {
      // Nothing ran: the effective plan and the terminals are empty (version 3).
      await closing.complete(b.batchId, { reportUploaded: false, ...(executed ? { executed } : {}), ...(sets ? { effective: [], terminals: [] } : {}) });
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
}

/**
 * Shared tail of `report` and `run`: write the plan, run Playwright with the
 * Peeps reporter and an HTML report, upload the report, close the batches.
 * `selection` narrows Playwright to the planned tests (`run` mode and a narrowed `report`).
 */
export async function executeAndReport(
  env: RunnerEnv,
  peeps: PeepsClient,
  input: {
    rootDir: string;
    runs: PlanFile["runs"];
    batches: Array<{ batchId: string; batchNumber: number }>;
    selection?: Selection;
    /** Run mode: the Peeps environment's variables (`environment.ts`). */
    extraEnv?: Record<string, string>;
    /** Peeps narrowed this pull request run (`narrow.ts`). */
    narrowed?: boolean;
    /** Peeps answered narrowed, and this run fell back: each batch's `complete` says so. */
    ranFullSuite?: boolean;
    /** Peeps asked for each test's footprint on this run (`footprint.ts`). */
    footprints?: NonNullable<PlanFile["footprints"]> & { record: boolean };
    /** This job sent a reach: each batch's `complete` says what it ran. */
    executed?: Executed;
    /** Peeps took this job's fingerprint: record what its tests ran (`evidence/`), per project. */
    impact?: { fingerprint: PreparedImpact["fingerprint"]; projects: RecordedProject[]; coverage: boolean; server?: ServerPlan; bounds?: Promise<TestBounds | null>; v3?: RecordingV3Context };
    /** Version 3 (A7): each batch's tests, so its completion carries its share of the effective plan and the terminals. */
    sets?: Array<{ batchId: string; tests: Array<{ path: string; titlePath: string; pwProject: string }> }>;
    /** A targeted run's per-attempt isolation evidence (A11): the negotiated codec, the resolved workers, the spec files (workspace-relative). */
    isolation?: { codecVersion: number; workers: number | null; specFiles: string[]; states?: Array<{ route: string } & RouteState> | null; /** Every test, for a fallback that runs them all. */ allTests?: number };
  },
): Promise<void> {
  const scratch = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-"));
  const planFile = path.join(scratch, "plan.json");
  const reportDir = path.join(scratch, "report");
  const undeliveredDir = path.join(scratch, "undelivered");
  // A targeted run on codec 3 with the app given starts the app itself, with the request log only,
  // so each attempt's reset, teardown and leftover work can be checked (PQA-3201 A11).
  const wantsIsolation =
    env.app && input.isolation && isolationNeeded({ codecVersion: input.isolation.codecVersion, appGiven: true, targeted: input.selection !== undefined && input.narrowed === true, ranFullSuite: input.ranFullSuite === true }) ? { app: env.app, ...input.isolation } : null;
  // Decided before the plan is written: Playwright's webServer can't be lifted, so the action can't
  // own the app, and running the selection on the original config could start a second app. It
  // runs everything, as the grep fallback does: not narrowed, the config's own retries (sol 7, Fable N8).
  const notOwned = wantsIsolation !== null && !(await ownable(env));
  if (notOwned) console.log("[peeps] running every test: the action couldn't take Playwright's webServer over, so the selection can't be checked");
  const isolating = notOwned ? null : wantsIsolation;
  const narrowed = input.narrowed === true && !notOwned;
  const plan: PlanFile = { peepsUrl: env.peepsUrl, rootDir: input.rootDir, runs: input.runs, undeliveredDir };
  if (narrowed) plan.narrowed = true;
  if (input.footprints) plan.footprints = { origins: input.footprints.origins, hiddenRequests: input.footprints.hiddenRequests };
  const evidence = input.impact || isolating ? await openScratch(process.env.RUNNER_TEMP ?? tmpdir()).catch(() => null) : null;
  if (evidence) plan.evidence = { dir: evidence.dir, ...(input.impact?.bounds ? { physical: true } : {}) };
  const physical = plan.evidence?.physical === true;
  const setsDir = input.sets ? path.join(scratch, "sets") : null;
  if (setsDir) {
    await mkdir(setsDir, { recursive: true, mode: 0o700 });
    plan.sets = { dir: setsDir };
  }
  let isolationEntries: IsolationEntry[] | null = null;
  // How many Playwright processes run with the Peeps reporter, each writing its own sets: one, or one per recording invocation.
  let invocations = 1;
  await writeFile(planFile, JSON.stringify(plan), { mode: 0o600 });

  let exitCode: number;
  // A targeted run whose app the action couldn't own ran everything instead (sol 7).
  let ranFullSuite = input.ranFullSuite === true || notOwned;
  // What the completion says ran: a fallback to everything says so, as the grep fallback does (Fable N8).
  let executed = notOwned && input.executed && input.isolation?.allTests !== undefined ? { mode: "full" as const, tests: input.isolation.allTests } : input.executed;
  const fullRun = () => {
    ranFullSuite = true;
    if (executed && input.isolation?.allTests !== undefined) executed = { mode: "full", tests: input.isolation.allTests };
  };
  try {
    const coverage = evidence && input.impact?.coverage && input.impact.projects.some((p) => p.collect.coverage) ? { worker: path.join(__dirname, "evidence-worker.js"), dir: evidence.dir } : undefined;
    const plan = input.impact?.server;
    let server: ServerEvidence | undefined;
    // An ambient run started early owns the app until it ends: nothing else runs before.
    const ambient = plan?.ambient ? await plan.ambient : null;
    const ambientFailed = plan?.ambient !== undefined && ambient === null;
    // Only beside browser coverage, which a suite running precise coverage itself refuses (`conflict.ts`).
    if (evidence && plan && !input.selection && coverage !== undefined && !ambientFailed) {
      // Runs of FILES_PER_RUN test files, each with the app to itself (PQA-3201 PR 3).
      const blobDir = path.join(scratch, "blobs");
      invocations = 0;
      const recorded = await recordServer({
        app: { ...plan.app, cwd: env.workingDirectory, env: { ...process.env, ...input.extraEnv, CI: "1" } },
        specs: plan.specs,
        preload: realOr(path.join(__dirname, "evidence-preload.js")),
        coverageDir: path.join(scratch, "server-coverage"),
        scripts: input.impact!.fingerprint.scripts,
        sources: new Set(input.impact!.fingerprint.files.values()),
        tracked: plan.tracked,
        nextDir: plan.nextDir,
        ...(ambient ? { ambient: Promise.resolve(ambient) } : {}),
        runTests: (files, index) => {
          // The ambient invocation runs without the Peeps reporter, and writes no sets.
          if (files !== null) invocations += 1;
          return runPlaywright(env, planFile, reportDir, undefined, { ...input.extraEnv, PEEPS_INVOCATION: files === null ? "ambient" : "spec", ...(files === null ? {} : { PEEPS_INVOCATION_INDEX: String(index) }) }, input.narrowed, input.footprints?.record === true, coverage, { files, blobFile: files === null ? null : path.join(blobDir, `report-${index}.zip`), ...(plan.unshard ? { unshard: true } : {}) }, false, physical);
        },
        // Every attempt: an unplanned one is in its invocation's tests (attribution checks its requests as all-routes; its window bounds isolation), but holds no server footprint.
        attempts: () => (evidence.read("att-") as AttemptRecord[]).map((record) => ({ testId: record.testId, file: typeof record.file === "string" ? realOr(record.file) : null, ...(record.unplanned ? { unplanned: true } : {}) })),
      });
      exitCode = recorded.exitCode;
      server = recorded.server;
      await mergeReports(env, blobDir, reportDir);
    } else if (isolating && evidence) {
      let run: Awaited<ReturnType<typeof runInvocation>> | null = null;
      try {
        run = await runInvocation(
          { ...isolating.app, cwd: env.workingDirectory, env: { ...process.env, ...input.extraEnv, CI: "1" } },
          { dir: path.join(scratch, "requests"), preload: realOr(path.join(__dirname, "evidence-preload.js")), kind: "targeted", coverage: false, probe: true },
          () => runPlaywright(env, planFile, reportDir, input.selection, input.extraEnv, input.narrowed, input.footprints?.record === true, coverage, undefined, true),
        );
      } catch (error) {
        if (!(error instanceof AppNotOwned)) throw error;
        // The wrapper failed after the app started (it built a moment ago): the app is stopped; run everything.
        console.log("[peeps] running every test: the action couldn't take Playwright's webServer over, so the selection can't be checked");
        fullRun();
      }
      // A full run with today's semantics: not narrowed, the config's own retries.
      if (!run) exitCode = await runPlaywright(env, planFile, reportDir, undefined, input.extraEnv, false, input.footprints?.record === true, coverage);
      else exitCode = run.exitCode;
      const problems = run ? run.coverage?.problems ?? ["unread"] : ["not_owned"];
      // A log from an app the action can't prove it owned proves nothing.
      const requests = run && ownedCleanly(problems) ? run.coverage?.requests : undefined;
      const facts = await workspaceFixtureFacts(env.workspace, isolating.specFiles);
      const attempts = windowsOf(evidence.read("att-") as AttemptRecord[]);
      // Held for the completion call, which carries them (A7).
      const records = evidence.read("att-") as AttemptRecord[];
      // The reset route's own head state proves it a total reset; the fixture proves its teardown.
      const isolation: AttemptEvidence[] = requests ? attemptIsolation(attempts, requests, { resetPath: facts.resetPath, workers: isolating.workers, resetIsTotal: resetIsTotal(isolating.states, facts.resetPath), teardownProven: facts.teardownProven, confined: confinedBy(isolating.states) }) : [];
      // On the completion call (A7): each attempt by its identity, the reporter's record names it.
      const identityOf = new Map(records.flatMap((r) => (r.identity ? [[r.testId, r.identity] as const] : [])));
      isolationEntries = isolation.flatMap((a) => {
        const identity = identityOf.get(a.testId);
        return identity ? [{ ...identity, retry: a.retry, flags: [...a.flags] }] : [];
      });
      const whole = isolation.filter((a) => a.flags.length === 4).length;
      console.log(`[peeps] isolation: ${isolation.length} attempt(s), ${whole} with every bit${facts.resetPath ? ` (reset ${facts.resetPath}${isolating.states ? (resetIsTotal(isolating.states, facts.resetPath) ? "" : `, not proven a total reset: ${resetNotTotalWhy(isolating.states, facts.resetPath)}`) : ", no route states to prove it a total reset, so no bits"})` : ", no reset route found"}${facts.teardownProven ? "" : "; the fixture's teardown isn't proven"}${isolating.workers === 1 ? "" : "; more than one worker, so no bits"}${requests && requests.state !== "ok" ? `; request log ${requests.state}` : ""}${ownedCleanly(problems) ? "" : `; the app wasn't the action's alone (${problems.join(", ")}), so no bits`}`);
    } else {
      // An app the action couldn't own runs everything (`notOwned`).
      exitCode = await runPlaywright(env, planFile, reportDir, notOwned ? undefined : input.selection, input.extraEnv, narrowed, input.footprints?.record === true, coverage, undefined, false, physical);
    }
    if (evidence && input.impact) {
      // Evidence never fails a run: whatever goes wrong reading or sending it, Playwright's
      // own exit status stands, and the report and the batches still go up.
      await recordEvidence(env, peeps, input.impact, evidence, { coverage: coverage !== undefined, har: input.footprints?.record === true }, server).catch((error: unknown) => {
        console.log(`[peeps] not recording what this job's tests ran: ${String(error).slice(0, 300)}`);
      });
    }
  } finally {
    // Best effort: a scratch directory that can't be removed fails nothing.
    await evidence?.dispose().catch((error: unknown) => console.log(`[peeps] could not remove the evidence scratch directory: ${String(error).slice(0, 300)}`));
  }

  const read = input.sets ? await readSets(setsDir!, invocations).catch(() => ({ effective: null, terminals: null })) : null;
  const completion = input.sets ? completionFields(input.sets, { ...read!, isolation: isolationEntries && boundedIsolation(isolationEntries) }) : null;
  const closing = new Closing(peeps, { peepsUrl: env.peepsUrl, dir: undeliveredDir });
  const uploadDir = await maskedCopy(reportDir, env.sharedSecrets);
  let reportUploaded = false;
  for (const b of input.batches) {
    try {
      const uploaded = await uploadReport(peeps, b.batchId, uploadDir);
      reportUploaded = uploaded > 0;
      console.log(`[peeps] uploaded ${uploaded} report file(s) for batch ${b.batchNumber}`);
    } catch (error) {
      console.log(`[peeps] report upload failed for batch ${b.batchId}: ${String(error)}`);
    }
    try {
      // Past Peeps' wire cap the optional lists go, isolation first: the batch still closes.
      const fit = withinWireCap(
        {
          reportUploaded,
          ...(ranFullSuite ? { ranFullSuite: true } : {}),
          ...(executed ? { executed } : {}),
          ...(completion?.get(b.batchId) ?? {}),
        },
        [["isolation"], ["effective", "terminals"]],
      );
      if (fit.dropped.length > 0) console.log(`[peeps] not sending ${fit.dropped.join(", ")} for batch ${b.batchNumber}: past what Peeps takes in one request`);
      await closing.complete(b.batchId, fit.body);
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
  console.log(`[peeps] playwright exited with ${exitCode}`);
  if (exitCode !== 0) process.exitCode = exitCode;
}

/** A project Peeps took a fingerprint for, with the batch and runs the announce gave it. */
type RecordedProject = PreparedProject & { batchId: string; runIds: string[] };

/** One receipt per project, and at most this many per announce (contract §3). */
const MAX_RECEIPTS = 16;

/**
 * After the tests, before the batches complete: each project's footprints up under its
 * batch, its own runs only, keyed with its own key (contract §4). The upload publishes.
 * Any failure records nothing for that project; its staging snapshot is swept by age.
 */
/** Each test's bound and producers (A5, A6) by where it is written (`file:line`, repo-relative), and every route (PQA-3201 A4). */
export interface TestBounds {
  byLocation: Map<string, { bound: TestBound; producers: string[] }>;
  routes: string[];
  /** The app's `public/` files, as served. */
  publicFiles?: string[];
}

/** The build's `basePath`, from its routes manifest; "" when it has none or the manifest can't be read. */
export async function basePathOf(nextDir: string): Promise<string> {
  try {
    const manifest = JSON.parse(await readFile(path.join(nextDir, "routes-manifest.json"), "utf8")) as { basePath?: unknown };
    return typeof manifest.basePath === "string" ? manifest.basePath : "";
  } catch {
    return "";
  }
}

const BOUNDS_BUDGET_MS = 20_000;

/**
 * Two declarations on one line share a key: their bounds union, all-routes absorbing (review
 * opus A5-11). A key no result has reads all-routes downstream.
 */
export function unionBounds(results: Array<{ file: string; line: number; bound: TestBound; producers?: string[] }>): TestBounds["byLocation"] {
  const out: TestBounds["byLocation"] = new Map();
  for (const r of results) {
    const key = `${r.file}:${r.line}`;
    const had = out.get(key);
    const producers = [...new Set([...(had?.producers ?? []), ...(r.producers ?? [])])].sort();
    if (!had) out.set(key, { bound: r.bound, producers });
    else if (had.bound.state !== "verified") out.set(key, { bound: had.bound, producers });
    else if (r.bound.state !== "verified") out.set(key, { bound: r.bound, producers });
    else out.set(key, { bound: { state: "verified", routes: [...new Set([...had.bound.routes, ...r.bound.routes])].sort() }, producers });
  }
  return out;
}

/**
 * The tests' bounds, read to the end before any test runs: the scanner reads the tree the run
 * executes, never one a fixture or teardown rewrote meanwhile (review sol 13). Only when some
 * project reads version 3 and this action writes it.
 */
export async function boundsBeforeTests(wanted: boolean, read: () => Promise<TestBounds | null>): Promise<{ bounds: TestBounds | null } | undefined> {
  return wanted ? { bounds: await read() } : undefined;
}

/**
 * What the scanner reads for the tests' bounds: the specs, the app's root (where the build
 * lives, as the fingerprint's), the tracked files, every global setup and teardown (their work
 * is in every bound) and the config (a host header it sends), all workspace-relative.
 */
export function boundsRequestOf(env: RunnerEnv, specFiles: string[], list: PlaywrightList, files: string[]) {
  const rel = (file: string) => path.relative(env.workspace, file).split(path.sep).join("/");
  const appRoot = rel(env.workingDirectory);
  const hooks = [...(list.config.globalSetups ?? []), ...(list.config.globalTeardowns ?? [])];
  const ownHosts = [...hostsOf([...(env.app ? [env.app.readyUrl] : []), ...(list.config.projects ?? []).flatMap((p) => (p.use?.baseURL === undefined ? [] : [p.use.baseURL]))])];
  return {
    kind: "testBounds" as const,
    root: env.workspace,
    specs: specFiles,
    appRoots: [appRoot === "" || appRoot === "." ? "" : appRoot],
    files,
    globalSetups: hooks.map(rel),
    // Hooks the --list couldn't list while the config names one: what they do is unknown.
    ...(list.config.globalSetups === undefined && (list.config.globalSetup || list.config.globalTeardown) ? { hooksUnread: true } : {}),
    ...(list.config.configFile ? { config: rel(list.config.configFile) } : {}),
    // The app's own hosts (the ready URL, a project's baseURL): a literal URL on one is this app's edge (review Fable final, non-blocking 5).
    ...(ownHosts.length > 0 ? { ownHosts } : {}),
  };
}

async function boundsOf(env: RunnerEnv, specFiles: string[], list: PlaywrightList): Promise<TestBounds | null> {
  // The tracked files as they are now, before the tests: what the run executes (review sol 13).
  const files = await localRepository(env.workspace)
    .then((repo) => repo.git("ls-files", "-z"))
    .then((out) => out.split("\0").filter(Boolean))
    .catch(() => null);
  if (!files) return null;
  const answer = await runBundled<{ results: TestBoundResult[]; routes: string[]; publicFiles?: string[] }>(path.join(__dirname, "reach.js"), boundsRequestOf(env, specFiles, list, files), BOUNDS_BUDGET_MS).catch(() => null);
  if (!answer || answer === "timeout") return null;
  return { byLocation: unionBounds(answer.results), routes: answer.routes, publicFiles: answer.publicFiles ?? [] };
}

/** Exported for its wiring test: `writer` stands in for `RECORDING_CODEC_VERSION` there. */
export async function recordEvidence(
  env: RunnerEnv,
  peeps: PeepsClient,
  impact: { fingerprint: PreparedImpact["fingerprint"]; projects: RecordedProject[]; bounds?: Promise<TestBounds | null>; v3?: RecordingV3Context },
  scratch: { read(prefix: string): unknown[] },
  collected: { coverage: boolean; har: boolean },
  server?: ServerEvidence,
  writer?: number,
): Promise<void> {
  const records = scratch.read("att-") as AttemptRecord[];
  const coverage = scratch.read("cov-") as AttemptFile[];
  const contexts = scratch.read("ctx-") as ContextMarker[];
  const taints = scratch.read("taint-") as Array<{ testId: string; retry: number }>;
  // PQA-3201 A4: the HAR as a check of each test's bound, against what the app served, when a
  // project reads version 3 and this action writes it. Its result goes to the v3 footprints.
  let attributed: { result: ReturnType<typeof attribute>; bounds: TestBounds; basePath: string | null | undefined; locate: (record: { file?: string; line?: number }) => { bound: TestBound; producers: string[] } | undefined } | null = null;
  if (server?.invocations && impact.bounds) {
    const started = Date.now();
    const got = await impact.bounds;
    if (!got) console.log("[peeps] attribution: the tests' bounds couldn't be read in time, so these footprints stay at version 2");
    else {
      const staticAssets = new Set([...impact.fingerprint.scripts.keys(), ...impact.fingerprint.sheets.keys()].filter((f) => f.startsWith("static/")).map((f) => `/_next/${f}`));
      let buildId = "";
      try {
        buildId = (await readFile(path.join(env.workingDirectory, ".next", "BUILD_ID"), "utf8")).trim();
      } catch {
        buildId = "";
      }
      const basePath = await basePathOf(path.join(env.workingDirectory, ".next"));
      const locate = (record: { file?: string; line?: number }) => (record.file && record.line ? got.byLocation.get(`${path.relative(env.workspace, record.file).split(path.sep).join("/")}:${record.line}`) : undefined);
      // The 5 s clock stops the work itself (review sol 16).
      const deadline = Date.now() + 5_000;
      const result = attribute({
        ...attributionInputOf({ invocations: server.invocations, records, boundFor: (record) => locate(record)?.bound, routes: got.routes, staticAssets, buildId, publicFiles: new Set(got.publicFiles ?? []), basePath }),
        shouldStop: () => Date.now() > deadline,
      });
      for (const line of attributionLines(result, got.routes)) console.log(`[peeps] ${line}`);
      console.log(`[peeps] attribution took ${Date.now() - started} ms`);
      attributed = { result, bounds: got, locate, basePath };
    }
  }
  // A12: the contract runs' files, the reset route and the specs' direct effects, read before the tests ran.
  const contracts = attributed && impact.v3 ? impact.v3.contracts : null;
  if (attributed && impact.v3 && (!contracts || contracts.contracts === null)) console.log("[peeps] the contract tests couldn't be read, so these footprints stay at version 2");
  if (attributed && impact.v3 && contracts && contracts.direct === null) console.log("[peeps] what the tests' own code touches couldn't be read in time, so these footprints stay at version 2");
  const transport = peepsTransport(env.peepsUrl, () => peeps.token());
  // The job's Postgres log, read once and only when a project asked: no line of it is printed.
  const pgLog = process.env.PEEPS_PG_LOG;
  const tables = pgLog && impact.projects.some((p) => p.collect.tables) ? await collectTables(path.resolve(env.workspace, pgLog)) : undefined;
  if (tables) console.log(tables.partial.length === 0 ? `[peeps] read ${tables.keys.length} table key(s) from the Postgres log${tables.errored ? ` (${tables.errored} statement(s) that errored left out)` : ""}` : `[peeps] not recording tables: the Postgres log doesn't prove them (${tables.reasons.join(", ")})`);
  for (const project of impact.projects) {
    const runs = new Set(project.runIds);
    const own = records.filter((record) => runs.has(record.runId));
    const tests = new Set(own.map((record) => record.testId));
    let job: ReturnType<typeof membersOf>;
    try {
      job = membersOf(
        firstAttempts(own),
        coverage.filter((file) => tests.has(file.testId)),
        impact.fingerprint,
        { coverage: collected.coverage && project.collect.coverage, har: collected.har, tables: project.collect.tables ? tables : undefined },
        contexts,
        taints,
        project.collect.coverage ? server : undefined,
      );
    } catch (error) {
      // Evidence never fails a job: this project records nothing, and its batch still completes.
      console.log(`[peeps] not recording what this job's tests ran: its evidence couldn't be read (${String(error).slice(0, 300)})`);
      continue;
    }
    if (job.measured.length === 0) continue;
    const ok = await uploadEvidence(transport, {
      batchId: project.batchId,
      key: project.collect.key,
      layers: job.layers,
      measured: job.measured,
      loadedFiles: job.loadedFiles,
      ambient: job.ambient,
      browser: job.browser,
      codecVersion: project.collect.codecVersion,
      members: job.members,
      ...(writer !== undefined ? { writer } : {}),
      // Version 3 (A12): A4's bounds, producers, invocations and verdict (refusal included,
      // review sol 17), A7's inventory, A11's contracts and isolation, A9's effects. Any part
      // missing or unproven, and the composer writes version 2.
      ...(attributed
        ? {
            v3: composeV3Parts({
              records: own,
              // Every attempt that ran against the app bounds this project's isolation: other projects' and unplanned ones too.
              jobRecords: records,
              attributed,
              inventory: impact.v3?.inventory ?? null,
              contractFiles: contracts?.contracts ?? null,
              invocations: server?.invocations ?? [],
              isolation: contracts ? { resetPath: contracts.resetPath, teardownProven: contracts.teardownProven, resetBlind: contracts.resetBlind, workers: impact.v3?.workers ?? null, basePath: attributed.basePath } : null,
              states: impact.v3?.states ?? null,
              routes: attributed.bounds.routes,
              direct: contracts?.direct ? new Map(Object.entries(contracts.direct)) : null,
            }),
          }
        : {}),
    });
    if (ok) console.log(`[peeps] recorded what ${job.members.length} test(s) ran`);
  }
}

/** What a recording reads for its v3 footprints beside the bounds (A12). */
export interface RecordingV3Context {
  inventory: TestIdentity[] | null;
  states: Array<{ route: string } & RouteState & { lateRegistration?: boolean; totalReset?: boolean }> | null;
  workers: number | null;
  /** The scanner's answer before the tests ran (`workspaceContracts`); null when it gave none. */
  contracts: Awaited<ReturnType<typeof workspaceContracts>>;
}

/** The tests Playwright runs: Peeps' grep and files; `unshard` when the config shards and Peeps chose from this shard. */
export interface Selection {
  /** Whole paths, as Playwright lists them. */
  files: string[];
  grep: string;
  unshard?: boolean;
}

/** Lifts a config's shard: Playwright's CLI wins over its config. */
const UNSHARD = "--shard=1/1";

/**
 * A selection's arguments. No `--` before the files: since 1.61 Playwright ignores files after
 * one, and the grep alone would also run a test of the same name in another file. The paths come
 * from Peeps' plan, so an entry like `--config=whatever.ts` must not reach Playwright as an
 * option: each filter starts with `^`. A sharding config's selection runs whole: Peeps chose it
 * from this shard's tests, and Playwright would shard it again, running some of them.
 */
export function selectionArgs(selection: Selection): string[] {
  return [...(selection.unshard ? [UNSHARD] : []), "--grep", selection.grep, ...selection.files.map(specFilter)];
}

/**
 * A recording invocation's arguments: ambient runs no test, though its global setup and teardown
 * run; a spec run runs its test files, its config's shard lifted when this shard holds them whole.
 * No `--` before the filter: Playwright (1.63) ignores file filters after it. It starts with `^`,
 * so it's never read as an option.
 */
export function invocationArgs(invocation: { files: string[] | null; blobFile: string | null; unshard?: boolean }): string[] {
  if (invocation.files === null) return ["--grep", "(?!)", "--pass-with-no-tests"];
  return [...(invocation.unshard ? [UNSHARD] : []), ...invocation.files.map(specFilter)];
}

/** The repository config's whole `--list`, its shard lifted; null when Playwright couldn't list it. */
async function wholeList(env: RunnerEnv): Promise<PlaywrightList | null> {
  try {
    return await listTests(env, [UNSHARD]);
  } catch (error) {
    console.log(`[peeps] could not list the whole suite past the config's shard: ${String((error as { stderr?: string }).stderr || error).slice(0, 300)}`);
    return null;
  }
}

/** The wrapper that lifts Playwright's webServer failed for a run whose app the action started. */
class AppNotOwned extends Error {
  constructor() {
    super("the action couldn't take Playwright's webServer over");
  }
}

/** Whether the action can take Playwright's webServer over: the wrapper config builds. */
async function ownable(env: RunnerEnv): Promise<boolean> {
  try {
    const capture = await prepareCaptureConfig(env, { ownsApp: true });
    await capture.cleanup();
    return true;
  } catch (error) {
    console.warn(`[peeps] the wrapper config that lifts Playwright's webServer couldn't be built: ${String(error).slice(0, 300)}`);
    return false;
  }
}

async function runPlaywright(
  env: RunnerEnv,
  planFile: string,
  reportDir: string,
  selection?: Selection,
  extraEnv: Record<string, string> = {},
  narrowed = false,
  collectFootprints = false,
  coverage?: { worker: string; dir: string },
  /** One invocation of a server recording: its test files, or none for ambient; its report as a blob to merge. */
  invocation?: { files: string[] | null; blobFile: string | null; unshard?: boolean },
  /** The action started the app (a targeted run, A11): Playwright's webServer must not start another. */
  ownsApp = false,
  /** v3 records each attempt's physical requests: every trace keeps snapshots (review Fable re-check B11-R). */
  physical = false,
): Promise<number> {
  const reporterPath = path.join(__dirname, "reporter.js");
  // The ambient run reports no test, so it needs no plan: the list reporter alone.
  const reporters = invocation ? (invocation.files === null ? "list" : `${reporterPath},list${invocation.blobFile ? ",blob" : ""}`) : `${reporterPath},list,html`;
  const args = ["playwright", "test", `--reporter=${reporters}`];
  let capture: Awaited<ReturnType<typeof prepareCaptureConfig>> | undefined;
  try {
    capture = await prepareCaptureConfig(env, {
      ...(narrowed ? { defaultRetries: NARROWED_DEFAULT_RETRIES } : {}),
      ...(collectFootprints ? { collectFootprints } : {}),
      ...(physical ? { physical } : {}),
      ...(coverage ? { coverage } : {}),
      ...(invocation || ownsApp ? { ownsApp: true } : {}),
    });
  } catch (error) {
    console.warn(`[peeps] screenshot/video defaults could not be applied; using the original config: ${String(error)}`);
  }
  // The action started the app: never fall back to the original config, whose webServer would start another (sol 7).
  if (ownsApp && !capture) throw new AppNotOwned();
  const configPath = capture?.configPath ?? env.configPath;
  if (configPath) args.push("--config", configPath);
  if (selection) args.push(...selectionArgs(selection));
  if (invocation) args.push(...invocationArgs(invocation));
  try {
    return await new Promise((resolve) => {
      const couldNotStart = (error: unknown) => {
        console.error(`[peeps] could not start Playwright: ${String(error)}`);
        resolve(1);
      };
      try {
        const child = spawn("npx", args, {
          cwd: env.workingDirectory,
          stdio: "inherit",
          env: {
            ...process.env,
            ...extraEnv,
            CI: "1",
            PEEPS_PLAN_FILE: planFile,
            PLAYWRIGHT_HTML_OUTPUT_DIR: reportDir,
            PLAYWRIGHT_HTML_OPEN: "never",
            ...(invocation?.blobFile ? { PLAYWRIGHT_BLOB_OUTPUT_FILE: invocation.blobFile } : {}),
          },
        });
        child.on("error", couldNotStart);
        child.on("close", (code) => resolve(code ?? 1));
      } catch (error) {
        // E2BIG throws here rather than emitting `error`; the batches must still close.
        couldNotStart(error);
      }
    });
  } finally {
    await capture?.cleanup().catch((error: unknown) => {
      console.warn(`[peeps] could not remove temporary capture config: ${String(error)}`);
    });
  }
}

/** The file's real path, or the path itself when it can't be resolved. */
function realOr(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** A recording's server plan (PQA-3201 PR 3): the app the action owns, and the test files it runs FILES_PER_RUN at a time. */
export interface ServerPlan {
  app: AppInput;
  /** Absolute real paths, sorted, each once. */
  specs: string[];
  /** The job's `.next`, real path: coverage outside it is the runtime. */
  nextDir: string;
  /** Whether git tracks a real absolute path; none outside a repository, so unmatched code reads unknown. */
  tracked: (file: string) => boolean;
  /** The config shards, and this shard holds whole files: each file's run lifts the shard. */
  unshard?: boolean;
  /** The ambient run, started beside the fingerprint and the announce; null when it couldn't run. */
  ambient?: Promise<AmbientRun | null>;
}

/**
 * The ambient run needs nothing the announce gives, so when this job will record server
 * evidence it starts right after the preflight, beside the fingerprint and the announce.
 * A failure records no server evidence: its app may have written into `.next` unseen.
 */
function startEarlyAmbient(env: RunnerEnv, collect: Array<{ coverage: boolean }>, list: PlaywrightList, startAfter: Promise<unknown>): Promise<AmbientRun | null> | undefined {
  if (!env.app || !collect.some((c) => c.coverage) || process.env.NODE_V8_COVERAGE || list.config.shard) return undefined;
  let nextDir: string;
  try {
    nextDir = realpathSync(path.join(env.workingDirectory, ".next"));
  } catch {
    return undefined;
  }
  const app = env.app;
  return (async () => {
    const dir = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-ambient-"));
    return runAmbient({
      app: { ...app, cwd: env.workingDirectory, env: { ...process.env, CI: "1" } },
      preload: realOr(path.join(__dirname, "evidence-preload.js")),
      coverageDir: dir,
      nextDir,
      startAfter,
      runTests: () => runPlaywright(env, "", "", undefined, { PEEPS_INVOCATION: "ambient" }, false, false, undefined, { files: null, blobFile: null }),
    });
  })().catch((error: unknown) => {
    // Its app may have written into `.next` unseen: this job records no server evidence.
    console.log(`[peeps] not recording server evidence: the ambient run failed (${String(error).slice(0, 200)})`);
    return null;
  });
}

/** Every file git tracks in the checkout holding `dir`, as real absolute paths; none when that can't be read. */
function trackedFiles(dir: string): Set<string> {
  try {
    const root = realpathSync(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
    const listed = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    return new Set(listed.split("\0").filter(Boolean).map((file) => path.join(root, file).split(path.sep).join("/")));
  } catch {
    return new Set();
  }
}

/**
 * Server evidence is recorded only when the workflow gave the app to the action
 * (`app-start` and `app-ready-url`), Peeps asked for coverage, and nothing else in the job
 * collects V8 coverage. Anything else: browser evidence only, as before, said once.
 */
export function serverPlanOf(
  env: RunnerEnv,
  recorded: Array<{ collect: { coverage: boolean } }>,
  rootDirAbs: string,
  specFiles: string[],
  shard: { current: number; total: number } | null | undefined,
  /** The shard holds every test of each of its files (`shardHoldsWholeFiles`): each file's run lifts the shard and runs exactly these. */
  wholeFiles = false,
): ServerPlan | null {
  if (!env.app || !recorded.some((project) => project.collect.coverage)) return null;
  if (shard && !wholeFiles) {
    // Each file's own run would shard that file again, and run none of its tests; lifted, it would run another shard's.
    console.log("[peeps] not recording server evidence: the config shards its suite, and this shard holds only part of a file");
    return null;
  }
  if (process.env.NODE_V8_COVERAGE) {
    console.log("[peeps] not recording server evidence: NODE_V8_COVERAGE is already set in this job");
    return null;
  }
  let nextDir: string;
  try {
    nextDir = realpathSync(path.join(env.workingDirectory, ".next"));
  } catch {
    console.log("[peeps] not recording server evidence: no Next build in the working directory");
    return null;
  }
  const specs = [...new Set(specFiles.map((file) => realOr(path.resolve(rootDirAbs, file))))].sort();
  console.log(`[peeps] recording server evidence: ${specs.length} test file(s) in runs of ${FILES_PER_RUN}, each run with the app to itself, after one ambient run`);
  const tracked = trackedFiles(env.workingDirectory);
  return { app: env.app, specs, nextDir, tracked: (file) => tracked.has(file), ...(shard ? { unshard: true } : {}) };
}

/**
 * Whether a sharded config's shard holds every test of each of its files, as the whole list
 * (its shard lifted) has them: then each file's run with the shard lifted runs exactly this
 * shard's tests (A12 review: sol 7). The whole list unread proves nothing.
 */
export function shardHoldsWholeFiles(list: PlaywrightList, whole: PlaywrightList | null, rootDir: string): boolean {
  if (!whole) return false;
  const byFile = (identities: TestIdentity[]) => {
    const out = new Map<string, string[]>();
    for (const identity of identities) out.set(identity.path, [...(out.get(identity.path) ?? []), identityKey(identity)]);
    for (const keys of out.values()) keys.sort();
    return out;
  };
  const mine = byFile(inventoryOf(list, rootDir));
  const all = byFile(inventoryOf(whole, rootDir));
  return [...mine].every(([file, keys]) => {
    const every = all.get(file) ?? [];
    return every.length === keys.length && every.every((key, i) => key === keys[i]);
  });
}

/**
 * Each Playwright process's effective plan and terminals (`reporter.ts`, `<set>-<pid>-<ms>.json`),
 * merged in the order they were written. `expected` is how many processes ran with the Peeps
 * reporter: a set any of them didn't write, or wrote unreadable or past the bounds, is none,
 * never a part. It doesn't throw.
 */
export async function readSets(dir: string, expected: number): Promise<{ effective: TestIdentity[] | null; terminals: TerminalIdentity[] | null }> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const read = async <T extends TestIdentity>(set: string): Promise<T[] | null> => {
    const files = names
      .flatMap((name) => {
        const at = new RegExp(`^${set}-(\\d+)-(\\d+)\\.json$`).exec(name);
        return at ? [{ name, pid: Number(at[1]), ms: Number(at[2]) }] : [];
      })
      .sort((a, b) => a.ms - b.ms || a.pid - b.pid);
    if (files.length !== expected) {
      console.log(`[peeps] not sending the ${set} set: ${files.length} of ${expected} Playwright process(es) wrote it`);
      return null;
    }
    const parts = await Promise.all(files.map(({ name }) => readFile(path.join(dir, name), "utf8").then((text) => JSON.parse(text) as T[] | null).catch(() => undefined)));
    return mergeSets(parts);
  };
  return { effective: await read<TestIdentity>("effective"), terminals: await read<TerminalIdentity>("terminals") };
}

/** The invocations' blob reports as the one HTML report the job uploads. */
async function mergeReports(env: RunnerEnv, blobDir: string, reportDir: string): Promise<void> {
  if (!existsSync(blobDir)) return;
  const code = await new Promise<number>((resolve) => {
    const child = spawn("npx", ["playwright", "merge-reports", "--reporter=html", blobDir], {
      cwd: env.workingDirectory,
      stdio: "inherit",
      env: { ...process.env, PLAYWRIGHT_HTML_OUTPUT_DIR: reportDir, PLAYWRIGHT_HTML_OPEN: "never" },
    });
    child.on("error", () => resolve(1));
    child.on("close", (c) => resolve(c ?? 1));
  });
  if (code !== 0) console.log(`[peeps] could not merge the invocations' reports (${code}): the HTML report may be missing`);
}

async function* walk(dir: string, rel = ""): AsyncGenerator<{ abs: string; rel: string }> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walk(abs, relPath);
    else if (entry.isFile()) yield { abs, rel: relPath };
  }
}

/** Upload every file of the HTML report; returns how many landed. */
export async function uploadReport(peeps: PeepsClient, batchId: string, reportDir: string): Promise<number> {
  let uploaded = 0;
  for await (const file of walk(reportDir)) {
    const info = await stat(file.abs);
    if (info.size > MAX_UPLOAD_BYTES) {
      console.log(`[peeps] skipping ${file.rel}: ${info.size} bytes exceeds the upload limit`);
      continue;
    }
    const bytes = await readFile(file.abs);
    try {
      await peeps.postBytes(
        `/api/v1/ci/batches/${batchId}/artifacts?path=${encodeURIComponent(file.rel)}`,
        bytes,
      );
      uploaded += 1;
    } catch (error) {
      // One refused or failed file (Peeps accepts only the report's own
      // shape) must not stop the rest of the report from landing.
      console.log(`[peeps] skipped ${file.rel}: ${String(error).slice(0, 200)}`);
    }
  }
  return uploaded;
}
