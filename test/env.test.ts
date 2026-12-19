import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readDefaultBranch, readRunnerEnv, resolveMode, resolvePeepsUrl } from "../src/env";

test("resolvePeepsUrl accepts https and trims trailing slashes", () => {
  assert.equal(resolvePeepsUrl("https://app.peepsai.com"), "https://app.peepsai.com");
  assert.equal(resolvePeepsUrl("https://app.peepsai.com///"), "https://app.peepsai.com");
});

test("resolvePeepsUrl refuses plaintext to a remote host", () => {
  // This URL receives the OIDC token, every spec file's source and the whole
  // HTML report, so a stray environment variable must not downgrade it.
  assert.throws(() => resolvePeepsUrl("http://app.peepsai.com"), /must use https/);
  assert.throws(() => resolvePeepsUrl("http://169.254.169.254/latest"), /must use https/);
});

test("resolvePeepsUrl allows loopback over http for local development", () => {
  assert.equal(resolvePeepsUrl("http://localhost:3000"), "http://localhost:3000");
  assert.equal(resolvePeepsUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
});

test("resolvePeepsUrl rejects something that is not a URL", () => {
  assert.throws(() => resolvePeepsUrl("app.peepsai.com"), /not a valid URL/);
});

test("working-directory is resolved against the workspace, not the process cwd", () => {
  // The Peeps UI emits a repo-relative value like `tools/e2e`. Leaving it
  // relative only worked while the runner's cwd happened to be the workspace;
  // when it wasn't, Playwright got paths outside its rootDir, ran nothing, and
  // the job still went green.
  const env = readRunnerEnv({
    GITHUB_WORKSPACE: "/workspace",
    "INPUT_WORKING-DIRECTORY": "tools/e2e",
  });
  assert.equal(env.workingDirectory, "/workspace/tools/e2e");
  assert.equal(env.workspace, "/workspace");
});

test("working-directory defaults to the workspace", () => {
  const env = readRunnerEnv({ GITHUB_WORKSPACE: "/workspace" });
  assert.equal(env.workingDirectory, "/workspace");
});

test("an absolute working-directory is left alone", () => {
  const env = readRunnerEnv({
    GITHUB_WORKSPACE: "/workspace",
    "INPUT_WORKING-DIRECTORY": "/elsewhere/e2e",
  });
  assert.equal(env.workingDirectory, "/elsewhere/e2e");
});

test("readRunnerEnv reads its inputs from the environment it was given", () => {
  // It used to take an env argument and then read process.env for every
  // action input, which made the parameter a lie and would have quietly
  // misled any test written against it.
  const env = readRunnerEnv({
    GITHUB_WORKSPACE: "/workspace",
    INPUT_MODE: "inventory",
    "INPUT_SESSION-ID": "session-abc",
    INPUT_CONFIG: "playwright.ci.ts",
  });
  assert.equal(env.mode, "inventory");
  assert.equal(env.sessionId, "session-abc");
  assert.equal(env.configPath, "playwright.ci.ts");
});

test("an empty input reads as absent rather than as an empty string", () => {
  // GitHub sets INPUT_* for every declared input, including the ones the
  // workflow left out, so blank has to mean "not provided".
  const env = readRunnerEnv({ GITHUB_WORKSPACE: "/workspace", INPUT_MODE: "   " });
  assert.equal(env.mode, "ci");
});

test("mode falls back to ci when nothing sets it", () => {
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace" }).mode, "ci");
});

test("the OIDC context is present only when both halves are", () => {
  const base = { GITHUB_WORKSPACE: "/workspace" };
  assert.equal(readRunnerEnv(base).oidc, null);
  assert.equal(
    readRunnerEnv({ ...base, ACTIONS_ID_TOKEN_REQUEST_URL: "https://x" }).oidc,
    null,
  );
  assert.deepEqual(
    readRunnerEnv({
      ...base,
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://x",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t",
    }).oidc,
    { requestUrl: "https://x", requestToken: "t" },
  );
});

test("readDefaultBranch returns null without a readable event payload", () => {
  assert.equal(readDefaultBranch({}), null);
  assert.equal(readDefaultBranch({ GITHUB_EVENT_PATH: "/nope/missing.json" }), null);
});

test("device-tools is off unless the job turns it on, on GitHub and on GitLab", () => {
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace" }).deviceTools, false);
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace", "INPUT_DEVICE-TOOLS": "false" }).deviceTools, false);
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace", "INPUT_DEVICE-TOOLS": "true" }).deviceTools, true);
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace", PEEPS_DEVICE_TOOLS: "1" }).deviceTools, true);
  assert.equal(readRunnerEnv({ GITLAB_CI: "true", CI_PROJECT_DIR: "/builds/x", PEEPS_DEVICE_TOOLS: "TRUE" }).deviceTools, true);
  assert.equal(readRunnerEnv({ GITLAB_CI: "true", CI_PROJECT_DIR: "/builds/x" }).deviceTools, false);
});

test("the app the action owns for server evidence: start and ready together, reset optional (PQA-3201 PR 3)", () => {
  const owned = readRunnerEnv({ GITHUB_WORKSPACE: "/workspace", "INPUT_APP-START": "npm start", "INPUT_APP-READY-URL": "http://localhost:3000/api/health", "INPUT_APP-RESET": "./reset-db.sh" });
  assert.deepEqual(owned.app, { start: "npm start", readyUrl: "http://localhost:3000/api/health", reset: "./reset-db.sh" });
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace" }).app, null);
  assert.equal(readRunnerEnv({ GITHUB_WORKSPACE: "/workspace", "INPUT_APP-START": "npm start" }).app, null, "no ready URL: the action can't tell when it serves");
  const gitlab = readRunnerEnv({ GITLAB_CI: "true", PEEPS_APP_START: "npm start", PEEPS_APP_READY_URL: "http://localhost:3000" });
  assert.deepEqual(gitlab.app, { start: "npm start", readyUrl: "http://localhost:3000", reset: null });
});

test("resolveMode reads the mode the way dispatch does, on each platform", () => {
  assert.equal(resolveMode({ INPUT_MODE: "inventory", PEEPS_MODE: "load" }), "inventory");
  assert.equal(resolveMode({ INPUT_MODE: "  ", PEEPS_MODE: "load" }), "load");
  assert.equal(resolveMode({}), "ci");
  assert.equal(resolveMode({ GITLAB_CI: "true", INPUT_MODE: "load", PEEPS_MODE: "inventory" }), "inventory");
  assert.equal(resolveMode({ GITLAB_CI: "true", INPUT_MODE: "load" }), "ci");
  for (const env of [{ INPUT_MODE: "x", PEEPS_MODE: "y" }, { GITLAB_CI: "true", PEEPS_MODE: "y" }]) {
    assert.equal(resolveMode(env), readRunnerEnv(env).mode);
  }
});

test("a job on Peeps runners names the customer's repository, commit and branch, not the runner's", () => {
  // Peeps' runner repository checks the customer's repository out; GitHub's
  // GITHUB_* values name the runner's own repository and cannot be set, so
  // the job passes the customer's in PEEPS_* variables.
  const env = readRunnerEnv({
    GITHUB_WORKSPACE: "/workspace",
    GITHUB_REPOSITORY: "Peeps-Labs/peeps-repo-runner",
    GITHUB_SHA: "1".repeat(40),
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "42",
    PEEPS_REPOSITORY: "acme/app",
    PEEPS_SHA: "a".repeat(40),
    PEEPS_REF: "refs/heads/staging",
  });
  assert.equal(env.repository, "acme/app");
  assert.equal(env.sha, "a".repeat(40));
  assert.equal(env.ref, "refs/heads/staging");
  // The run page is still the job's own, on the runner repository.
  assert.equal(env.runUrl, "https://github.com/Peeps-Labs/peeps-repo-runner/actions/runs/42");
});

test("on Peeps runners the default branch is only what Peeps passes, never the runner repository's", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "peeps-env-"));
  const event = path.join(dir, "event.json");
  writeFileSync(event, JSON.stringify({ repository: { default_branch: "main" } }));
  const base = {
    GITHUB_EVENT_PATH: event,
    GITHUB_REPOSITORY: "Peeps-Labs/peeps-repo-runner",
    PEEPS_REPOSITORY: "acme/app",
  };
  assert.equal(readRunnerEnv(base).defaultBranch, null);
  assert.equal(readRunnerEnv({ ...base, PEEPS_DEFAULT_BRANCH: "develop" }).defaultBranch, "develop");
  // Without PEEPS_REPOSITORY the job's own payload still answers.
  assert.equal(readRunnerEnv({ GITHUB_EVENT_PATH: event }).defaultBranch, "main");
});

test("without PEEPS_* the job's own GitHub context is used", () => {
  const env = readRunnerEnv({
    GITHUB_REPOSITORY: "acme/app",
    GITHUB_SHA: "b".repeat(40),
    GITHUB_REF: "refs/heads/main",
  });
  assert.equal(env.repository, "acme/app");
  assert.equal(env.sha, "b".repeat(40));
  assert.equal(env.ref, "refs/heads/main");
});
