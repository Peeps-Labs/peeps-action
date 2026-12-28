/**
 * The two tools of a coverage campaign's job: `campaign_run` runs specs once
 * behind a proxy that can break one thing in the app's answers, and
 * `campaign_sign_ins` has the repository's own script sign in as each role.
 * What they are asked and answer is `edge/wire.ts`, which Peeps holds too.
 *
 * They are offered only by a job with `PEEPS_CAMPAIGN=1` in its environment,
 * and served only when Peeps attaches it to a campaign (`agent.ts`).
 *
 * What a run saw and the sign-ins hold live sessions of the app. They stay in
 * one private folder of the runner's temporary directory until the session
 * ends, and leave it only as the answers and the report Peeps asked for.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { RunnerEnv } from "../env";
import { jsonBytes } from "../json-fit";
import { jobSecrets, maskInto } from "../mask-artifacts";
import type { HookPlan } from "../pytest-run-tool";
import { commitPaths, MASKED_WRITE, REDACTED, ToolError, type ToolHandler, type ToolSpec } from "../tools";
import { campaignRunCall, campaignSignInsCall } from "./call";
import { startBreakingProxy } from "./edge/breaking-proxy";
import type { EdgeBreak } from "./edge/edge-break";
import type { Exchange } from "./edge/exchange";
import type { CampaignRunAnswer, CampaignRunCall, CampaignSignInsAnswer, RecordedAt } from "./edge/wire";
import { runPlaywright } from "./playwright";
import { runToTheEnd, tailOf } from "./processes";
import { cookieHeader, decoded, parseStorageState, rolesOf, secretsOf, SIGN_IN_HOOK, SIGNED_IN_AS, type StorageState } from "./sign-ins";

/** Under the 256 KB Peeps takes in an answer, with room for what goes round it. */
export const ANSWER_MAX_BYTES = 240 * 1024;
const REPORT_MAX_BYTES = 100 * 1024 * 1024;
/** Together with the run these end before Peeps stops waiting: it adds 5 minutes for them. */
const MASK_MS = 60_000;
const PACK_MS = 60_000;
const UPLOAD_MS = 2 * 60_000;
const SIGN_IN_MS = 5 * 60_000;
const MAX_STATE_BYTES = 1024 * 1024;

export interface CampaignDeps {
  /** Masks what tests and scripts print, sign-ins included once `addSecrets` has them. */
  redact: (text: string) => string;
  /** Masks the repository's own text, such as a test's title. */
  redactSource: (text: string) => string;
  addSecrets: (values: string[]) => void;
  /** Every value to mask that has no name to tell it by: what Peeps sent and the sign-ins hold. */
  secrets: () => string[];
  hookAt: (hook: string, scratchDir: string) => Promise<HookPlan>;
  /** The session's environment, as `run_tests` gives it to a test. */
  testEnv: () => Record<string, string>;
  /** For tests: takes the report instead of the network. */
  fetch?: typeof fetch;
  /** For tests: a report smaller than `REPORT_MAX_BYTES` that is already too big. */
  reportMaxBytes?: number;
}

export interface CampaignTools {
  specs: ToolSpec[];
  handlers: Record<string, ToolHandler>;
  /** Stops a run, waits until it has cleaned up, and deletes the private folder. */
  close: () => Promise<void>;
}

