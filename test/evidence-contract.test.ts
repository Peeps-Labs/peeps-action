/** The contract-test rule (PQA-3201 A11, a plan decision): every test in a spec file whose own code calls the total-reset route. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { contractFiles, contractTests, totalResetPath } from "../src/evidence/server/contract";
import type { InventoryIdentity } from "../src/evidence/server/bound-types";

const BENCH = path.join(__dirname, "fixtures/bench-contract");
const source = (name: string) => ({ file: `bench-tests/${name}`, text: readFileSync(path.join(BENCH, name), "utf8") });
const RESET = "/api/bench/test-reset";

/** What `--list` gives for a spec file: one identity per test it declares. */
const listed = (spec: { file: string; text: string }): InventoryIdentity[] =>
  [...spec.text.matchAll(/^\s*test\("([^"]+)"/gm)].map((m) => ({ path: spec.file, titlePath: [m[1]!], project: "chromium", repeat: 0 }));

test("the total-reset route is the first request the auto fixture makes", () => {
  assert.equal(totalResetPath(source("fixtures.ts")), RESET);
  assert.equal(totalResetPath({ file: "f.ts", text: `import { test as base } from "@playwright/test";\nexport const test = base;\n` }), null);
});

test("on the bench only fresh-state.spec.ts is a contract file, and it yields exactly its ten tests", () => {
  const specs = [source("fresh-state.spec.ts"), source("fleet-status.spec.ts")];
  assert.deepEqual(contractFiles(specs, RESET), ["bench-tests/fresh-state.spec.ts"]);
  const inventory = specs.flatMap(listed);
  const contracts = contractTests(inventory, contractFiles(specs, RESET));
  assert.equal(contracts.length, 10);
  assert.ok(contracts.every((t) => t.path === "bench-tests/fresh-state.spec.ts"));
  assert.ok(contracts.some((t) => t.titlePath[0] === "the reset puts every store back to its seed"));
  assert.ok(contracts.some((t) => t.titlePath[0] === "a poll whose caller went away stops, and takes no later mail"));
});

test("fixtures.ts alone yields none: its reset is inside the auto fixture", () => {
  assert.deepEqual(contractFiles([source("fixtures.ts")], RESET), []);
});

test("both forms count as the file's own code: a direct call in a test body, a call in a file-local helper", () => {
  const direct = { file: "a.spec.ts", text: `import { test } from "./fixtures";\ntest("x", async ({ request }) => { await request.post("${RESET}"); });\n` };
  const helper = { file: "b.spec.ts", text: `import { test } from "./fixtures";\nasync function reset(request: any) { return request.post("${RESET}", { headers: {} }); }\ntest("y", async ({ request }) => { await reset(request); });\n` };
  const constant = { file: "c.spec.ts", text: `import { test } from "./fixtures";\nconst RESET = "${RESET}";\ntest("z", async ({ request }) => { await request.post(RESET); });\n` };
  assert.deepEqual(contractFiles([direct, helper, constant], RESET), ["a.spec.ts", "b.spec.ts", "c.spec.ts"]);
});

test("not the file's own code: a helper imported from elsewhere, another route, a reset inside an extend in the spec", () => {
  const imported = { file: "a.spec.ts", text: `import { test } from "./fixtures";\nimport { reset } from "./helpers";\ntest("x", async ({ request }) => { await reset(request); });\n` };
  const other = { file: "b.spec.ts", text: `import { test } from "./fixtures";\ntest("y", async ({ request }) => { await request.post("/api/bench/draft"); });\n` };
  const extended = { file: "c.spec.ts", text: `import { test as base } from "./fixtures";\nconst test = base.extend({ clean: [async ({ request }, use) => { await request.post("${RESET}"); await use(); }, { auto: true }] });\ntest("z", async () => {});\n` };
  assert.deepEqual(contractFiles([imported, other, extended], RESET), []);
});

test("a project with no reset route has no contracts", () => {
  assert.deepEqual(contractFiles([source("fresh-state.spec.ts")], null), []);
});

test("the module a spec takes `test` from: where its auto fixture lives", async () => {
  const { fixtureModuleOf } = await import("../src/evidence/server/contract");
  assert.equal(fixtureModuleOf(source("fresh-state.spec.ts")), "./fixtures");
  assert.equal(fixtureModuleOf({ file: "a.spec.ts", text: `import { test, expect } from "@playwright/test";\n` }), null);
  assert.equal(fixtureModuleOf({ file: "b.spec.ts", text: `import { expect, test as it } from "../support/fixtures";\n` }), "../support/fixtures");
});

test("the project's reset route from its specs: each spec's fixture module, read once; specs that disagree give none", async () => {
  const { projectResetPath } = await import("../src/evidence/server/contract");
  const files: Record<string, string> = {
    "bench-tests/fixtures.ts": source("fixtures.ts").text,
    "bench-tests/fresh-state.spec.ts": source("fresh-state.spec.ts").text,
    "bench-tests/fleet-status.spec.ts": source("fleet-status.spec.ts").text,
  };
  const read = (file: string) => files[file] ?? null;
  assert.equal(projectResetPath(["bench-tests/fresh-state.spec.ts", "bench-tests/fleet-status.spec.ts"], read), RESET);
  const other: Record<string, string> = { ...files, "other/fixtures.ts": `import { test as base } from "@playwright/test";\nexport const test = base.extend({ f: [async ({ request }, use) => { await request.post("/reset-all"); await use(); }, { auto: true }] });\n`, "other/a.spec.ts": `import { test } from "./fixtures";\n` };
  assert.equal(projectResetPath(["bench-tests/fresh-state.spec.ts", "other/a.spec.ts"], (f) => other[f] ?? null), null);
  assert.equal(projectResetPath(["nowhere.spec.ts"], read), null);
});

test("the scanner answers the reset route and the contract files together, so the recording names its contract runs (A12)", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const nodePath = await import("node:path");
  const { workspaceContracts } = await import("../src/evidence/server/reset-route");
  const repo = mkdtempSync(nodePath.join(tmpdir(), "peeps-contracts-"));
  const tree: Record<string, string> = {
    "e2e/fixtures.ts": 'import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use) => { await request.post("/api/bench/test-reset"); await use(); }, { auto: true }] });\n',
    "e2e/a.spec.ts": 'import { test } from "./fixtures";\ntest("a", async ({ page }) => { await page.goto("/x"); });\n',
    "e2e/contract.spec.ts": 'import { test } from "./fixtures";\ntest("reset", async ({ request }) => { await request.post("/api/bench/test-reset"); });\n',
  };
  for (const [file, text] of Object.entries(tree)) {
    mkdirSync(nodePath.dirname(nodePath.join(repo, file)), { recursive: true });
    writeFileSync(nodePath.join(repo, file), text);
  }
  const got = await workspaceContracts(repo, ["e2e/a.spec.ts", "e2e/contract.spec.ts"], { scanner: nodePath.join(__dirname, "../dist/reach.js") });
  assert.deepEqual(got, { resetPath: "/api/bench/test-reset", teardownProven: false, resetBlind: true, contracts: ["e2e/contract.spec.ts"], direct: { "e2e/a.spec.ts": { writes: [], reads: [] }, "e2e/contract.spec.ts": { writes: [], reads: [] } } });
  // A fixture that asserts on what the reset cleared reads it: not blind.
  writeFileSync(nodePath.join(repo, "e2e/fixtures.ts"), 'import { test as base, expect } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use) => { const res = await request.post("/api/bench/test-reset"); expect((await res.json()).cleared).toEqual([]); await use(); }, { auto: true }] });\n');
  assert.equal((await workspaceContracts(repo, ["e2e/a.spec.ts"], { scanner: nodePath.join(__dirname, "../dist/reach.js") }))?.resetBlind, false);
});

