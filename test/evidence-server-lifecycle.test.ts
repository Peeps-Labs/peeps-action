/** The action owns the app for one invocation: reset, start under the preload, ready, stop, coverage read (PQA-3201 PR 3). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:net";

import http2 from "node:http2";
import { readFileSync } from "node:fs";

import { PROBE_HEADER, runInvocation, type AppCommand } from "../src/evidence/server/lifecycle";
import { REQUEST_LOG_CAP, requestLog } from "../src/evidence/server/request-log";
import { serverFootprint } from "../src/evidence/server/rules";

/** One invocation, its coverage read whichever way it was taken. */
async function runOnce(...args: Parameters<typeof runInvocation>) {
  const run = await runInvocation(...args);
  return { ...run, coverage: run.coverage ?? run.read!() };
}

const PRELOAD = path.join(__dirname, "..", "src", "evidence", "server", "preload.cjs");

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** An app: answers `/ready`, runs `work` on `/work`, and with `CHILD=1` starts a second Node process. */
function appDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "peeps-app-")));
  writeFileSync(
    path.join(dir, "server.js"),
    `const http = require("node:http");
function work() { return "worked"; }
function never() { return "never"; }
if (process.env.CHILD === "1") require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
http.createServer((req, res) => res.end(req.url === "/work" ? work() : "ok")).listen(Number(process.env.PORT));
`,
  );
  return dir;
}

async function app(over: Partial<AppCommand> = {}, env: Record<string, string> = {}): Promise<AppCommand> {
  const port = await freePort();
  const cwd = appDir();
  return { start: "node server.js", readyUrl: `http://127.0.0.1:${port}/ready`, reset: null, cwd, env: { ...process.env, PORT: String(port), ...env }, ...over };
}

const ranIn = (coverage: { files: Array<{ result: Array<{ url: string; functions: Array<{ functionName: string; ranges: Array<{ count: number }> }> }> }> }, name: string) =>
  coverage.files.some(({ result }) => result.some((s) => s.url.endsWith("/server.js") && s.functions.some((f) => f.functionName === name && f.ranges[0]!.count > 0)));

test("the app runs for the invocation's tests: what they reached ran, its coverage taken on SIGTERM", async () => {
  const command = await app();
  const dir = path.join(command.cwd, "cov");
  const { exitCode, coverage } = await runOnce(command, { dir, preload: PRELOAD, kind: "spec" }, async () => {
    assert.equal(await (await fetch(command.readyUrl.replace("/ready", "/work"))).text(), "worked");
    return 3;
  });
  assert.equal(exitCode, 3);
  assert.equal(coverage.started.length, 1);
  assert.deepEqual(coverage.taken, coverage.started);
  assert.deepEqual([coverage.unreadable, coverage.problems], [0, []]);
  assert.equal(coverage.files.length, 1, "one take per process: no second full write at exit");
  assert.ok(ranIn(coverage, "work"));
  assert.ok(!ranIn(coverage, "never"));
  assert.ok(!existsSync(dir), "raw coverage is removed once read");
});

