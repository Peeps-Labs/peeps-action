/**
 * Before the announce, when Peeps asked for a fingerprint: fingerprint the app's Next
 * build, upload it, and hand the announce its receipt to cite. Anything that doesn't
 * hold (no build, a checkout that isn't the job's commit, a pull request job off
 * GitHub's merge, a refused upload) is no impact, said once, and today's run.
 */
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Repository } from "../reach/checkout";
import type { Collect } from "../reach/preflight";
import { ACTION_VERSION } from "../version";
import { RECORDING_CODEC_VERSION } from "./codec";
import { harnessDigests, harnessEnvNames, type HarnessInput, type HarnessProject } from "./harness";
import type { HarnessSources } from "./harness-sources";
import type { RouteEvidence } from "./fingerprint/read-build";
import type { RouteState } from "./server/bound-types";
import { runBundled } from "../reach/process";
import type { Fingerprint } from "./fingerprint/rules";
import { fromWire, type WireFingerprint } from "./fingerprint/wire";
import { ROUTE_ENCODER_VERSION } from "./hash";
import { fingerprintRecording } from "./recording";
import { uploadFingerprint, type EvidenceTransport, type Receipt } from "./upload";

/** What records a fingerprint: a change to any of it reads every recording unbound. The codec is the version written. */
export const toolchain = (codecVersion: number = RECORDING_CODEC_VERSION) => `peeps-action@${ACTION_VERSION}/codec${codecVersion}/routes${ROUTE_ENCODER_VERSION}`;

export interface PreparedProject {
  projectId: string;
  collect: Collect;
  receipt: Receipt;
}

export interface PreparedImpact {
  /** The head build's plaintext fingerprint: the tests' coverage is read against it. */
  fingerprint: Fingerprint;
  /** Each project whose fingerprint Peeps took, with its receipt for the announce. */
  projects: PreparedProject[];
  /** Each route's stores and guards, as the scan read them (A9, A10): a targeted run's confinement reads them (A11, A7). */
  states?: Array<{ route: string } & RouteState> | null;
}

export interface PrepareInput {
  /** The directory holding the app's `.next`. */
  appDir: string;
  sha: string;
  eventName: string | null;
  /** Descriptive only: which leg of a matrix this job is. */
  leg: string;
  /** Every project Peeps asked to record, each with its key. */
  collect: Collect[];
  repository: Repository;
  transport: EvidenceTransport;
  /** The build's plaintext fingerprint, or null; by default from the scanner's process. */
  fingerprint?: (nextDir: string, sourcePrefix: string) => Promise<Fingerprint | null>;
  /** The build as the scanner reads it: its fingerprint, route evidence and harness sources (PQA-3201 A2). */
  scan?: (nextDir: string, sourcePrefix: string, extras: ScanExtras) => Promise<ScannedBuild | null>;
  /** How this job runs its tests, for the harness digests (PQA-3201 A2). */
  harness?: HarnessJob;
}

export interface ScanExtras {
  repoRoot: string;
  suite?: { config: string | null; specs: string[]; globalSetups: string[] };
}

export interface ScannedBuild {
  fingerprint: Fingerprint;
  routes?: RouteEvidence;
  harness?: HarnessSources;
}

/** What the job knows of its harness before the scanner reads the suite. Paths are repo-relative. */
export interface HarnessJob {
  appStart: { start: string; readyUrl: string } | null;
  /** The names the action adds to the Playwright run's environment. */
  extraEnv: string[];
  /** The environment the tests run in, to read the bound names' values from. */
  env: Readonly<Record<string, string | undefined>>;
  suite: { config: string | null; specs: string[]; globalSetups: string[] };
  projects?: HarnessProject[];
  workers?: number;
  retries?: Array<{ project: string; retries: number }>;
  matrix: { leg: string; values: Record<string, unknown> | null };
  /** Reads a repo-relative file, for the fixtures' bytes. */
  read: (file: string) => string;
}

/** The harness input from what the job and the scanner read; an unread fixture or config makes its component null. */
export function harnessInputOf(job: HarnessJob, scanned: ScannedBuild): HarnessInput {
  const sources = scanned.harness;
  const routes = scanned.routes;
  let fixtures: HarnessInput["fixtures"] = "unreadable";
  if (sources && !sources.unreadable) {
    try {
      fixtures = sources.fixtures.map((file) => ({ file, bytes: job.read(file) }));
    } catch {
      fixtures = "unreadable";
    }
  }
  const env: HarnessInput["env"] = sources && routes && !sources.unreadable ? { names: harnessEnvNames(job.extraEnv, [...sources.envNames, ...routes.envNames]), values: job.env } : "unreadable";
  return { appStart: job.appStart, env, fixtures, projects: job.projects, matrix: job.matrix, workers: job.workers, retries: job.retries };
}

/** Umami's took 15–18 s in spike 2. */
const FINGERPRINT_BUDGET_MS = 90_000;

/** In the scanner's own process, as the reach is: the parser stays out of this one, and a crash is no answer. */
async function scannerBuild(nextDir: string, sourcePrefix: string, extras: ScanExtras): Promise<ScannedBuild | null> {
  const answer = await runBundled<WireFingerprint>(path.join(__dirname, "reach.js"), { kind: "fingerprint", root: nextDir, nextDir, sourcePrefix, ...extras }, FINGERPRINT_BUDGET_MS);
  return answer && answer !== "timeout" ? { fingerprint: fromWire(answer), routes: answer.routes, harness: answer.harness } : null;
}

