import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { maskedCopy, jobSecrets } from "../src/mask-artifacts";

const PASSWORD = "made-up-pass";
const SHARED = "k7q2";

/** A report's folder with one page snapshot and one recorded request, and a job whose temp folder is ours. */
async function report(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "peeps-mask-"));
  const before = { RUNNER_TEMP: process.env.RUNNER_TEMP, E2E_USER_PASSWORD: process.env.E2E_USER_PASSWORD };
  process.env.RUNNER_TEMP = root;
  process.env.E2E_USER_PASSWORD = PASSWORD;
  t.after(async () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const dir = path.join(root, "report");
  await mkdir(path.join(dir, "data"), { recursive: true });
  const page = `- textbox "Password": ${PASSWORD}\n- text: pin ${SHARED} for order ${SHARED}9\n`;
  await writeFile(path.join(dir, "data", "page.md"), page);
  await writeFile(path.join(dir, "data", "sent.json"), JSON.stringify({ body: `password=${encodeURIComponent(PASSWORD)}` }));
  return { root, dir, page };
}

test("what is masked: variables named like a credential, and the secrets Peeps sent", () => {
  assert.deepEqual(
    jobSecrets(
      { E2E_USER_PASSWORD: "made-up-one", STRIPE_API_KEY: "made-up-two", KEYBOARD_LAYOUT: "us-international", BASE_URL: "https://app.example.com", PEEPS_SESSION_ID: "not-a-secret", SHORT_TOKEN: "true", EMPTY_SECRET: "" },
      ["pin4", "ab", "made-up-one"],
    ),
    ["made-up-one", "made-up-two", "pin4"],
  );
});

test("the copy to upload holds no secret, and the report itself is untouched", async (t) => {
  const { root, dir, page } = await report(t);
  const masked = await maskedCopy(dir, [SHARED]);
  assert.notEqual(masked, dir);
  assert.equal(await readFile(path.join(masked, "data", "page.md"), "utf8"), `- textbox "Password": ••••••••\n- text: pin •••••••• for order ${SHARED}9\n`);
  assert.doesNotMatch(await readFile(path.join(masked, "data", "sent.json"), "utf8"), new RegExp(PASSWORD));
  assert.equal(await readFile(path.join(dir, "data", "page.md"), "utf8"), page);
  // The values are gone from the disk once the copy is made.
  const left = (await readdir(root, { recursive: true })).filter((name) => name.endsWith("secrets.json"));
  assert.deepEqual(left, []);
});

test("a recorded response too complex to check is left out alone, and the rest of its file is kept", async (t) => {
  const { dir } = await report(t);
  const token = "Zx9-made-up-Token_42";
  const complex = `%${"25".repeat(8)}5A${token.slice(1)}`;
  const har = (...texts: string[]) => JSON.stringify({ log: { entries: texts.map((text) => ({ response: { status: 200, content: { text } } })) } });
  await writeFile(path.join(dir, "data", "requests.har"), har(`token ${token}`, complex, "an ordinary page"));

  const masked = await maskedCopy(dir, [token]);

  assert.equal(
    await readFile(path.join(masked, "data", "requests.har"), "utf8"),
    har("token ••••••••", "Left out by Peeps: this could not be checked for secret values.", "an ordinary page"),
  );
});

test("a job with no secret uploads its own report", async (t) => {
  const { dir } = await report(t);
  // This machine's own credentials too, for the length of the test.
  for (const [name, value] of Object.entries(process.env)) {
    if (jobSecrets({ [name]: value }).length === 0) continue;
    delete process.env[name];
    if (name !== "E2E_USER_PASSWORD") t.after(() => { process.env[name] = value; });
  }
  assert.equal(await maskedCopy(dir), dir);
});

test("masking that runs out of time says so and leaves nothing unmasked to upload", async (t) => {
  const { dir } = await report(t);
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  const masked = await maskedCopy(dir, [], 1);
  assert.notEqual(masked, dir);
  assert.match(lines.join("\n"), /::warning::Peeps could not mask/);
  const files = await readdir(masked, { recursive: true }).catch(() => []);
  for (const file of files.filter((name) => name.endsWith(".md") || name.endsWith(".json"))) {
    assert.doesNotMatch(await readFile(path.join(masked, file), "utf8"), new RegExp(PASSWORD));
  }
});

/** A masker of our own in place of the real one: a shell script, given the same arguments. */
async function standIn(t: TestContext, root: string, script: string) {
  const { execPath } = process;
  const file = path.join(root, "masker.sh");
  await writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.execPath = file;
  t.after(() => { process.execPath = execPath; });
  t.mock.method(console, "log", () => {});
}

test("a masker out of time can still say which files it did not get to", async (t) => {
  const { root, dir } = await report(t);
  await standIn(t, root, `mkdir -p "$4"; trap 'echo late > "$4/left-out"; exit 1' TERM; while :; do sleep 0.1; done`);
  const masked = await maskedCopy(dir, [], 2_000);
  assert.equal(await readFile(path.join(masked, "left-out"), "utf8"), "late\n");
});

test("a masker that does not stop when asked is killed", async (t) => {
  const { root, dir } = await report(t);
  // Ends by itself in the end, so that one never killed fails the test instead of hanging it.
  await standIn(t, root, `trap '' TERM; i=0; while [ $i -lt 150 ]; do sleep 0.1; i=$((i + 1)); done`);
  const startedAt = Date.now();
  await maskedCopy(dir, [], 500);
  assert.ok(Date.now() - startedAt < 12_000);
});

test("a masker that can't start keeps nothing waiting", async (t) => {
  const { dir } = await report(t);
  t.mock.method(console, "log", () => {});
  const { execPath } = process;
  process.execPath = "/no/such/node";
  t.after(() => { process.execPath = execPath; });
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const before = timers();
  assert.deepEqual(await readdir(await maskedCopy(dir)).catch(() => []), []);
  assert.equal(timers(), before, "a timer left running holds the job open until it fires");
});

test("a temp folder that can't be written to never fails the job", async (t) => {
  const { root, dir } = await report(t);
  process.env.RUNNER_TEMP = path.join(root, "missing");
  t.mock.method(console, "log", () => {});
  assert.notEqual(await maskedCopy(dir), dir);
});
