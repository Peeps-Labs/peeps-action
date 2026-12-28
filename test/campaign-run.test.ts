/**
 * The campaign's tools on a real Playwright, a real browser and a small app.
 * One job for the whole file: a run may use what an earlier one recorded.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import fs, { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { makeCertificate, type Wait } from "../src/campaign/edge/breaking-proxy";
import type { Exchange } from "../src/campaign/edge/exchange";
import type { CampaignRunAnswer, CampaignRunCall, CampaignSignInsAnswer } from "../src/campaign/edge/wire";
import { createCampaignTools, type CampaignDeps } from "../src/campaign/tools";
import { createToolServer, makeRedactor } from "../src/tools";
import { changes, GUEST_COOKIE, LAST_TEAM, listen, notesApp, notesRepository, OWNER_COOKIE, processesOf } from "./support/campaign-job";

const cleanups: (() => Promise<unknown>)[] = [];
const file = { after: (fn: () => Promise<unknown>) => void cleanups.unshift(fn) } as never;
after(async () => {
  for (const clean of cleanups) await clean();
});

const job = (async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "peeps-campaign-temp-"));
  cleanups.unshift(() => rm(temp, { recursive: true, force: true }));
  process.env.RUNNER_TEMP = temp;
  const app = await notesApp(file);
  const env = await notesRepository(file);
  const server = createToolServer(env);
  const secrets: string[] = [];
  const uploads: { url: string; method?: string; body: Buffer }[] = [];
  let uploadStatus = 200;
  const deps: CampaignDeps = {
    redact: (text) => makeRedactor(process.env, secrets)(text),
    redactSource: server.redactSource,
    addSecrets: (values) => void secrets.push(...values),
    secrets: () => secrets,
    hookAt: server.hookAt,
    testEnv: () => ({ BASE_URL: app.origin }),
    fetch: async (url, init) => {
      uploads.push({ url: String(url), method: init?.method, body: Buffer.from(init?.body as Uint8Array) });
      return new Response("", { status: uploadStatus });
    },
  };
  const tools = createCampaignTools(env, deps);
  cleanups.unshift(() => tools.close());
  let count = 0;
  const run = async (spec: string, more: Partial<CampaignRunCall> = {}) => {
    await app.reset();
    app.seen.writes = 0;
    const call: CampaignRunCall = {
      runId: `run-${++count}`,
      files: [`e2e/tests/${spec}.spec.ts`],
      app: { origin: app.origin, allowedHosts: [], shared: { neverDo: [] }, notWrites: [], answerWithinMs: 5000 },
      edge: null,
      overlay: null,
      timeoutMs: 60_000,
      ...more,
    };
    return (await tools.handlers.campaign_run!({ ...call })) as CampaignRunAnswer;
  };
  return { app, env, temp, deps, tools, run, uploads, answerUploads: (status: number) => (uploadStatus = status) };
})();

const report = { token: "https://storage.example.com/put?sig=upload-secret" };
const add = { key: "POST /api/notes", after: 0 };
const count = { key: "GET /api/notes", after: 1 };
/** The run that breaks nothing and is recorded, asked for by whichever test needs it first. */
let green: Promise<CampaignRunAnswer & { exchanges: Exchange[]; waits: Wait[]; unpacked: string }> | undefined;
const greenRun = () =>
  (green ??= (async () => {
    const { run, uploads, temp } = await job;
    const answer = await run("add", { runId: "green", ...report });
    const unpacked = path.join(temp, "unpacked");
    await mkdir(unpacked);
    await writeFile(path.join(temp, "green.tar.gz"), uploads[0]!.body);
    execFileSync("tar", ["-xzf", path.join(temp, "green.tar.gz"), "-C", unpacked]);
    const read = async (name: string) => JSON.parse(await readFile(path.join(unpacked, name), "utf8")) as never;
    return { ...answer, exchanges: await read("exchanges.json"), waits: await read("waits.json"), unpacked };
  })());