test("every Node process the app starts registers, and the whole group is stopped and taken", async () => {
  const command = await app({}, { CHILD: "1" });
  const dir = path.join(command.cwd, "cov");
  const { coverage } = await runOnce(command, { dir, preload: PRELOAD, kind: "spec" }, async () => {
    // The child starts after the app answers: wait until it has registered too.
    for (let i = 0; i < 100 && require("node:fs").readdirSync(dir).filter((n: string) => n.startsWith("pid-")).length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    return 0;
  });
  assert.equal(coverage.started.length, 2);
  assert.deepEqual([...coverage.taken].sort(), [...coverage.started].sort());
});

test("the reset runs first, told which invocation it is; its failure is a named problem, and the tests still run", async () => {
  const command = await app({ reset: 'echo "$PEEPS_INVOCATION" > reset.txt' });
  await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "ambient" }, async () => 0);
  assert.equal(require("node:fs").readFileSync(path.join(command.cwd, "reset.txt"), "utf8").trim(), "ambient");
  const failing = await app({ reset: "exit 4" });
  let ran = false;
  const { coverage } = await runOnce(failing, { dir: path.join(failing.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => ((ran = true), 0));
  assert.ok(ran);
  assert.deepEqual(coverage.problems, ["reset_failed"]);
});

test("an app that never answers is not ready; one that exits early says so; the tests still run", async () => {
  const deaf = await app({ readyUrl: "http://127.0.0.1:9/never" });
  const slow = await runOnce(deaf, { dir: path.join(deaf.cwd, "cov"), preload: PRELOAD, kind: "spec", readyTimeoutMs: 1_500 }, async () => 0);
  assert.ok(slow.coverage.problems.includes("not_ready"));
  const quitter = await app({ start: "node -e 'process.exit(0)'" });
  const gone = await runOnce(quitter, { dir: path.join(quitter.cwd, "cov"), preload: PRELOAD, kind: "spec", readyTimeoutMs: 5_000 }, async () => 0);
  assert.ok(gone.coverage.problems.includes("app_exited"), JSON.stringify(gone.coverage.problems));
});

test("an app that dies while its tests run says so: it may have served only some of them", async () => {
  const command = await app({ start: "node server.js & pid=$!; sleep 0.5; while kill -0 $pid 2>/dev/null; do sleep 0.1; done" });
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    // Ready, then the app goes away mid-run.
    for (const pid of require("node:fs").readdirSync(path.join(command.cwd, "cov")).filter((n: string) => n.startsWith("pid-"))) process.kill(Number(pid.slice(4, -5)), "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return 0;
  });
  assert.ok(coverage.problems.includes("app_exited"), JSON.stringify(coverage.problems));
});

test("something already answering the ready URL before the app starts can't vouch for it: partial", async () => {
  const command = await app();
  const squatter = require("node:http").createServer((_req: unknown, res: { end: (body: string) => void }) => res.end("ok")).listen(Number(command.env.PORT), "127.0.0.1");
  await new Promise((resolve) => squatter.once("listening", resolve));
  try {
    const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", readyTimeoutMs: 3_000 }, async () => 0);
    assert.ok(coverage.problems.includes("ready_before_start"), JSON.stringify(coverage.problems));
  } finally {
    squatter.close();
  }
});

test("an app that stopped coverage itself has no final take: not taken, so partial", async () => {
  const command = await app({ start: `node -e 'require("node:v8").takeCoverage(); require("node:v8").stopCoverage(); require("./server.js")'` });
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    await fetch(command.readyUrl.replace("/ready", "/work"));
    return 0;
  });
  assert.equal(coverage.started.length, 1);
  assert.deepEqual(coverage.taken, [], "the final take wrote nothing, so no marker");
});

test("a signal to the action while a run owns the app stops the app's group too", async () => {
  const command = await app();
  const dir = path.join(command.cwd, "cov");
  const runner = path.join(command.cwd, "runner.ts");
  writeFileSync(
    runner,
    `import { runInvocation } from ${JSON.stringify(path.join(__dirname, "..", "src", "evidence", "server", "lifecycle"))};
runInvocation({ ...${JSON.stringify({ ...command, env: undefined })}, env: process.env } as never, { dir: ${JSON.stringify(dir)}, preload: ${JSON.stringify(PRELOAD)}, kind: "spec" }, () => { console.log("TESTS"); return new Promise<number>(() => {}); });
`,
  );
  const child = require("node:child_process").spawn(process.execPath, ["--import", "tsx", runner], { cwd: path.join(__dirname, ".."), env: command.env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the runner never reached its tests")), 30_000);
    child.stdout.on("data", (d: Buffer) => d.toString().includes("TESTS") && (clearTimeout(timer), resolve()));
    child.on("exit", (code: number) => reject(new Error(`the runner exited first (${code})`)));
  });
  const appPid = Number(require("node:fs").readdirSync(dir).find((n: string) => n.startsWith("pid-"))!.slice(4, -5));
  child.kill("SIGTERM");
  await new Promise((resolve) => child.on("exit", resolve));
  // A surviving app holds the pipe the runner gave it: let go, so a regression fails, not hangs.
  child.stdout.destroy();
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try {
      process.kill(appPid, 0);
      await new Promise((r) => setTimeout(r, 100));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, "the app outlived the action");
});

