/** Before the announce: fingerprint the app's build and upload it, or give up quietly. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { parseProjectKey, tokenOf } from "../src/evidence/hash";
import { fingerprintNextDir } from "../src/evidence/fingerprint/read-build";
import { prepareImpact as prepare, type PrepareInput } from "../src/evidence/job";
import type { Collect } from "../src/reach/preflight";
import type { EvidenceTransport } from "../src/evidence/upload";
import { localRepository } from "../src/reach/git";
import { BASE, nextBuild } from "./support/next-build";

/** In this process: the scanner's bundle is `dist/`'s, tested through the action itself. */
const prepareImpact = (input: Omit<PrepareInput, "fingerprint" | "collect"> & { collect: Omit<Collect, "projectId"> }, log: (line: string) => void) =>
  prepare({ ...input, collect: [{ projectId: "p1", ...input.collect }], fingerprint: async (nextDir, prefix) => fingerprintNextDir(nextDir, prefix) }, log).then((r) => r && { ...r, ...r.projects[0]! });

const key = parseProjectKey(Buffer.alloc(32, 5).toString("hex"))!;
const collect = { coverage: true, fingerprint: true, tables: false, key, keyVersion: "V1", codecVersion: 2 };

/** A repository whose app sits in `apps/web`, built, with a merge commit at HEAD as GitHub makes for a pull request. */
async function repository(t: TestContext): Promise<{ root: string; app: string; sha: string; base: string }> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-impact-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  git("init", "-q", "-b", "main");
  await writeFile(path.join(root, "README.md"), "base\n");
  git("add", "."), git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-qb", "feature");
  await writeFile(path.join(root, "feature.md"), "feature\n");
  git("add", "."), git("commit", "-qm", "feature");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "merge", "feature");
  const app = path.join(root, "apps/web");
  for (const [file, text] of nextBuild(BASE)) {
    await mkdir(path.dirname(path.join(app, ".next", file)), { recursive: true });
    await writeFile(path.join(app, ".next", file), text);
  }
  return { root, app, sha: git("rev-parse", "HEAD"), base };
}

function transport(answer: unknown = { uploadId: "up-1" }): EvidenceTransport & { sent: Array<{ path: string; bytes: Buffer }> } {
  const sent: Array<{ path: string; bytes: Buffer }> = [];
  return {
    sent,
    postBytes: async (p, bytes) => {
      sent.push({ path: p, bytes });
      if (answer instanceof Error) throw answer;
      return answer;
    },
    postJson: async () => ({}),
  };
}

test("a pull request's merge: the build's fingerprint goes up with the base, and the announce cites its receipt", async (t) => {
  const { app, sha, base } = await repository(t);
  const sink = transport();
  const impact = await prepareImpact({ appDir: app, sha, eventName: "pull_request", leg: "chromium", collect, repository: await localRepository(app), transport: sink }, () => {});
  assert.deepEqual(impact?.receipt, { uploadId: "up-1", digest: impact!.receipt.digest });
  assert.equal(impact?.projectId, "p1");
  const query = new URLSearchParams(sink.sent[0]!.path.split("?")[1]);
  assert.equal(query.get("base"), base);
  assert.equal(query.get("keyVersion"), "V1");
  // Sources are repo-relative: the app's directory is part of every file id.
  const bytes = gunzipSync(sink.sent[0]!.bytes).toString("latin1");
  assert.ok(bytes.includes(tokenOf(key, "file:apps/web/src/app/login/LoginForm.tsx")));
});

test("a push records at its own commit, with no base", async (t) => {
  const { app, sha } = await repository(t);
  const sink = transport();
  await prepareImpact({ appDir: app, sha, eventName: "push", leg: "chromium", collect, repository: await localRepository(app), transport: sink }, () => {});
  assert.equal(new URLSearchParams(sink.sent[0]!.path.split("?")[1]).has("base"), false);
});