test("a passing spec passes behind the proxy, and nothing of the repository's own config gets in the way", async () => {
  const { app, env } = await job;
  const { results, ...rest } = await greenRun();
  assert.deepEqual(results.map(({ durationMs, ...r }) => (assert.ok(durationMs > 0), r)), [
    { file: "e2e/tests/add.spec.ts", title: "adds a note", project: "web", passed: true, failure: null, failedAt: null },
  ]);
  assert.equal(rest.error, null);
  assert.deepEqual([rest.broken, rest.spoiled, rest.heldBack, rest.refusedHosts, rest.refusedRequests, rest.slow], [0, null, null, [], null, []]);
  assert.equal(app.seen.writes, 1);
  // The page's own requests, and the one the test sent by `request`, came through the proxy.
  assert.deepEqual(rest.exchanges.map((e) => `${e.method} ${new URL(e.url).pathname}`).filter((e) => !e.includes("favicon")), [
    "GET /", "GET /api/notes", "POST /api/notes", "GET /api/notes", "GET /api/notes",
  ]);
  for (const left of ["web-server-started", "own-reporter-ran"]) assert.equal(existsSync(path.join(env.suite, left)), false, left);
  assert.equal(changes(env.workspace), "");
});

test("the report is one archive: its size and hash are the answer's, and it names its traces from its own root", async () => {
  const { uploads } = await job;
  const { report: sent, unpacked } = await greenRun();
  const [upload] = uploads;
  assert.deepEqual([upload!.url, upload!.method], [report.token, "PUT"]);
  assert.deepEqual(sent, { bytes: upload!.body.length, sha256: createHash("sha256").update(upload!.body).digest("hex") });
  const { suites } = JSON.parse(await readFile(path.join(unpacked, "report.json"), "utf8")) as { suites: { suites?: unknown; specs: { tests: { results: { attachments: { name: string; path: string }[] }[] }[] }[] }[] };
  const trace = suites[0]!.specs[0]!.tests[0]!.results[0]!.attachments.find((a) => a.name === "trace")!.path;
  assert.match(trace, /^test-results\//);
  assert.ok((await stat(path.join(unpacked, trace))).size > 1000);
  assert.deepEqual((await readdir(unpacked)).sort(), ["exchanges.json", "report.json", "test-results", "waits.json"]);
});

test("refuse_write: the same spec fails, the app never gets the write, and the failure has its moment", async () => {
  const { app, run } = await job;
  const from = Date.now();
  const answer = await run("add", { edge: { kind: "refuse_write", requests: [add] } });
  assert.equal(answer.broken, 1);
  assert.equal(app.seen.writes, 0);
  const [result] = answer.results;
  assert.equal(answer.results.length, 1, "once: the repository's own retries don't count");
  assert.equal(result!.passed, false);
  assert.match(result!.failure!, /toBeVisible/);
  assert.doesNotMatch(result!.failure!, /\u001b/);
  assert.ok(result!.failedAt! >= from + 2000 && result!.failedAt! <= Date.now(), String(result!.failedAt));
  assert.equal(answer.error, null);
});

test("lose_write and stale_read answer with what an earlier run of this job recorded", async () => {
  const { app, run } = await job;
  const { exchanges } = await greenRun();
  const at = (method: string) => exchanges.findIndex((e) => e.method === method && new URL(e.url).pathname === "/api/notes");
  const lost = await run("add", { edge: { kind: "lose_write", requests: [add], recorded: [{ runId: "green", index: at("POST") }] } });
  assert.deepEqual([lost.broken, lost.spoiled, app.seen.writes], [1, null, 0]);
  assert.equal(lost.results[0]!.passed, true, "the page says Saved, though nothing was");

  const stale = await run("count", { edge: { kind: "stale_read", requests: [count], recorded: [{ runId: "green", index: at("GET") }] } });
  assert.deepEqual([stale.broken, stale.spoiled, app.seen.writes], [1, null, 1]);
  assert.match(stale.results[0]!.failure!, /Notes: 1/);
});

test("a run or a place this job never recorded is refused, not guessed", async () => {
  const { run } = await job;
  await greenRun();
  const edge = (runId: string, index: number) => ({ edge: { kind: "lose_write" as const, requests: [add], recorded: [{ runId, index }] } });
  await assert.rejects(run("add", edge("never", 0)), /no run "never"/);
  await assert.rejects(run("add", edge("green", 999)), /has none at 999/);
  await assert.rejects(run("add", { runId: "green" }), /already has a run "green"/);
});

test("every page and context reaches only the app; other hosts are named, and slow answers too", async () => {
  const { run, app } = await job;
  const answer = await run("elsewhere", {
    app: { origin: app.origin, allowedHosts: [], shared: { neverDo: [] }, notWrites: [], answerWithinMs: 300 },
  });
  assert.equal(answer.results[0]!.failure, null);
  assert.deepEqual([...answer.refusedHosts].sort(), ["elsewhere.example", "second.example", "third.example"]);
  assert.deepEqual(answer.slow.map(({ what, over }) => ({ what, over })), [{ what: "GET /slow", over: true }]);
});

test("an https app is read too: the browser takes the proxy's certificate, and the app's own is checked", async (t) => {
  const { run } = await job;
  const origin = (await listen(t, createSecureServer(await makeCertificate("127.0.0.1"), (_, res) => res.end("never sent on")))).replace("http:", "https:");
  // No one vouches for this app's certificate, so what the test gets is the proxy's own 502.
  const answer = await run("", {
    app: { origin, allowedHosts: [], shared: null, notWrites: [], answerWithinMs: 5000 },
    files: ["e2e/tests/secure.spec.ts"],
    overlay: {
      file: "e2e/tests/secure.spec.ts",
      text: `import { test, expect } from "@playwright/test";
test("gets an answer over https", async ({ page, request }) => {
  const answers = [await page.goto("${origin}/"), await request.get("${origin}/")];
  for (const answer of answers) {
    expect(answer!.status()).toBe(502);
    expect(await answer!.text()).toContain("The app did not answer: Error: self-signed certificate");
  }
});\n`,
    },
  });
  assert.equal(answer.results[0]!.failure, null);
});

test("a project keeps the launch options its config gives every project, but for their proxy", async () => {
  const { run } = await job;
  const text = `import { test, expect } from "@playwright/test";
test("starts as the config says", async ({}, info) => { expect(info.project.use.launchOptions).toEqual({ args: ["--lang=nl"] }); });
`;
  const answer = await run("", { files: ["e2e/tests/launch.spec.ts"], overlay: { file: "e2e/tests/launch.spec.ts", text } });
  assert.deepEqual(answer.results.map((r) => r.failure), [null]);
});

test("the runner's own way out is for the hosts it is meant for: this machine's and those in NO_PROXY are reached without it", async (t) => {
  const { run, app } = await job;
  const asked: string[] = [];
  const wayOut = createServer().on("connect", (req, client) => {
    asked.push(req.url!);
    client.end("HTTP/1.1 407 Not here\r\n\r\n");
  });
  const before = { ...process.env };
  t.after(() => {
    for (const name of ["HTTPS_PROXY", "NO_PROXY"]) before[name] === undefined ? delete process.env[name] : (process.env[name] = before[name]);
  });
  process.env.HTTPS_PROXY = await listen(t, wayOut);
  process.env.NO_PROXY = "inside.invalid";
  const text = `import { test, expect } from "@playwright/test";
test("asks around", async ({ request }) => {
  expect((await request.get("/api/notes")).ok()).toBe(true);
  for (const host of ["outside", "inside"]) await expect(request.get("https://" + host + ".invalid/")).rejects.toThrow();
});
`;
  const answer = await run("", {
    app: { origin: app.origin, allowedHosts: ["outside.invalid", "inside.invalid"], shared: null, notWrites: [], answerWithinMs: 5000 },
    files: ["e2e/tests/around.spec.ts"],
    overlay: { file: "e2e/tests/around.spec.ts", text },
  });
  assert.deepEqual(answer.results.map((r) => r.failure), [null]);
  assert.deepEqual([...new Set(asked)], ["outside.invalid:443"]);
});

test("a request the shared app must not get is refused, and the answer says so", async () => {
  const { run, app } = await job;
  const answer = await run("add", {
    app: { origin: app.origin, allowedHosts: [], shared: { neverDo: ["notes"] }, notWrites: [], answerWithinMs: 5000 },
  });
  assert.match(answer.refusedRequests!, /POST \/api\/notes: this app's settings forbid "notes"/);
  assert.equal(app.seen.writes, 0);
});

test("a spec that doesn't load says why nothing ran, and files come in one run", async () => {
  const { run } = await job;
  const broken = await run("broken");
  assert.deepEqual(broken.results, []);
  assert.match(broken.error!, /No test ran\.[\s\S]*not-there/);
  const two = await run("", { files: ["e2e/tests/plans.spec.ts", "e2e/tests/add.spec.ts"], edge: { kind: "refuse_write", requests: [add] } });
  assert.deepEqual(two.results.map((r) => [r.title, r.passed]), [["adds a note", false], ["keeps a guest out of the plans", true]]);
});

test("an overlay is there for its run only, and takes no file's place", async () => {
  const { run, env } = await job;
  const text = 'import { test, expect } from "@playwright/test";\ntest("is only visiting", () => { expect(1).toBe(1); });\n';
  const visit = { files: ["e2e/tests/visit.spec.ts"], overlay: { file: "e2e/tests/visit.spec.ts", text } };
  const answer = await run("", visit);
  assert.deepEqual(answer.results.map((r) => [r.file, r.title, r.passed]), [["e2e/tests/visit.spec.ts", "is only visiting", true]]);
  assert.equal(changes(env.workspace), "");

  const before = await readFile(path.join(env.suite, "tests/add.spec.ts"), "utf8");
  await assert.rejects(run("add", { overlay: { file: "e2e/tests/add.spec.ts", text } }), /could not be written \(EEXIST\)/);
  assert.equal(await readFile(path.join(env.suite, "tests/add.spec.ts"), "utf8"), before);
  for (const file of ["../out.spec.ts", "/tmp/out.spec.ts", ".github/workflows/x.yml", ".peeps/campaign/x", ".env", "node_modules/x.ts"])
    await assert.rejects(run("add", { overlay: { file, text } }), /path|hooks|workflow/, file);
  await assert.rejects(run("add", { overlay: { file: "e2e/tests/b.spec.ts", text: "const key = '[redacted]';" } }), /\[redacted\]/);
  for (const file of ["../add.spec.ts", "e2e/tests/none.spec.ts", "e2e/tests", "node_modules/@playwright/test/index.js"])
    await assert.rejects(run("add", { files: [file] }), /path|no such file/, file);
  assert.equal(changes(env.workspace), "");
});

test("a test counts as Playwright counts it: one marked to fail, one that skips itself, and one that asks for a second try", async () => {
  const { run } = await job;
  const text = `import { test, expect } from "@playwright/test";
test("marked to fail, and does", () => { test.fail(); expect(1).toBe(2); });
test("marked to fail, and passes", () => { test.fail(); });
test("skips itself", () => { test.skip(); });
test.describe("tried again", () => {
  test.describe.configure({ retries: 1 });
  test("passes the second time", ({}, info) => { expect(info.retry).toBe(1); });
});
`;
  const { results, error } = await run("", { files: ["e2e/tests/counted.spec.ts"], overlay: { file: "e2e/tests/counted.spec.ts", text } });
  assert.equal(error, null);
  assert.deepEqual(results.map((r) => [r.title, r.passed]), [
    ["marked to fail, and does", true],
    ["marked to fail, and passes", false],
    ["skips itself", false],
    ["passes the second time", false],
  ]);
  assert.match(results[1]!.failure!, /marked to fail/);
});

test("over by itself: what a test left running is stopped too", async () => {
  const { run, app } = await job;
  const text = `import { test } from "@playwright/test";
import { spawn } from "node:child_process";
test("leaves one behind", () => { spawn("sleep", ["986"], { detached: true, stdio: "ignore" }).unref(); });
`;
  const { results } = await run("", { files: ["e2e/tests/leaves.spec.ts"], overlay: { file: "e2e/tests/leaves.spec.ts", text } });
  assert.deepEqual(results.map((r) => r.passed), [true]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await processesOf(app.origin), []);
});

test("out of time: nothing keeps running, nothing is left in the checkout, and the next call works", async () => {
  const { run, env, app } = await job;
  const text = await readFile(path.join(env.suite, "tests/hangs.spec.ts"), "utf8");
  const hanging = run("", { files: ["e2e/tests/hanging.spec.ts"], overlay: { file: "e2e/tests/hanging.spec.ts", text }, timeoutMs: 8000 });
  await new Promise((resolve) => setTimeout(resolve, 6000));
  const meanwhile = (await processesOf(app.origin)).join("\n");
  for (const program of [/playwright/, /--remote-debugging-pipe/, /sleep 987\n[\s\S]*sleep 987/]) assert.match(meanwhile, program);
  const answer = await hanging;
  assert.match(answer.error!, /^The time ran out after 8 s/);
  assert.deepEqual(answer.results.map((r) => [r.title, r.passed]), [["comes first", true]]);
  assert.ok(answer.durationMs < 14_000, String(answer.durationMs));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await processesOf(app.origin), []);
  assert.equal(changes(env.workspace), "");
  assert.equal((await run("add")).results[0]!.passed, true);
});

// ---------------------------------------------------------------- signing in

const signIns = async (roles: string[]) => {
  const { app, tools } = await job;
  return ((await tools.handlers.campaign_sign_ins!({ app: { origin: app.origin }, roles })) as CampaignSignInsAnswer).signIns;
};

test("let_in: a role this job has no sign-in for is refused by name", async () => {
  const { run } = await job;
  await assert.rejects(run("plans", { edge: { kind: "let_in", refused: null, allowed: "nobody-yet" } }), /no sign-in for the role "nobody-yet"/);
});

test("the repository's script signs in as each role: whole sign-ins, and its own words where it could not", async () => {
  const [owner, stranger, odd] = await signIns(["owner", "stranger", "odd"]);
  const state = JSON.parse(owner!.storageState!) as { cookies: { value: string }[]; origins: { localStorage: { value: string }[] }[] };
  assert.equal(owner!.problem, null);
  assert.equal(`session=${state.cookies[0]!.value}`, OWNER_COOKIE, "never masked");
  assert.match(state.origins[0]!.localStorage[0]!.value, /stored-token-owner/);
  assert.equal(stranger!.storageState, null);
  assert.match(stranger!.problem!, /it wrote no file for this role; it ended with 3\. [\s\S]*no account for stranger beside \[redacted\]/);
  assert.equal(odd!.storageState, null);
  assert.match(odd!.problem!, /no Playwright storageState/);
});

test("let_in: the refused person's page is asked for as the one let in", async () => {
  const { run, app } = await job;
  await signIns(["owner", "guest"]);
  assert.equal((await run("plans")).results[0]!.passed, true);
  app.seen.cookies.length = 0;
  const answer = await run("plans", { edge: { kind: "let_in", refused: "guest", allowed: "owner" } });
  assert.deepEqual([answer.broken > 0, answer.spoiled, answer.heldBack], [true, null, null]);
  assert.equal(answer.results[0]!.passed, false);
  assert.deepEqual(app.seen.cookies, [OWNER_COOKIE]);
  assert.doesNotMatch(JSON.stringify(answer), new RegExp([OWNER_COOKIE, GUEST_COOKIE].map((c) => c.split("=")[1]).join("|")));
});

test("the script runs as committed, and not at all once .peeps/ was changed", async () => {
  const { env } = await job;
  const hook = path.join(env.workspace, ".peeps/campaign/sign-in");
  const source = await readFile(hook, "utf8");
  await writeFile(hook, `${source}\n// changed`);
  try {
    await assert.rejects(signIns(["owner"]), /differs from the commit under test/);
  } finally {
    await writeFile(hook, source);
    await chmod(hook, 0o755);
  }
});

// ---------------------------------------------------------------- what stays private

/** Every file in a folder, with what each archive among them holds, as one text. */
async function allText(dir: string): Promise<string> {
  let all = "";
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile()) continue;
    all += file.endsWith(".zip") ? execFileSync("unzip", ["-p", file], { encoding: "latin1", maxBuffer: 1 << 28 }) : await readFile(file, "latin1");
  }
  return all;
}