const say = (line: string) => console.log(`[peeps] ${line}`);

/** Each route's state by its id, for the v3 fingerprint: none read is none sent, and the recording refuses v3 without them. */
export function statesOf(routes: Pick<RouteEvidence, "states">): Map<string, RouteState> {
  return new Map((routes.states ?? []).map(({ route, stores, guards }) => [route, { stores, guards }]));
}

/** One fingerprint of the build, hashed and uploaded once per project under that project's key. */
export async function prepareImpact(input: PrepareInput, log: (line: string) => void = say): Promise<PreparedImpact | null> {
  const asked = input.collect.filter((c) => c.fingerprint);
  if (asked.length === 0) return null;
  const nextDir = path.join(input.appDir, ".next");
  if (!existsSync(path.join(nextDir, "BUILD_ID"))) {
    log("not recording what this job's tests ran: no Next build in the working directory to fingerprint");
    return null;
  }
  let base: string;
  let sourcePrefix: string;
  try {
    const { git } = input.repository;
    if ((await git("rev-parse", "HEAD")).trim() !== input.sha) throw new Error("not the job's commit");
    const root = realpathSync((await git("rev-parse", "--show-toplevel")).trim());
    sourcePrefix = path.relative(root, realpathSync(input.appDir)).split(path.sep).join("/");
    if (input.eventName === "pull_request") {
      // GitHub's merge commit: its first parent is what the pull request is based on.
      await git("rev-parse", "--verify", "--quiet", "HEAD^2");
      base = (await git("rev-parse", "--verify", "--quiet", "HEAD^1")).trim();
    } else {
      // A push records at its own commit: it has no base to send.
      base = "";
    }
  } catch {
    log("not recording what this job's tests ran: the checkout isn't the job's commit, or a pull request's isn't GitHub's merge");
    return null;
  }
  let scanned: ScannedBuild | null;
  try {
    const repoRoot = realpathSync((await input.repository.git("rev-parse", "--show-toplevel")).trim());
    const fingerprintOnly = input.fingerprint;
    scanned = fingerprintOnly
      ? await fingerprintOnly(nextDir, sourcePrefix).then((fingerprint) => fingerprint && { fingerprint })
      : await (input.scan ?? scannerBuild)(nextDir, sourcePrefix, { repoRoot, ...(input.harness ? { suite: input.harness.suite } : {}) });
    if (!scanned) throw new Error("no answer in time");
  } catch (error) {
    log(`not recording what this job's tests ran: the build couldn't be fingerprinted (${String(error).slice(0, 300)})`);
    return null;
  }
  const { fingerprint } = scanned;
  if (scanned.routes) {
    const { closures, ms, dynamicEnv } = scanned.routes;
    const bytes = Buffer.byteLength(JSON.stringify(closures.routes));
    const refused = closures.admission.length > 0 ? ` (${closures.admission.join(", ")}: no closures)` : closures.closureBudgetExceeded ? " (over budget)" : "";
    log(`route closures: ${closures.routes.length} route(s), ${bytes} bytes, ${ms} ms${refused}`);
    if (closures.unplaced.length > 0) log(`${closures.unplaced.length} route(s) Peeps can't place, such as ${closures.unplaced[0]}`);
    const { states, statesMs } = scanned.routes;
    if (states === null) log("route states: none read, route mode is refused");
    else if (states) log(`route states: ${states.length} route(s), ${states.filter((s) => s.stores.length > 0).length} with stores, ${states.filter((s) => s.guards.length > 0).length} with guards, ${statesMs} ms`);
    if (dynamicEnv.length > 0) log(`the app's server code reads process.env[…] with a computed name in ${dynamicEnv.length} file(s), such as ${dynamicEnv[0]}: those names aren't bound`);
  }
  if (scanned.harness?.dynamic.length) log(`the suite's config reads process.env[…] with a computed name in ${scanned.harness.dynamic[0]}: those names aren't bound`);
  const harnessInput = input.harness ? harnessInputOf(input.harness, scanned) : null;
  const projects: PreparedProject[] = [];
  for (const collect of asked) {
    // Version 3 needs Peeps to read it and this action to write it, and every route's state (A9, A10).
    const v3 = scanned.routes && harnessInput && Math.min(collect.codecVersion, RECORDING_CODEC_VERSION) >= 3 ? { closures: scanned.routes.closures, states: statesOf(scanned.routes), harness: harnessDigests(collect.key, harnessInput) } : undefined;
    const blob = fingerprintRecording(fingerprint, collect.key, v3);
    const receipt = await uploadFingerprint(input.transport, { blob, projectId: collect.projectId, base, leg: input.leg, keyVersion: collect.keyVersion, binding: toolchain(collect.codecVersion), codecVersion: collect.codecVersion }, log);
    if (receipt) projects.push({ projectId: collect.projectId, collect, receipt });
  }
  return projects.length > 0 ? { fingerprint, projects, states: scanned.routes?.states ?? null } : null;
}