test("two projects: one fingerprint, hashed and uploaded once for each with its own key", async (t) => {
  const { app, sha } = await repository(t);
  const sink = transport();
  const other = parseProjectKey(Buffer.alloc(32, 6).toString("hex"))!;
  let fingerprints = 0;
  const prepared = await prepare(
    {
      appDir: app, sha, eventName: "push", leg: "chromium", repository: await localRepository(app), transport: sink,
      collect: [{ projectId: "p1", ...collect }, { projectId: "p2", ...collect, key: other }],
      fingerprint: async (nextDir, prefix) => (fingerprints++, fingerprintNextDir(nextDir, prefix)),
    },
    () => {},
  );
  assert.equal(fingerprints, 1);
  assert.deepEqual(prepared?.projects.map((p) => p.projectId), ["p1", "p2"]);
  assert.deepEqual(sink.sent.map((s) => new URLSearchParams(s.path.split("?")[1]).get("projectId")), ["p1", "p2"]);
  const [first, second] = sink.sent.map((s) => gunzipSync(s.bytes).toString("latin1"));
  assert.ok(first!.includes(tokenOf(key, "file:apps/web/src/app/login/LoginForm.tsx")) && second!.includes(tokenOf(other, "file:apps/web/src/app/login/LoginForm.tsx")));
});

test("no impact, and nothing sent, without a build, without the fingerprint asked for, or off the merge", async (t) => {
  const { root, app, sha } = await repository(t);
  const lines: string[] = [];
  const cases = [
    { appDir: root, sha, eventName: "pull_request", collect },
    { appDir: app, sha, eventName: "pull_request", collect: { ...collect, fingerprint: false } },
    { appDir: app, sha: "0".repeat(40), eventName: "pull_request", collect },
  ];
  for (const input of cases) {
    const sink = transport();
    assert.equal(await prepareImpact({ ...input, leg: "chromium", repository: await localRepository(app), transport: sink }, (line) => lines.push(line)), null);
    assert.deepEqual(sink.sent, []);
  }
  assert.ok(lines.every((line) => !line.includes(key.toString("hex"))));
});

test("a refused upload is no impact, and the job goes on", async (t) => {
  const { app, sha } = await repository(t);
  const impact = await prepareImpact({ appDir: app, sha, eventName: "pull_request", leg: "chromium", collect, repository: await localRepository(app), transport: transport(new Error("Peeps → 404")) }, () => {});
  assert.equal(impact, null);
});

