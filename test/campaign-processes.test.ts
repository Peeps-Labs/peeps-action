import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runToTheEnd } from "../src/campaign/processes";

test("told to stop while it was still starting, a program is stopped at once", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "peeps-processes-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const stop = new AbortController();
  const started = Date.now();
  const run = runToTheEnd("sleep", ["20"], { cwd: folder, env: process.env, log: path.join(folder, "log"), timeoutMs: 15_000, signal: stop.signal });
  stop.abort();
  assert.equal((await run).ended, "stopped");
  assert.ok(Date.now() - started < 5_000);
});
