import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { readRunnerEnv } from "../src/env";
import { listTests, specFilesOf, testFilesOf } from "../src/inventory";
import { parseJsonReport } from "../src/playwright-json";

const modules = process.env.PEEPS_CAPTURE_TEST_MODULES ?? path.resolve(__dirname, "../node_modules");

test("parseJsonReport skips lines a config printed before the report", () => {
  assert.deepEqual(parseJsonReport('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonReport('◇ injected env (0) from .env // tip: …\n{\n  "suites": []\n}\n'), { suites: [] });
  // A config's own object after its log line is not a report: the caller keeps stdout instead.
  assert.equal(parseJsonReport('loading config\n{\n  "a": 1\n}\n'), null);
  assert.equal(parseJsonReport("Error: no tests found"), null);
  assert.equal(parseJsonReport(""), null);
});

test("listTests reads the list even when the config prints to stdout (dotenv 17 does on every load)", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "peeps-json-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const suite = path.join(root, "e2e");
  await mkdir(path.join(suite, "tests"), { recursive: true });
  await symlink(modules, path.join(root, "node_modules"), "dir");
  await writeFile(
    path.join(suite, "playwright.config.ts"),
    `import { defineConfig } from "@playwright/test";
// What dotenv 17's config() prints, on stdout, before Playwright writes anything.
console.log("◇ injected env (0) from .env // tip: ⌁ auth for agents");
export default defineConfig({ testDir: "./tests" });
`,
  );
  await writeFile(
    path.join(suite, "tests/shop.spec.ts"),
    `import { test } from "@playwright/test";\ntest("checkout works", { tag: "@SHOP-1" }, async () => {});\n`,
  );

  // The control: stdout really does start with the config's line, so it is not JSON.
  const cli = path.join(modules, "playwright/cli.js");
  const raw = execFileSync(process.execPath, [cli, "test", "--list", "--reporter=json"], { cwd: suite, encoding: "utf8" });
  assert.match(raw, /^◇ injected env/);
  assert.throws(() => JSON.parse(raw));

  const list = await listTests(readRunnerEnv({ GITHUB_WORKSPACE: root, "INPUT_WORKING-DIRECTORY": "e2e" }));
  assert.deepEqual(specFilesOf(list), ["shop.spec.ts"]);
});

test("the list carries each project's dependencies and teardown, which Playwright's JSON report leaves out (PQA-3201 PR 3)", async (t) => {
  const { mkdtemp, writeFile, mkdir, rm, symlink, realpath } = await import("node:fs/promises");
  const os = await import("node:os");
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "peeps-projects-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(path.resolve(__dirname, "../node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "specs"));
  await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "./specs", projects: [
  { name: "setup", testMatch: /.*\\.setup\\.ts/, teardown: "cleanup" },
  { name: "cleanup", testMatch: /.*\\.teardown\\.ts/ },
  { name: "chromium", testMatch: /.*\\.spec\\.ts/, dependencies: ["setup"] },
] });
`);
  for (const [file, title] of [["auth.setup.ts", "logs in"], ["db.teardown.ts", "cleans"], ["a.spec.ts", "a"]] as Array<[string, string]>) await writeFile(path.join(root, "specs", file), `import { test } from "@playwright/test";\ntest(${JSON.stringify(title)}, () => {});\n`);
  const list = await listTests(readRunnerEnv({ GITHUB_WORKSPACE: root }));
  const projects = Object.fromEntries((list.config.projects ?? []).map((p) => [p.name, p]));
  assert.deepEqual([projects.chromium?.dependencies, projects.setup?.teardown], [["setup"], "cleanup"]);
  assert.deepEqual(testFilesOf(list), ["a.spec.ts"]);
});

test("the --list carries what the harness binds: resolved workers, each project's retries, baseURL and extra headers (PQA-3201 A2)", async (t) => {
  const { realpath } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-harness-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(path.resolve(__dirname, "../node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "specs"));
  await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "./specs", workers: process.env.CI ? 1 : undefined, retries: process.env.CI ? 2 : 0,
  use: { baseURL: "http://localhost:3000", extraHTTPHeaders: { "x-bench": "1" } },
  projects: [{ name: "chromium" }, { name: "api", retries: 0, use: { baseURL: "http://localhost:4000" } }] });
`);
  await writeFile(path.join(root, "specs", "a.spec.ts"), `import { test } from "@playwright/test";\ntest("a", () => {});\n`);
  const list = await listTests(readRunnerEnv({ GITHUB_WORKSPACE: root }));
  // The --list forces CI=1: both jobs resolve the same.
  assert.equal(list.config.workers, 1);
  const projects = Object.fromEntries((list.config.projects ?? []).map((p) => [p.name, p]));
  assert.deepEqual([projects.chromium?.retries, projects.api?.retries], [2, 0]);
  // Header values as their sha256, never the value (review Fable A2 #8).
  const headers = { "x-bench": `sha256:${require("node:crypto").createHash("sha256").update("1").digest("hex")}` };
  assert.deepEqual(projects.chromium?.use, { baseURL: "http://localhost:3000", extraHTTPHeaders: headers });
  assert.deepEqual(projects.api?.use, { baseURL: "http://localhost:4000", extraHTTPHeaders: headers });
  assert.equal(list.config.configFile, path.join(root, "playwright.config.ts"));
});

