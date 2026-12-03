/**
 * Before the announce, when Peeps asked for a fingerprint: fingerprint the app's Next
 * build, upload it, and hand the announce its receipt to cite. Anything that doesn't
 * hold (no build, a checkout that isn't the job's commit, a pull request job off
 * GitHub's merge, a refused upload) is no impact, said once, and today's run.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import path from "node:path";
import type { Repository } from "../reach/checkout";
import type { Collect } from "../reach/preflight";
import { ACTION_VERSION } from "../version";
import { encodePayload, RECORDING_CODEC_VERSION } from "./codec";
import { legOf, type LegInput } from "../three-sets";
import { referencesOf, unfactor, type Enrichment } from "./enrich-wire";
import { closedWorld } from "./closed-world";
import { hostsOf } from "../reach/adapters/hosts";
import { harnessDigests, harnessEnvNames, type HarnessInput, type HarnessProject } from "./harness";
import { runBundled } from "../reach/process";
import type { Fingerprint } from "./fingerprint/rules";
import { fromWire, toWire, type WireFingerprint } from "./fingerprint/wire";
import { ROUTE_ENCODER_VERSION } from "./hash";
import { fingerprintRecording } from "./recording";
import type { HarnessDigest, RouteClosures, RouteState } from "./server/bound-types";
import { MAX_BLOB_BYTES, uploadFingerprint, type EvidenceTransport, type Receipt } from "./upload";

/** What records a fingerprint: a change to any of it reads every recording unbound. The codec is the version written. */
export const toolchain = (codecVersion: number = RECORDING_CODEC_VERSION) => `peeps-action@${ACTION_VERSION}/codec${codecVersion}/routes${ROUTE_ENCODER_VERSION}`;

export interface PreparedProject {
  projectId: string;
  collect: Collect;
  receipt: Receipt;
  /** Its harness digests under its key, for the announce's leg (A7); null when the scan couldn't read the harness. */
  harness: HarnessDigest[] | null;
}

export interface PreparedImpact {
  /** The head build's plaintext fingerprint: the tests' coverage is read against it. */
  fingerprint: Fingerprint;
  /** Each project whose fingerprint Peeps took, with its receipt for the announce. */
  projects: PreparedProject[];
  /** Each route's stores and guards, as the scan read them (A9, A10): a targeted run's confinement reads them (A11, A7). */
  states?: Array<{ route: string } & RouteState> | null;
  /** The job's hashed leg, from every project's digests before any upload; null when any wasn't read. */
  leg?: string | null;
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
  /** PQA-3201 A2: the v3 enrichment, after the fingerprint, in its own process and budget; null when it can't tell. */
  enrich?: (nextDir: string, sourcePrefix: string, fingerprint: Fingerprint, extras: ScanExtras) => Promise<Enrichment | null>;
  /** How this job runs its tests, for the harness digests (PQA-3201 A2). */
  harness?: HarnessJob;
  /** Each route's stores and guards (A9, A10; I3 wires them). Absent: no route has one, so version 1. */
  states?: (closures: RouteClosures) => ReadonlyMap<string, RouteState>;
  /** The newest codec this action writes: `RECORDING_CODEC_VERSION`, set only by tests. */
  writer?: number;
  /**
   * What makes this job one leg (BUILD-PLAN §10, A7): at version 3 the fingerprint goes up
   * under the hashed leg (`legOf`, every project's harness digests included), the same one the
   * announce sends, so two shards of one job keep their own exact bases (review sol 12).
   */
  legParts?: Omit<LegInput, "harness">;
}

export interface ScanExtras {
  repoRoot: string;
  suite?: { config: string | null; specs: string[]; globalSetups: string[] };
  /** The app's own hosts (`host[:port]`): a literal request to one is a request to this app (review Fable final, non-blocking 5). */
  ownHosts?: string[];
}

/** The hosts the job knows as the app's: the app-start's ready URL and each project's baseURL. */
export function ownHostsOf(harness: HarnessJob | undefined): string[] {
  if (!harness) return [];
  return [...hostsOf([...(harness.appStart ? [harness.appStart.readyUrl] : []), ...(harness.projects ?? []).flatMap((p) => (p.use?.baseURL === undefined ? [] : [p.use.baseURL]))])];
}

