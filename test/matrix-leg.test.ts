/**
 * A matrix job's leg (PQA-3201 A13, S4a review): two matrix entries with the same harness used to share
 * a leg, so one's retry superseded the other's batch. The action reads the entry through hidden inputs
 * whose defaults the runner evaluates (`leg-matrix: ${{ toJSON(matrix) }}`, `leg-job-total:
 * ${{ strategy.job-total }}`, `leg-workflow-ref: ${{ job.workflow_ref }}`), or the customer's own
 * `leg-key`. A leg it can't tell apart refuses version 3, never a null leg the server would guess.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { legOf, matrixLegOf, capForLeg } from "../src/three-sets";

const base = { job: "e2e", platform: "linux", arch: "x64", node: "24.1.0", shard: null, harness: [{ projectId: "p1", digests: [{ component: "config", digest: "abc" }] }] } as unknown as Parameters<typeof legOf>[0];
const RUN_REF = "o/r/.github/workflows/ci.yml@refs/heads/main";
const env = (over: Record<string, string | undefined>) => ({ GITHUB_WORKFLOW_REF: RUN_REF, "INPUT_LEG-WORKFLOW-REF": RUN_REF, ...over });

test("a job without a matrix keeps its leg byte for byte", () => {
  assert.equal(legOf(base), "7dbbb3cd921561942bb6aef140c116d0433d1e519a00728b6cc485d17e3f31f5");
  for (const matrix of ["", "null"]) {
    const leg = matrixLegOf(env({ "INPUT_LEG-MATRIX": matrix, "INPUT_LEG-JOB-TOTAL": "1", "INPUT_LEG-WORKFLOW-REF": "o/r/.github/workflows/ci.yml@refs/heads/main" }));
    assert.deepEqual(leg, { parts: {}, ambiguous: null }, matrix);
    assert.equal(legOf({ ...base, ...leg.parts }), legOf(base));
  }
  // No inputs at all (an old action.yml, GitLab): as today.
  assert.deepEqual(matrixLegOf({}), { parts: {}, ambiguous: null });
});

test("two matrix entries with the same harness are two legs; a re-run of one is the same leg", () => {
  const one = matrixLegOf(env({ "INPUT_LEG-MATRIX": '{\n  "browser": "chromium"\n}', "INPUT_LEG-JOB-TOTAL": "2" }));
  const two = matrixLegOf(env({ "INPUT_LEG-MATRIX": '{\n  "browser": "firefox"\n}', "INPUT_LEG-JOB-TOTAL": "2" }));
  const rerun = matrixLegOf(env({ "INPUT_LEG-MATRIX": '{\n  "browser": "chromium"\n}', "INPUT_LEG-JOB-TOTAL": "2" }));
  assert.equal(one.ambiguous, null);
  assert.notEqual(legOf({ ...base, ...one.parts }), legOf({ ...base, ...two.parts }));
  assert.equal(legOf({ ...base, ...one.parts }), legOf({ ...base, ...rerun.parts }));
  assert.notEqual(legOf({ ...base, ...one.parts }), legOf(base));
  // The matrix values never leave as they are: only their hash.
  assert.ok(!JSON.stringify(one.parts).includes("chromium"));
});

test("a leg the action can't tell apart is refused: a matrix job whose matrix didn't arrive, or a called workflow with no leg-key; a leg-key settles both", () => {
  const noMatrix = matrixLegOf(env({ "INPUT_LEG-MATRIX": "", "INPUT_LEG-JOB-TOTAL": "3" }));
  assert.match(noMatrix.ambiguous ?? "", /matrix/);
  const called = matrixLegOf(env({ "INPUT_LEG-MATRIX": "", "INPUT_LEG-JOB-TOTAL": "1", "INPUT_LEG-WORKFLOW-REF": "o/shared/.github/workflows/e2e.yml@refs/heads/main" }));
  assert.match(called.ambiguous ?? "", /called workflow/);
  for (const over of [{ "INPUT_LEG-JOB-TOTAL": "3" }, { "INPUT_LEG-WORKFLOW-REF": "o/shared/.github/workflows/e2e.yml@refs/heads/main" }]) {
    const keyed = matrixLegOf(env({ ...over, "INPUT_LEG-KEY": '{"browser":"webkit"}' }));
    assert.equal(keyed.ambiguous, null);
    assert.notEqual(legOf({ ...base, ...keyed.parts }), legOf(base));
    assert.ok(!JSON.stringify(keyed.parts).includes("webkit"));
  }
  // No workflow ref to compare (GitHub Enterprise Server has no job.workflow_ref, or a runner that doesn't fill it):
  // the action can't tell a called workflow apart, so it is ambiguous unless a leg-key names it (A13 review).
  assert.match(matrixLegOf(env({ "INPUT_LEG-WORKFLOW-REF": "" })).ambiguous ?? "", /workflow/);
  assert.match(matrixLegOf({ GITHUB_WORKFLOW_REF: RUN_REF }).ambiguous ?? "", /workflow/);
  assert.equal(matrixLegOf(env({ "INPUT_LEG-WORKFLOW-REF": "", "INPUT_LEG-KEY": "e2e" })).ambiguous, null);
});

test("an ambiguous leg refuses version 3 for the whole job: every project's codec capped at 2, so no leg, no sets and no v3 recording are sent", () => {
  const negotiated = { scan: true, collect: [{ projectId: "p1", codecVersion: 3 }, { projectId: "p2", codecVersion: 2 }] };
  assert.equal(capForLeg(negotiated as never, null), negotiated);
  assert.deepEqual((capForLeg(negotiated as never, "a called workflow") as typeof negotiated).collect.map((c) => c.codecVersion), [2, 2]);
  assert.equal(capForLeg({ scan: true } as { scan: boolean; collect?: Array<{ codecVersion: number }> }, "x").collect, undefined);
});

test("action.yml declares the hidden inputs with the runner-evaluated defaults, and the public leg-key", () => {
  const yml = readFileSync(path.join(__dirname, "..", "action.yml"), "utf8");
  assert.match(yml, /leg-matrix:[\s\S]*?default: "\$\{\{ toJSON\(matrix\) \}\}"/);
  assert.match(yml, /leg-job-total:[\s\S]*?default: "\$\{\{ strategy\.job-total \}\}"/);
  assert.match(yml, /leg-workflow-ref:[\s\S]*?default: "\$\{\{ job\.workflow_ref \}\}"/);
  assert.match(yml, /leg-key:/);
});

// Review round 1 (sol B2, Opus N1, N6): the leg is the entry's values, not the runner's text of them.
test("the matrix is hashed in canonical form: reordered keys, nested or not, and other whitespace are the same leg; {} is no matrix; JSON the action can't parse is ambiguous", () => {
  const leg = (matrix: string) => matrixLegOf(env({ "INPUT_LEG-MATRIX": matrix, "INPUT_LEG-JOB-TOTAL": "2" }));
  const a = leg('{\n  "browser": "chromium",\n  "os": { "name": "linux", "arch": "x64" }\n}');
  const b = leg('{"os":{"arch":"x64","name":"linux"},"browser":"chromium"}');
  assert.equal(a.ambiguous, null);
  assert.deepEqual(a.parts, b.parts);
  assert.notDeepEqual(a.parts, leg('{"os":{"arch":"arm64","name":"linux"},"browser":"chromium"}').parts);
  for (const none of ["{}", " { } ", "  null  ", "null\n", ""]) assert.deepEqual(matrixLegOf(env({ "INPUT_LEG-MATRIX": none, "INPUT_LEG-JOB-TOTAL": "1" })), { parts: {}, ambiguous: null }, JSON.stringify(none));
  assert.match(leg("{not json").ambiguous ?? "", /matrix/);
});

// Review round 1 (Opus B1, sol B4): a key adds a distinction, never removes one.
test("leg-key adds to the matrix part: a key plus two matrix entries is two legs, and a constant key on a plain matrix job keeps its entries apart", () => {
  const leg = (key: string, matrix: string) => legOf({ ...base, ...matrixLegOf(env({ "INPUT_LEG-KEY": key, "INPUT_LEG-MATRIX": matrix, "INPUT_LEG-JOB-TOTAL": "2" })).parts });
  const caller = '{"env":"staging"}';
  assert.notEqual(leg(caller, '{"browser":"chromium"}'), leg(caller, '{"browser":"firefox"}'));
  assert.notEqual(leg("e2e", '{"browser":"chromium"}'), leg("e2e", '{"browser":"firefox"}'));
  // The key still separates callers whose own matrix is the same.
  assert.notEqual(leg('{"env":"staging"}', '{"browser":"chromium"}'), leg('{"env":"prod"}', '{"browser":"chromium"}'));
  // A matrix the action can't read stays ambiguous, key or not: the key can't tell its entries apart.
  assert.match(matrixLegOf(env({ "INPUT_LEG-KEY": "e2e", "INPUT_LEG-MATRIX": "{oops" })).ambiguous ?? "", /matrix/);
});

// Review round 1 (Opus B2): the ref part differs between job.workflow_ref and GITHUB_WORKFLOW_REF on some events; only the file names the workflow.
test("the called-workflow check compares owner/repo/path, case-folded, ignoring the @ref: a pull request's refs/pull/N/merge, a merge queue's ref, or letter case flag nothing", () => {
  const run = "Peeps-Labs/peeps-bench/.github/workflows/ci.yml@refs/pull/12/merge";
  for (const ref of ["Peeps-Labs/peeps-bench/.github/workflows/ci.yml@refs/heads/main", "peeps-labs/Peeps-Bench/.github/workflows/ci.yml@refs/pull/12/merge", "Peeps-Labs/peeps-bench/.github/workflows/ci.yml@refs/heads/gh-readonly-queue/main/pr-12-abc", "Peeps-Labs/peeps-bench/.github/workflows/ci.yml"]) {
    assert.equal(matrixLegOf({ GITHUB_WORKFLOW_REF: run, "INPUT_LEG-WORKFLOW-REF": ref }).ambiguous, null, ref);
  }
  for (const ref of ["Peeps-Labs/peeps-bench/.github/workflows/e2e.yml@refs/pull/12/merge", "Peeps-Labs/shared/.github/workflows/ci.yml@refs/heads/main"]) {
    assert.match(matrixLegOf({ GITHUB_WORKFLOW_REF: run, "INPUT_LEG-WORKFLOW-REF": ref }).ambiguous ?? "", /called workflow/, ref);
  }
});

// Review round 1 (sol B1, Opus N5): the raw matrix and key reach no child process.
test("takeMatrixLeg reads the leg inputs and removes them from the environment, so the app, the tests and agent tools never inherit them", async () => {
  const { takeMatrixLeg } = await import("../src/three-sets");
  const vars = env({ "INPUT_LEG-MATRIX": '{"browser":"chromium"}', "INPUT_LEG-JOB-TOTAL": "2", "INPUT_LEG-KEY": "secret-ish", OTHER: "kept" }) as NodeJS.ProcessEnv;
  const expected = matrixLegOf({ ...vars });
  assert.deepEqual(takeMatrixLeg(vars), expected);
  assert.deepEqual(Object.keys(vars).filter((k) => k.startsWith("INPUT_LEG-")), []);
  assert.equal(vars.OTHER, "kept");
});

test("main takes the leg inputs first thing, beside the github token, before anything can spawn", () => {
  const main = readFileSync(path.join(__dirname, "..", "src", "main.ts"), "utf8");
  const token = main.indexOf("takeGithubToken(process.env)");
  const leg = main.indexOf("takeMatrixLeg(process.env)");
  assert.ok(token > 0 && leg > 0 && leg - token < 400, "taken together, at the top of main");
});

// Review round 1 (Opus N4): say it only when it costs something, and say what still happens.
test("the leg gate logs only when a project negotiated version 3, and says the job records at version 2 for verified selection, and why", async () => {
  const { legGate } = await import("../src/three-sets");
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  type Negotiated = { collect?: Array<{ codecVersion: number }> };
  const v2: Negotiated = { collect: [{ codecVersion: 2 }] };
  assert.deepEqual(legGate(v2, "a called workflow", log), v2);
  assert.equal(legGate({} as Negotiated, "a called workflow", log).collect, undefined);
  assert.deepEqual(lines, []);
  const capped = legGate({ collect: [{ codecVersion: 3 }] }, "a called workflow", log);
  assert.deepEqual(capped.collect, [{ codecVersion: 2 }]);
  assert.deepEqual(lines, ["recording at version 2 for verified selection because this job's leg can't be told apart: a called workflow"]);
  assert.equal(legGate({ collect: [{ codecVersion: 3 }] }, null, log).collect![0]!.codecVersion, 3);
  assert.equal(lines.length, 1);
});

test("a job announces version 3's fields only with a leg it names; without one it announces as version 2 and says why (A13 review, sol 5)", async () => {
  const { namedLegCodec, announceSetsOf } = await import("../src/three-sets");
  assert.deepEqual(namedLegCodec(3, "a".repeat(64)), { codecVersion: 3, log: null });
  assert.deepEqual(namedLegCodec(2, null), { codecVersion: 2, log: null });
  const capped = namedLegCodec(3, null);
  assert.equal(capped.codecVersion, 2);
  assert.match(capped.log ?? "", /recording at version 2 for verified selection because this job's leg couldn't be named/);
  // At version 2 the announce carries none of the three sets' fields.
  const list = { config: { projects: [{ name: "chromium" }] }, suites: [{ file: "a.spec.ts", title: "a.spec.ts", specs: [{ file: "a.spec.ts", title: "a", tests: [{ projectName: "chromium" }] }], suites: [] }] };
  assert.deepEqual(announceSetsOf({ codecVersion: 2, list: list as never, whole: list as never, rootDir: ".", leg: null }), {});
});
