/**
 * A13 wiring in runReport (review round 1, Opus N7): the leg gate caps what reaches the fingerprint,
 * and the matrix part reaches the leg. Runs the real `--list` on a one-test fixture, then stops at
 * the announce. At writer 2 no project negotiates version 3 from a real Peeps, so the negotiation
 * and the fingerprint are the seams.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runReport } from "../src/report";
import { readRunnerEnv } from "../src/env";
import type { PeepsClient } from "../src/peeps";
import type { PrepareInput } from "../src/evidence/job";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-leg-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(path.resolve(__dirname, "../node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "specs"));
  await writeFile(path.join(root, "playwright.config.ts"), `import { defineConfig } from "@playwright/test";\nexport default defineConfig({ testDir: "./specs", workers: 1 });\n`);
  await writeFile(path.join(root, "specs", "a.spec.ts"), `import { test } from "@playwright/test";\ntest("a", async () => {});\n`);
  return root;
}

const collect = { projectId: "p1", coverage: true, fingerprint: true, tables: false, key: Buffer.alloc(32, 1), keyVersion: "V1", codecVersion: 3 };

async function run(t: TestContext, matrixLeg: { parts: { matrix?: string; key?: string }; ambiguous: string | null }) {
  const root = await fixture(t);
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, GITHUB_SHA: "0".repeat(40), GITHUB_JOB: "e2e", RUNNER_TEMP: root, PATH: process.env.PATH, HOME: process.env.HOME });
  const seen: PrepareInput[] = [];
  const lines: string[] = [];
  const realLog = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  const peeps = { post: async () => { throw new Error("stop at the announce"); }, get: async () => ({}), token: async () => "t" } as unknown as PeepsClient;
  try {
    await assert.rejects(
      runReport(env, peeps, {
        matrixLeg,
        negotiate: async () => ({ protocol: true, scan: false, collect: [collect] }),
        prepareImpact: async (input) => (seen.push(input), null),
      }),
      /stop at the announce/,
    );
  } finally {
    console.log = realLog;
  }
  return { seen, lines };
}

test("runReport puts the matrix part into the leg it hands the fingerprint", async (t) => {
  const { seen } = await run(t, { parts: { matrix: "m".repeat(64), key: "k".repeat(64) }, ambiguous: null });
  assert.equal(seen[0]?.legParts?.matrix, "m".repeat(64));
  assert.equal(seen[0]?.legParts?.key, "k".repeat(64));
  assert.deepEqual(seen[0]?.collect.map((c) => c.codecVersion), [3]);
});

test("runReport caps every project at version 2 before the fingerprint when the leg is ambiguous, and says so", async (t) => {
  const { seen, lines } = await run(t, { parts: {}, ambiguous: "a job in a called workflow" });
  assert.deepEqual(seen[0]?.collect.map((c) => c.codecVersion), [2]);
  assert.ok(lines.some((l) => l.includes("recording at version 2 for verified selection because this job's leg can't be told apart: a job in a called workflow")), lines.join("\n"));
});

// Fable A13 non-blocking 1: the announce-side cap (namedLegCodec in runReport) is wired.
async function announceWith(t: TestContext, impact: unknown) {
  const root = await fixture(t);
  const env = readRunnerEnv({ GITHUB_WORKSPACE: root, GITHUB_SHA: "0".repeat(40), GITHUB_JOB: "e2e", RUNNER_TEMP: root, PATH: process.env.PATH, HOME: process.env.HOME });
  const bodies: Record<string, unknown>[] = [];
  const realLog = console.log;
  console.log = () => {};
  const peeps = { post: async (_p: string, body: Record<string, unknown>) => { bodies.push(body); throw new Error("stop at the announce"); }, get: async () => ({}), token: async () => "t" } as unknown as PeepsClient;
  try {
    await assert.rejects(runReport(env, peeps, { matrixLeg: { parts: {}, ambiguous: null }, negotiate: async () => ({ protocol: true, scan: false, collect: [collect] }), prepareImpact: async () => impact as never }), /stop at the announce/);
  } finally {
    console.log = realLog;
  }
  return bodies[0]!;
}

test("runReport announces no version 3 field when no leg is named (no impact): no inventory, filter, leg or tree", async (t) => {
  const body = await announceWith(t, null);
  for (const k of ["inventory", "filter", "leg", "treeSha"]) assert.equal(k in body, false, `${k} sent: ${JSON.stringify(Object.keys(body))}`);
});

test("runReport announces the named leg with the inventory", async (t) => {
  const leg = "a".repeat(64);
  const body = await announceWith(t, { fingerprint: {}, projects: [{ projectId: "p1", collect, receipt: { r: 1 }, harness: [] }], states: null, leg });
  assert.equal(body.leg, leg);
  assert.ok("inventory" in body, JSON.stringify(Object.keys(body)));
});