// Review (sol 4, Opus A11-3): the reset is a POST; any other verb the fixture sends first isn't it.
test("the total-reset route is the auto fixture's first POST, never a GET it makes first", async () => {
  const fixture = { file: "f.ts", text: `import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use) => { await request.get("/api/health"); await request.post("${RESET}"); await use(); }, { auto: true }] });\n` };
  assert.equal(totalResetPath(fixture), RESET);
  const getOnly = { file: "g.ts", text: `import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use) => { await request.get("${RESET}"); await use(); }, { auto: true }] });\n` };
  assert.equal(totalResetPath(getOnly), null);
});

// Review (sol 5, Opus A11-1): teardown is proven only by the fixture closing what a test left open.
test("the fixture's teardown is proven when, after use(), it closes open contexts and disposes request contexts", async () => {
  const { teardownProven } = await import("../src/evidence/server/contract");
  assert.equal(teardownProven(source("fixtures.ts")), true);
  const noClose = { file: "f.ts", text: `import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use) => { await request.post("${RESET}"); await use(); }, { auto: true }] });\n` };
  assert.equal(teardownProven(noClose), false);
  const beforeUse = { file: "f.ts", text: `import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request, context }, use) => { await context.close(); await request.dispose(); await use(); }, { auto: true }] });\n` };
  assert.equal(teardownProven(beforeUse), false, "closing before use() closes nothing the test opened");
});