test("a worker thread's own take can't vouch for a main thread that stopped coverage", async () => {
  const start = `node -e 'require("node:v8").takeCoverage(); require("node:v8").stopCoverage(); new (require("node:worker_threads").Worker)("1", { eval: true }); require("./server.js")'`;
  const command = await app({ start });
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    await new Promise((r) => setTimeout(r, 500));
    return 0;
  });
  assert.deepEqual(coverage.taken, []);
});

test("a deferred read sets the coverage aside at the stop and reads it later; the app starts only after startAfter, the reset before", async () => {
  const command = await app({ reset: 'echo reset >> order.log' });
  const dir = path.join(command.cwd, "cov");
  let release!: () => void;
  const fingerprinted = new Promise<void>((resolve) => (release = resolve));
  const running = runInvocation(command, { dir, preload: PRELOAD, kind: "spec", defer: true, startAfter: fingerprinted }, async () => {
    await fetch(command.readyUrl.replace("/ready", "/work"));
    return 0;
  });
  await new Promise((r) => setTimeout(r, 800));
  const log = () => require("node:fs").readFileSync(path.join(command.cwd, "order.log"), "utf8").trim();
  assert.equal(log(), "reset", "the reset ran");
  assert.ok(!existsSync(dir) || require("node:fs").readdirSync(dir).length === 0, "no app process yet");
  release();
  const run = await running;
  assert.equal(run.coverage, undefined, "nothing parsed at the stop");
  assert.ok(!existsSync(dir), "the directory is free for the next run");
  const coverage = run.read!();
  assert.equal(coverage.started.length, 1);
  assert.ok(ranIn(coverage, "work"));
});

// ---- The request log (PQA-3201 A1) ----


/** An app whose routes answer with their own status: `/missing` 404, `/hang` never, `/flood?n=N` makes N requests to itself first. */
function loggingApp(extra = ""): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "peeps-app-")));
  writeFileSync(
    path.join(dir, "server.js"),
    `const http = require("node:http");
const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
const get = (p) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: Number(process.env.PORT), path: p, agent }, (res) => { res.resume(); res.on("end", resolve); }).on("error", reject));
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/missing") { res.statusCode = 404; return res.end("no"); }
  if (url.pathname === "/hang") return;
  if (url.pathname === "/slow") { await new Promise((r) => setTimeout(r, 300)); return res.end("late"); }
  if (url.pathname === "/flood") {
    const n = Number(url.searchParams.get("n"));
    for (let i = 0; i < n; i += 64) await Promise.all(Array.from({ length: Math.min(64, n - i) }, (_, j) => get("/f/" + (i + j))));
  }
  res.end("ok");
}).listen(Number(process.env.PORT));
${extra}
`,
  );
  return dir;
}

async function loggingCommand(extra = "", over: Partial<AppCommand> = {}): Promise<AppCommand> {
  const port = await freePort();
  return { start: "node server.js", readyUrl: `http://127.0.0.1:${port}/ready`, reset: null, cwd: loggingApp(extra), env: { ...process.env, PORT: String(port) }, ...over };
}

test("the request log has one line per physical request, with its status; readiness probes are marked and left out", async () => {
  const command = await loggingCommand();
  const base = command.readyUrl.replace("/ready", "");
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    // Keep-alive: three requests on one connection are three lines.
    for (const p of ["/work?token=secret", "/missing", "/work"]) await (await fetch(base + p)).text();
    await (await fetch(base + "/work", { headers: { "x-forwarded-host": "bench.example.com" } })).text();
    // The test's own request to the ready path is not a probe.
    await (await fetch(command.readyUrl)).text();
    return 0;
  });
  const log = coverage.requests!;
  assert.equal(log.state, "ok", JSON.stringify(log));
  assert.deepEqual(
    log.lines.map((l) => [l.method, l.path, l.status, l.forwarded]),
    [
      ["GET", "/work", 200, null],
      ["GET", "/missing", 404, null],
      ["GET", "/work", 200, null],
      ["GET", "/work", 200, "bench.example.com"],
      ["GET", "/ready", 200, null],
    ],
  );
  // One process: its sequence numbers order every line it took, probes included.
  const seqs = log.lines.map((l) => l.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(seqs).size, seqs.length);
  assert.ok(log.probes >= 1, "the readiness check's requests are counted as probes");
  assert.ok(log.lines.every((l) => l.endMs !== null && l.endMs >= l.startMs));
  assert.deepEqual([log.inFlight, coverage.problems], [0, []]);
});