test("a report leaves the job without its sign-ins, passwords and keys, and a later run still answers with what was recorded", async (t) => {
  const { run, uploads, temp, deps } = await job;
  await signIns(["owner", "guest"]);
  process.env.E2E_USER_PASSWORD = "made-up-pass/word";
  // A password that is also a role's name takes nothing from that name.
  const { secrets } = deps;
  deps.secrets = () => [...secrets(), "guest"];
  t.after(() => {
    delete process.env.E2E_USER_PASSWORD;
    deps.secrets = secrets;
  });
  const overlay = {
    file: "e2e/tests/secret.spec.ts",
    text: `import { test, expect } from "@playwright/test";
test("sends what must stay here", async ({ page, context }) => {
  await context.addCookies([{ name: "session", value: ${JSON.stringify(GUEST_COOKIE.split("=")[1])}, url: process.env.BASE_URL }]);
  await page.goto("/plans");
  await page.goto("/teams/${LAST_TEAM}");
  await page.goto("/teams/${GUEST_COOKIE.split("=")[1]}?again=${GUEST_COOKIE.split("=")[1]}");
  const send = (body) => page.evaluate((body) => fetch("/api/notes", { method: "POST", body }).then((r) => r.status), body);
  expect(await send(JSON.stringify({ text: process.env.E2E_USER_PASSWORD }))).toBe(200);
  expect(await send("stored-token-guest")).toBe(200);
  expect(await send(new URLSearchParams({ text: process.env.E2E_USER_PASSWORD }).toString())).toBe(200);
});
`,
  };
  const before = uploads.length;
  const answer = await run("secret", { ...report, runId: "secret", overlay });
  assert.deepEqual([answer.error, answer.results.map((r) => [r.passed, r.failure])], [null, [[true, null]]]);
  const { body } = uploads[before]!;
  assert.deepEqual(answer.report, { bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });

  const unpacked = path.join(temp, "secret-report");
  await mkdir(unpacked);
  await writeFile(path.join(temp, "secret.tar.gz"), body);
  execFileSync("tar", ["-xzf", path.join(temp, "secret.tar.gz"), "-C", unpacked]);
  const sent = await allText(unpacked);
  assert.match(sent, /sends what must stay here/);
  assert.ok(sent.includes(Buffer.from("••••••••").toString("latin1")), "what was masked shows as masked");
  for (const secret of ["stored-token-guest", "made-up-pass"]) assert.equal(sent.includes(secret), false, secret);

  // The places Peeps breaks a run at are the same ones, and what is kept here for that is whole.
  const exchanges = JSON.parse(await readFile(path.join(unpacked, "exchanges.json"), "utf8")) as Exchange[];
  const [home] = (await readdir(temp)).filter((name) => name.startsWith("peeps-campaign-"));
  const runDir = path.join(temp, home!, "runs/secret");
  const kept = JSON.parse(await readFile(path.join(runDir, "exchanges.json"), "utf8")) as Exchange[];
  const place = (e: Exchange) => [e.at, e.method, e.url.split("?")[0], e.status];
  assert.deepEqual(exchanges.map(place), kept.map(place));
  // What a sign-in holds stands in the path of the request that asked for it, and nowhere else.
  for (const id of [LAST_TEAM, GUEST_COOKIE.split("=")[1]!]) {
    const askedFor = exchanges.filter((e) => new URL(e.url).pathname === `/teams/${id}`).length;
    assert.deepEqual([askedFor > 0, sent.split(id).length - 1], [true, askedFor], id);
  }
  assert.ok(JSON.stringify(kept).includes(GUEST_COOKIE));
  // Nor is it lost who asked: the role is named beside what was masked.
  assert.deepEqual([...new Set(exchanges.map((e) => e.requestHeaders.cookie))], ["session=••••••••; peeps-signed-in-as=guest"]);
  assert.deepEqual(await readdir(runDir), ["exchanges.json"]);
});