// Review (Opus A11-6): a missed contract drops a reset observer's edges; a path Peeps can't read counts.
test("a spec's reset call is found through a URL, a template, fetch with POST; a request path Peeps can't read makes the file a contract", () => {
  const spec = (name: string, body: string) => ({ file: name, text: `import { test } from "./fixtures";\nconst BASE = process.env.BASE ?? "";\ntest("x", async ({ request }) => { ${body} });\n` });
  assert.deepEqual(contractFiles([spec("url.spec.ts", `await request.post("http://localhost:3000${RESET}?x=1");`)], RESET), ["url.spec.ts"]);
  assert.deepEqual(contractFiles([spec("tpl.spec.ts", "await request.post(`${BASE}" + RESET + "`);")], RESET), ["tpl.spec.ts"]);
  assert.deepEqual(contractFiles([spec("fetch.spec.ts", `await fetch("${RESET}", { method: "POST" });`)], RESET), ["fetch.spec.ts"]);
  assert.deepEqual(contractFiles([spec("dyn.spec.ts", `await request.post(process.env.WHERE!);`)], RESET), ["dyn.spec.ts"]);
  assert.deepEqual(contractFiles([spec("other.spec.ts", `await request.post("/api/orders");`)], RESET), []);
});

test("the project's fixture facts: its reset route, and teardown proven only when every fixture module proves it", async () => {
  const { projectFixtureFacts } = await import("../src/evidence/server/contract");
  const files: Record<string, string> = { "bench-tests/fixtures.ts": readFileSync(path.join(BENCH, "fixtures.ts"), "utf8"), "bench-tests/fresh-state.spec.ts": readFileSync(path.join(BENCH, "fresh-state.spec.ts"), "utf8") };
  assert.deepEqual(projectFixtureFacts(["bench-tests/fresh-state.spec.ts"], (f) => files[f] ?? null), { resetPath: RESET, teardownProven: true });
  const bare: Record<string, string> = { ...files, "bench-tests/fixtures.ts": `import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use) => { await request.post("${RESET}"); await use(); }, { auto: true }] });\n` };
  assert.deepEqual(projectFixtureFacts(["bench-tests/fresh-state.spec.ts"], (f) => bare[f] ?? null), { resetPath: RESET, teardownProven: false });
  assert.deepEqual(projectFixtureFacts([], () => null), { resetPath: null, teardownProven: false });
});