test("a build that can't be read is no impact, nothing sent, never a thrown job", async (t) => {
  const { chmod } = await import("node:fs/promises");
  const { app, sha } = await repository(t);
  const server = path.join(app, ".next/server");
  const sink = transport();
  const lines: string[] = [];
  await chmod(server, 0o000);
  let impact;
  try {
    impact = await prepareImpact({ appDir: app, sha, eventName: "push", leg: "chromium", collect, repository: await localRepository(app), transport: sink }, (line) => lines.push(line));
  } finally {
    // Before the repository's own cleanup, which can't remove what it can't read.
    await chmod(server, 0o755);
  }
  assert.equal(impact, null);
  assert.deepEqual(sink.sent, []);
  assert.match(lines.join("\n"), /couldn't be fingerprinted/);
});

test("the binding names the codec version written, so a codec 1 recording never binds as codec 2 (PQA-3430)", async (t) => {
  const { app, sha } = await repository(t);
  for (const codecVersion of [1, 2]) {
    const sink = transport();
    await prepareImpact({ appDir: app, sha, eventName: "push", leg: "chromium", collect: { ...collect, codecVersion }, repository: await localRepository(app), transport: sink }, () => {});
    assert.match(new URLSearchParams(sink.sent[0]!.path.split("?")[1]).get("binding") ?? "", new RegExp(`/codec${codecVersion}/`));
  }
});

const HARNESS = {
  appStart: { start: "npm start", readyUrl: "http://localhost:3000" },
  extraEnv: [],
  env: {},
  suite: { config: null, specs: [], globalSetups: [] },
  matrix: { leg: "e2e", values: null },
};

/** Every route's state, as A9/A10 will give it: none of them empty by accident. */
const everyState = (closures: { routes: Array<{ id: string }> }) => new Map(closures.routes.map((r) => [r.id, { stores: [], guards: [] }]));

test("with the writer at 2 the route evidence never runs: the scanner's input and the upload are today's (PQA-3201 A2, review sol P1-6)", async (t) => {
  const { app, sha } = await repository(t);
  let enriched = 0;
  const enrich = async () => ((enriched += 1), null);
  const sink = transport();
  await prepare({ appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: sink, fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich, harness: HARNESS, states: everyState }, () => {});
  assert.equal(enriched, 0, "no enrichment below writer 3");
  const today = transport();
  await prepareImpact({ appDir: app, sha, eventName: "push", leg: "e2e", collect, repository: await localRepository(app), transport: today }, () => {});
  assert.deepEqual(gunzipSync(sink.sent[0]!.bytes), gunzipSync(today.sent[0]!.bytes));
  assert.equal(gunzipSync(sink.sent[0]!.bytes)[4], 1);
});

test("with the writer at 3 and every route's state, the fingerprint goes up as version 3, its closures factored (PQA-3201 A2)", async (t) => {
  const { app, sha } = await repository(t);
  const { enrichNextDir } = await import("../src/evidence/enrich");
  const lines: string[] = [];
  const sink = transport();
  await prepare(
    { appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: sink, fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich: async (d, p, fp, extras) => enrichNextDir(d, p, fp, extras.repoRoot, extras.suite), harness: HARNESS, states: everyState, writer: 3, legParts: { job: "e2e", platform: "linux", arch: "x64", node: "22.1.0" } },
    (line) => lines.push(line),
  );
  const { decodePayload } = await import("../src/evidence/codec");
  const payload = gunzipSync(sink.sent[0]!.bytes);
  assert.equal(payload[4], 3, lines.join("\n"));
  const blob = decodePayload(payload);
  assert.ok(blob.kind === "fingerprint" && blob.routes!.length === 1 && blob.closureSets!.length > 0);
  assert.ok(lines.some((line) => /^route evidence: 1 route\(s\), \d+ closure set\(s\), \d+ reference\(s\), \d+ ms/.test(line)), lines.join("\n"));
});

test("the v3 fingerprint says whether Next itself serves the app: the app-start, else Playwright's one webServer command (all_routes precision, v)", async (t) => {
  const { app, sha } = await repository(t);
  const { enrichNextDir } = await import("../src/evidence/enrich");
  const { decodePayload } = await import("../src/evidence/codec");
  const world = async (harness: import("../src/evidence/job").HarnessJob) => {
    const sink = transport();
    const lines: string[] = [];
    await prepare({ appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: sink, fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich: async (d, p, fp, extras) => enrichNextDir(d, p, fp, extras.repoRoot, extras.suite), harness, states: everyState, writer: 3, legParts: { job: "e2e", platform: "linux", arch: "x64", node: "22.1.0" } }, (line) => lines.push(line));
    const blob = decodePayload(gunzipSync(sink.sent[0]!.bytes));
    assert.ok(blob.kind === "fingerprint" && "routes" in blob, lines.join("\n"));
    return blob.kind === "fingerprint" ? blob.closedWorld : undefined;
  };
  assert.equal(await world({ ...HARNESS, appStart: { start: "npx next start -p 3200", readyUrl: "http://localhost:3200" } }), true);
  assert.equal(await world({ ...HARNESS, appStart: null, webServer: "next start" }), true, "the action doesn't own the app: Playwright's webServer serves it");
  assert.equal(await world({ ...HARNESS, appStart: { start: "node server.js", readyUrl: "http://localhost:3000" }, webServer: "next start" }), false, "the app-start is what serves it");
  assert.equal(await world({ ...HARNESS, appStart: null, webServer: null }), false, "nothing known");
  // Review Fable final (non-blocking 1): a webServer script resolves in the config's directory, where Playwright runs it, never the app's.
  const e2e = path.join(path.dirname(app), "e2e");
  await mkdir(e2e, { recursive: true });
  await writeFile(path.join(e2e, "package.json"), JSON.stringify({ scripts: { start: "next start" } }));
  await writeFile(path.join(app, "package.json"), JSON.stringify({ scripts: { start: "node server.js" } }));
  assert.equal(await world({ ...HARNESS, appStart: null, webServer: "npm start", webServerDir: e2e }), true, "the config directory's start script");
  assert.equal(await world({ ...HARNESS, appStart: null, webServer: "npm start" }), false, "no directory known to read the script from");
  assert.equal(await world({ ...HARNESS, appStart: null, webServer: "npm start", webServerDir: app }), false, "the app's own script is a custom server");
  assert.equal(await world({ ...HARNESS, appStart: { start: "npm start", readyUrl: "http://localhost:3000" }, webServerDir: e2e }), false, "the action's app-start runs in the app's directory");
  // The job's environment the app inherits: a preload there wraps the start.
  assert.equal(await world({ ...HARNESS, appStart: { start: "npx next start -p 3200", readyUrl: "http://localhost:3200" }, env: { NODE_OPTIONS: "--require ./hook.cjs" } }), false, "a preload in the job's NODE_OPTIONS");
  assert.equal(await world({ ...HARNESS, appStart: { start: "npx next start -p 3200", readyUrl: "http://localhost:3200" }, env: { NODE_OPTIONS: "--max-old-space-size=4096" } }), true);
});

// Review Fable final (non-blocking 5): a literal URL on the app's own host is a request to this app, so the scanner is told the hosts.
test("the enrichment is told the app's own hosts: the app-start's ready URL and each project's baseURL, as host[:port]", async (t) => {
  const { app, sha } = await repository(t);
  const hosts = async (harness: import("../src/evidence/job").HarnessJob | undefined) => {
    let seen: string[] | undefined | null = null;
    await prepare({ appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: transport(), fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich: async (d, p, fp, extras) => ((seen = extras.ownHosts), enrichNextDir(d, p, fp, extras.repoRoot, extras.suite, undefined, extras.ownHosts)), harness, states: everyState, writer: 3 }, () => {});
    return seen;
  };
  const { enrichNextDir } = await import("../src/evidence/enrich");
  assert.deepEqual(await hosts({ ...HARNESS, appStart: { start: "next start", readyUrl: "http://app:3000/health" }, projects: [{ name: "a", use: { baseURL: "https://web.internal:8443/" } }, { name: "b", use: { baseURL: "not a url" } }, { name: "c" }] }), ["app:3000", "web.internal:8443"]);
  assert.deepEqual(await hosts({ ...HARNESS, appStart: null }), []);
  assert.deepEqual(await hosts(undefined), []);
});

test("a route evidence scan that throws or runs out of time still uploads today's fingerprint (review opus #1e)", async (t) => {
  const { app, sha } = await repository(t);
  for (const enrich of [async () => { throw new Error("boom"); }, async () => null]) {
    const lines: string[] = [];
    const sink = transport();
    const impact = await prepare(
      { appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: sink, fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich, harness: HARNESS, states: everyState, writer: 3 },
      (line) => lines.push(line),
    );
    assert.ok(impact, lines.join("\n"));
    assert.equal(gunzipSync(sink.sent[0]!.bytes)[4], 1, "version 1, as today");
    assert.ok(lines.some((line) => line.includes("route evidence")), lines.join("\n"));
  }
});

test("the build's route states come back with the prepared impact, for a targeted run's confinement (PQA-3201 A7)", async (t) => {
  const { app, sha } = await repository(t);
  const states = [{ route: "route:/c/cleanup/shared-draft/save", stores: [{ id: "store:process:draft", access: "writer" as const }], guards: [] }];
  const { enrichNextDir } = await import("../src/evidence/enrich");
  const enrich: PrepareInput["enrich"] = async (d, p, fp, extras) => ({ ...enrichNextDir(d, p, fp, extras.repoRoot, extras.suite), states, statesMs: 0 });
  const impact = await prepare(
    { appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: transport(), fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich, harness: HARNESS, writer: 3 },
    () => {},
  );
  assert.deepEqual(impact?.states, states);
});

test("each prepared project carries its harness digests, for the announce's leg; none when the scan couldn't read the harness (PQA-3201 A7)", async (t) => {
  const { app, sha } = await repository(t);
  const { enrichNextDir } = await import("../src/evidence/enrich");
  const base = { appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], transport: transport(), fingerprint: async (d: string, p: string) => fingerprintNextDir(d, p), harness: HARNESS, writer: 3 };
  const read = await prepare({ ...base, repository: await localRepository(app), enrich: async (d, p, fp, extras) => enrichNextDir(d, p, fp, extras.repoRoot, extras.suite) }, () => {});
  const digests = read?.projects[0]?.harness;
  assert.ok(digests && digests.length > 0 && digests.some((d) => d.component === "matrix"), JSON.stringify(digests));
  const unread = await prepare({ ...base, repository: await localRepository(app), enrich: async () => null }, () => {});
  assert.equal(unread?.projects[0]?.harness, null);
});