test("the request log names a request still in flight when the app stops", async () => {
  const command = await loggingCommand();
  const base = command.readyUrl.replace("/ready", "");
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    fetch(base + "/hang").catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    return 0;
  });
  const log = coverage.requests!;
  assert.equal(log.state, "ok");
  assert.equal(log.inFlight, 1);
  assert.deepEqual(log.lines.map((l) => [l.path, l.status, l.endMs]), [["/hang", null, null]]);
});

test("an app process killed with SIGKILL leaves no request log: request_log_lost", async () => {
  const command = await loggingCommand();
  const dir = path.join(command.cwd, "cov");
  const { coverage } = await runOnce(command, { dir, preload: PRELOAD, kind: "spec" }, async () => {
    await (await fetch(command.readyUrl.replace("/ready", "/work"))).text();
    for (const pid of require("node:fs").readdirSync(dir).filter((n: string) => n.startsWith("pid-"))) process.kill(Number(pid.slice(4, -5)), "SIGKILL");
    await new Promise((r) => setTimeout(r, 300));
    return 0;
  });
  assert.equal(coverage.requests!.state, "request_log_lost");
});

test("an app serving HTTP/2 takes requests Peeps can't count: transport_uncounted", async () => {
  const h2port = await freePort();
  const command = await loggingCommand(`require("node:http2").createServer((req, res) => res.end("h2")).listen(${h2port});`);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    const session = http2.connect(`http://127.0.0.1:${h2port}`);
    await new Promise<void>((resolve, reject) => {
      const stream = session.request({ ":path": "/h2" });
      stream.on("error", reject);
      stream.resume();
      stream.on("end", () => resolve());
      stream.end();
    });
    session.close();
    return 0;
  });
  assert.equal(coverage.requests!.state, "transport_uncounted", JSON.stringify(coverage.requests));
});

test("a request log over its cap is refused, never trusted short: request_log_lost", async () => {
  const command = await loggingCommand();
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    await (await fetch(command.readyUrl.replace("/ready", `/flood?n=${REQUEST_LOG_CAP + 1}`))).text();
    return 0;
  });
  assert.equal(coverage.requests!.state, "request_log_lost");
  assert.equal(coverage.requests!.overflow, true);
});

test("the request log changes no upload: the server footprint and its reasons are what they were without it", async () => {
  const command = await loggingCommand();
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    await (await fetch(command.readyUrl.replace("/ready", "/work"))).text();
    return 0;
  });
  assert.ok(coverage.requests!.lines.length > 0);
  const scripts = new Map();
  const without = { ...coverage, requests: undefined };
  assert.deepEqual(serverFootprint(coverage, scripts, command.cwd), serverFootprint(without, scripts, command.cwd));
  // A lost log is not one of the footprint's reasons either.
  const lost = { ...coverage, requests: { ...coverage.requests!, state: "request_log_lost" as const } };
  assert.deepEqual(serverFootprint(lost, scripts, command.cwd), serverFootprint(without, scripts, command.cwd));
});

test("the preload, the readiness check and the reader agree on the probe header and the cap", () => {
  const preload = readFileSync(PRELOAD, "utf8");
  assert.ok(preload.includes(`const PROBE_HEADER = "${PROBE_HEADER}";`));
  assert.ok(preload.includes(`const REQUEST_LOG_CAP = ${REQUEST_LOG_CAP};`));
});