// Orchestrator decision (A12's live recording read 202 contracts): an unread POST makes its file a
// contract only when its address, as a glob, could be the reset route.
test("a templated POST counts only if its address could be the reset route: the bench's lab and work-orders POSTs aren't, so the bench stays at ten", () => {
  const lab = { file: "bench-tests/lab.spec.ts", text: `import { test } from "./fixtures";\ntest("release", async ({ request }) => { const held = { deviceId: "d" }; await request.post(\`/api/lab/devices/\${held.deviceId}/release\`, { data: {} }); await request.post(\`/api/lab/devices/\${held.deviceId}/night-mode\`, {}); });\n` };
  const orders = { file: "bench-tests/work-orders-delete.spec.ts", text: `import { test } from "./fixtures";\nconst API = "/c/api";\ntest("delete", async ({ request }) => { const v = "x"; await request.post(\`\${API}/work-orders?v=\${v}\`, { data: {} }); await request.post(\`\${API}/firmware-jobs?v=\${v}\`, {}); });\n` };
  const specs = [source("fresh-state.spec.ts"), source("fleet-status.spec.ts"), lab, orders];
  assert.deepEqual(contractFiles(specs, RESET), ["bench-tests/fresh-state.spec.ts"]);
  assert.equal(contractTests(specs.flatMap(listed), contractFiles(specs, RESET)).length, 10);
});

test("an address Peeps can't read could be the reset: a POST to an unknown url, a template that is only a substitution, or a method it can't read", () => {
  const spec = (name: string, body: string) => ({ file: name, text: `import { test } from "./fixtures";\nconst BASE = process.env.BASE ?? "";\ntest("x", async ({ request }) => { ${body} });\n` });
  assert.deepEqual(contractFiles([spec("url.spec.ts", `const url = pick(); await request.post(url);`)], RESET), ["url.spec.ts"]);
  assert.deepEqual(contractFiles([spec("only.spec.ts", "const where = pick(); await request.post(`${where}`);")], RESET), ["only.spec.ts"]);
  assert.deepEqual(contractFiles([spec("base.spec.ts", "await request.post(`${BASE}" + RESET + "`);")], RESET), ["base.spec.ts"]);
  assert.deepEqual(contractFiles([spec("method.spec.ts", `await request.fetch("${RESET}", { method: verb() });`)], RESET), ["method.spec.ts"]);
  assert.deepEqual(contractFiles([spec("method-other.spec.ts", `await request.fetch("/api/orders", { method: verb() });`)], RESET), []);
});

// A12 review (sol 4, Opus 8): rule D keeps a contract's edges both ways, so a reset POST Peeps reads as anything else drops an observer.
test("request.fetch(reset, options) is a POST when its options say so, and a method Peeps can't read (an options variable, a spread, a shorthand) could be one", () => {
  const spec = (name: string, body: string) => ({ file: name, text: `import { test } from "./fixtures";\ntest("x", async ({ request }) => { ${body} });\n` });
  assert.deepEqual(contractFiles([spec("post.spec.ts", `await request.fetch("${RESET}", { method: "POST" });`)], RESET), ["post.spec.ts"]);
  assert.deepEqual(contractFiles([spec("var.spec.ts", `const opts = { method: "POST" }; await request.fetch("${RESET}", opts);`)], RESET), ["var.spec.ts"]);
  assert.deepEqual(contractFiles([spec("spread.spec.ts", `const base = { method: "POST" }; await request.fetch("${RESET}", { ...base });`)], RESET), ["spread.spec.ts"]);
  assert.deepEqual(contractFiles([spec("short.spec.ts", `const method = "POST"; await request.fetch("${RESET}", { method });`)], RESET), ["short.spec.ts"]);
  assert.deepEqual(contractFiles([spec("get.spec.ts", `await request.fetch("${RESET}");`)], RESET), [], "no options: a GET");
  assert.deepEqual(contractFiles([spec("get2.spec.ts", `await request.fetch("${RESET}", { timeout: 5 });`)], RESET), [], "options without a method: a GET");
});

