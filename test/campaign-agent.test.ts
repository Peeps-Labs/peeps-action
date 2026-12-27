/**
 * When a job is a campaign's: only with `PEEPS_CAMPAIGN=1` and a session Peeps
 * calls a campaign. The last test runs the committed bundle as a job does, and
 * stops it in the middle of a run.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAgent, summarizeArgs } from "../src/agent";
import { EDGE_HASH } from "../src/campaign/edge-hash";
import type { PeepsClient } from "../src/peeps";
import { createToolServer, type ToolSpec } from "../src/tools";
import { changes, listen, notesApp, notesRepository, OWNER_COOKIE, processesOf } from "./support/campaign-job";

interface Attached { tools: ToolSpec[]; runnerInfo: Record<string, unknown> }
type Outcome = { ok: boolean; error?: string; result?: unknown };

/** A session of `kind` that is asked for each of `tools` once, without arguments. */
async function session(t: TestContext, kind: string, campaign: string | undefined, tools: string[]) {
  const before = process.env.PEEPS_CAMPAIGN;
  if (campaign === undefined) delete process.env.PEEPS_CAMPAIGN;
  else process.env.PEEPS_CAMPAIGN = campaign;
  t.after(() => (before === undefined ? delete process.env.PEEPS_CAMPAIGN : (process.env.PEEPS_CAMPAIGN = before)));
  t.mock.method(console, "log", () => {});
  const env = await notesRepository(t);
  let attached: Attached | undefined;
  const outcomes: Record<string, Outcome> = {};
  const calls = tools.map((tool, i) => ({ id: tool, seq: i + 1, tool, args: {} }));
  await runAgent(env, {
    post: async (route: string, body: unknown) => {
      if (route.endsWith("/attach")) {
        attached = body as Attached;
        return { sessionId: "s1", kind, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      }
      outcomes[/calls\/(\w+)\/result$/.exec(route)![1]!] = body as Outcome;
      return {};
    },
    getOrNull: async () => {
      const call = calls.shift();
      if (!call) throw new Error("GET calls → 410");
      return { call };
    },
    token: async () => "t",
  } as unknown as PeepsClient);
  return { attached: attached!, outcomes, env };
}
const ALL = ["campaign_run", "campaign_sign_ins", "run_tests", "git_commit_push"];

for (const campaign of [undefined, "", "0", "true"]) {
  test(`with PEEPS_CAMPAIGN ${campaign === undefined ? "unset" : JSON.stringify(campaign)} a job says and serves what it always did`, async (t) => {
    const { attached, outcomes, env } = await session(t, "heal", campaign, ALL);
    assert.deepEqual(attached.tools, createToolServer(env).specs);
    assert.deepEqual(attached.tools.map((tool) => tool.name), ["read_file", "list_files", "grep", "write_file", "apply_patch", "run_tests", "git_status", "git_diff", "git_commit_push"]);
    assert.deepEqual(Object.keys(attached.runnerInfo), ["workingDirectory", "configPath", "node", "sha", "ref", "actionVersion", "capabilities", "checkoutSha", "framework"]);
    assert.deepEqual(outcomes, {
      campaign_run: { ok: false, error: "unknown tool campaign_run" },
      campaign_sign_ins: { ok: false, error: "unknown tool campaign_sign_ins" },
      run_tests: { ok: false, error: 'argument "file" must be a non-empty string' },
      git_commit_push: { ok: false, error: 'argument "branch" must be a non-empty string' },
    });
  });
}

test("a campaign's job declares its tools and its copy of the shared files, and gives up run_tests and the push", async (t) => {
  const { attached, outcomes } = await session(t, "campaign", "1", ALL);
  assert.deepEqual(attached.tools.slice(-2).map((tool) => tool.name), ["campaign_run", "campaign_sign_ins"]);
  assert.deepEqual(attached.runnerInfo.campaign, { protocol: 1, edgeHash: EDGE_HASH });
  assert.deepEqual(outcomes, {
    campaign_run: { ok: false, error: 'argument "campaign_run" has no "runId"' },
    campaign_sign_ins: { ok: false, error: 'argument "campaign_sign_ins" has no "app"' },
    run_tests: { ok: false, error: "run_tests is not available in a campaign's session" },
    git_commit_push: { ok: false, error: "git_commit_push is not available in a campaign's session" },
  });
});

test("the same job attached to another kind of session serves neither campaign tool, and run_tests as always", async (t) => {
  const { outcomes } = await session(t, "heal", "1", ALL);
  assert.equal(outcomes.campaign_run!.error, "unknown tool campaign_run");
  assert.equal(outcomes.campaign_sign_ins!.error, "unknown tool campaign_sign_ins");
  assert.equal(outcomes.run_tests!.error, 'argument "file" must be a non-empty string');
});

test("a campaign's session on a job that isn't set up for one gets no campaign tool, and no run past the proxy", async (t) => {
  const { attached, outcomes } = await session(t, "campaign", undefined, ALL);
  assert.equal("campaign" in attached.runnerInfo, false);
  assert.equal(outcomes.campaign_run!.error, "unknown tool campaign_run");
  assert.match(outcomes.run_tests!.error!, /not available/);
});

test("the job log says neither an overlay's text nor the upload address", () => {
  const said = summarizeArgs({ runId: "r1", overlay: { file: "a.spec.ts", text: "const x = 1;" }, token: "https://storage.example.com/x" });
  assert.equal(said, 'runId="r1"');
});

test("a job told to stop in the middle of a run leaves no process, file or sign-in behind, and has printed no secret", async (t) => {
  const app = await notesApp(t);
  const env = await notesRepository(t);
  const temp = await mkdtemp(path.join(tmpdir(), "peeps-campaign-temp-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const calls: object[] = [
    { id: "c1", seq: 1, tool: "campaign_sign_ins", args: { app: { origin: app.origin }, roles: ["owner", "stranger"] } },
    {
      id: "c2", seq: 2, tool: "campaign_run",
      args: {
        runId: "r1", files: ["e2e/tests/hanging.spec.ts"], edge: null, timeoutMs: 60_000, token: "https://127.0.0.1:9/put?sig=upload-secret",
        app: { origin: app.origin, allowedHosts: [], shared: null, notWrites: [], answerWithinMs: 5000 },
        overlay: { file: "e2e/tests/hanging.spec.ts", text: `/* overlay-text */ ${await readFile(path.join(env.suite, "tests/hangs.spec.ts"), "utf8")}` },
      },
    },
  ];
  const results: string[] = [];
  const peeps = await listen(
    t,
    createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += String(chunk);
      const answer = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (req.url!.endsWith("/attach")) return answer({ sessionId: "s1", kind: "campaign", expiresAt: new Date(Date.now() + 600_000).toISOString(), environment: { name: "staging", baseUrl: app.origin } });
      if (req.url!.endsWith("/result")) results.push(body);
      if (req.method === "POST") return answer({});
      const call = calls.shift();
      if (call) answer({ call });
      else res.writeHead(204).end();
    }),
  );
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GITHUB_|GITLAB_|CI_|ACTIONS_|INPUT_|PEEPS_|BASE_URL$)/.test(name)));
  const child = spawn(process.execPath, [path.resolve(__dirname, "../dist/index.js")], {
    env: {
      ...clean, GITHUB_WORKSPACE: env.workspace, RUNNER_TEMP: temp, PEEPS_API_URL: peeps, PEEPS_API_KEY: "fake-test-key", PEEPS_CAMPAIGN: "1",
      INPUT_MODE: "agent", "INPUT_SESSION-ID": "s1", "INPUT_WORKING-DIRECTORY": "e2e", INPUT_CONFIG: "playwright.config.ts",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (log += chunk.toString()));
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const deadline = Date.now() + 40_000;
  while ((await processesOf(app.origin)).filter((line) => line === "sleep 987").length < 2) {
    assert.ok(Date.now() < deadline, `the spec never ran:\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.match(changes(env.workspace), /hanging\.spec\.ts/);
  child.kill("SIGTERM");
  assert.equal(await exited, 143, log);

  assert.deepEqual(await processesOf(app.origin), []);
  assert.equal(changes(env.workspace), "");
  assert.deepEqual((await readdir(temp)).filter((name) => name.startsWith("peeps-campaign-")), []);
  assert.ok(results[0]!.includes(OWNER_COOKIE.split("=")[1]!), "the sign-in itself reached Peeps");
  assert.match(log, /#1 campaign_sign_ins\(app=.*, roles=\["owner","stranger"\]\) → ok/);
  assert.doesNotMatch(log, /owner-session|stored-token|upload-secret|overlay-text/);
});