test("suite paths through a symlinked workspace are read repository-relative, as the realpath'd root is (Fable A2 #6)", async (t) => {
  const { symlink, mkdtemp: mk } = await import("node:fs/promises");
  const { realpathSync } = await import("node:fs");
  const { app, sha } = await repository(t);
  const link = path.join(await mk(path.join(tmpdir(), "peeps-link-")), "ws");
  await symlink(app, link);
  const root = realpathSync(app);
  let suite: unknown;
  await prepare(
    {
      appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: transport(),
      fingerprint: async (d, p) => fingerprintNextDir(d, p),
      enrich: async (_d, _p, _fp, extras) => ((suite = extras.suite), null),
      harness: { ...HARNESS, suite: { config: path.join(link, "playwright.config.ts"), specs: [path.join(link, "e2e/a.spec.ts")], globalSetups: [path.join(link, "setup.ts")] } },
      states: everyState, writer: 3,
    },
    () => {},
  );
  const rel = path.relative(await (await localRepository(app)).git("rev-parse", "--show-toplevel").then((s) => realpathSync(s.trim())), root).split(path.sep).join("/");
  const under = (file: string) => (rel ? `${rel}/${file}` : file);
  assert.deepEqual(suite, { config: under("playwright.config.ts"), specs: [under("e2e/a.spec.ts")], globalSetups: [under("setup.ts")] });
});

