/** The --list run's second reporter: what the harness binds of each project, header values only as hashes (PQA-3201 A2). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ListProjects from "../src/list-projects";

test("extraHTTPHeaders are written as sha256 of each value, never the value (a bearer token stays off disk); baseURL as is (Fable A2 #8)", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "peeps-list-")), "projects.json");
  const before = process.env.PEEPS_PROJECTS_FILE;
  process.env.PEEPS_PROJECTS_FILE = file;
  try {
    new ListProjects().onBegin({ projects: [{ name: "chromium", dependencies: [], teardown: undefined, use: { baseURL: "http://localhost:3000", extraHTTPHeaders: { Authorization: "Bearer s3cret" } } }] } as never);
  } finally {
    if (before === undefined) delete process.env.PEEPS_PROJECTS_FILE;
    else process.env.PEEPS_PROJECTS_FILE = before;
  }
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes("s3cret"), text);
  const [project] = JSON.parse(text);
  assert.deepEqual(project.use, { baseURL: "http://localhost:3000", extraHTTPHeaders: { Authorization: `sha256:${createHash("sha256").update("Bearer s3cret").digest("hex")}` } });
});