test("a module constant's name stands for its string only where nothing shadows it and it is never reassigned: a shadowed name or a reassigned let could be the reset (A12 review: sol 4)", () => {
  const spec = (name: string, text: string) => ({ file: name, text: `import { test } from "./fixtures";\n${text}\n` });
  assert.deepEqual(contractFiles([spec("shadow.spec.ts", `const URL_ = "/api/other";\ntest("x", async ({ request }) => { const URL_ = "${RESET}"; await request.post(URL_); });`)], RESET), ["shadow.spec.ts"]);
  assert.deepEqual(contractFiles([spec("param.spec.ts", `const URL_ = "/api/other";\nconst go = (r: any, URL_: string) => r.post(URL_);\ntest("x", async ({ request }) => { await go(request, "${RESET}"); });`)], RESET), ["param.spec.ts"]);
  assert.deepEqual(contractFiles([spec("let.spec.ts", `let URL_ = "/api/other";\nURL_ = "${RESET}";\ntest("x", async ({ request }) => { await request.post(URL_); });`)], RESET), ["let.spec.ts"]);
  assert.deepEqual(contractFiles([spec("const.spec.ts", `const URL_ = "/api/other";\ntest("x", async ({ request }) => { await request.post(URL_); });`)], RESET), [], "an unshadowed const is its string");
});

test("the contracts part is read only when the reset route is resolved and every spec and fixture module named was read: otherwise null, never an empty list (A12 review: Opus 8, sol 8; orchestrator f)", async () => {
  const { contractsAnswer } = await import("../src/evidence/server/contract");
  const files: Record<string, string> = { "bench-tests/fixtures.ts": readFileSync(path.join(BENCH, "fixtures.ts"), "utf8"), "bench-tests/fresh-state.spec.ts": readFileSync(path.join(BENCH, "fresh-state.spec.ts"), "utf8") };
  const read = (over: Record<string, string | null>) => (f: string) => (f in over ? over[f]! : files[f] ?? null);
  assert.deepEqual(contractsAnswer(["bench-tests/fresh-state.spec.ts"], read({})).contracts, ["bench-tests/fresh-state.spec.ts"]);
  // The fixture module the spec names can't be read.
  assert.equal(contractsAnswer(["bench-tests/fresh-state.spec.ts"], read({ "bench-tests/fixtures.ts": null })).contracts, null);
  // A spec can't be read.
  assert.equal(contractsAnswer(["bench-tests/fresh-state.spec.ts", "bench-tests/gone.spec.ts"], read({})).contracts, null);
  // No reset route resolved (no fixture names one).
  assert.equal(contractsAnswer(["bench-tests/plain.spec.ts"], read({ "bench-tests/plain.spec.ts": `import { test } from "@playwright/test";\ntest("x", async () => {});\n` })).contracts, null);
});

// Fable B3: teardown is proven only by closing an enumeration of open contexts and disposing an
// enumeration of request contexts; closing a fixture argument closes nothing the test opened.
test("teardown is proven only over enumerations of open contexts and request contexts", async () => {
  const { teardownProven } = await import("../src/evidence/server/contract");
  const fx = (body: string) => ({ file: "f.ts", text: `import { test as base } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request, context, page, playwright, browser }, use) => { await request.post("${RESET}"); await use(); ${body} }, { auto: true }] });\n` });
  assert.equal(teardownProven(fx(`await context.close(); await request.dispose();`)), false, "the fixture's own arguments");
  assert.equal(teardownProven(fx(`await page.close(); await request.dispose();`)), false);
  assert.equal(teardownProven(fx(`for (const c of browser.contexts()) await c.close(); const rs = (playwright.request as any)._contexts; await Promise.all([...rs].map((r) => r.dispose()));`)), true);
  assert.equal(teardownProven(fx(`await Promise.all(browser.contexts().map((c) => c.close())); await other.dispose();`)), false, "dispose not over request contexts");
  assert.equal(teardownProven(source("fixtures.ts")), true, "the bench's");
});