/** What the job knows of its harness before the scanner reads the suite. Paths are absolute. */
export interface HarnessJob {
  appStart: { start: string; readyUrl: string } | null;
  /** Playwright's one webServer command, when its config has exactly one run in its own directory; null otherwise. */
  webServer?: string | null;
  /** The directory Playwright runs that command in (its config's), absolute; null when unknown, so no script of it is read. */
  webServerDir?: string | null;
  /** The names the action adds to the Playwright run's environment. */
  extraEnv: string[];
  /** The environment the tests run in, to read the bound names' values from. */
  env: Readonly<Record<string, string | undefined>>;
  suite: { config: string | null; specs: string[]; globalSetups: string[] };
  projects?: HarnessProject[];
  workers?: number;
  retries?: Array<{ project: string; retries: number }>;
  matrix: { leg: string; values: Record<string, unknown> | null };
  /** The --list couldn't say every global setup and teardown: the fixtures component is unreadable. */
  hooksUnreadable?: boolean;
}

/** The harness input from what the job and the scanner read; an unread fixture or config makes its component null. */
export function harnessInputOf(job: HarnessJob, enriched: Enrichment, read: (repoRelative: string) => string): HarnessInput {
  const sources = enriched.harness;
  let fixtures: HarnessInput["fixtures"] = "unreadable";
  if (sources && !sources.unreadable && !job.hooksUnreadable) {
    try {
      fixtures = sources.fixtures.map((file) => ({ file, bytes: read(file) }));
    } catch {
      fixtures = "unreadable";
    }
  }
  // A read of the environment whole or by a computed name names nothing: logged, it contributes nothing (BUILD-PLAN §2.1, §10).
  const env: HarnessInput["env"] = sources && !sources.unreadable ? { names: harnessEnvNames(job.extraEnv, [...sources.envNames, ...enriched.envNames]), values: job.env } : "unreadable";
  return { appStart: job.appStart, env, fixtures, projects: job.projects, matrix: job.matrix, workers: job.workers, retries: job.retries };
}

/** A path with its symlinks resolved, through its nearest existing ancestor when it is absent. */
function realOf(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(realOf(parent), path.basename(file));
  }
}

/** Umami's took 15–18 s in spike 2. */
const FINGERPRINT_BUDGET_MS = 90_000;

/** The v3 enrichment's own budget: it never eats into the fingerprint's. */
const ENRICH_BUDGET_MS = 60_000;

/** In the scanner's own process, as the reach is: the parser stays out of this one, and a crash is no answer. */
async function scannerFingerprint(nextDir: string, sourcePrefix: string): Promise<Fingerprint | null> {
  const answer = await runBundled<WireFingerprint>(path.join(__dirname, "reach.js"), { kind: "fingerprint", root: nextDir, nextDir, sourcePrefix }, FINGERPRINT_BUDGET_MS);
  return answer && answer !== "timeout" ? fromWire(answer) : null;
}

