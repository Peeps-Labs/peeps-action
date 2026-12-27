/**
 * The network drops, or Peeps can't answer, while a job is being set up: the job goes on once it's
 * back, Peeps sees one announce however many tries it took, and a refusal or an outage that lasts
 * still ends the job in bounded time.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { readRunnerEnv } from "../src/env";
import { PeepsClient, PeepsHttpError } from "../src/peeps";
import { requestPlan } from "../src/plan";
import { announceIdentity, announceRun, setupCall } from "../src/setup-calls";
import { exportWorkflowVariables } from "../src/shared-variables";

/**
 * What the server does with one request: a status to answer, `cut` before reading it, `lost` once
 * it was taken (the answer never arrives), `silent`: taken, and never answered, `slow`: answered
 * after 500 ms, or `closed`: the plan of a batch that is closed.
 */
type Step = number | "cut" | "lost" | "silent" | "slow" | "closed";

/** A Peeps that follows `steps` in order, then answers 200. It keeps batches as Peeps does: one per announce id. */
async function peepsThat(t: TestContext, steps: Step[]) {
  const requests: Array<{ path: string; step: Step; body: Record<string, unknown> }> = [];
  const batches = new Map<string, { batchId: string }>();
  const server = createServer((req, res) => {
    const step = steps.shift() ?? 200;
    const { pathname } = new URL(req.url ?? "/", "http://x");
    if (step === "cut") {
      requests.push({ path: pathname, step, body: {} });
      req.socket.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      requests.push({ path: pathname, step, body });
      const taken = typeof step === "string" || step < 300;
      let answer: unknown = { value: "eyJ.token" };
      if (pathname === "/api/v1/ci/batches" && taken) {
        const id = String(body.announceId ?? requests.length);
        if (!batches.has(id)) batches.set(id, { batchId: `batch-${batches.size + 1}` });
        answer = { batches: [batches.get(id)] };
      }
      if (step === "lost") return void req.socket.destroy();
      if (step === "silent") return;
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
        res.end(JSON.stringify(value));
      };
      if (step === "closed") return send(409, { error: "batch_closed" });
      if (step === "slow") return void setTimeout(() => send(200, answer), 500);
      send(step, taken ? answer : { error: "no" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, batches };
}

function clientFor(url: string, extra: NodeJS.ProcessEnv = {}): PeepsClient {
  process.env.PEEPS_API_KEY = "test-key";
  return new PeepsClient(readRunnerEnv({ GITHUB_WORKSPACE: "/tmp", GITHUB_SHA: "a".repeat(40), PEEPS_API_URL: url, INPUT_MODE: "report", ...extra }));
}

function logged(t: TestContext): string[] {
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  return lines;
}

const announce = (peeps: PeepsClient, options?: Parameters<typeof announceRun>[2]) =>
  announceRun<{ batches: Array<{ batchId: string }> }>(peeps, { sha: "a", tests: [], ...announceIdentity() }, options);

test("a call answered at once is made once, with no wait", async (t) => {
  const lines = logged(t);
  const { url, requests } = await peepsThat(t, []);
  const started = Date.now();
  await announce(clientFor(url));
  assert.equal(requests.length, 1);
  assert.ok(Date.now() - started < 900);
  assert.deepEqual(lines, []);
});

test("an announce cut off, then answered 503, goes through with the same body", async (t) => {
  const lines = logged(t);
  const { url, requests, batches } = await peepsThat(t, ["cut", 503]);
  assert.deepEqual(await announce(clientFor(url)), { batches: [{ batchId: "batch-1" }] });
  assert.deepEqual(requests.map((r) => r.step), ["cut", 503, 200]);
  assert.deepEqual(requests[1]!.body, requests[2]!.body);
  assert.equal(batches.size, 1);
  assert.match(lines[0]!, /did not answer \/api\/v1\/ci\/batches, trying again: .*\((UND_ERR_SOCKET|ECONNRESET)/);
});

test("an announce whose answer was lost after Peeps took it ends with one batch", async (t) => {
  logged(t);
  const { url, requests, batches } = await peepsThat(t, ["lost"]);
  assert.deepEqual(await announce(clientFor(url)), { batches: [{ batchId: "batch-1" }] });
  assert.equal(requests.length, 2);
  assert.equal(batches.size, 1);
});

test("two announces of one job are two batches", async (t) => {
  const { url, batches } = await peepsThat(t, []);
  const peeps = clientFor(url);
  await announce(peeps);
  await announce(peeps);
  assert.equal(batches.size, 2);
});

test("an announce with no id is refused here, before Peeps makes a batch of each try", () => {
  assert.throws(() => announceRun({ post: () => assert.fail("not sent") }, { sha: "a" }), /needs its id/);
});

test("a refusal is final", async (t) => {
  for (const status of [400, 401, 403, 404, 409, 413]) {
    const { url, requests } = await peepsThat(t, [status]);
    await assert.rejects(announce(clientFor(url)), (error: unknown) => error instanceof PeepsHttpError && error.status === status);
    assert.equal(requests.length, 1, String(status));
  }
});

test("a network that stays away ends the call when the budget is spent, and leaves none for the next", async (t) => {
  logged(t);
  const { url, requests } = await peepsThat(t, Array<Step>(20).fill("cut"));
  const peeps = clientFor(url);
  const started = Date.now();
  await assert.rejects(announce(peeps, { budgetMs: 2_500 }), /fetch failed/);
  assert.ok(Date.now() - started < 2_500);
  const tries = requests.length;
  assert.equal(tries, 2);
  await assert.rejects(announce(peeps, { budgetMs: 2_500 }), /fetch failed/);
  assert.equal(requests.length, tries + 1);
});

test("a slow answer is waited for: Peeps would go on with a try given up here", async (t) => {
  const lines = logged(t);
  const { url, requests } = await peepsThat(t, ["slow"]);
  assert.deepEqual(await announce(clientFor(url), { budgetMs: 100 }), { batches: [{ batchId: "batch-1" }] });
  assert.equal(requests.length, 1);
  assert.deepEqual(lines, []);
});

test("a batch found closed after an answer was lost fails the job: it may have been refused", async (t) => {
  logged(t);
  const refused = await peepsThat(t, ["lost", "closed"]);
  await assert.rejects(requestPlan(clientFor(refused.url), "session", {}), /batch_closed/);
  assert.equal(refused.requests.length, 2);
  const cancelled = await peepsThat(t, ["closed"]);
  assert.equal(await requestPlan(clientFor(cancelled.url), "session", {}), null);
});

test("the caller's signal ends the tries, in a wait or in a request", async (t) => {
  logged(t);
  const waiting = await peepsThat(t, Array<Step>(20).fill("cut"));
  await assert.rejects(announce(clientFor(waiting.url), { signal: AbortSignal.timeout(300) }));
  assert.equal(waiting.requests.length, 1);
  const silent = await peepsThat(t, ["silent"]);
  const started = Date.now();
  await assert.rejects(announce(clientFor(silent.url), { signal: AbortSignal.timeout(300) }));
  assert.equal(silent.requests.length, 1);
  assert.ok(Date.now() - started < 900);
});

test("the plan, the variables and any other setup call wait a drop out too", async (t) => {
  logged(t);
  const { url, requests } = await peepsThat(t, ["cut", 200, 502, 200, "cut", 200]);
  const peeps = clientFor(url);
  assert.ok(await requestPlan(peeps, "session", { tests: [] }));
  await exportWorkflowVariables(readRunnerEnv({ GITHUB_WORKSPACE: "/tmp", PEEPS_API_URL: url, INPUT_MODE: "report", "INPUT_PEEPS-ENVIRONMENT": "staging" }), peeps);
  await setupCall(peeps, "/api/v1/ci/inventory", {});
  assert.deepEqual(requests.map((r) => r.step), ["cut", 200, 502, 200, "cut", 200]);
});

test("GitHub's token request survives a cut connection, and a refusal of it is still final", async (t) => {
  const lines = logged(t);
  const github = await peepsThat(t, ["cut"]);
  const oidc = (url: string) => clientFor("http://127.0.0.1:1", { GITHUB_ACTIONS: "true", ACTIONS_ID_TOKEN_REQUEST_URL: `${url}/token`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request" });
  assert.equal(await oidc(github.url).token(), "eyJ.token");
  assert.equal(github.requests.length, 2);
  assert.match(lines[0]!, /OIDC token request failed; retrying \(1\/5\)/);
  const refused = await peepsThat(t, [403]);
  await assert.rejects(oidc(refused.url).token(), /id-token: write/);
  assert.equal(refused.requests.length, 1);
});