// Fable B1: a spec whose `test` doesn't come from a readable relative fixture module never runs the teardown.
test("a spec that doesn't take the project's fixture leaves teardown unproven for the project", async () => {
  const { projectFixtureFacts } = await import("../src/evidence/server/contract");
  const files: Record<string, string> = {
    "bench-tests/fixtures.ts": source("fixtures.ts").text,
    "bench-tests/fresh-state.spec.ts": source("fresh-state.spec.ts").text,
    "bench-tests/bare.spec.ts": `import { test } from "@playwright/test";\ntest("x", async () => {});\n`,
    "bench-tests/lost.spec.ts": `import { test } from "./missing";\ntest("y", async () => {});\n`,
  };
  const read = (f: string) => files[f] ?? null;
  assert.equal(projectFixtureFacts(["bench-tests/fresh-state.spec.ts"], read).teardownProven, true);
  assert.deepEqual(projectFixtureFacts(["bench-tests/fresh-state.spec.ts", "bench-tests/bare.spec.ts"], read), { resetPath: RESET, teardownProven: false });
  assert.equal(projectFixtureFacts(["bench-tests/fresh-state.spec.ts", "bench-tests/lost.spec.ts"], read).teardownProven, false);
});

// Fable N1-N6: the ways a real reset call slipped past the contract glob.
test("contracts: a reset in an imported helper, a fetch whose init Peeps can't read, request[verb], an unknown-scheme origin, another total-reset route; let strings aren't constants", () => {
  const spec = (name: string, body: string, head = "") => ({ file: name, text: `import { test } from "./fixtures";\n${head}test("x", async ({ request }) => { ${body} });\n` });
  const helpers: Record<string, string> = {
    "helpers.ts": `export async function reset(request: any) { await request.post("${RESET}"); }\n`,
    "chain.ts": `export { reset } from "./helpers";\n`,
    "orders.ts": `export async function order(request: any) { await request.post("/api/orders"); }\n`,
    // The fixture module: its reset sits in the extension, not the spec's own code.
    "fixtures.ts": source("fixtures.ts").text,
  };
  const read = (f: string) => helpers[f] ?? null;
  assert.deepEqual(contractFiles([spec("h.spec.ts", "await reset(request);", `import { reset } from "./helpers";\n`)], RESET, read), ["h.spec.ts"], "an imported helper");
  assert.deepEqual(contractFiles([spec("c.spec.ts", "await reset(request);", `import { reset } from "./chain";\n`)], RESET, read), ["c.spec.ts"], "through a re-export");
  assert.deepEqual(contractFiles([spec("u.spec.ts", "await go(request);", `import { go } from "./missing";\n`)], RESET, read), ["u.spec.ts"], "a helper Peeps can't read");
  assert.deepEqual(contractFiles([spec("o.spec.ts", "await order(request);", `import { order } from "./orders";\n`)], RESET, read), [], "a helper that can't reach the reset");
  assert.deepEqual(contractFiles([spec("i.spec.ts", `const init = { method: "POST" }; await fetch("${RESET}", init);`)], RESET), ["i.spec.ts"], "fetch with an init variable");
  assert.deepEqual(contractFiles([spec("s.spec.ts", `const base = {}; await request.fetch("${RESET}", { ...base });`)], RESET), ["s.spec.ts"], "a spread init with no method");
  assert.deepEqual(contractFiles([spec("v.spec.ts", `const verb = pick(); await request[verb]("${RESET}");`)], RESET), ["v.spec.ts"], "request[verb]");
  assert.deepEqual(contractFiles([spec("p.spec.ts", "const proto = 'http', host = 'h'; await request.post(`${proto}://${host}" + RESET + "`);")], RESET), ["p.spec.ts"], "an unknown-scheme origin");
  assert.deepEqual(contractFiles([spec("seed.spec.ts", `await request.post("/api/admin/seed");`)], [RESET, "/api/admin/seed"]), ["seed.spec.ts"], "another total-reset route");
  assert.deepEqual(contractFiles([spec("l.spec.ts", "await request.post(WHERE);", `let WHERE = "/api/orders";\n`)], RESET), ["l.spec.ts"], "a let is no constant");
});