/** The enrichment in another scanner process, handed the fingerprint already taken. */
async function scannerEnrich(nextDir: string, sourcePrefix: string, fingerprint: Fingerprint, extras: ScanExtras): Promise<Enrichment | null> {
  const scratch = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-enrich-"));
  try {
    const fingerprintFile = path.join(scratch, "fingerprint.json");
    await writeFile(fingerprintFile, JSON.stringify(toWire(fingerprint)), { mode: 0o600 });
    const answer = await runBundled<Enrichment>(path.join(__dirname, "reach.js"), { kind: "enrich", root: nextDir, nextDir, sourcePrefix, fingerprintFile, ...extras }, ENRICH_BUDGET_MS);
    return answer && answer !== "timeout" ? answer : null;
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

const say = (line: string) => console.log(`[peeps] ${line}`);

/** Each route's state by its id, for the v3 fingerprint: none read is none sent, and the recording refuses v3 without them. */
export function statesOf(routes: { states?: Array<{ route: string } & RouteState> | null }): Map<string, RouteState> {
  return new Map((routes.states ?? []).map(({ route, stores, guards }) => [route, { stores, guards }]));
}

/** The app's package.json scripts, or null when they can't be read. */
function packageScripts(appDir: string): Record<string, string> | null {
  try {
    const scripts = (JSON.parse(readFileSync(path.join(appDir, "package.json"), "utf8")) as { scripts?: unknown }).scripts;
    if (scripts === undefined) return {};
    if (typeof scripts !== "object" || scripts === null) return null;
    return Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return null;
  }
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
  // Today's fingerprint, exactly as before: its input, budget and process are the legacy ones.
  let fingerprint: Fingerprint | null;
  try {
    fingerprint = await (input.fingerprint ?? scannerFingerprint)(nextDir, sourcePrefix);
    if (!fingerprint) throw new Error("no answer in time");
  } catch (error) {
    log(`not recording what this job's tests ran: the build couldn't be fingerprinted (${String(error).slice(0, 300)})`);
    return null;
  }
  // PQA-3201 v3: only when some project reads it and this action writes it (review sol P1-6,
  // opus #1). Its failure costs version 3, never the fingerprint.
  const writer = input.writer ?? RECORDING_CODEC_VERSION;
  const v3Wanted = asked.some((c) => Math.min(c.codecVersion, writer) >= 3);
  let enriched: Enrichment | null = null;
  let repoRootAbs = "";
  if (v3Wanted) {
    const started = Date.now();
    try {
      const repoRoot = realpathSync((await input.repository.git("rev-parse", "--show-toplevel")).trim());
      repoRootAbs = repoRoot;
      // Every suite path relative to the repository's root, as the scanner reads the tree.
      // Realpath'd as the root is: a workspace under a symlink (`/var` → `/private/var`) still reads in the repository (review Fable A2 #6).
      const rel = (file: string) => path.relative(repoRoot, realOf(file)).split(path.sep).join("/");
      const suite = input.harness ? { config: input.harness.suite.config === null ? null : rel(input.harness.suite.config), specs: input.harness.suite.specs.map(rel), globalSetups: input.harness.suite.globalSetups.map(rel) } : undefined;
      enriched = await (input.enrich ?? scannerEnrich)(nextDir, sourcePrefix, fingerprint, { repoRoot, ...(suite ? { suite } : {}), ownHosts: ownHostsOf(input.harness) });
    } catch {
      enriched = null;
    }
    if (!enriched) log(`route evidence: couldn't be read in time, so this fingerprint stays at version 1 (${Date.now() - started} ms)`);
    else {
      const c = enriched.closures;
      const result = c.admission.includes("middleware") || c.admission.includes("proxy") ? ` (${c.admission.join(", ")}: no closures)` : c.closureBudgetExceeded ? " (over budget: no closures)" : c.admission.length > 0 ? ` (admission: ${c.admission.join(", ")})` : "";
      log(`route evidence: ${c.routes.length} route(s), ${c.sets.length} closure set(s), ${referencesOf(c)} reference(s), ${enriched.ms} ms${result}`);
      if (c.unplaced.length > 0) log(`${c.unplaced.length} route(s) Peeps can't place, such as ${c.unplaced[0]}`);
      if (enriched.wholeEnv.length > 0) log(`the app's server code reads the environment whole or by a computed name in ${enriched.wholeEnv.length} file(s), such as ${enriched.wholeEnv[0]}: those reads aren't bound`);
      if (enriched.states === null) log("route states: none read, route mode is refused");
      else if (enriched.states) log(`route states: ${enriched.states.length} route(s), ${enriched.states.filter((s) => s.stores.length > 0).length} with stores, ${enriched.states.filter((s) => s.guards.length > 0).length} with guards, ${enriched.statesMs} ms`);
      if (enriched.harness?.dynamic.length) log(`the suite's config reads the environment whole or by a computed name in ${enriched.harness.dynamic.length} file(s), such as ${enriched.harness.dynamic[0]}: those reads aren't bound`);
    }
  }
  // The leg is the job's own (`PrepareInput.leg`): one source for the binding and the harness.
  const harnessInput = input.harness && enriched ? { ...harnessInputOf(input.harness, enriched, (file) => readFileSync(path.join(repoRootAbs, ...file.split("/")), "utf8")), matrix: { ...input.harness.matrix, leg: input.leg } } : null;
  if (harnessInput) {
    const omitted = (["projects", "workers", "retries"] as const).filter((k) => harnessInput[k] === undefined);
    if (omitted.length > 0) log(`the harness leaves out what the --list didn't say: ${omitted.join(", ")}`);
  }
  const closures = enriched ? unfactor(enriched.closures) : null;
  // Every project's digests before any upload: the leg is the same whichever upload fails.
  const digests = new Map(asked.map((collect) => [collect.projectId, harnessInput ? harnessDigests(collect.key, harnessInput) : null]));
  const leg = input.legParts ? legOf({ ...input.legParts, harness: asked.map((collect) => ({ projectId: collect.projectId, digests: digests.get(collect.projectId) ?? null })) }) : null;
  // A13 review (sol 5): version 3 goes up only under a leg it names; with none, every project records as version 2.
  const unnamed = leg === null && asked.some((c) => Math.min(c.codecVersion, writer) >= 3);
  if (unnamed) log("recording at version 2 for verified selection because this job's leg couldn't be named (a project's harness wasn't read)");
  // Whether Next itself serves the app: the action's app-start, run in the app's directory, else Playwright's webServer
  // command, run in its config's; each through the package scripts of where it runs, under the job's environment (all_routes precision, v).
  const serving = input.harness?.appStart ? { start: input.harness.appStart.start, dir: input.appDir } : input.harness?.webServer ? { start: input.harness.webServer, dir: input.harness.webServerDir ?? null } : null;
  const world = closures !== null && closedWorld({ start: serving?.start ?? null, scripts: serving?.dir ? packageScripts(serving.dir) : null, admission: closures.admission, env: input.harness?.env ?? null });
  if (closures) log(`route evidence: ${world ? "Next itself serves the app (a closed world)" : "not proven that Next itself serves the app, so no closed world"}`);
  const projects: PreparedProject[] = [];
  for (const asks of asked) {
    const collect = unnamed ? { ...asks, codecVersion: Math.min(asks.codecVersion, 2) } : asks;
    // Version 3 needs Peeps to read it and this action to write it, and every route's state (A9, A10).
    let blob = fingerprintRecording(fingerprint, collect.key);
    const harness = digests.get(collect.projectId) ?? null;
    const codecVersion = Math.min(collect.codecVersion, writer);
    // Each route's state: the caller's, or the scanner's from the same enrichment (A9, A10).
    const states = input.states ?? (enriched?.states ? () => statesOf(enriched!) : undefined);
    if (closures && enriched && harness && states && codecVersion >= 3) {
      const v3 = fingerprintRecording(fingerprint, collect.key, { closures, states: states(closures), harness, extraEntities: enriched.traceOnly, closedWorld: world });
      // Version 3 never costs the upload: one it can't encode, or past the size cap, goes up as version 1 (review opus #7).
      try {
        if (!("routes" in v3)) log("route evidence: a route has no closure or state, so this fingerprint goes up as version 1");
        else if (gzipSync(encodePayload(v3, codecVersion, writer)).length <= MAX_BLOB_BYTES) blob = v3;
        else log("route evidence: the version 3 fingerprint is over the upload cap, so it goes up as version 1");
      } catch (error) {
        log(`route evidence: the version 3 fingerprint couldn't be encoded (${String(error).slice(0, 200)}), so it goes up as version 1`);
      }
    }
    // Version 3 goes up under the hashed leg the announce sends; older versions keep the job's name.
    const label = codecVersion >= 3 && leg ? leg : input.leg;
    const receipt = await uploadFingerprint(input.transport, { blob, projectId: collect.projectId, base, leg: label, keyVersion: collect.keyVersion, binding: toolchain(collect.codecVersion), codecVersion: collect.codecVersion, writer }, log);
    if (receipt) projects.push({ projectId: collect.projectId, collect, receipt, harness });
  }
  return projects.length > 0 ? { fingerprint, projects, states: enriched?.states ?? null, leg } : null;
}