/** An app that records every request's headers it saw, to `headers.log`. */
const HEADERS = `server.prependListener("request", (req) => require("node:fs").appendFileSync("headers.log", JSON.stringify({ url: req.url, probe: req.headers["x-peeps-probe"] ?? null }) + "\\n"));`;
const headersSeen = (cwd: string) => readFileSync(path.join(cwd, "headers.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { url: string; probe: string | null });

test("by default the readiness check sends what it always sent: no probe header, and its requests are ordinary lines (sol #10)", async () => {
  const command = await loggingCommand(HEADERS);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => 0);
  assert.ok(headersSeen(command.cwd).every((h) => h.probe === null), "no readiness request carried the header");
  assert.equal(coverage.requests!.probes, 0);
  assert.ok(coverage.requests!.lines.some((l) => l.path === "/ready"));
});

test("marked probes carry this invocation's own nonce: a test's request with the header name is still a line", async () => {
  const command = await loggingCommand(HEADERS);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    await (await fetch(command.readyUrl, { headers: { [PROBE_HEADER]: "1" } })).text();
    return 0;
  });
  const seen = headersSeen(command.cwd);
  const nonces = new Set(seen.filter((h) => h.probe !== null && h.probe !== "1").map((h) => h.probe));
  assert.equal(nonces.size, 1, JSON.stringify(seen));
  assert.match([...nonces][0]!, /^[0-9a-f]{32}$/);
  assert.equal(coverage.requests!.lines.filter((l) => l.path === "/ready").length, 1, "the test's own /ready with header 1");
  assert.ok(coverage.requests!.probes >= 1);
});

test("Expect: 100-continue handled by checkContinue is one line, and still one when its listener re-emits request (sol #8)", async () => {
  for (const reemit of [false, true]) {
    const command = await loggingCommand(
      `server.on("checkContinue", (req, res) => { res.writeContinue(); ${reemit ? 'server.emit("request", req, res);' : 'req.resume(); req.on("end", () => res.end("continued"));'} });`,
    );
    const port = Number(command.env.PORT);
    const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
      await new Promise<void>((resolve, reject) => {
        const req = require("node:http").request({ host: "127.0.0.1", port, path: "/upload", method: "POST", headers: { Expect: "100-continue", "Content-Length": "2" } }, (res: { resume(): void; on(e: string, f: () => void): void }) => (res.resume(), res.on("end", () => resolve())));
        req.on("continue", () => req.end("hi"));
        req.on("error", reject);
      });
      return 0;
    });
    assert.deepEqual(coverage.requests!.lines.map((l) => [l.method, l.path, l.status]), [["POST", "/upload", 200]], `re-emit ${reemit}`);
  }
});

test("a CONNECT request is one line, with its method (sol #8)", async () => {
  const command = await loggingCommand(`server.on("connect", (req, socket) => socket.end("HTTP/1.1 200 Connection Established\\r\\n\\r\\n"));`);
  const port = Number(command.env.PORT);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    await new Promise<void>((resolve, reject) => {
      const req = require("node:http").request({ host: "127.0.0.1", port, method: "CONNECT", path: "example.com:443" });
      req.on("connect", (_res: unknown, socket: { destroy(): void }) => (socket.destroy(), resolve()));
      req.on("error", reject);
      req.end();
    });
    await new Promise((r) => setTimeout(r, 200));
    return 0;
  });
  assert.deepEqual(coverage.requests!.lines.map((l) => [l.method, l.status, l.endMs !== null]), [["CONNECT", null, true]]);
});

test("an absolute-form request target is logged as its path (opus #14)", async () => {
  const command = await loggingCommand();
  const port = Number(command.env.PORT);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    await new Promise<void>((resolve) => {
      const socket = require("node:net").connect(port, "127.0.0.1", () => socket.write("GET http://example.com/abs/path?q=1 HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n"));
      socket.resume();
      socket.on("close", () => resolve());
    });
    return 0;
  });
  assert.deepEqual(coverage.requests!.lines.map((l) => l.path), ["/abs/path"]);
});

test("a graceful shutdown cut short by SIGKILL leaves no log to trust: request_log_lost (sol #8)", async () => {
  // The app's own SIGTERM handler never finishes: the stop times out and kills the group.
  const command = await loggingCommand(`process.on("SIGTERM", () => {});`);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true, stopTimeoutMs: 1_000 }, async () => {
    await (await fetch(command.readyUrl.replace("/ready", "/work"))).text();
    return 0;
  });
  assert.ok(coverage.problems.includes("killed"), JSON.stringify(coverage.problems));
  assert.equal(coverage.requests!.state, "request_log_lost");
});