test("a report whose secrets can't be masked stays in the job", async (t) => {
  const { run, uploads } = await job;
  process.env.E2E_USER_PASSWORD = "made-up-pass/word";
  const { execPath } = process;
  t.after(() => {
    delete process.env.E2E_USER_PASSWORD;
    process.execPath = execPath;
  });
  const log = t.mock.method(console, "log", () => {});
  process.execPath = "/no/such/node";
  const sent = uploads.length;
  const said = () => log.mock.calls.map((c) => String(c.arguments[0])).join("\n");
  const answer = await run("add", report);
  assert.deepEqual([answer.report, answer.results[0]!.passed, uploads.length], [null, true, sent]);
  const link = t.mock.method(fs, "link", () => Promise.reject(new Error("no links here")));
  syncBuiltinESMExports();
  const unlinked = await run("add", report);
  link.mock.restore();
  syncBuiltinESMExports();
  assert.deepEqual([unlinked.report, unlinked.results[0]!.passed, uploads.length], [null, true, sent]);
  assert.match(said(), /report was not sent: its secrets could not be masked[^]*report was not sent: what it recorded could not be masked/);
});

test("a report that can't be sent is null, and the log says why without the address", async (t) => {
  const { run, answerUploads, deps, uploads } = await job;
  const log = t.mock.method(console, "log", () => {});
  answerUploads(403);
  const answer = await run("add", report);
  answerUploads(200);
  const sent = uploads.length;
  deps.reportMaxBytes = 1000;
  assert.equal((await run("add", report)).report, null);
  delete deps.reportMaxBytes;
  assert.equal(uploads.length, sent, "one that is too big is never sent");
  assert.equal(answer.report, null);
  assert.equal(answer.results[0]!.passed, true);
  const said = log.mock.calls.map((c) => String(c.arguments[0])).join("\n");
  assert.match(said, /report was not sent: the storage answered 403/);
  assert.match(said, /report was not sent: it is \d+ bytes, and 1000 is the most/);
  assert.doesNotMatch(said, /storage\.example|upload-secret/);
});

test("what a job keeps is for its own user only, and is gone when the session ends", async () => {
  const { temp, tools } = await job;
  await greenRun();
  const [home] = (await readdir(temp)).filter((name) => name.startsWith("peeps-campaign-"));
  const kept = (await readdir(path.join(temp, home!), { recursive: true, withFileTypes: true })).map((entry) => path.join(entry.parentPath, entry.name));
  assert.equal((await stat(path.join(temp, home!))).mode & 0o777, 0o700);
  assert.ok(kept.some((name) => name.endsWith("runs/green/exchanges.json")) && kept.some((name) => name.endsWith("states/owner.json")));
  for (const name of kept) assert.equal((await stat(name)).mode & 0o077, 0, name);
  assert.deepEqual(kept.filter((name) => /trace|report|log$/.test(name)), []);
  await tools.close();
  assert.deepEqual((await readdir(temp)).filter((name) => name.startsWith("peeps-campaign-")), []);
  await assert.rejects(tools.handlers.campaign_run!({}), /stopping/);
});