// Review (sol 12): the recording's upload label is the announce's leg at version 3, shard included,
// so two shards of one job keep their own exact bases; writer 2 keeps GITHUB_JOB.
test("at version 3 the fingerprint goes up under the hashed leg, shard included, and the announce gets the same; writer 2 keeps the job's name", async (t) => {
  const { app, sha } = await repository(t);
  const { enrichNextDir } = await import("../src/evidence/enrich");
  const legParts = (current: number) => ({ job: "e2e", platform: "linux", arch: "x64", node: "22.1.0", shard: { current, total: 2 } });
  const labels: string[] = [];
  const legs: Array<string | null | undefined> = [];
  for (const [writer, current] of [[3, 1], [3, 2], [2, 1]] as const) {
    const sink = transport();
    const impact = await prepare(
      { appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: sink, fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich: async (d, p, fp, extras) => enrichNextDir(d, p, fp, extras.repoRoot, extras.suite), harness: HARNESS, states: everyState, writer, legParts: legParts(current) },
      () => {},
    );
    labels.push(new URLSearchParams(sink.sent[0]!.path.split("?")[1] ?? "").get("leg") ?? "");
    legs.push(impact?.leg);
  }
  assert.match(labels[0]!, /^[0-9a-f]{64}$/);
  assert.notEqual(labels[0], labels[1], "two shards, two legs");
  assert.equal(labels[2], "e2e", "writer 2 keeps the job's name");
  assert.equal(legs[0], labels[0], "the announce's leg is the upload's");
});

// A13 review (sol 5): a v3 recording goes up only under an explicit leg; one that can't be named is version 2.
test("at version 3 with no leg to name (a project's harness unread), every project records as version 2: its fingerprint under the job's name, its collect capped for the footprints", async (t) => {
  const { app, sha } = await repository(t);
  const sink = transport();
  const logs: string[] = [];
  const impact = await prepare(
    { appDir: app, sha, eventName: "push", leg: "e2e", collect: [{ projectId: "p1", ...collect, codecVersion: 3 }], repository: await localRepository(app), transport: sink, fingerprint: async (d, p) => fingerprintNextDir(d, p), enrich: async () => null, harness: HARNESS, states: everyState, writer: 3, legParts: { job: "e2e", platform: "linux", arch: "x64", node: "22.1.0" } },
    (line) => logs.push(line),
  );
  assert.equal(impact?.leg, null);
  assert.equal(new URLSearchParams(sink.sent[0]!.path.split("?")[1] ?? "").get("leg"), "e2e");
  assert.deepEqual(impact?.projects.map((p) => p.collect.codecVersion), [2]);
  assert.ok(logs.some((l) => /version 2/.test(l) && /leg/.test(l)), logs.join("\n"));
});