test("the --list says every global setup and teardown, absolute, not only the first (PQA-3201 A2, review sol P1-5)", async (t) => {
  const { realpath } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-hooks-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(path.resolve(__dirname, "../node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "specs"));
  for (const hook of ["setup-a.ts", "setup-b.ts", "teardown.ts"]) await writeFile(path.join(root, hook), "export default async () => {};\n");
  await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "./specs", globalSetup: ["./setup-a.ts", "./setup-b.ts"], globalTeardown: "./teardown.ts" });
`);
  await writeFile(path.join(root, "specs", "a.spec.ts"), `import { test } from "@playwright/test";\ntest("a", () => {});\n`);
  const list = await listTests(readRunnerEnv({ GITHUB_WORKSPACE: root }));
  assert.deepEqual(list.config.globalSetups, [path.join(root, "setup-a.ts"), path.join(root, "setup-b.ts")]);
  assert.deepEqual(list.config.globalTeardowns, [path.join(root, "teardown.ts")]);
});

test("a config that shards: its --list holds its own shard, a --shard=1/1 list the whole suite, and a targeted run's selection isn't sharded again (PQA-3201 A7)", async (t) => {
  const { realpath } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-shard-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(modules, path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "specs"));
  await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";\nexport default defineConfig({ testDir: "./specs", fullyParallel: true, shard: { current: 1, total: 2 } });\n`);
  for (const name of ["a", "b", "c", "d"]) {
    await writeFile(path.join(root, "specs", `${name}.spec.ts`), `import { test } from "@playwright/test";\ntest("${name} one", async () => {});\ntest("${name} two", async () => {});\n`);
  }
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root });
  const { announceSetsOf } = await import("../src/three-sets");
  const { plannedTestsOf, selectionArgs } = await import("../src/report");
  const list = await listTests(env);
  const whole = await listTests(env, ["--shard=1/1"]);
  const tests = plannedTestsOf(list, ".");
  const fields = announceSetsOf({ codecVersion: 3, list, whole, rootDir: ".", leg: null });
  assert.equal(tests.length, 4, "the announce: this shard's tests only");
  assert.equal(fields.inventory?.length, 8, "the inventory: every test the config discovers");
  assert.deepEqual(fields.filter, ["shard"]);
  const inventory = new Set(fields.inventory!.map((i) => `${i.path} › ${i.titlePath.join(" › ")}`));
  assert.ok(tests.every((t) => inventory.has(`${t.path} › ${t.titlePath}`)));
  // The selection Peeps hands a sharded leg runs whole: Playwright would shard it again otherwise.
  assert.deepEqual(selectionArgs({ files: ["/w/a.spec.ts"], grep: "^x$", unshard: true }), ["--shard=1/1", "--grep", "^x$", "^/w/a\\.spec\\.ts$"]);
  assert.deepEqual(selectionArgs({ files: ["/w/a.spec.ts"], grep: "^x$" }), ["--grep", "^x$", "^/w/a\\.spec\\.ts$"]);
  // Playwright itself: a test of that name in another file stays out.
  const chosen = await listTests(env, selectionArgs({ files: ["a", "c"].map((name) => path.join(list.config.rootDir!, `${name}.spec.ts`)), grep: " one$", unshard: true }));
  assert.deepEqual(plannedTestsOf(chosen, ".").map((t) => t.titlePath).sort(), ["a one", "c one"]);
});