// I6 / Fable q-allroutes point 3 (rule D): the auto fixture's reset is blind when its answer reaches
// no assertion, branch or retry: its status checked by expect, its body only an annotation's description.
test("the reset's answer is blind on the bench: its status asserted, its cleared list only an annotation's description", async () => {
  const { resetAnswerBlind } = await import("../src/evidence/server/contract");
  assert.equal(resetAnswerBlind(source("fixtures.ts")), true, "the bench's");
  const fx = (body: string) => ({ file: "f.ts", text: `import { test as base, expect } from "@playwright/test";\nexport const test = base.extend({ fresh: [async ({ request }, use, testInfo) => { const mark = { type: "x", description: "" }; testInfo.annotations.push(mark); ${body} await use(); }, { auto: true }] });\n` });
  assert.equal(resetAnswerBlind(fx(`await request.post("${RESET}");`)), true, "an answer never read");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); expect(res.ok()).toBeTruthy();`)), true);
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const body = await res.json(); testInfo.annotations.push({ type: "fresh", description: String(body.cleared) });`)), true, "into a pushed annotation's description");
  // An assertion, a branch, a retry or an escape: the answer can reach a verdict.
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); expect(cleared).toEqual([]);`)), false, "asserted");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); if (cleared.length) throw new Error("dirty");`)), false, "a branch");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); if (res.status() !== 200) throw new Error("x");`)), false, "a branch on its status");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); mark.type = cleared.length ? "a" : "b";`)), false, "an annotation's type, which a reporter reads");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); (globalThis as any).cleared = cleared;`)), false, "escapes");
  assert.equal(resetAnswerBlind(fx(`await expect(async () => { const res = await request.post("${RESET}"); expect(res.status()).toBe(200); }).toPass();`)), false, "a retry");
  assert.equal(resetAnswerBlind(fx(`for (let i = 0; i < 3; i++) { const res = await request.post("${RESET}"); expect(res.status()).toBe(200); }`)), false, "a loop");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const other = { description: "" }; const { cleared } = await res.json(); other.description = cleared.join();`)), false, "a description of no pushed annotation");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); await use2(res);`)), false, "passed on");
  // Review Fable final (non-blocking 3): a call between the value and the description can reach a verdict; text formatting of the value can't.
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); testInfo.annotations.push({ type: "fresh", description: assertClean(cleared) }); function assertClean(n: string[]) { expect(n).toEqual([]); return String(n); }`)), false, "a call in the description");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); testInfo.annotations.push({ type: "fresh", description: \`\${expect(cleared).toEqual([])}\` });`)), false, "an assertion inside the description's template");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); mark.description = cleared.map(check).join();`)), false, "a callback over the value");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); mark.description = tag\`\${cleared}\`;`)), false, "a tagged template");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); mark.description = cleared.length ? \`cleared \${cleared.join(", ")}\` : "nothing to clear";`)), true, "the bench's own: text of the value");
  assert.equal(resetAnswerBlind(fx(`const res = await request.post("${RESET}"); const { cleared } = await res.json(); mark.description = String(cleared.length) + cleared.toString() + cleared.slice(0, 3).join();`)), true, "text formatting only");
  assert.equal(resetAnswerBlind({ file: "f.ts", text: `export const test = base;\n` }), false, "no reset");
});