test("the request log changes no upload bytes: the footprints payload is the same with and without it (opus #16)", async () => {
  const { footprintsRecording } = await import("../src/evidence/recording");
  const { encodePayload } = await import("../src/evidence/codec");
  const command = await loggingCommand();
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec" }, async () => {
    await (await fetch(command.readyUrl.replace("/ready", "/work"))).text();
    return 0;
  });
  assert.ok(coverage.requests!.lines.length > 0);
  const key = Buffer.alloc(32, 3);
  const bytes = (c: typeof coverage) => {
    const fp = serverFootprint(c, new Map(), command.cwd);
    const members = [{ run: "r1", attempts: [{ retry: 0, passed: true }], evidence: [{ keys: fp.keys, paths: [], partial: fp.partial, reasons: fp.reasons, layers: fp.partial.length > 0 ? (["server"] as const) : undefined }] }];
    return Buffer.from(encodePayload(footprintsRecording(key, { layers: ["server"], measured: ["code"], loadedFiles: fp.loaded, members: members as never, codecVersion: 2 }))).toString("hex");
  };
  assert.equal(bytes(coverage), bytes({ ...coverage, requests: undefined }));
  assert.equal(bytes({ ...coverage, requests: { ...coverage.requests!, state: "request_log_lost" } }), bytes({ ...coverage, requests: undefined }));
});

test("requestLog: a registered process with no log, or a log that doesn't parse, is lost; probes are counted apart", () => {
  const line = (path: string, probe = false) => ({ seq: 0, method: "GET", path, forwarded: null, probe, startMs: 1, status: 200, endMs: 2 });
  const ok = { complete: true, overflow: false, uncounted: [], inFlight: 0, lines: [line("/a"), line("/ready", true), line("/b")] };
  const both = requestLog([1, 2], new Map<number, unknown>([[1, ok], [2, { ...ok, lines: [line("/c")] }]]));
  assert.equal(both.state, "ok");
  assert.deepEqual(both.lines.map((l) => [l.pid, l.path]), [[1, "/a"], [1, "/b"], [2, "/c"]]);
  assert.equal(both.probes, 1);
  assert.equal(requestLog([1, 2], new Map([[1, ok]])).state, "request_log_lost");
  assert.equal(requestLog([1], new Map<number, unknown>([[1, { lines: "nope" }]])).state, "request_log_lost");
  assert.equal(requestLog([1], new Map<number, unknown>([[1, { ...ok, uncounted: ["http2"] }]])).state, "transport_uncounted");
  assert.equal(requestLog([1], new Map<number, unknown>([[1, { ...ok, overflow: true }]])).state, "request_log_lost");
  // No registered process: the app ran without the preload, so nothing says what it served (review B5).
  assert.equal(requestLog([], new Map()).state, "request_log_lost");
});

test("an upgrade (a WebSocket) is one line, with no status, ended when its socket closes", async () => {
  const command = await loggingCommand(`server.on("upgrade", (req, socket) => socket.end("HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: x\\r\\n\\r\\n"));`);
  const port = Number(command.env.PORT);
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    await new Promise<void>((resolve, reject) => {
      const req = require("node:http").request({ host: "127.0.0.1", port, path: "/socket?x=1", headers: { Connection: "Upgrade", Upgrade: "x" } });
      req.on("upgrade", (_res: unknown, socket: { destroy(): void }) => (socket.destroy(), resolve()));
      req.on("error", reject);
      req.end();
    });
    await new Promise((r) => setTimeout(r, 200));
    return 0;
  });
  const log = coverage.requests!;
  assert.equal(log.state, "ok");
  assert.deepEqual(log.lines.map((l) => [l.path, l.status, l.endMs !== null]), [["/socket", null, true]]);
  assert.equal(log.inFlight, 0);
});

