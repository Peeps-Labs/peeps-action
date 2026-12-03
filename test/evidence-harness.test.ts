/** The harness a fingerprint binds (PQA-3201 A2, BUILD-PLAN §2.1): seven keyed digests, compared base to head by Peeps. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { harnessDigests, harnessEnvNames, type HarnessInput } from "../src/evidence/harness";
import { envNamesIn } from "../src/evidence/harness-env";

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

test("harnessSources: fixture modules a spec reaches, global setup and teardown, and the env names of the config graph", () => {
  const { harnessSources } = require("../src/evidence/harness-sources") as typeof import("../src/evidence/harness-sources");
  const repo = new Map<string, string>([
    ["playwright.config.ts", `import { defineConfig } from "@playwright/test";\nimport { url } from "./config/url";\nexport default defineConfig({ workers: process.env.CI ? 1 : undefined, use: { baseURL: url } });`],
    ["config/url.ts", `export const url = process.env.BENCH_URL ?? "http://localhost:3000";`],
    ["tests/fixtures.ts", `import { test as base } from "@playwright/test";\nimport { token } from "./token";\nexport const test = base.extend({ admin: async ({}, use) => use(token) });`],
    ["tests/token.ts", `export const token = process.env.BENCH_ADMIN_TOKEN;`],
    ["tests/a.spec.ts", `import { test } from "./fixtures";\nimport { helper } from "./helper";\ntest("a", async () => { process.env.ONLY_IN_A_SPEC; });`],
    ["tests/helper.ts", `export const helper = () => process.env[name];`],
    ["tests/setup.ts", `export default async () => { process.env.SETUP_ONLY; };`],
  ]);
  const read = (file: string) => {
    const text = repo.get(file);
    if (text === undefined) throw new Error(`no ${file}`);
    return text;
  };
  const got = harnessSources({ files: [...repo.keys()], read, config: "playwright.config.ts", specs: ["tests/a.spec.ts"], globalSetups: ["tests/setup.ts"] });
  assert.deepEqual(got.fixtures, ["tests/fixtures.ts", "tests/setup.ts"]);
  assert.deepEqual(got.envNames, ["BENCH_ADMIN_TOKEN", "BENCH_URL", "CI", "SETUP_ONLY"]);
  assert.deepEqual(got.dynamic, []);
  assert.equal(got.unreadable, false);
  assert.equal(harnessSources({ files: [], read, config: "missing.config.ts", specs: [], globalSetups: [] }).unreadable, true);
});

test("harnessJobOf: the app start, the suite's config, every global setup and teardown and specs as absolute paths, and the --list's workers, retries and projects (PQA-3201 A2)", () => {
  const { harnessJobOf } = require("../src/report") as typeof import("../src/report");
  const env = { workspace: "/repo", app: { start: "npm start", readyUrl: "http://localhost:3000", reset: null } } as never;
  const list = {
    config: { configFile: "/repo/e2e/playwright.config.ts", workers: 1, globalSetup: "/repo/e2e/setup-a.ts", globalSetups: ["/repo/e2e/setup-a.ts", "/repo/e2e/setup-b.ts"], globalTeardowns: ["/repo/e2e/teardown.ts"], globalTeardown: "/repo/e2e/teardown.ts", projects: [{ name: "chromium", dependencies: [], retries: 2, use: { baseURL: "http://localhost:3000" } }] },
    suites: [],
  };
  const job = harnessJobOf(env, list, "/repo/e2e", ["e2e/a.spec.ts"]);
  assert.deepEqual(job.appStart, { start: "npm start", readyUrl: "http://localhost:3000" });
  // Absolute, so the job can make them relative to the repository's root, wherever the workspace is (review opus #6).
  assert.deepEqual(job.suite, { config: "/repo/e2e/playwright.config.ts", specs: ["/repo/e2e/a.spec.ts"], globalSetups: ["/repo/e2e/setup-a.ts", "/repo/e2e/setup-b.ts", "/repo/e2e/teardown.ts"] });
  assert.equal(job.hooksUnreadable, false);
  assert.deepEqual([job.workers, job.retries], [1, [{ project: "chromium", retries: 2 }]]);
  assert.deepEqual(job.projects, [{ name: "chromium", dependencies: [], use: { baseURL: "http://localhost:3000" } }]);
  // Playwright's one webServer command, run in the config's own directory; several, or one elsewhere, is none read.
  const served = (webServer: unknown) => harnessJobOf(env, { ...list, config: { ...list.config, webServer } } as never, "/repo/e2e", []).webServer;
  assert.equal(served({ command: "npx next start -p 3200", url: "http://localhost:3200" }), "npx next start -p 3200");
  for (const other of [undefined, null, [{ command: "next start" }], { command: "next start", cwd: "../app" }, { url: "http://x" }]) assert.equal(served(other), null, JSON.stringify(other));
  // Where Playwright runs that command: the config's directory, so its package scripts resolve there (review Fable final, non-blocking 1).
  assert.equal(job.webServerDir, "/repo/e2e");
  assert.equal(harnessJobOf(env, { ...list, config: { ...list.config, configFile: undefined } } as never, "/repo/e2e", []).webServerDir, null);
  // A --list that couldn't say every hook: the fixtures component is unreadable, never the first hook alone (review sol P1-5).
  assert.equal(harnessJobOf(env, { ...list, config: { ...list.config, globalSetups: undefined } }, "/repo/e2e", []).hooksUnreadable, true);
  // A project the JSON gave no retries for leaves retries out, never a guess.
  assert.equal(harnessJobOf(env, { ...list, config: { ...list.config, projects: [{ name: "x" }] } }, "/repo/e2e", []).retries, undefined);
});

test("envNamesIn reads the syntax: comments, strings and obj.process.env name nothing; spacing and ?. still read (review sol P1-4)", () => {
  assert.deepEqual(envNamesIn(`const a = process.env [ "REAL" ]; const b = process.env?.OPT;\n// process.env.IN_COMMENT\nconst s = "process.env.IN_STRING"; const o = obj.process.env.OTHER;`), { names: ["OPT", "REAL"], dynamic: false });
});

test("whole-environment reads are dynamic (logged, naming nothing): parse(process.env), a spread, a rest, env from node:process (review opus #4)", () => {
  for (const text of [
    "schema.parse(process.env);",
    "createEnv({ runtimeEnv: process.env });",
    "const all = { ...process.env };",
    "const { A, ...rest } = process.env;",
    'import { env } from "node:process";\nconst x = parse(env);',
  ]) assert.equal(envNamesIn(text).dynamic, true, text);
  assert.deepEqual(envNamesIn('import { env } from "node:process";\nconst x = env.FROM_PROCESS;'), { names: ["FROM_PROCESS"], dynamic: false });
  assert.deepEqual(envNamesIn("const { A, B: b } = process.env;"), { names: ["A", "B"], dynamic: false });
});

test("process.env[name] over a constant list of names contributes those names: .filter/.map/.some callbacks and for-of (BUILD-PLAN §10, Fable A2 blocking 2)", () => {
  assert.deepEqual(envNamesIn(`const MAIL_PROVIDER_ENV = ["POSTMARK_API_TOKEN", "MAILOSAUR_API_KEY"] as const;\nexport const configured = MAIL_PROVIDER_ENV.filter((name) => process.env[name]);`), { names: ["MAILOSAUR_API_KEY", "POSTMARK_API_TOKEN"], dynamic: false });
  assert.deepEqual(envNamesIn(`const NAMES = ["A", "B"];\nfor (const n of NAMES) console.log(process.env[n]);`), { names: ["A", "B"], dynamic: false });
  assert.deepEqual(envNamesIn(`const KEY = "ONE";\nconst v = process.env[KEY];`), { names: ["ONE"], dynamic: false });
  assert.deepEqual(envNamesIn(`const NAMES = ["A", "B"] as const;\nconst all = NAMES.map(function (n) { return process.env[n]; });`), { names: ["A", "B"], dynamic: false });
  // Not a constant list: still dynamic, logged, contributing nothing.
  for (const text of [
    `export function read(name: string) { const value = process.env[name]; return value; }`,
    `let NAMES = ["A"]; NAMES.push(other); NAMES.filter((n) => process.env[n]);`,
    `const NAMES = ["A", other]; NAMES.filter((n) => process.env[n]);`,
    `const NAMES = ["A"]; NAMES.filter((n) => { n = x; return process.env[n]; });`,
  ]) assert.equal(envNamesIn(text).dynamic, true, text);
});

test("a whole or dynamic environment read contributes nothing and is logged; it never makes the environment unreadable (BUILD-PLAN §10, Fable A2 blocking 2)", () => {
  const { harnessInputOf } = require("../src/evidence/job") as typeof import("../src/evidence/job");
  const job = { appStart: null, extraEnv: [], env: { BENCH_URL: "http://x", WHOLE: "1" }, suite: { config: "c.ts", specs: [], globalSetups: [] }, matrix: { leg: "e2e", values: null } };
  const enriched = { closures: {} as never, traceOnly: [], envNames: ["BENCH_URL"], wholeEnv: ["lib/magic-link-delivery.ts"], harness: { fixtures: [], envNames: [], dynamic: ["bench-tests/fixtures.ts"], unreadable: false }, ms: 1 };
  const got = harnessInputOf(job, enriched, () => "");
  assert.deepEqual(got.env, { names: ["BENCH_URL"], values: job.env });
});

test("a constant list imported from another module names its entries; one that module changes or doesn't export as const stays dynamic (the bench's MAIL_PROVIDER_ENV)", () => {
  const { harnessSources } = require("../src/evidence/harness-sources") as typeof import("../src/evidence/harness-sources");
  const repo = new Map<string, string>([
    ["playwright.config.ts", `import { test } from "./tests/fixtures";\nexport default {};`],
    ["lib/mail-route.ts", `export const MAIL_PROVIDER_ENV = [\n  "POSTMARK_API_TOKEN",\n  "MAILOSAUR_API_KEY",\n] as const;`],
    ["lib/mutable.ts", `export const LIST = ["A"];\nLIST.push("B");`],
    ["tests/fixtures.ts", `import { MAIL_PROVIDER_ENV } from "../lib/mail-route";\nimport { LIST } from "../lib/mutable";\nconst mail = MAIL_PROVIDER_ENV.filter((name) => process.env[name]);\nexport const test = base.extend({});`],
    ["tests/other.ts", `import { LIST } from "../lib/mutable";\nexport const x = LIST.filter((n) => process.env[n]);`],
  ]);
  const read = (file: string) => {
    const text = repo.get(file);
    if (text === undefined) throw new Error(`no ${file}`);
    return text;
  };
  const got = harnessSources({ files: [...repo.keys()], read, config: "playwright.config.ts", specs: [], globalSetups: ["tests/other.ts"] });
  assert.deepEqual(got.envNames, ["MAILOSAUR_API_KEY", "POSTMARK_API_TOKEN"]);
  assert.deepEqual(got.dynamic, ["tests/other.ts"]);
});

test("a spec, config or global setup missing from the repository listing makes the suite unreadable, never an empty fixtures list (Fable A2 #6)", () => {
  const { harnessSources } = require("../src/evidence/harness-sources") as typeof import("../src/evidence/harness-sources");
  const repo = new Map<string, string>([
    ["playwright.config.ts", "export default {};"],
    ["tests/a.spec.ts", `import { test } from "@playwright/test";`],
    ["untracked.config.ts", "export default {};"],
  ]);
  const read = (file: string) => {
    const text = repo.get(file);
    if (text === undefined) throw new Error(`no ${file}`);
    return text;
  };
  const files = ["playwright.config.ts", "tests/a.spec.ts"];
  const ok = harnessSources({ files, read, config: "playwright.config.ts", specs: ["tests/a.spec.ts"], globalSetups: [] });
  assert.deepEqual([ok.unreadable, ok.fixtures], [false, []]);
  assert.equal(harnessSources({ files, read, config: "playwright.config.ts", specs: ["../outside/a.spec.ts"], globalSetups: [] }).unreadable, true, "a spec outside the listing");
  assert.equal(harnessSources({ files, read, config: "untracked.config.ts", specs: [], globalSetups: [] }).unreadable, true, "a config outside the listing");
  assert.equal(harnessSources({ files, read, config: "playwright.config.ts", specs: [], globalSetups: ["setup.ts"] }).unreadable, true, "a global setup that can't be read");
});
