/** A recording's invocations: ambient first, then one per spec file; each test holds its file's footprint (PQA-3201 PR 3). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

import { fingerprintBuild } from "../src/evidence/fingerprint/rules";
import type { InvocationCoverage } from "../src/evidence/server/rules";
import { groupsOf, recordServer, servedLine, specFilter, type Invoke } from "../src/evidence/server/record";
import { BASE, nextBuild } from "./support/next-build";

const build = nextBuild(BASE);
const fingerprint = fingerprintBuild({ files: [...build.keys()], read: (f) => build.get(f) ?? null, sourcePrefix: "" });
const NEXT = "/work/app/.next";
const SSR = `server/chunks/ssr/${BASE.hash}s1.js`;
const at = (suffix: string) => fingerprint.scripts.get(SSR)!.spans.find((s) => s.key?.endsWith(suffix))!;

const ran = (...names: string[]): InvocationCoverage => ({
  started: [1],
  taken: [1],
  covered: [1],
  unreadable: 0,
  problems: [],
  files: [{ result: [{ url: pathToFileURL(`${NEXT}/${SSR}`).href, functions: names.map((n) => ({ functionName: n, ranges: [{ startOffset: at(`:${n}`).start, endOffset: at(`:${n}`).end, count: 1 }] })) }] }],
});

const app = { start: "next start", readyUrl: "http://127.0.0.1:3000", reset: null, cwd: "/work/app", env: {} };

test("ambient, then each spec file once; a test holds the footprint of the invocation it ran in", async () => {
  const seen: string[] = [];
  const ids: Array<{ testId: string; file: string }> = [];
  const coverageFor: Record<string, InvocationCoverage> = { ambient: ran("LoginForm"), "a.spec.ts": ran("onSuccess"), "b.spec.ts": ran("Badge") };
  const invoke: Invoke = async (_app, options, tests) => {
    const exitCode = await tests();
    return { exitCode, coverage: coverageFor[options.kind === "ambient" ? "ambient" : seen.at(-1)!]! };
  };
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/work/app/tests/a.spec.ts", "/work/app/tests/b.spec.ts"],
    preload: "/dist/evidence-preload.js",
    coverageDir: "/tmp/cov",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      const spec = files?.[0] ?? null;
      seen.push(spec === null ? "ambient" : spec.split("/").at(-1)!);
      if (spec?.endsWith("a.spec.ts")) ids.push({ testId: "a1", file: spec }, { testId: "a2", file: spec }, { testId: "a2", file: spec });
      if (spec?.endsWith("b.spec.ts")) ids.push({ testId: "b1", file: spec });
      return spec?.endsWith("b.spec.ts") ? 1 : 0;
    },
    attempts: () => [...ids],
    invoke,
  });
  assert.deepEqual(seen, ["ambient", "a.spec.ts", "b.spec.ts"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.server.ambient.keys.includes("fn:server:src/app/login/LoginForm.tsx:LoginForm"));
  assert.deepEqual([...result.server.byTest.keys()].sort(), ["a1", "a2", "b1"]);
  assert.ok(result.server.byTest.get("a2")!.keys.includes("fn:server:src/app/login/LoginForm.tsx:onSuccess"));
  assert.ok(result.server.byTest.get("b1")!.keys.includes("fn:server:src/components/common/Badge.tsx:Badge"));
  assert.ok(!result.server.byTest.get("b1")!.keys.includes("fn:server:src/app/login/LoginForm.tsx:onSuccess"));
});

test("a test recorded in another file's invocation is unknown: that invocation's app served more than its file", async () => {
  // A filter that selected too much: a's invocation also ran b's test, whose own invocation then wrote nothing new.
  const ids: Array<{ testId: string; file: string | null }> = [];
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts", "/s/b.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      const spec = files?.[0] ?? null;
      if (spec === "/s/a.spec.ts") ids.push({ testId: "a1", file: "/s/a.spec.ts" }, { testId: "b1", file: "/s/b.spec.ts" }, { testId: "x1", file: null });
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, _o, tests) => ({ exitCode: await tests(), coverage: ran("Badge") }),
  });
  assert.deepEqual(result.server.byTest.get("a1")!.partial, []);
  for (const id of ["b1", "x1"]) assert.deepEqual([result.server.byTest.get(id)!.partial, result.server.byTest.get(id)!.reasons], [["code"], ["other_invocation"]], id);
});

test("the spec filter selects exactly that file: its path, anchored, every regex character literal", () => {
  const filter = new RegExp(specFilter("/work/app/tests/[id]/a+b.spec.ts"), "gi");
  assert.ok(filter.test("/work/app/tests/[id]/a+b.spec.ts"));
  filter.lastIndex = 0;
  assert.ok(!filter.test("/work/app/tests/[id]/a+b.spec.ts.bak"));
  filter.lastIndex = 0;
  assert.ok(!filter.test("/work/app/tests/i/aab.spec.ts"));
  assert.ok(!/^(.*?):(\d+):?(\d+)?$/.test(specFilter("/w/a.spec.ts")), "never read as a file:line location");
});

test("once a run changed the build directory, every later run's footprint is unknown: it may have served what that one wrote", async () => {
  const ids: Array<{ testId: string; file: string | null }> = [];
  const settled = [{ created: [], changed: [] }, { created: ["server/app/x.html"], changed: [] }, { created: [], changed: ["server/app/old.html"] }, { created: [], changed: [] }];
  let call = 0;
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts", "/s/b.spec.ts", "/s/c.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      const spec = files?.[0] ?? null;
      if (spec) ids.push({ testId: spec.slice(3, 4), file: spec });
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, _o, tests) => ({ exitCode: await tests(), coverage: ran("Badge") }),
    buildDir: { snapshot: () => undefined, settle: () => settled[call++]! },
  });
  // ambient clean; a's run only created (removed): b clean before it; b's run rewrote a built
  // file, so b's own run and every later one are unknown (PQA-3201 A4: the drift's own invocation too).
  assert.deepEqual(["a", "b", "c"].map((id) => result.server.byTest.get(id)!.reasons), [[], ["build_dir_changed"], ["build_dir_changed"]]);
  assert.deepEqual(result.server.ambient.reasons, []);
});

test("the preload is the action's, never the app's: its own code doesn't make a run unknown", async () => {
  const preload = "/runner/_actions/peeps-action/dist/evidence-preload.js";
  const withPreload: InvocationCoverage = { ...ran("Badge"), files: [...ran("Badge").files, { result: [{ url: pathToFileURL(preload).href, functions: [{ functionName: "take", ranges: [{ startOffset: 3, endOffset: 40, count: 1 }] }] }] }] };
  const ids: Array<{ testId: string; file: string | null }> = [];
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts"],
    preload,
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => (files && ids.push({ testId: "a", file: files[0]! }), 0),
    attempts: () => [...ids],
    invoke: async (_a, _o, tests) => ({ exitCode: await tests(), coverage: withPreload }),
    buildDir: { snapshot: () => undefined, settle: () => ({ created: [], changed: [] }) },
  });
  assert.deepEqual([result.server.ambient.reasons, result.server.byTest.get("a")!.reasons], [[], []]);
});

test("files go into runs of a fixed size, in order", () => {
  assert.deepEqual(groupsOf(["a", "b", "c", "d", "e"], 2), [["a", "b"], ["c", "d"], ["e"]]);
  assert.deepEqual(groupsOf(["a", "b"], 1), [["a"], ["b"]]);
});

test("two files per run: both files' tests hold that run's footprint, and only theirs", async () => {
  const ids: Array<{ testId: string; file: string | null }> = [];
  const seen: string[][] = [];
  const coverageFor = [ran("onSuccess"), ran("Badge")];
  let call = 0;
  const result = await recordServer({
    app,
    specs: ["/s/a.spec.ts", "/s/b.spec.ts", "/s/c.spec.ts"],
    perRun: 2,
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      if (files) {
        seen.push(files);
        for (const file of files) ids.push({ testId: file.slice(3, 4), file });
      }
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, options, tests) => ({ exitCode: await tests(), coverage: options.kind === "ambient" ? ran() : coverageFor[call++]! }),
    buildDir: { snapshot: () => undefined, settle: () => ({ created: [], changed: [] }) },
  });
  assert.deepEqual(seen, [["/s/a.spec.ts", "/s/b.spec.ts"], ["/s/c.spec.ts"]]);
  const has = (id: string, suffix: string) => result.server.byTest.get(id)!.keys.some((k) => k.endsWith(suffix));
  assert.ok(has("a", ":onSuccess") && has("b", ":onSuccess") && !has("a", ":Badge"));
  assert.ok(has("c", ":Badge") && !has("c", ":onSuccess"));
});

test("a run's coverage is mapped while the next run's tests run, never while its app starts", async () => {
  // (Mapping runs inside the tests' window, after a short delay, or when they end.)
  const order: string[] = [];
  const ids: Array<{ testId: string; file: string | null }> = [];
  await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts", "/s/b.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      if (files) ids.push({ testId: files[0]!, file: files[0]! });
      order.push(`tests ${files?.[0] ?? "ambient"}`);
      await new Promise((r) => setTimeout(r, 50));
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, options, tests) => {
      order.push(`started ${options.kind}`);
      const exitCode = await tests();
      return { exitCode, read: () => (order.push("mapped"), ran("Badge")) };
    },
    buildDir: { snapshot: () => undefined, settle: () => ({ created: [], changed: [] }) },
  });
  // ambient's map waits for a's tests, a's for b's; b's after the last run.
  assert.deepEqual(order, ["started ambient", "tests ambient", "started spec", "tests /s/a.spec.ts", "mapped", "started spec", "tests /s/b.spec.ts", "mapped", "mapped"]);
});

test("each run logs what the app served from its request log, and says when the log can't be trusted (A1)", () => {
  const base = { started: [1], taken: [1], covered: [1], files: [], unreadable: 0, problems: [] };
  const line = (path: string, endMs: number | null) => ({ pid: 1, seq: 0, method: "GET", path, forwarded: null, status: endMs === null ? null : 200, startMs: 1, endMs });
  assert.equal(servedLine("a.spec.ts", base), null, "no log, no line: an app run without the A1 preload");
  assert.equal(
    servedLine("a.spec.ts", { ...base, requests: { state: "ok", lines: [line("/a", 2), line("/b", null)], probes: 3, inFlight: 1, overflow: false } }),
    "a.spec.ts: the app served 2 request(s), 3 readiness probe(s) left out, 1 still in flight at the stop",
  );
  assert.equal(servedLine("ambient", { ...base, requests: { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: true } }), "ambient: the app's request log was lost (over its cap)");
  assert.equal(
    servedLine("ambient", { ...base, requests: { state: "transport_uncounted", lines: [], probes: 0, inFlight: 0, overflow: false } }),
    "ambient: the app took requests Peeps can't count, such as HTTP/2",
  );
});

test("each spec invocation's request log, the tests it ran and whether it changed the build go to attribution (A4)", async () => {
  const ids: Array<{ testId: string; file: string | null }> = [];
  const settled = [{ created: [], changed: [] }, { created: [], changed: [] }, { created: [], changed: ["server/app/old.html"] }];
  let call = 0;
  const log = (path: string) => ({ state: "ok" as const, lines: [{ pid: 1, seq: 0, method: "GET", path, forwarded: null, status: 200, startMs: 1, endMs: 2 }], probes: 0, inFlight: 0, overflow: false });
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts", "/s/b.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      const spec = files?.[0] ?? null;
      if (spec) ids.push({ testId: spec.slice(3, 4), file: spec });
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, o, tests) => {
      const exitCode = await tests();
      return { exitCode, coverage: { ...ran("Badge"), requests: log(o.kind === "ambient" ? "/ready" : `/${ids[ids.length - 1]?.testId}`) } };
    },
    buildDir: { snapshot: () => undefined, settle: () => settled[call++]! },
  });
  assert.deepEqual(
    result.server.invocations!.map((i) => ({ tests: i.tests, paths: i.log?.lines.map((l) => l.path), buildChanged: i.buildChanged })),
    [
      { tests: [], paths: ["/ready"], buildChanged: false },
      { tests: ["a"], paths: ["/a"], buildChanged: false },
      { tests: ["b"], paths: ["/b"], buildChanged: true },
    ],
  );
});

test("every recording invocation marks its readiness probes, so the request log leaves them out of what the app served (A4 acceptance: /api/health was excess in every invocation)", async () => {
  const kinds: Array<[string, boolean | undefined]> = [];
  await recordServer({
    perRun: 1,
    app,
    specs: ["/work/app/tests/a.spec.ts"],
    preload: "/dist/evidence-preload.js",
    coverageDir: "/tmp/cov",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async () => 0,
    attempts: () => [],
    invoke: async (_app, options, tests) => {
      kinds.push([options.kind, options.probe]);
      return { exitCode: await tests(), coverage: ran("LoginForm") };
    },
  });
  assert.deepEqual(kinds, [["ambient", true], ["spec", true]]);
});

test("each invocation carries its app's lifecycle problems, so a log from an app the action didn't own proves no isolation (A12 review: Opus 3, sol 2)", async () => {
  const ids: Array<{ testId: string; file: string | null }> = [];
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts", "/s/b.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      const spec = files?.[0] ?? null;
      if (spec) ids.push({ testId: spec.slice(3, 4), file: spec });
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, o, tests) => ({ exitCode: await tests(), coverage: { ...ran("Badge"), problems: o.kind === "spec" && ids.length === 1 ? ["ready_before_start"] : [] } }),
  });
  assert.deepEqual(result.server.invocations!.map((i) => i.problems), [[], ["ready_before_start"], []]);
});

test("an unplanned attempt (a setup project's) is in its invocation's tests, so attribution checks its requests and isolation sees its window, but holds no server footprint (A12 merge, I3 note 2)", async () => {
  const ids: Array<{ testId: string; file: string | null; unplanned?: boolean }> = [];
  const result = await recordServer({
    perRun: 1,
    app,
    specs: ["/s/a.spec.ts"],
    preload: "/p",
    coverageDir: "/c",
    scripts: fingerprint.scripts,
    nextDir: NEXT,
    runTests: async (files) => {
      if (files) ids.push({ testId: "setup", file: "/s/setup.ts", unplanned: true }, { testId: "a", file: "/s/a.spec.ts" });
      return 0;
    },
    attempts: () => [...ids],
    invoke: async (_a, _o, tests) => ({ exitCode: await tests(), coverage: ran("Badge") }),
  });
  assert.deepEqual(result.server.invocations![1]!.tests, ["setup", "a"]);
  assert.deepEqual([...result.server.byTest.keys()], ["a"]);
});
