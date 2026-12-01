/** The harness a fingerprint binds (PQA-3201 A2, BUILD-PLAN §2.1): seven keyed digests, compared base to head by Peeps. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { envNamesIn, harnessDigests, harnessEnvNames, type HarnessInput } from "../src/evidence/harness";

const key = Buffer.alloc(32, 7);
const other = Buffer.alloc(32, 8);

const base: HarnessInput = {
  appStart: { start: "npm start", readyUrl: "http://localhost:3000/api/health" },
  env: { names: ["BENCH_URL", "BENCH_TEST_RESET"], values: { BENCH_URL: "http://localhost:3000", BENCH_TEST_RESET: "1" } },
  fixtures: [{ file: "bench-tests/fixtures.ts", bytes: "export const test = base.extend({});" }],
  projects: [{ name: "chromium", dependencies: [], use: { baseURL: "http://localhost:3000" } }],
  matrix: { leg: "e2e", values: null },
  workers: 1,
  retries: [{ project: "chromium", retries: 2 }],
};

const digest = (input: HarnessInput, k = key) => Object.fromEntries(harnessDigests(k, input).map((d) => [d.component, d.digest]));

test("every component the inputs carry has a 16-hex keyed digest, in HARNESS_COMPONENTS' order", () => {
  const all = harnessDigests(key, base);
  assert.deepEqual(all.map((d) => d.component), ["app_start", "environment", "fixtures", "project", "matrix", "workers", "retries"]);
  for (const d of all) assert.match(d.digest!, /^[0-9a-f]{16}$/);
  assert.deepEqual(harnessDigests(key, base), all, "deterministic");
  assert.notDeepEqual(digest(base, other), digest(base), "keyed: another project's key gives other digests");
});

test("each component changes only its own digest", () => {
  const was = digest(base);
  const changes: Array<[string, HarnessInput]> = [
    ["app_start", { ...base, appStart: { ...base.appStart!, start: "npm run start:test" } }],
    ["environment", { ...base, env: { names: base.env === "unreadable" ? [] : base.env.names, values: { BENCH_URL: "http://localhost:3000", BENCH_TEST_RESET: "0" } } }],
    ["fixtures", { ...base, fixtures: [{ file: "bench-tests/fixtures.ts", bytes: "export const test = base.extend({ x: 1 });" }] }],
    ["project", { ...base, projects: [{ name: "chromium", dependencies: ["setup"], use: { baseURL: "http://localhost:3000" } }] }],
    ["matrix", { ...base, matrix: { leg: "e2e", values: { shard: "2/4" } } }],
    ["workers", { ...base, workers: 2 }],
    ["retries", { ...base, retries: [{ project: "chromium", retries: 0 }] }],
  ];
  for (const [component, input] of changes) {
    const now = digest(input);
    for (const c of Object.keys(was)) assert.equal(now[c] === was[c], c !== component, `${component} changed ${c}`);
  }
});

test("an unset variable hashes as unset, apart from an empty one", () => {
  const unset = digest({ ...base, env: { names: ["A"], values: {} } }).environment;
  const empty = digest({ ...base, env: { names: ["A"], values: { A: "" } } }).environment;
  assert.notEqual(unset, empty);
});

test("a value the --list JSON lacks is left out, never unknown; an unreadable input is null", () => {
  const without = harnessDigests(key, { ...base, workers: undefined, retries: undefined, projects: undefined });
  assert.deepEqual(without.map((d) => d.component), ["app_start", "environment", "fixtures", "matrix"]);
  const unreadable = digest({ ...base, env: "unreadable", fixtures: "unreadable" });
  assert.deepEqual([unreadable.environment, unreadable.fixtures], [null, null]);
});

test("the order inputs arrive in changes nothing", () => {
  const shuffled: HarnessInput = {
    ...base,
    env: { names: ["BENCH_TEST_RESET", "BENCH_URL", "BENCH_URL"], values: base.env === "unreadable" ? {} : base.env.values },
    fixtures: [{ file: "z.ts", bytes: "b" }, { file: "a.ts", bytes: "a" }],
    projects: [{ name: "b" }, { name: "a" }],
  };
  const sorted: HarnessInput = { ...shuffled, env: { names: ["BENCH_TEST_RESET", "BENCH_URL"], values: shuffled.env === "unreadable" ? {} : shuffled.env.values }, fixtures: [{ file: "a.ts", bytes: "a" }, { file: "z.ts", bytes: "b" }], projects: [{ name: "a" }, { name: "b" }] };
  assert.deepEqual(harnessDigests(key, shuffled), harnessDigests(key, sorted));
});

test("envNamesIn: static process.env names, dotted or bracketed with a literal; a computed one is dynamic", () => {
  assert.deepEqual(envNamesIn(`const a = process.env.BENCH_URL; const b = process.env["BENCH_LAB_TOKEN"]; const c = process.env['X_Y'];`), { names: ["BENCH_LAB_TOKEN", "BENCH_URL", "X_Y"], dynamic: false });
  assert.deepEqual(envNamesIn("const v = process.env[name];"), { names: [], dynamic: true });
  assert.deepEqual(envNamesIn("const { A, B: b } = process.env;"), { names: ["A", "B"], dynamic: false });
  assert.deepEqual(envNamesIn("export const x = 1;"), { names: [], dynamic: false });
});

test("harnessEnvNames: the action's extraEnv and the names the sources reference, without CI's own", () => {
  assert.deepEqual(harnessEnvNames(["PEEPS_EXTRA", "MY_FLAG"], ["GITHUB_SHA", "RUNNER_OS", "ACTIONS_ID", "CI", "PEEPS_TOKEN", "BENCH_URL", "CIRCLE"]), ["BENCH_URL", "CIRCLE", "MY_FLAG"]);
});