test("next/image of an own-host path keeps its url in the request log, as the HAR does (A4, BUILD-PLAN §10)", async () => {
  const command = await loggingCommand();
  const base = command.readyUrl.replace("/ready", "");
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    await (await fetch(`${base}/_next/image?url=%2Fapi%2Fphoto&w=64&q=75`)).text();
    await (await fetch(`${base}/_next/image?url=https%3A%2F%2Fcdn.example.com%2Fa.png&w=64`)).text();
    return 0;
  });
  assert.deepEqual(coverage.requests!.lines.map((l) => l.path), ["/_next/image?url=/api/photo", "/_next/image"]);
});

test("a targeted run starts the app with the request log only: every request logged, no V8 coverage taken or asked for (A11)", async () => {
  const command = await loggingCommand(`require("node:fs").writeFileSync("v8.txt", String(process.env.NODE_V8_COVERAGE ?? "unset"));`);
  const base = command.readyUrl.replace("/ready", "");
  const dir = path.join(command.cwd, "cov");
  const { coverage } = await runOnce(command, { dir, preload: PRELOAD, kind: "targeted", coverage: false, probe: true }, async () => {
    for (const p of ["/api/bench/test-reset", "/work", "/missing"]) await (await fetch(base + p)).text();
    return 0;
  });
  assert.equal(readFileSync(path.join(command.cwd, "v8.txt"), "utf8"), "unset");
  const log = coverage.requests!;
  assert.equal(log.state, "ok", JSON.stringify(log));
  assert.deepEqual(log.lines.map((l) => [l.path, l.status]).slice(0, 3), [["/api/bench/test-reset", 200], ["/work", 200], ["/missing", 404]]);
  assert.equal(coverage.started.length, 1, "the app's process registered");
  assert.deepEqual([coverage.taken, coverage.covered, coverage.files.length], [[], [], 0], "no coverage taken or written");
});

// A12 replay group A: a request the client gave up on, whose handler still finished, is drained; one whose handler never ends isn't.
test("an aborted request records when its handler ended the response, if it did: the connection's close is its end, the handler's end is apart", async () => {
  const command = await loggingCommand();
  const base = command.readyUrl.replace("/ready", "");
  const { coverage } = await runOnce(command, { dir: path.join(command.cwd, "cov"), preload: PRELOAD, kind: "spec", probe: true }, async () => {
    await (await fetch(base + "/work")).text();
    for (const p of ["/slow", "/hang"]) {
      const abort = new AbortController();
      const pending = fetch(base + p, { signal: abort.signal }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 50));
      abort.abort();
      await pending;
    }
    await new Promise((r) => setTimeout(r, 500));
    return 0;
  });
  const log = coverage.requests!;
  assert.equal(log.state, "ok", JSON.stringify(log));
  const [work, slow, hang] = log.lines;
  assert.equal(work!.status, 200);
  assert.ok(typeof work!.handlerEndMs === "number" && work!.handlerEndMs <= work!.endMs!, "a finished response: its handler ended it first");
  assert.deepEqual([slow!.path, slow!.status], ["/slow", null]);
  assert.ok(typeof slow!.handlerEndMs === "number" && slow!.handlerEndMs >= slow!.endMs! + 100, JSON.stringify(slow));
  assert.deepEqual([hang!.path, hang!.status, hang!.handlerEndMs], ["/hang", null, undefined]);
});

test("requestLog: a line's handler end, when present, must be a number; absent stays absent", async () => {
  const { requestLog } = await import("../src/evidence/server/request-log");
  const raw = (extra: object) => ({ complete: true, overflow: false, uncounted: [], inFlight: 0, lines: [{ seq: 0, method: "GET", path: "/a", forwarded: null, probe: false, startMs: 1, status: null, endMs: 2, ...extra }] });
  assert.equal(requestLog([1], new Map([[1, raw({ handlerEndMs: 5 })]])).lines[0]!.handlerEndMs, 5);
  assert.equal("handlerEndMs" in requestLog([1], new Map([[1, raw({})]])).lines[0]!, false);
  assert.equal(requestLog([1], new Map([[1, raw({ handlerEndMs: "x" })]])).state, "request_log_lost");
});