test("one identity rule: the inventory from Playwright's --list and the reporter's set identity agree, anonymous describes and repeats included (PQA-3201 A7, review sol 13)", async (t) => {
  const { realpath, readFile } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-identity-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(modules, path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "specs"));
  await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";\nexport default defineConfig({ testDir: "./specs", repeatEach: 2, projects: [{ name: "a" }, { name: "b" }] });\n`);
  await writeFile(
    path.join(root, "specs", "a.spec.ts"),
    `import { test } from "@playwright/test";
test("top", async () => {});
test.describe(() => { test("anonymous", async () => {}); });
test.describe("named", () => { test.describe(() => { test("inside both", async () => {}); }); });
`,
  );
  // A reporter that writes the identity the Peeps reporter gives each test Playwright plans.
  const out = path.join(root, "identities.json");
  await writeFile(
    path.join(root, "identity-reporter.ts"),
    `import { writeFileSync } from "node:fs";
import { setIdentityOf } from ${JSON.stringify(path.resolve(__dirname, "../src/reporter"))};
export default class { onBegin(config: { rootDir: string }, suite: { allTests(): never[] }) { writeFileSync(${JSON.stringify(out)}, JSON.stringify(suite.allTests().map((test) => setIdentityOf(test, config.rootDir, ".")))); } }
`,
  );
  execFileSync(process.execPath, [path.join(modules, "playwright/cli.js"), "test", "--list", "--reporter=./identity-reporter.ts"], { cwd: root, encoding: "utf8" });
  const { identityKey, inventoryOf } = await import("../src/three-sets");
  const reported = (JSON.parse(await readFile(out, "utf8")) as Array<Parameters<typeof identityKey>[0]>).map(identityKey).sort();
  const listed = inventoryOf(await listTests(readRunnerEnv({ GITHUB_WORKSPACE: root })), ".").map(identityKey).sort();
  assert.equal(listed.length, 12);
  assert.ok(listed.includes(identityKey({ path: "a.spec.ts", titlePath: ["named", "", "inside both"], project: "b", repeat: 1 })), listed.join("\n"));
  assert.deepEqual(reported, listed);
});

test("a sharding config's targeted selection never runs another shard's repeats: it falls back to the full run with the config shard (PQA-3201 A7, review sol 10)", async (t) => {
  const { realpath } = await import("node:fs/promises");
  const { listedTestsOf, plannedTestsOf, verifiedGrep } = await import("../src/report");
  const suite = async (config: string, files: string[]) => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-shard-repeat-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    await symlink(modules, path.join(root, "node_modules"), "dir");
    await mkdir(path.join(root, "specs"));
    await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";\nexport default defineConfig(${config});\n`);
    for (const name of files) await writeFile(path.join(root, "specs", `${name}.spec.ts`), `import { test } from "@playwright/test";\ntest("${name} works", async () => {});\n`);
    const env = readRunnerEnv({ GITHUB_WORKSPACE: root });
    const list = await listTests(env);
    return { env, list, selected: plannedTestsOf(list, "."), listed: listedTestsOf(list, ".") };
  };
  // Two repeats of one test: Playwright puts repeat 0 on shard 1 and repeat 1 on shard 2, and an unsharded grep runs both.
  const repeated = await suite(`{ testDir: "./specs", repeatEach: 2, shard: { current: 1, total: 2 } }`, ["a"]);
  assert.equal(repeated.selected.length, 1);
  assert.equal(await verifiedGrep(repeated.env, repeated.selected, repeated.listed, ".", repeated.list), null);
  // The control: no repeats, so the shard's own selection runs unsharded exactly (and --shard=1/1 overrides the config's shard).
  const plain = await suite(`{ testDir: "./specs", shard: { current: 1, total: 2 } }`, ["a", "b"]);
  assert.equal(plain.selected.length, 1);
  assert.equal(typeof (await verifiedGrep(plain.env, plain.selected, plain.listed, ".", plain.list)), "string");
});

test("the inventory upload is today's bytes: the harness fields A2 reads from the --list (projects' use, every global setup and teardown) never reach it (review sol 17 on A7)", async () => {
  const { buildInventoryRequest } = await import("../src/inventory");
  const { realpath } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-inv-")));
  await mkdir(path.join(root, "specs"), { recursive: true });
  await writeFile(path.join(root, "specs", "a.spec.ts"), "test('a', () => {});\n");
  const today = {
    config: { rootDir: path.join(root, "specs"), projects: [{ name: "chromium", dependencies: ["setup"], teardown: "cleanup" }] },
    suites: [{ title: "a.spec.ts", file: "a.spec.ts", specs: [{ title: "a", file: "a.spec.ts", tests: [] }] }],
  };
  const withHarness = {
    ...today,
    config: { ...today.config, projects: [{ ...today.config.projects[0]!, use: { baseURL: "http://localhost:3000", extraHTTPHeaders: { authorization: "sha256:x" } } }], globalSetups: ["/r/setup.ts"], globalTeardowns: ["/r/teardown.ts"] },
  };
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, GITHUB_SHA: "a".repeat(40) });
  const sent = await buildInventoryRequest(env, withHarness as never);
  const expected = await buildInventoryRequest(env, today as never);
  assert.equal(JSON.stringify(sent), JSON.stringify(expected));
});