export function createCampaignTools(env: RunnerEnv, deps: CampaignDeps): CampaignTools {
  const stopping = new AbortController();
  const running = new Set<Promise<unknown>>();
  /** What the sign-ins hold that could let someone in. Nobody said that it does. */
  const signedInWith = new Set<string>();
  let home: Promise<string> | null = null;
  /** Made when it is first needed, for this user only (0700). */
  const privateFolder = () =>
    (home ??= mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), "peeps-campaign-")).then((dir) => realpath(dir)));
  const keep = (file: string, text: string) => writeFile(file, text, { mode: 0o600 });

  const exchangesOf = async (runId: string) => path.join(await privateFolder(), "runs", runId, "exchanges.json");
  const stateOf = async (role: string) => path.join(await privateFolder(), "states", `${role}.json`);

  /** The answers earlier runs of this job recorded, by the places Peeps names. */
  async function recorded(places: RecordedAt[]): Promise<Exchange[]> {
    const runs = new Map<string, Exchange[]>();
    const found: Exchange[] = [];
    for (const { runId, index } of places) {
      if (!runs.has(runId)) {
        const text = await readFile(await exchangesOf(runId), "utf8").catch(() => null);
        if (text === null) throw new ToolError(`this job has no run "${runId}" to take a recorded answer from`);
        runs.set(runId, JSON.parse(text) as Exchange[]);
      }
      const exchange = runs.get(runId)![index];
      if (!exchange) throw new ToolError(`run "${runId}" recorded ${runs.get(runId)!.length} requests, so it has none at ${index}`);
      found.push(exchange);
    }
    return found;
  }

  async function cookiesOf(role: string, origin: string): Promise<string> {
    const text = await readFile(await stateOf(role), "utf8").catch(() => null);
    if (text === null) throw new ToolError(`this job has no sign-in for the role "${role}": ask campaign_sign_ins for it first`);
    const header = cookieHeader(JSON.parse(text) as StorageState, origin);
    if (header === "") throw new ToolError(`the sign-in for the role "${role}" holds no cookie for ${origin}`);
    return header;
  }

  async function edgeOf({ edge, app }: CampaignRunCall): Promise<EdgeBreak | null> {
    if (edge === null) return null;
    if (edge.kind === "lose_write" || edge.kind === "stale_read") return { ...edge, recorded: await recorded(edge.recorded) };
    if (edge.kind !== "let_in") return edge;
    return {
      ...edge,
      refused: edge.refused === null ? null : await cookiesOf(edge.refused, app.origin),
      allowed: await cookiesOf(edge.allowed, app.origin),
    };
  }

  /** The secrets that came with the job, not with a sign-in. */
  const jobsOwn = () => jobSecrets(process.env, deps.secrets().filter((value) => !signedInWith.has(value)));

  /**
   * What to mask in a run's report. Pages keep addresses beside a sign-in, such
   * as the one to go back to. One the run asked for, or the start of one, lets
   * nobody in, and masked it would take the app's own address out of the report.
   */
  function secretsIn(exchanges: Exchange[], origin: string): string[] {
    const asked = [...new Set(exchanges.map(({ url }) => decoded(url.split("?")[0]!)))];
    const isAddress = (value: string) => new URL(origin).host === value || asked.some((address) => address.startsWith(value) || address.startsWith(origin + value));
    return [...jobsOwn(), ...[...signedInWith].filter((value) => !isAddress(decoded(value)))];
  }

  /**
   * Says in a masked copy of what a run recorded what Peeps needs to know of each
   * request: the roles whose sign-in it was sent with, and its path, where an id
   * a page also keeps was masked.
   */
  async function nameRequests(copy: string, exchanges: Exchange[], origin: string): Promise<void> {
    const files = await readdir(path.dirname(await stateOf("any"))).catch(() => []);
    const signIns = await Promise.all(
      files.map(async (file) => {
        const role = path.basename(file, ".json");
        return { role, cookies: cookieHeader(JSON.parse(await readFile(await stateOf(role), "utf8")) as StorageState, origin) };
      }),
    );
    const masked = JSON.parse(await readFile(copy, "utf8")) as Exchange[];
    // The masker leaves a shorter one in a path, where it is a word like any other.
    const own = jobsOwn().filter((secret) => secret.length >= 8);
    masked.forEach((copied, i) => {
      const { url, requestHeaders: { cookie } } = exchanges[i]!;
      const [address, ...query] = copied.url.split("?");
      const asked = url.split("?")[0]!;
      if (asked !== address && !own.some((secret) => decoded(asked).includes(secret))) copied.url = [asked, ...query].join("?");
      if (cookie) copied.requestHeaders.cookie = [copied.requestHeaders.cookie, ...rolesOf(cookie, signIns).map((role) => `${SIGNED_IN_AS}=${role}`)].join("; ");
    });
    await rm(copy);
    await keep(copy, JSON.stringify(masked));
  }

  /**
   * The report as one archive with the job's secrets masked, sent to the address
   * Peeps gave. Null, with a line in the log, when it can't be. What the run
   * recorded stays as it was, since a later run may be answered with it.
   */
  async function sendReport(dir: string, address: string, origin: string): Promise<CampaignRunAnswer["report"]> {
    const notSent = (why: string) => {
      // The address is a credential: neither it nor an error that may say it is printed.
      console.log(`[peeps] the campaign run's report was not sent: ${why}`);
      return null;
    };
    const report = await readFile(path.join(dir, "report.json"), "utf8").catch(() => null);
    // Named from the archive's root, so whoever unpacks it finds each trace.
    if (report !== null) await keep(path.join(dir, "report.json"), report.replaceAll(JSON.stringify(`${dir}/`).slice(1, -1), ""));
    const traces = (await readdir(path.join(dir, "test-results"), { recursive: true }).catch(() => []))
      .filter((file) => path.basename(file) === "trace.zip")
      .map((file) => path.join("test-results", file));
    const archive = path.join(dir, "report.tar.gz");
    const names = [...(report === null ? [] : ["report.json"]), "exchanges.json", "waits.json", ...traces];
    const exchanges = JSON.parse(await readFile(path.join(dir, "exchanges.json"), "utf8")) as Exchange[];
    const secrets = secretsIn(exchanges, origin);
    const masked = secrets.length === 0 ? dir : path.join(dir, "masked");
    if (masked !== dir) {
      const whole = path.join(dir, "whole");
      try {
        for (const name of names) {
          await mkdir(path.dirname(path.join(whole, name)), { recursive: true, mode: 0o700 });
          await link(path.join(dir, name), path.join(whole, name));
        }
        const done = await maskInto({ dir: whole, to: masked, spec: path.join(dir, "secrets.json"), secrets }, { budgetMs: MASK_MS, signal: stopping.signal });
        if (!done) return notSent("its secrets could not be masked");
        await nameRequests(path.join(masked, "exchanges.json"), exchanges, origin);
      } catch {
        return notSent("what it recorded could not be masked");
      }
    }
    try {
      await promisify(execFile)("tar", ["-czf", archive, "-C", masked, "--", ...names], { timeout: PACK_MS, signal: stopping.signal });
    } catch {
      return notSent("it could not be packed");
    }
    const { size } = await stat(archive);
    const most = deps.reportMaxBytes ?? REPORT_MAX_BYTES;
    if (size > most) return notSent(`it is ${size} bytes, and ${most} is the most`);
    const bytes = await readFile(archive);
    try {
      const answer = await (deps.fetch ?? fetch)(address, {
        method: "PUT",
        body: new Uint8Array(bytes),
        redirect: "error",
        signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(UPLOAD_MS)]),
      });
      await answer.body?.cancel();
      if (!answer.ok) return notSent(`the storage answered ${answer.status}`);
    } catch {
      return notSent("the storage could not be reached, or did not take it in time");
    }
    return { bytes: size, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  async function campaignRun(args: Record<string, unknown>): Promise<CampaignRunAnswer> {
    const call = campaignRunCall(args);
    const { app, overlay } = call;
    const root = await realpath(env.workspace);
    const files = await commitPaths(env.workspace, call.files);
    const placed = overlay && path.join(root, (await commitPaths(env.workspace, [overlay.file]))[0]!);
    if (overlay?.text.includes(REDACTED)) throw new ToolError(MASKED_WRITE);
    const edge = await edgeOf(call);
    const dir = path.dirname(await exchangesOf(call.runId));
    await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "EEXIST" ? new ToolError(`this job already has a run "${call.runId}"`) : error;
    });

    const behindProxy = async () => {
      for (const file of files) {
        const info = await lstat(path.join(root, file)).catch(() => null);
        if (!info?.isFile()) throw new ToolError(`no such file: ${file}`);
      }
      const proxy = await startBreakingProxy({
        appOrigin: app.origin,
        edge,
        allowedHosts: app.allowedHosts,
        shared: app.shared,
        notWrites: app.notWrites.map((source) => new RegExp(source)),
        outboundProxy: process.env.HTTPS_PROXY ?? process.env.https_proxy ?? null,
        // This machine's own addresses are never behind that proxy.
        noProxy: `localhost,127.0.0.0/8,::1,${process.env.NO_PROXY ?? process.env.no_proxy ?? ""}`,
        answerWithinMs: app.answerWithinMs,
      });
      try {
        const run = await runPlaywright(env, {
          dir,
          files: files.map((file) => path.join(root, file)),
          proxy: proxy.url,
          vars: deps.testEnv(),
          timeoutMs: call.timeoutMs,
          signal: stopping.signal,
        });
        const waits = proxy.waits();
        await keep(path.join(dir, "exchanges.json"), JSON.stringify(proxy.exchanges));
        await keep(path.join(dir, "waits.json"), JSON.stringify(waits));
        return {
          run,
          waits,
          broken: proxy.broken(),
          spoiled: proxy.spoiled(),
          heldBack: proxy.heldBack(),
          refusedHosts: proxy.refusedHosts(),
          refusedRequests: proxy.refusedRequests(),
        };
      } finally {
        await proxy.close();
      }
    };

    try {
      let seen: Awaited<ReturnType<typeof behindProxy>>;
      if (placed) {
        await writeFile(placed, overlay.text, { flag: "wx" }).catch(async (error: NodeJS.ErrnoException) => {
          // Half written it goes too; a file that was there before stays.
          if (error.code !== "EEXIST") await rm(placed, { force: true });
          throw new ToolError(`the overlay could not be written (${error.code ?? "unknown"}): ${overlay.file}`);
        });
      }
      try {
        seen = await behindProxy();
      } finally {
        if (placed) await rm(placed, { force: true });
      }
      const { run, waits } = seen;
      if (run.ended === "stopped") throw new ToolError("the job is stopping, so the run was stopped too");
      const masked = (text: string | null) => text && deps.redact(text);
      return fitted({
        runId: call.runId,
        results: run.results.map((result) => ({
          ...result,
          file: deps.redactSource(path.relative(root, result.file).split(path.sep).join("/")),
          title: deps.redactSource(result.title),
          project: deps.redactSource(result.project),
          failure: masked(result.failure),
        })),
        error: masked(run.error),
        durationMs: run.durationMs,
        broken: seen.broken,
        spoiled: masked(seen.spoiled),
        heldBack: masked(seen.heldBack),
        refusedHosts: seen.refusedHosts.map(deps.redact),
        refusedRequests: masked(seen.refusedRequests),
        slow: waits.filter(({ from, to }) => to - from > app.answerWithinMs).map((wait) => ({ ...wait, what: deps.redact(wait.what) })),
        report: call.token === undefined ? null : await sendReport(dir, call.token, app.origin),
      });
    } finally {
      // Later runs need only what this one recorded; the traces would fill the disk.
      for (const name of await readdir(dir)) if (name !== "exchanges.json") await rm(path.join(dir, name), { recursive: true, force: true });
    }
  }

  async function campaignSignIns(args: Record<string, unknown>): Promise<CampaignSignInsAnswer> {
    const { app, roles } = campaignSignInsCall(args);
    const dir = await mkdtemp(path.join(await privateFolder(), "sign-in-"));
    try {
      const hook = await deps.hookAt(SIGN_IN_HOOK, dir);
      if (hook.kind === "none") throw new ToolError(`the commit under test has no executable ${SIGN_IN_HOOK}`);
      if (hook.kind === "changed") throw new ToolError(`.peeps/ differs from the commit under test, so ${SIGN_IN_HOOK} was not run`);
      const out = path.join(dir, "out");
      await mkdir(out, { mode: 0o700 });
      const log = path.join(dir, "log");
      const { code, ended } = await runToTheEnd(hook.path, [out, app.origin, ...roles], {
        cwd: env.workingDirectory,
        env: { ...process.env, CI: "1", ...deps.testEnv() },
        log,
        timeoutMs: SIGN_IN_MS,
        signal: stopping.signal,
      });
      if (ended === "stopped") throw new ToolError("the job is stopping, so the sign-in was stopped too");

      const made: { role: string; state: string | null; why: string }[] = [];
      for (const role of roles) {
        const file = path.join(out, `${role}.json`);
        const info = await lstat(file).catch(() => null);
        const state = info?.isFile() && info.size <= MAX_STATE_BYTES ? parseStorageState(await readFile(file, "utf8")) : null;
        // Before anything the script said is passed on, whichever role it said it about.
        if (state) {
          const values = secretsOf(state);
          for (const value of values) signedInWith.add(value);
          deps.addSecrets(values);
        }
        made.push({ role, state: state && JSON.stringify(state), why: info ? `it wrote no Playwright storageState for this role, or one over ${MAX_STATE_BYTES / 1024} KB` : "it wrote no file for this role" });
      }
      const ending = ended === "out of time" ? `it did not finish in ${SIGN_IN_MS / 60_000} minutes` : `it ended with ${code ?? "no exit code"}`;
      const said = deps.redact(await tailOf(log));
      const problem = (why: string) => `${SIGN_IN_HOOK}: ${why}; ${ending}. ${said}`.trim().slice(0, 1000);

      const answer: CampaignSignInsAnswer = { signIns: [] };
      const states = path.dirname(await stateOf("any"));
      await mkdir(states, { recursive: true, mode: 0o700 });
      for (const { role, state, why } of made) {
        if (state !== null) await keep(path.join(states, `${role}.json`), state);
        // It must arrive whole, so it is never masked, and never cut.
        const whole = { role, storageState: state, problem: state === null ? problem(why) : null };
        answer.signIns.push(whole);
        if (jsonBytes(answer) > ANSWER_MAX_BYTES)
          Object.assign(whole, { storageState: null, problem: "This sign-in is too big to send together with the others." });
      }
      return answer;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** So `close` can wait for a call that is still cleaning up. */
  const tracked =
    (tool: (args: Record<string, unknown>) => Promise<unknown>): ToolHandler =>
    async (args) => {
      stopping.signal.throwIfAborted();
      const call = tool(args);
      running.add(call);
      try {
        return await call;
      } finally {
        running.delete(call);
      }
    };

  return {
    specs,
    handlers: { campaign_run: tracked(campaignRun), campaign_sign_ins: tracked(campaignSignIns) },
    async close() {
      stopping.abort(new ToolError("the job is stopping"));
      await Promise.allSettled(running);
      if (home) await rm(await home, { recursive: true, force: true });
    },
  };
}

/** The answer in the size Peeps takes: long texts are cut, then whole results left out, which `error` then says. */
export function fitted(answer: CampaignRunAnswer): CampaignRunAnswer {
  const cut = (text: string | null, max: number) => text && text.slice(0, max);
  const longestFirst = [...answer.slow].sort((a, b) => b.to - b.from - (a.to - a.from));
  const fits = {
    ...answer,
    error: cut(answer.error, 4000),
    spoiled: cut(answer.spoiled, 2000),
    heldBack: cut(answer.heldBack, 2000),
    refusedRequests: cut(answer.refusedRequests, 4000),
    refusedHosts: answer.refusedHosts.slice(0, 100).map((host) => host.slice(0, 260)),
    slow: longestFirst.slice(0, 100).map((wait) => ({ ...wait, what: wait.what.slice(0, 300) })),
  };
  for (let max = 4000; max > 100; max /= 2) {
    fits.results = answer.results.map((result) => ({ ...result, failure: cut(result.failure, max) }));
    if (jsonBytes(fits) <= ANSWER_MAX_BYTES) return fits;
  }
  const all = fits.results;
  const said = fits.error ? `${fits.error} ` : "";
  for (let count = all.length; count > 0 && jsonBytes(fits) > ANSWER_MAX_BYTES; ) {
    count = Math.floor(count / 2);
    fits.results = all.slice(0, count);
    fits.error = `${said}Only the first ${count} of ${all.length} results fit in this answer.`;
  }
  return fits;
}

const text = (description: string) => ({ type: "string", description });
const tool = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });
const specs: ToolSpec[] = [
  {
    name: "campaign_run",
    description:
      "Run these Playwright specs once, one after the other, with the repository's own config, behind a proxy that lets them reach only the app and can break one thing in its answers. Returns each test's result, what the proxy changed and refused, and what the app was slow to answer.",
    inputSchema: tool(
      {
        runId: text("Peeps' name for this run, new for each call"),
        files: { type: "array", items: { type: "string" }, description: "Repo-relative spec paths" },
        app: { type: "object", description: "The app a run may reach, and what it may do there" },
        edge: { type: ["object", "null"], description: "What to break, or null" },
        overlay: { type: ["object", "null"], description: "A new file that is in the checkout for this run only, or null" },
        timeoutMs: { type: "integer", description: "At most 14 minutes" },
        token: text("Optional signed https address to put the run's report at"),
      },
      ["runId", "files", "app", "edge", "overlay", "timeoutMs"],
    ),
  },
  {
    name: "campaign_sign_ins",
    description: `Sign in to the app as each role, with the repository's own ${SIGN_IN_HOOK}. Returns Playwright's storageState for each, or what went wrong.`,
    inputSchema: tool(
      {
        app: { type: "object", description: "The app's origin" },
        roles: { type: "array", items: { type: "string" }, description: "Role ids" },
      },
      ["app", "roles"],
    ),
  },
];
