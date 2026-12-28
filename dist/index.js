"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/env.ts
var import_node_fs = require("node:fs");
var import_node_path = __toESM(require("node:path"));
function appOf(start, readyUrl, reset) {
  return start && readyUrl ? { start, readyUrl, reset } : null;
}
function readDefaultBranch(env) {
  const file = env.GITHUB_EVENT_PATH;
  if (!file) return null;
  try {
    const payload = JSON.parse((0, import_node_fs.readFileSync)(file, "utf8"));
    const branch = payload.repository?.default_branch;
    return typeof branch === "string" && branch !== "" ? branch : null;
  } catch {
    return null;
  }
}
function input(env, name) {
  const value = env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`];
  return value && value.trim() !== "" ? value.trim() : null;
}
function resolvePeepsUrl(raw) {
  const trimmed = raw.replace(/\/+$/, "");
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`PEEPS_API_URL is not a valid URL: ${trimmed}`);
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !loopback) {
    throw new Error(
      `PEEPS_API_URL must use https (got ${url.protocol.replace(":", "")}): ${trimmed}`
    );
  }
  return trimmed;
}
function eventNameForPipelineSource(source) {
  switch (source) {
    case void 0:
    case "":
      return null;
    case "push":
      return "push";
    case "merge_request_event":
      return "pull_request";
    case "schedule":
      return "schedule";
    case "api":
    case "trigger":
    case "web":
    case "pipeline":
    case "parent_pipeline":
      return "workflow_dispatch";
    default:
      return source;
  }
}
function flag(value) {
  return /^(true|1|yes)$/i.test((value ?? "").trim());
}
function variable(env, name) {
  const value = env[name];
  return value && value.trim() !== "" ? value.trim() : null;
}
function githubRepository(env) {
  return variable(env, "PEEPS_REPOSITORY") ?? env.GITHUB_REPOSITORY ?? null;
}
function resolveMode(env) {
  if (env.GITLAB_CI === "true") return variable(env, "PEEPS_MODE") ?? "ci";
  return input(env, "mode") ?? env.PEEPS_MODE ?? "ci";
}
function readGitLabRunnerEnv(env) {
  const workspace = env.CI_PROJECT_DIR ?? process.cwd();
  const workingDirectory = variable(env, "PEEPS_WORKING_DIRECTORY");
  const branch = env.CI_COMMIT_BRANCH ?? env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME;
  const ref = branch ? `refs/heads/${branch}` : env.CI_COMMIT_TAG ? `refs/tags/${env.CI_COMMIT_TAG}` : null;
  return {
    platform: "gitlab",
    mode: resolveMode(env),
    sessionId: variable(env, "PEEPS_SESSION_ID"),
    configPath: variable(env, "PEEPS_PLAYWRIGHT_CONFIG"),
    framework: variable(env, "PEEPS_FRAMEWORK"),
    deviceTools: flag(env.PEEPS_DEVICE_TOOLS),
    peepsUrl: resolvePeepsUrl(env.PEEPS_API_URL ?? "https://app.peepsai.com"),
    workingDirectory: workingDirectory ? import_node_path.default.resolve(workspace, workingDirectory) : workspace,
    repository: env.CI_PROJECT_PATH ?? null,
    sha: env.CI_COMMIT_SHA ?? null,
    ref,
    eventName: eventNameForPipelineSource(env.CI_PIPELINE_SOURCE),
    defaultBranch: variable(env, "CI_DEFAULT_BRANCH"),
    runId: env.CI_PIPELINE_ID ?? null,
    runUrl: env.CI_PIPELINE_URL ?? null,
    serverUrl: (env.CI_SERVER_URL ?? "https://gitlab.com").replace(/\/+$/, ""),
    workspace,
    oidc: null,
    idToken: variable(env, "PEEPS_ID_TOKEN"),
    app: appOf(variable(env, "PEEPS_APP_START"), variable(env, "PEEPS_APP_READY_URL"), variable(env, "PEEPS_APP_RESET"))
  };
}
function readRunnerEnv(env = process.env) {
  if (env.GITLAB_CI === "true") return readGitLabRunnerEnv(env);
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  const workingDirectory = input(env, "working-directory") ?? variable(env, "PEEPS_WORKING_DIRECTORY");
  const serverUrl = (env.GITHUB_SERVER_URL ?? "https://github.com").replace(/\/+$/, "");
  const jobRepository = env.GITHUB_REPOSITORY ?? null;
  const customerRepository = variable(env, "PEEPS_REPOSITORY");
  const repository = githubRepository(env);
  const runId2 = env.GITHUB_RUN_ID ?? null;
  return {
    platform: "github",
    mode: resolveMode(env),
    sessionId: input(env, "session-id") ?? env.PEEPS_SESSION_ID ?? null,
    configPath: input(env, "config") ?? env.PEEPS_PLAYWRIGHT_CONFIG ?? null,
    framework: input(env, "framework") ?? env.PEEPS_FRAMEWORK ?? null,
    deviceTools: flag(input(env, "device-tools") ?? env.PEEPS_DEVICE_TOOLS),
    peepsUrl: resolvePeepsUrl(env.PEEPS_API_URL ?? "https://app.peepsai.com"),
    workingDirectory: workingDirectory ? import_node_path.default.resolve(workspace, workingDirectory) : workspace,
    repository,
    // Never the runner repository's commit or ref alongside the customer's
    // repository: a missing PEEPS_SHA is then the missing-sha error.
    sha: customerRepository ? variable(env, "PEEPS_SHA") : env.GITHUB_SHA ?? null,
    ref: customerRepository ? variable(env, "PEEPS_REF") : env.GITHUB_REF ?? null,
    eventName: env.GITHUB_EVENT_NAME ?? null,
    // The event payload is the runner repository's when PEEPS_REPOSITORY is
    // set: its default branch says nothing about the customer's. Only what
    // Peeps passes then, else none.
    defaultBranch: customerRepository ? variable(env, "PEEPS_DEFAULT_BRANCH") : readDefaultBranch(env),
    runId: runId2,
    runUrl: jobRepository && runId2 ? `${serverUrl}/${jobRepository}/actions/runs/${runId2}` : null,
    serverUrl,
    workspace,
    oidc: requestUrl && requestToken ? { requestUrl, requestToken } : null,
    idToken: null,
    app: appOf(
      input(env, "app-start") ?? variable(env, "PEEPS_APP_START"),
      input(env, "app-ready-url") ?? variable(env, "PEEPS_APP_READY_URL"),
      input(env, "app-reset") ?? variable(env, "PEEPS_APP_RESET")
    ),
    sharedVariablesFrom: sharedVariablesFromInputs(
      input(env, "peeps-environment"),
      input(env, "peeps-project")
    )
  };
}
function sharedVariablesFromInputs(environment, project) {
  return environment ? { environment, project } : null;
}

// src/inventory.ts
var import_node_child_process = require("node:child_process");
var import_node_crypto2 = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_promises2 = require("node:fs/promises");
var import_node_path3 = __toESM(require("node:path"));
var import_node_util = require("node:util");

// src/playwright-json.ts
var import_promises = require("node:fs/promises");
var import_node_os = require("node:os");
var import_node_path2 = __toESM(require("node:path"));
async function jsonReportTarget() {
  const dir = await (0, import_promises.mkdtemp)(import_node_path2.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os.tmpdir)(), "peeps-json-"));
  const file = import_node_path2.default.join(dir, "report.json");
  return {
    env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file, PLAYWRIGHT_JSON_OUTPUT_NAME: file },
    async read(stdout) {
      const text4 = await (0, import_promises.readFile)(file, "utf8").catch(() => null);
      return parseJsonReport(text4 ?? stdout);
    },
    cleanup: () => (0, import_promises.rm)(dir, { recursive: true, force: true })
  };
}
function parseJsonReport(text4) {
  try {
    return JSON.parse(text4);
  } catch {
    const start = text4.search(/^\{/m);
    if (start <= 0) return null;
    try {
      const report = JSON.parse(text4.slice(start));
      return report && typeof report === "object" && Array.isArray(report.suites) ? report : null;
    } catch {
      return null;
    }
  }
}

// src/setup-calls.ts
var import_node_crypto = require("node:crypto");

// src/peeps.ts
var PEEPS_OIDC_AUDIENCE = "https://peepsai.com";
var TOKEN_TRIES = 5;
var TOKEN_TIMEOUT_MS = 15e3;
function expiryOf(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return Number.MAX_SAFE_INTEGER;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp * 1e3 : Number.MAX_SAFE_INTEGER;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
function runnerHeaders(env = process.env) {
  const headers = {};
  const name = env.RUNNER_NAME?.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 64);
  const hosting = env.RUNNER_ENVIRONMENT?.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 32);
  if (name) headers["X-Peeps-Runner-Name"] = name;
  if (hosting) headers["X-Peeps-Runner-Environment"] = hosting;
  return headers;
}
var PeepsHttpError = class extends Error {
  constructor(path31, status, body) {
    super(`Peeps ${path31} \u2192 ${status}: ${body.slice(0, 500)}`);
    this.path = path31;
    this.status = status;
    this.body = body;
    this.name = "PeepsHttpError";
  }
  /** The `error` code of a JSON body, e.g. `batch_closed`; null otherwise. */
  get code() {
    try {
      const parsed = JSON.parse(this.body);
      return typeof parsed.error === "string" ? parsed.error : null;
    } catch {
      return null;
    }
  }
};
var PeepsClient = class {
  constructor(env) {
    this.env = env;
  }
  tokenPromise = null;
  tokenExpiresAt = 0;
  /**
   * The bearer token Peeps accepts for this job. GitHub's OIDC tokens live
   * about ten minutes and can be re-requested for as long as the job runs, so
   * an agent session lasting longer than that re-mints transparently.
   * `signal` ends a mint, its tries too.
   */
  async token(signal) {
    if (this.tokenPromise && Date.now() < this.tokenExpiresAt - 6e4) return this.tokenPromise;
    this.tokenPromise = this.mintToken(signal).then((token) => {
      this.tokenExpiresAt = expiryOf(token);
      return token;
    });
    return this.tokenPromise;
  }
  async mintToken(signal) {
    if (this.env.idToken) return this.env.idToken;
    if (this.env.oidc) {
      const url = new URL(this.env.oidc.requestUrl);
      url.searchParams.set("audience", PEEPS_OIDC_AUDIENCE);
      for (let attempt = 1; ; attempt++) {
        let response;
        try {
          response = await fetch(url, {
            headers: {
              Authorization: `Bearer ${this.env.oidc.requestToken}`,
              Accept: "application/json"
            },
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TOKEN_TIMEOUT_MS)]) : AbortSignal.timeout(TOKEN_TIMEOUT_MS)
          });
        } catch (error) {
          if (attempt >= TOKEN_TRIES || signal?.aborted) throw error;
          console.log(`[peeps] OIDC token request failed; retrying (${attempt}/${TOKEN_TRIES}): ${describeError(error)}`);
          await sleep(2e3 * attempt, signal);
          signal?.throwIfAborted();
          continue;
        }
        if (response.ok) {
          const data = await response.json();
          if (!data.value) throw new Error("GitHub returned no OIDC token value");
          return data.value;
        }
        if (response.status < 500 || attempt >= TOKEN_TRIES) {
          throw new Error(
            `Could not obtain a GitHub OIDC token (${response.status}). Does the job have \`permissions: id-token: write\`?`
          );
        }
        console.log(`[peeps] OIDC token request returned ${response.status}; retrying (${attempt}/${TOKEN_TRIES})`);
        await sleep(2e3 * attempt, signal);
        signal?.throwIfAborted();
      }
    }
    const apiKey = process.env.PEEPS_API_KEY;
    if (apiKey) return apiKey;
    throw new Error(
      this.env.platform === "gitlab" ? "No credentials: give the Peeps job `id_tokens: { PEEPS_ID_TOKEN: { aud: https://peepsai.com } }`, or set PEEPS_API_KEY." : "No credentials: run inside GitHub Actions with `id-token: write`, or set PEEPS_API_KEY."
    );
  }
  /** Raw upload (artifacts). Retries transient failures a couple of times. */
  async postBytes(path31, bytes) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(`${this.env.peepsUrl}${path31}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${await this.token()}`,
            "Content-Type": "application/octet-stream",
            "Content-Length": String(bytes.byteLength),
            "User-Agent": "peeps-action/0.1",
            ...runnerHeaders()
          },
          body: new Uint8Array(bytes),
          signal: AbortSignal.timeout(12e4)
        });
        if (response.ok) return;
        const text4 = await response.text();
        if (response.status < 500 && response.status !== 408 && response.status !== 429) {
          throw new Error(`Peeps ${path31} \u2192 ${response.status}: ${text4.slice(0, 300)}`);
        }
        lastError = new Error(`Peeps ${path31} \u2192 ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
  /** GET that treats 204 as "nothing" (long-poll idle) instead of an error. */
  async getOrNull(path31) {
    const response = await fetch(`${this.env.peepsUrl}${path31}`, {
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: "application/json",
        "User-Agent": "peeps-action/0.1",
        ...runnerHeaders()
      },
      signal: AbortSignal.timeout(4e4)
    });
    if (response.status === 204) return null;
    const text4 = await response.text();
    if (!response.ok) {
      throw new PeepsHttpError(path31, response.status, text4);
    }
    return JSON.parse(text4);
  }
  async get(path31, signal) {
    const response = await fetch(`${this.env.peepsUrl}${path31}`, {
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: "application/json",
        "User-Agent": "peeps-action/0.1",
        ...runnerHeaders()
      },
      ...signal ? { signal } : {}
    });
    const text4 = await response.text();
    if (!response.ok) {
      throw new PeepsHttpError(path31, response.status, text4);
    }
    return JSON.parse(text4);
  }
  async post(path31, body, signal) {
    const response = await fetch(`${this.env.peepsUrl}${path31}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "peeps-action/0.1",
        ...runnerHeaders()
      },
      body: JSON.stringify(body),
      ...signal ? { signal } : {}
    });
    const text4 = await response.text();
    if (!response.ok) {
      throw new PeepsHttpError(path31, response.status, text4);
    }
    return text4 ? JSON.parse(text4) : {};
  }
};

// src/delivery.ts
var UNDELIVERED_DIR = "undelivered";
var REQUEST_TIMEOUT_MS = 1e4;
function describeError(error) {
  const cause = error?.cause;
  if (cause === void 0 || cause === null) return String(error);
  const { code, message } = cause;
  const why = [code, message].filter((part) => typeof part === "string" && part !== "").join(": ");
  return `${String(error)} (${why || String(cause)})`;
}
function isRetryableStatus(status) {
  return status >= 500 || status === 408 || status === 429;
}
function isTransient(error) {
  if (error instanceof PeepsHttpError) return isRetryableStatus(error.status);
  return error instanceof TypeError && error.cause !== void 0 || error?.name === "TimeoutError";
}
function sleep(ms, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}
async function postEvents(peepsUrl, batch, timeoutMs = REQUEST_TIMEOUT_MS) {
  const response = await fetch(`${peepsUrl}/api/v1/runs/${batch.runId}/events`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer v1.${batch.credential.exp}.${batch.credential.sig}`,
      "User-Agent": "peeps-action/0.1"
    },
    body: JSON.stringify({ events: batch.events }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.ok) return true;
  if (isRetryableStatus(response.status)) throw new Error(`Peeps answered ${response.status}`);
  console.log(`[peeps] events for ${batch.runId} rejected: ${response.status} ${await response.text()}`);
  return false;
}

// src/setup-calls.ts
var SETUP_BUDGET_MS = 6e4;
var MAX_WAIT_MS = 5e3;
var spent = /* @__PURE__ */ new WeakMap();
async function setupCall(peeps, path31, body, options = {}) {
  const { budgetMs = SETUP_BUDGET_MS, signal, onRetry, alone = false } = options;
  const account = alone ? {} : peeps;
  for (let tries = 1; ; tries++) {
    const started = Date.now();
    try {
      return await peeps.post(path31, body, signal);
    } catch (error) {
      const wait = Math.min(MAX_WAIT_MS, 1e3 * 2 ** (tries - 1));
      const total = (spent.get(account) ?? 0) + (Date.now() - started) + wait;
      spent.set(account, total);
      if (signal?.aborted || !isTransient(error) || total >= budgetMs) throw error;
      console.log(`[peeps] Peeps did not answer ${path31}, trying again: ${describeError(error)}`);
      await sleep(wait, signal);
      signal?.throwIfAborted();
      onRetry?.();
    }
  }
}
var announceIdentity = () => ({ announceId: (0, import_node_crypto.randomUUID)() });
function announceRun(peeps, body, options) {
  if (typeof body.announceId !== "string") throw new Error("An announce needs its id: Peeps would make a batch of each try");
  return setupCall(peeps, "/api/v1/ci/batches", body, options);
}

// src/inventory.ts
var execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
function gitBlobSha(content) {
  return (0, import_node_crypto2.createHash)("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}
function specFilesOf(list2) {
  const files = /* @__PURE__ */ new Set();
  const walk3 = (suite) => {
    for (const spec of suite.specs ?? []) files.add(spec.file);
    for (const child of suite.suites ?? []) walk3(child);
  };
  for (const suite of list2.suites) walk3(suite);
  return [...files].sort();
}
function testFilesOf(list2) {
  const support = new Set((list2.config.projects ?? []).flatMap((p) => [...p.dependencies ?? [], ...p.teardown ? [p.teardown] : []]));
  const projectsOf = (suite) => [
    ...(suite.specs ?? []).flatMap((spec) => (spec.tests ?? []).map((t) => t.projectName ?? "")),
    ...(suite.suites ?? []).flatMap(projectsOf)
  ];
  return [
    ...new Set(
      list2.suites.flatMap((suite) => {
        const projects = projectsOf(suite);
        return suite.file && !(projects.length > 0 && projects.every((p) => support.has(p))) ? [suite.file] : [];
      })
    )
  ].sort();
}
function projectsReporter() {
  for (const name of ["list-projects.js", "list-projects.ts"]) {
    const file = import_node_path3.default.join(__dirname, name);
    if ((0, import_node_fs2.existsSync)(file)) return file;
  }
  return null;
}
async function listTests(env, extraArgs = []) {
  const projects = projectsReporter();
  const args = ["playwright", "test", "--list", `--reporter=json${projects ? `,${projects}` : ""}`, ...extraArgs];
  if (env.configPath) args.push("--config", env.configPath);
  const target = await jsonReportTarget();
  const projectsFile = import_node_path3.default.join(import_node_path3.default.dirname(target.env.PLAYWRIGHT_JSON_OUTPUT_FILE), "projects.json");
  try {
    const { stdout } = await execFileAsync("npx", args, {
      cwd: env.workingDirectory,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: "1", ...target.env, PEEPS_PROJECTS_FILE: projectsFile }
    });
    const list2 = await target.read(stdout);
    if (!list2) throw new Error("playwright test --list wrote no JSON report");
    return withProjectLinks(list2, projectsFile);
  } finally {
    await target.cleanup();
  }
}
function withProjectLinks(list2, file) {
  let links;
  try {
    links = JSON.parse((0, import_node_fs2.readFileSync)(file, "utf8"));
  } catch {
    return list2;
  }
  let hooks = {};
  try {
    hooks = JSON.parse((0, import_node_fs2.readFileSync)(`${file}.hooks.json`, "utf8"));
  } catch {
    hooks = {};
  }
  const byName = new Map(links.map((link2) => [link2.name, link2]));
  const projects = (list2.config.projects ?? []).map((project) => {
    const link2 = byName.get(project.name);
    return link2 ? { ...project, dependencies: link2.dependencies ?? [], ...link2.teardown ? { teardown: link2.teardown } : {}, ...link2.use ? { use: link2.use } : {} } : project;
  });
  return { ...list2, config: { ...list2.config, projects, ...hooks.setups && hooks.teardowns ? { globalSetups: hooks.setups, globalTeardowns: hooks.teardowns } : {} } };
}
async function specFilePayload(env, list2) {
  const rootDirAbs = list2.config.rootDir ?? env.workingDirectory;
  const files = [];
  for (const file of specFilesOf(list2)) {
    const abs = import_node_path3.default.join(rootDirAbs, file);
    const bytes = await (0, import_promises2.readFile)(abs);
    files.push({
      path: import_node_path3.default.relative(env.workspace, abs).split(import_node_path3.default.sep).join("/"),
      blobSha: gitBlobSha(bytes),
      content: bytes.toString("utf8")
    });
  }
  return files;
}
async function buildInventoryRequest(env, list2) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const rootDirAbs = list2.config.rootDir ?? env.workingDirectory;
  const rootDir = import_node_path3.default.relative(env.workspace, rootDirAbs).split(import_node_path3.default.sep).join("/") || ".";
  const files = await specFilePayload(env, list2);
  return { sha: env.sha, rootDir, list: withoutHarness(list2), files };
}
function withoutHarness(list2) {
  const { globalSetups: _setups, globalTeardowns: _teardowns, ...config } = list2.config;
  const projects = config.projects?.map(({ use: _use, ...project }) => project);
  return { ...list2, config: { ...config, ...projects ? { projects } : {} } };
}
async function runInventory(env, peeps) {
  const list2 = await listTests(env);
  const request = await buildInventoryRequest(env, list2);
  const specs2 = request.files.length;
  const tests = specFilesOf(list2).length ? countSpecs(list2) : 0;
  console.log(`[peeps] inventory: ${tests} tests in ${specs2} spec files at ${request.sha.slice(0, 7)}`);
  const result = await setupCall(peeps, "/api/v1/ci/inventory", request);
  console.log(`[peeps] inventory accepted: ${JSON.stringify(result.results)}`);
}
function countSpecs(list2) {
  let n = 0;
  const walk3 = (suite) => {
    n += suite.specs?.length ?? 0;
    for (const child of suite.suites ?? []) walk3(child);
  };
  for (const suite of list2.suites) walk3(suite);
  return n;
}

// src/report.ts
var import_node_child_process9 = require("node:child_process");
var import_node_fs12 = require("node:fs");

// src/capture-config.ts
var import_node_crypto3 = require("node:crypto");
var import_promises3 = require("node:fs/promises");
var import_node_path4 = __toESM(require("node:path"));
var import_node_url = require("node:url");
var CONFIG_EXTENSIONS = [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs"];
async function configLocation(env) {
  const cwd = await (0, import_promises3.realpath)(env.workingDirectory);
  const selected = env.configPath ? import_node_path4.default.resolve(cwd, env.configPath) : cwd;
  if (!(await (0, import_promises3.stat)(selected)).isDirectory()) return { dir: import_node_path4.default.dirname(selected), file: selected };
  for (const ext of CONFIG_EXTENSIONS) {
    const file = import_node_path4.default.join(selected, `playwright.config${ext}`);
    try {
      await (0, import_promises3.stat)(file);
      return { dir: selected, file };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return { dir: selected };
}
async function isModule(file) {
  if (/\.(mjs|mts)$/.test(file)) return true;
  if (/\.(cjs|cts)$/.test(file)) return false;
  let dir = import_node_path4.default.dirname(file);
  for (; ; ) {
    try {
      const text4 = await (0, import_promises3.readFile)(import_node_path4.default.join(dir, "package.json"), "utf8");
      try {
        return JSON.parse(text4).type === "module";
      } catch {
        return false;
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = import_node_path4.default.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}
var recordTraces = (physical) => `const recordTrace = (use) => {
  const trace = use?.trace;
  const mode = (typeof trace === "string" ? trace : trace?.mode) ?? "off";
  const physical = ${physical ? "true" : "false"};
  if (!physical && !["off", "retain-on-failure", "on-first-retry", "retry-with-trace", "on-all-retries", "retain-on-first-failure", "retain-on-failure-and-retries"].includes(mode))
    return { ...use, peepsCustomerTrace: mode };
  return {
    ...use,
    peepsCustomerTrace: mode,
    trace: mode === "off"
      ? { mode: "on", snapshots: true, screenshots: false, sources: false }
      : { ...(typeof trace === "object" ? trace : {}), mode: "on", ...(physical ? { snapshots: true } : {}) },
    // Snapshots the customer turned off and Peeps turned on: the reporter reads the trace, then deletes it.
    ...(physical && typeof trace === "object" && trace?.snapshots === false ? { peepsCustomerSnapshots: false } : {}),
  };
};
withEvidence.use = recordTrace(withEvidence.use);
if (Array.isArray(config.projects))
  withEvidence.projects = config.projects.map((project) => project?.use?.trace === undefined ? project : { ...project, use: recordTrace(project.use) });
`;
var OWN_APP = `{
  // Playwright's own default (1.63): a single webServer object with a port and no url, and no baseURL,
  // is http://localhost:<port>. An array, of any length, gives none.
  const server = withEvidence.webServer;
  if (server && !Array.isArray(server) && server.port && !server.url && withEvidence.use?.baseURL === undefined)
    withEvidence.use = { ...withEvidence.use, baseURL: "http://localhost:" + server.port };
  delete withEvidence.webServer;
}
`;
var recordCoverage = (worker, dir) => `if (process.env.TEST_WORKER_INDEX !== undefined) {
  try {
    const fs = require("node:fs");
    const fromCli = require("node:module").createRequire(fs.realpathSync(process.argv[1]));
    const fromPlaywright = require("node:module").createRequire(fromCli.resolve("playwright/package.json"));
    const coverage = require(${JSON.stringify(worker)});
    const port = coverage.pickPort();
    if (port && coverage.installCoverage({ dir: ${JSON.stringify(dir)}, core: fromPlaywright("playwright-core"), test: fromPlaywright("playwright/test").test, port })) {
      const withPort = (launchOptions) => ({ ...launchOptions, args: [...(launchOptions?.args ?? []), "--remote-debugging-port=" + port] });
      const isChromium = (use) => (use?.browserName ?? withEvidence.use?.browserName ?? "chromium") === "chromium";
      const topLaunch = withEvidence.use?.launchOptions;
      if (isChromium(withEvidence.use)) withEvidence.use = { ...withEvidence.use, launchOptions: withPort(topLaunch) };
      if (Array.isArray(withEvidence.projects))
        withEvidence.projects = withEvidence.projects.map((project) => {
          if (!project || typeof project !== "object") return project;
          const own = project.use?.launchOptions ?? topLaunch;
          return { ...project, use: { ...project.use, launchOptions: isChromium(project.use) ? withPort(own) : own } };
        });
    }
  } catch (error) {
    console.warn("[peeps] not recording browser coverage in this worker: " + String(error));
  }
}
`;
async function prepareCaptureConfig(env, options = {}) {
  const { dir, file } = await configLocation(env);
  const esm = file ? await isModule(file) : false;
  const configPath = import_node_path4.default.join(dir, `.peeps-capture-${(0, import_node_crypto3.randomUUID)()}.config.${esm ? "mjs" : "cjs"}`);
  const load = !file ? "const loaded = {};" : esm ? `import * as loaded from ${JSON.stringify((0, import_node_url.pathToFileURL)(file).href)};` : `const loaded = await require(${JSON.stringify(file)});`;
  const body = `
const config = await (loaded && typeof loaded === "object" && "default" in loaded ? loaded.default : loaded);
if (!config || typeof config !== "object") throw new Error("Playwright config must export a single object");
if (config.use !== undefined && (!config.use || typeof config.use !== "object"))
  throw new Error("Playwright config.use must be an object");
let defaultVideo = "retain-on-failure";
if (config.use?.video === undefined) {
  // A system browser may exist without Playwright's video encoder. Use its
  // own registry to resolve the encoder, including host revision overrides.
  try {
    const fs = require("node:fs");
    const path = require("node:path");
    const createRequire = require("node:module").createRequire;
    const fromCli = createRequire(fs.realpathSync(process.argv[1]));
    const fromPlaywright = createRequire(fromCli.resolve("playwright/package.json"));
    const coreDir = path.dirname(fromPlaywright.resolve("playwright-core/package.json"));
    // Playwright moved its registry into coreBundle in newer releases.
    // Resolve from the CLI's core, not an unrelated hoisted dependency.
    const bundledRegistry = path.join(coreDir, "lib", "coreBundle.js");
    const registry = fs.existsSync(bundledRegistry)
      ? require(bundledRegistry).registry.registry
      : require(path.join(coreDir, "lib", "server", "registry", "index.js")).registry;
    const encoderPath = registry.findExecutable("ffmpeg").executablePath();
    if (!fs.statSync(encoderPath).isFile()) throw new Error("Encoder is not a file");
    fs.accessSync(encoderPath, fs.constants.X_OK);
  } catch {
    defaultVideo = "off";
    console.warn("[peeps] default video disabled: Playwright FFmpeg unavailable or unverifiable; run npx playwright install ffmpeg to enable failure video. Screenshot defaults still apply.");
  }
}
const withEvidence = {
  ...config,${options.defaultRetries === void 0 ? "" : `
  ...(config.retries === undefined ? { retries: ${options.defaultRetries} } : {}),`}
  use: {
    ...config.use,
    screenshot: config.use?.screenshot === undefined ? "only-on-failure" : config.use.screenshot,
    video: config.use?.video === undefined ? defaultVideo : config.use.video,
  },
};
${options.ownsApp ? OWN_APP : ""}${options.collectFootprints || options.physical ? recordTraces(options.physical === true) : ""}${options.coverage ? recordCoverage(options.coverage.worker, options.coverage.dir) : ""}${options.last ?? ""}`;
  const source = esm ? `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
${load}
${body}
export default withEvidence;
` : `module.exports = (async () => {
${load}
${body}
return { default: withEvidence };
})();
`;
  try {
    await (0, import_promises3.writeFile)(configPath, source, { flag: "wx", mode: 384 });
  } catch (error) {
    if (error.code !== "EEXIST") await (0, import_promises3.unlink)(configPath).catch(() => {
    });
    throw error;
  }
  return { configPath, cleanup: () => (0, import_promises3.unlink)(configPath) };
}

// src/report.ts
var import_promises16 = require("node:fs/promises");
var import_node_os9 = require("node:os");
var import_node_path24 = __toESM(require("node:path"));

// src/closing.ts
var import_promises4 = require("node:fs/promises");
var import_node_path5 = __toESM(require("node:path"));
var CLOSING_BUDGET_MS = 6e4;
var PARALLEL_RUNS = 8;
var MAX_WAIT_MS2 = 5e3;
var COMPLETE_TIMEOUT_MS = 3e4;
var sleep2 = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var waitAfter = (tries) => Math.min(MAX_WAIT_MS2, 1e3 * 2 ** (tries - 1));
async function readUndelivered(dir) {
  const names = await (0, import_promises4.readdir)(dir).catch(() => []);
  const runs = /* @__PURE__ */ new Map();
  for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
    for (const line of (await (0, import_promises4.readFile)(import_node_path5.default.join(dir, name), "utf8")).split("\n")) {
      if (line === "") continue;
      try {
        const batch = JSON.parse(line);
        runs.set(batch.runId, [...runs.get(batch.runId) ?? [], batch]);
      } catch {
      }
    }
  }
  const startOf = (batch) => batch.events[0]?.timestamp ?? 0;
  return [...runs.values()].map((batches) => batches.sort((a, b) => startOf(a) - startOf(b)));
}
var Closing = class {
  constructor(peeps, kept = null, budgetMs = CLOSING_BUDGET_MS, completeTimeoutMs = COMPLETE_TIMEOUT_MS) {
    this.peeps = peeps;
    this.kept = kept;
    this.completeTimeoutMs = completeTimeoutMs;
    this.leftMs = budgetMs;
  }
  leftMs;
  /** Read at the first `complete`, once no reporter can write any more. */
  undelivered = null;
  /** Close one batch. Throws when Peeps refused, or the budget ran out before it answered. */
  async complete(batchId, body) {
    await this.sendUndelivered().catch((error) => {
      console.log(`[peeps] could not send the undelivered results again: ${describeError(error)}`);
    });
    for (let tries = 1; ; tries++) {
      const started = Date.now();
      try {
        await this.peeps.post(`/api/v1/ci/batches/${batchId}/complete`, body, AbortSignal.timeout(this.completeTimeoutMs));
        return;
      } catch (error) {
        const wait = waitAfter(tries);
        this.leftMs -= Date.now() - started + wait;
        if (!isTransient(error) || this.leftMs <= 0) throw error;
        console.log(`[peeps] could not complete batch ${batchId} yet, trying again: ${describeError(error)}`);
        await sleep2(wait);
      }
    }
  }
  async sendUndelivered() {
    if (!this.kept) return;
    this.undelivered ??= await readUndelivered(this.kept.dir);
    if (this.undelivered.length === 0) return;
    const { peepsUrl } = this.kept;
    const started = Date.now();
    const deadline = started + Math.max(this.leftMs, 5e3);
    const waiting = this.undelivered;
    const total = waiting.length;
    const left = [];
    let failure2;
    console.log(`[peeps] sending the results of ${total} run(s) again that Peeps could not be reached for`);
    const worker = async () => {
      for (let run = waiting.shift(); run; run = waiting.shift()) {
        for (let tries = 1; run.length > 0; ) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          try {
            await postEvents(peepsUrl, run[0], Math.min(1e4, remaining));
            run.shift();
          } catch (error) {
            failure2 = error;
            await sleep2(Math.min(waitAfter(tries++), Math.max(0, deadline - Date.now())));
          }
        }
        if (run.length > 0) left.push(run);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_RUNS, total) }, worker));
    this.undelivered = left;
    this.leftMs = Math.max(0, this.leftMs - (Date.now() - started));
    if (left.length > 0) {
      console.log(`[peeps] the results of ${left.length} run(s) did not reach Peeps, which will show them as errors: ${describeError(failure2)}`);
    }
  }
};

// src/narrow.ts
var MAX_GREP_BYTES = 64 * 1024;
function isNarrowed(response) {
  return response.batches.length > 0 && response.batches.every((b) => b.narrowed === true) && (response.failures ?? []).length === 0;
}
function answeredNarrowed(response) {
  return response.batches.some((b) => b.narrowed === true);
}
function withReporterTitles(runs, listed) {
  const reporterTitles = new Map(listed.map((test) => [identity(test), test.titles.filter((title) => title !== "").join(" \u203A ")]));
  return runs.map((run) => ({ ...run, titlePath: reporterTitles.get(identity(run)) ?? run.titlePath }));
}
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function exactGrepFor(selected, listed) {
  const wanted = new Set(selected.map(identity));
  const alternatives = new Set(
    listed.filter((test) => wanted.has(identity(test))).map((test) => {
      const values = test.tags.map(escapeRegex).join("|");
      const own = values ? `(?: (?:${values}))*` : "";
      const inherited = values ? `(?: (?:${values})(?: [^@ ][^ ]*)*)*` : "";
      const parts = [test.pwProject ?? "", test.file, ...test.titles].filter((part) => part !== "");
      return parts.map(escapeRegex).join(`${inherited} `) + own;
    })
  );
  return `/^ *(?:${[...alternatives].join("|")})$/`;
}
function selectionDifference(selected, listed) {
  const wanted = new Set(selected.map(identity));
  const found = new Set(listed.map(identity));
  return {
    missing: selected.filter((test) => !found.has(identity(test))),
    extra: listed.filter((test) => !wanted.has(identity(test)))
  };
}
function unshardedRepeats(selected, own, found) {
  const counted = (list2) => {
    const n = /* @__PURE__ */ new Map();
    for (const test of list2) n.set(identity(test), (n.get(identity(test)) ?? 0) + 1);
    return n;
  };
  const here = counted(own);
  const there = counted(found);
  return selected.filter((test) => (here.get(identity(test)) ?? 0) > 1 || (there.get(identity(test)) ?? 0) > (here.get(identity(test)) ?? 0));
}
function identity(test) {
  return JSON.stringify([test.pwProject ?? "", test.path, test.titlePath]);
}

// src/footprint/test-sources.ts
var import_node_path7 = __toESM(require("node:path"));

// src/reach/process.ts
var import_node_child_process2 = require("node:child_process");
var import_promises5 = require("node:fs/promises");
var import_node_os2 = require("node:os");
var import_node_path6 = __toESM(require("node:path"));
var HEAP_MB = 512;
async function runBundled(scanner, input2, budgetMs) {
  const scratch = await (0, import_promises5.mkdtemp)(import_node_path6.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os2.tmpdir)(), "peeps-reach-"));
  try {
    const inputFile = import_node_path6.default.join(scratch, "input.json");
    await (0, import_promises5.writeFile)(inputFile, JSON.stringify(input2), { mode: 384 });
    return await new Promise((resolve) => {
      const child = (0, import_node_child_process2.spawn)(process.execPath, [`--max-old-space-size=${HEAP_MB}`, scanner, inputFile], { stdio: ["ignore", "pipe", "pipe"] });
      const chunks = [];
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, budgetMs);
      child.stdout.on("data", (chunk) => chunks.push(chunk));
      child.stderr.resume();
      child.on("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) return resolve("timeout");
        if (code !== 0) return resolve(null);
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          resolve(null);
        }
      });
    });
  } finally {
    await (0, import_promises5.rm)(scratch, { recursive: true, force: true });
  }
}

// src/footprint/test-sources.ts
var BUDGET_MS = 2e4;
async function workspaceTestSources(workspace, specs2, globalSetups, options = {}) {
  const answer = await runBundled(
    options.scanner ?? import_node_path7.default.join(__dirname, "reach.js"),
    { kind: "testSources", root: workspace, specs: specs2, globalSetups, deadlineMs: options.budgetMs ?? BUDGET_MS },
    options.budgetMs ?? BUDGET_MS
  ).catch(() => null);
  if (answer && answer !== "timeout") return answer;
  return { reasons: [{ file: "the suite", why: answer === "timeout" ? "took too long to read" : "couldn't be read" }], hiddenRequests: specs2 };
}

// src/evidence/job.ts
var import_node_fs3 = require("node:fs");
var import_promises6 = require("node:fs/promises");
var import_node_os3 = require("node:os");
var import_node_zlib2 = require("node:zlib");
var import_node_path8 = __toESM(require("node:path"));

// src/version.ts
var ACTION_VERSION = "1.21.3";

// src/evidence/server/bound-types.ts
var ROUTE_FLAGS = ["opaque_dispatch", "prerendered", "unplaced"];
var STORE_ACCESS = ["reader", "writer", "handle", "registers"];
var GUARD_FLAGS = ["shared_state", "late_store_take", "background_work"];
var ADMISSION_FLAGS = ["middleware", "proxy", "tracing_config", "manifests_unreadable", "routing_config", "transport_uncounted", "route_unplaced", "closure_over_budget"];
var HARNESS_COMPONENTS = ["app_start", "environment", "fixtures", "project", "matrix", "workers", "retries"];
var QUALIFICATION_CAUSES = [
  "harness_unbound",
  "route_unexplained",
  "request_log_lost",
  "transport_uncounted",
  "served_unexplained",
  "build_changed",
  "build_unreadable",
  "trace_config",
  "route_unplaced",
  "opaque_dispatch",
  "output_unowned",
  "change_routing",
  "closure_over_budget",
  "effects_unbounded",
  "exact_base_incomplete",
  "isolation_unproven"
];
var ALL_ROUTES_CAUSES = ["response", "script", "address"];
var ISOLATION_FLAGS = [
  /** The reset answered 200 as the attempt's first own-host request. */
  "reset_first",
  "teardown_verified",
  /** Outstanding work drained or confined. */
  "work_drained",
  "non_overlapping"
];

// src/evidence/codec.ts
var RECORDING_CODEC_VERSION = 2;
var CODEC_FORMAT_VERSION = 3;
var LAYERS = ["browser", "server", "worker_thread", "worker_process", "build", "database"];
var EVIDENCE_KINDS = ["code", "out", "css", "route", "table"];
var FINGERPRINT_V3 = ["closureSets", "routes", "admission", "closureBudgetExceeded", "harness", "closedWorld"];
var FOOTPRINTS_V3 = ["inventory", "contracts", "invocations", "qualification"];
var MEMBER_V3 = ["bound", "isolation", "producers", "effects", "landedOnRecorded"];
var MAGIC = [80, 81, 73, 82];
var NO_LAYER = 255;
var MAX_STRING_BYTES = 4096;
var byBytes = (a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
function fail(message) {
  throw new Error(`recording codec: ${message}`);
}
function ascending(items, compare, what) {
  const sorted = [...items].sort(compare);
  for (let i = 1; i < sorted.length; i++) if (compare(sorted[i - 1], sorted[i]) === 0) fail(`duplicate ${what}`);
  return sorted;
}
function carries(value, fields, what) {
  const present = fields.filter((field) => value[field] !== void 0).length;
  if (present > 0 && present < fields.length) fail(`${what}: some version 3 fields without the rest`);
  return present > 0;
}
function byIndexes(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
var KEYED_TEST = /^test:[0-9a-f]{32}$/;
var KEYED_STORE = /^store:[0-9a-f]{32}$/;
var kindOf = (id) => id.slice(0, id.indexOf(":") + 1);
var kindOnly = (id) => kindOf(id) !== "" && id === kindOf(id);
function checkV3(value) {
  const every = (ids, ok, what) => {
    for (const id of ids) {
      if (kindOnly(id)) fail(`${what}: ${id} is only its kind`);
      if (!ok(id)) fail(`${what}: ${id.slice(0, 80)}`);
    }
  };
  if (value.kind === "fingerprint") {
    const entities = new Set(value.entities.map((entity) => entity.id));
    const named3 = new Set(entities);
    for (const entity of value.entities) if (entity.file) named3.add(entity.file);
    const routeIds = new Set(value.routes.map((route) => route.id));
    for (const set of value.closureSets) every(set, (id) => (kindOf(id) === "file:" || kindOf(id) === "fn:") && named3.has(id), "closure entry not a file: or fn: the fingerprint names");
    for (const route of value.routes) {
      every([route.id], (id) => kindOf(id) === "route:", "route id not route:");
      every(route.outputs, (id) => kindOf(id) === "out:" && entities.has(id), "output not an out: entity");
      every(route.consumers, (id) => routeIds.has(id), "consumer not a route record");
      every(route.navigates, (id) => routeIds.has(id), "navigate target not a route record");
      every(route.stores.map((store) => store.id), (id) => KEYED_STORE.test(id), "store not a keyed store: id");
      if (route.flags.includes("unplaced")) fail("the unplaced route flag is reserved: an unplaced route has no record");
    }
    if (value.admission.length === 0) every(value.entities.map((entity) => entity.id).filter((id) => kindOf(id) === "route:"), (id) => routeIds.has(id), "route: entity with no route record");
    return;
  }
  every(value.inventory, (id) => KEYED_TEST.test(id), "inventory not a keyed test: id");
  for (const member of value.members) {
    if (member.bound?.state === "verified") every(member.bound.routes, (id) => kindOf(id) === "route:", "bound route not route:");
    every(member.producers, (id) => kindOf(id) === "file:", "producer not file:");
    every([...member.effects.writes, ...member.effects.reads], (id) => KEYED_STORE.test(id), "effects store not a keyed store: id");
  }
  for (const invocation of value.invocations) every(invocation.excess, (id) => kindOf(id) === "route:", "excess not route:");
  const file = value.qualification.file;
  if (file !== null) every([file], (id) => kindOf(id) === "file:", "qualification file not file:");
}
function versionOf(value) {
  if (value.kind === "fingerprint") return carries(value, FINGERPRINT_V3, "fingerprint") ? 3 : 1;
  const v3 = carries(value, FOOTPRINTS_V3, "footprints");
  for (const member of value.members) if (carries(member, MEMBER_V3, "member") !== v3) fail("version 3 fields on some members only");
  const layered = value.members.filter((m) => m.partialLayers !== void 0).length;
  if (layered > 0 && layered < value.members.length) fail("partial layers on some members only");
  if (v3 && layered < value.members.length) fail("version 3 members without partial layers");
  if (v3) return 3;
  return layered > 0 ? 2 : 1;
}
function bitmask(vocabulary, values, what) {
  let mask = 0;
  for (const value of values) {
    const index = vocabulary.indexOf(value);
    if (index < 0) fail(`${what}: unknown ${String(value)}`);
    mask |= 1 << index;
  }
  return mask;
}
function encodePayload(value, version = RECORDING_CODEC_VERSION, writer = RECORDING_CODEC_VERSION) {
  const bytes = [];
  const u8 = (n) => bytes.push(n);
  const varint = (n) => {
    if (!Number.isSafeInteger(n) || n < 0) fail(`bad integer ${n}`);
    let rest = n;
    while (rest >= 128) {
      bytes.push(rest % 128 | 128);
      rest = Math.floor(rest / 128);
    }
    bytes.push(rest);
  };
  const string = (s2) => {
    const utf8 = Buffer.from(s2, "utf8");
    if (utf8.length === 0) fail("empty string");
    if (utf8.length > MAX_STRING_BYTES) fail("string too long");
    varint(utf8.length);
    bytes.push(...utf8);
  };
  const needs = versionOf(value);
  if (needs > Math.min(version, writer, CODEC_FORMAT_VERSION)) fail(`this value needs version ${needs}; Peeps reads ${version}, this writes ${writer}`);
  if (needs === 3) checkV3(value);
  const strings = value.kind === "fingerprint" ? [
    ...value.entities.flatMap((e) => e.file === null ? [e.id] : [e.id, e.file]),
    ...value.global,
    ...(value.closureSets ?? []).flat(),
    ...(value.routes ?? []).flatMap((r) => [r.id, ...r.outputs, ...r.consumers, ...r.navigates, ...r.stores.map((store) => store.id)])
  ] : [
    ...value.universe.loadedFiles,
    ...value.universe.ambient,
    ...value.members.flatMap((m) => [...m.tokens, ...m.bound?.state === "verified" ? m.bound.routes : [], ...m.producers ?? [], ...m.effects?.writes ?? [], ...m.effects?.reads ?? []]),
    ...value.inventory ?? [],
    ...(value.invocations ?? []).flatMap((invocation) => invocation.excess),
    ...value.qualification?.file ? [value.qualification.file] : []
  ];
  const dictionary = [...new Set(strings)].sort(byBytes);
  const indexOf = new Map(dictionary.map((entry, index) => [entry, index]));
  const gaps = (indexes) => {
    varint(indexes.length);
    indexes.forEach((index, i) => varint(i === 0 ? index : index - indexes[i - 1] - 1));
  };
  const indexList = (entries) => gaps([...new Set(entries)].map((e) => indexOf.get(e)).sort((a, b) => a - b));
  bytes.push(...MAGIC);
  u8(needs);
  u8(value.kind === "fingerprint" ? 1 : 2);
  varint(dictionary.length);
  for (const entry of dictionary) string(entry);
  if (value.kind === "fingerprint") {
    const entities = ascending(value.entities, (a, b) => byBytes(a.id, b.id), "entity");
    varint(entities.length);
    for (const entity of entities) {
      if (!/^[0-9a-f]{16}$/.test(entity.valueHash)) fail("bad valueHash");
      varint(indexOf.get(entity.id));
      varint(entity.file === null ? 0 : indexOf.get(entity.file) + 1);
      const layer = entity.layer === null ? NO_LAYER : LAYERS.indexOf(entity.layer);
      if (layer < 0) fail(`unknown layer ${String(entity.layer)}`);
      u8(layer);
      bytes.push(...Buffer.from(entity.valueHash, "hex"));
    }
    indexList(value.global);
    if (needs === 3) {
      const sets = value.closureSets.map((set, at) => {
        const indexes = [...new Set(set)].map((e) => indexOf.get(e)).sort((a, b) => a - b);
        if (indexes.length === 0) fail("an empty closure set");
        return { at, indexes };
      });
      sets.sort((a, b) => byIndexes(a.indexes, b.indexes));
      const setPosition = /* @__PURE__ */ new Map();
      sets.forEach((set, i) => {
        if (i > 0 && byIndexes(sets[i - 1].indexes, set.indexes) === 0) fail("a duplicate closure set");
        setPosition.set(set.at, i);
      });
      varint(sets.length);
      for (const set of sets) gaps(set.indexes);
      const named3 = /* @__PURE__ */ new Set();
      const routes = ascending(value.routes, (a, b) => byBytes(a.id, b.id), "route");
      varint(routes.length);
      for (const route of routes) {
        varint(indexOf.get(route.id));
        const closure = [
          ...new Set(
            route.closure.map((at) => {
              const to = setPosition.get(at);
              if (to === void 0) fail(`no closure set ${at}`);
              named3.add(to);
              return to;
            })
          )
        ].sort((a, b) => a - b);
        gaps(closure);
        indexList(route.outputs);
        indexList(route.consumers);
        indexList(route.navigates);
        u8(bitmask(ROUTE_FLAGS, route.flags, "flags"));
        const stores = ascending(route.stores, (a, b) => byBytes(a.id, b.id), "store");
        varint(stores.length);
        stores.forEach((store, i) => {
          varint(indexOf.get(store.id) - (i === 0 ? -1 : indexOf.get(stores[i - 1].id)) - 1);
          const access = STORE_ACCESS.indexOf(store.access);
          if (access < 0) fail(`store access: unknown ${store.access}`);
          u8(access);
        });
        u8(bitmask(GUARD_FLAGS, route.guards, "guards"));
      }
      if (named3.size !== sets.length) fail("a closure set no route names");
      u8(bitmask(ADMISSION_FLAGS, value.admission, "admission"));
      u8(value.closureBudgetExceeded ? 1 : 0);
      const harness = ascending(
        value.harness.map((each) => {
          const component = HARNESS_COMPONENTS.indexOf(each.component);
          if (component < 0) fail(`harness: unknown ${each.component}`);
          return { component, digest: each.digest };
        }),
        (a, b) => a.component - b.component,
        "harness component"
      );
      varint(harness.length);
      for (const each of harness) {
        u8(each.component);
        if (each.digest === null) u8(0);
        else {
          if (!/^[0-9a-f]{16}$/.test(each.digest)) fail("bad harness digest");
          u8(1);
          bytes.push(...Buffer.from(each.digest, "hex"));
        }
      }
      u8(value.closedWorld ? 1 : 0);
    }
    return new Uint8Array(bytes);
  }
  if (value.browser === null) u8(0);
  else {
    u8(1);
    string(value.browser.name);
    string(value.browser.version);
  }
  u8(bitmask(LAYERS, value.universe.layers, "layers"));
  u8(bitmask(EVIDENCE_KINDS, value.universe.measured, "measured"));
  indexList(value.universe.loadedFiles);
  indexList(value.universe.ambient);
  const members = ascending(value.members, (a, b) => byBytes(a.run, b.run), "run");
  varint(members.length);
  for (const member of members) {
    string(member.run);
    const attempts = ascending(member.attempts, (a, b) => a.retry - b.retry, "retry");
    varint(attempts.length);
    for (const attempt of attempts) {
      varint(attempt.retry);
      u8(attempt.passed ? 1 : 0);
    }
    u8(bitmask(EVIDENCE_KINDS, member.partial, "partial"));
    if (member.partialLayers !== void 0) {
      if (member.partialLayers.length === 0 !== (member.partial.length === 0)) fail("partial layers without partial kinds, or the reverse");
      u8(bitmask(LAYERS, member.partialLayers, "partialLayers"));
    }
    indexList(member.tokens);
    if (needs === 3) {
      const bound = member.bound;
      indexList(bound.state === "verified" ? bound.routes : []);
      if (bound.state === "verified") u8(0);
      else if (bound.state === "all_routes") {
        const cause = ALL_ROUTES_CAUSES.indexOf(bound.cause);
        if (cause < 0) fail(`bound: unknown cause ${bound.cause}`);
        u8(1);
        u8(cause);
      } else if (bound.state === "unqualified") {
        const cause = QUALIFICATION_CAUSES.indexOf(bound.cause);
        if (cause < 0) fail(`bound: unknown cause ${bound.cause}`);
        u8(2);
        u8(cause);
      } else fail(`bound: unknown state ${bound.state}`);
      const isolation = ascending(member.isolation, (a, b) => a.retry - b.retry || a.repeatEachIndex - b.repeatEachIndex, "isolation attempt");
      varint(isolation.length);
      for (const attempt of isolation) {
        varint(attempt.retry);
        varint(attempt.repeatEachIndex);
        u8(bitmask(ISOLATION_FLAGS, attempt.flags, "isolation"));
      }
      indexList(member.producers);
      indexList(member.effects.writes);
      indexList(member.effects.reads);
      u8(member.landedOnRecorded ? 1 : 0);
    }
  }
  if (needs === 3) {
    const position = new Map(members.map((member, i) => [member.run, i]));
    const runList = (runs, what) => {
      const positions = runs.map((run2) => {
        const at = position.get(run2);
        if (at === void 0) fail(`${what}: run ${run2} isn't a member`);
        return at;
      });
      gaps(ascending(positions, (a, b) => a - b, `${what} run`));
    };
    indexList(value.inventory);
    runList(value.contracts, "contracts");
    const invocations = value.invocations.map((invocation) => {
      if (invocation.runs.length === 0) fail("an invocation with no runs");
      return { invocation, first: invocation.runs.reduce((low, run2) => Math.min(low, position.get(run2) ?? -1), Number.POSITIVE_INFINITY) };
    });
    invocations.sort((a, b) => a.first - b.first);
    varint(invocations.length);
    const seen = /* @__PURE__ */ new Set();
    for (const { invocation } of invocations) {
      for (const run2 of invocation.runs) {
        if (seen.has(run2)) fail(`invocation: run ${run2} in two invocations`);
        seen.add(run2);
      }
      runList(invocation.runs, "invocation");
      indexList(invocation.excess);
      u8(invocation.servedUnexplained ? 1 : 0);
    }
    const { cause, run, file } = value.qualification;
    if (cause === null) {
      if (run !== null || file !== null) fail("qualification: a qualified recording names a run or a file");
      u8(0);
    } else {
      const code = QUALIFICATION_CAUSES.indexOf(cause);
      if (code < 0) fail(`qualification: unknown cause ${cause}`);
      u8(code + 1);
    }
    if (run === null) varint(0);
    else {
      const at = position.get(run);
      if (at === void 0) fail(`qualification: run ${run} isn't a member`);
      varint(at + 1);
    }
    varint(file === null ? 0 : indexOf.get(file) + 1);
  }
  return new Uint8Array(bytes);
}

// src/three-sets.ts
var import_node_crypto5 = require("node:crypto");

// src/evidence/hash.ts
var import_node_crypto4 = require("node:crypto");
var ROUTE_ENCODER_VERSION = 1;
var KEY_BYTES = 32;
var ID_HEX = 32;
var SEGMENT_HEX = 16;
var KINDS = /* @__PURE__ */ new Set(["fn", "file", "css", "out", "store"]);
function parseProjectKey(text4) {
  if (typeof text4 !== "string") return null;
  if (/^[0-9a-f]{64}$/.test(text4)) return Buffer.from(text4, "hex");
  if (!/^[A-Za-z0-9_-]+$/.test(text4)) return null;
  const key = Buffer.from(text4, "base64url");
  return key.length === KEY_BYTES && key.toString("base64url") === text4 ? key : null;
}
function keyedId(key, kind, value) {
  return (0, import_node_crypto4.createHmac)("sha256", key).update(`${kind}\0${value}`).digest("hex").slice(0, ID_HEX);
}
function segmentId(key, segment) {
  return (0, import_node_crypto4.createHmac)("sha256", key).update(`route-segment\0${segment}`).digest("hex").slice(0, SEGMENT_HEX);
}
function tokenOf(key, plain2) {
  const table = /^(table:[rw]):(.+)$/s.exec(plain2);
  if (table) return `${table[1]}:${keyedId(key, "table", table[2])}`;
  const colon = plain2.indexOf(":");
  const kind = plain2.slice(0, colon);
  const rest = plain2.slice(colon + 1);
  if (kind === "route") return `route:${encodeMatcher(key, rest)}`;
  if (colon < 1 || !KINDS.has(kind)) throw new Error(`No token kind for ${kind || "an unnamed key"}`);
  return `${kind}:${keyedId(key, kind, rest)}`;
}
function identityToken(key, identity2) {
  return `test:${keyedId(key, "test", JSON.stringify([identity2.path, identity2.titlePath, identity2.project, identity2.repeat]))}`;
}
function pathToken(key, path31) {
  return `route:${encodePath(key, path31)}`;
}
function segmentsOf(route) {
  return route.split("/").map((raw) => raw.split(";", 1)[0]).filter((segment) => segment !== "").map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return ":id";
    }
  });
}
function encodeMatcher(key, route) {
  const out = segmentsOf(route).map((segment) => {
    if (segment === "*" || segment === "**" || segment === "*+") return segment;
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) return "**";
    if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return "*";
    if (segment.startsWith(":") || /^\[[^\]]+\]$/.test(segment)) return ":id";
    return segmentId(key, segment.toLowerCase());
  });
  return `/${out.join("/")}`;
}
function encodePath(key, path31) {
  const out = segmentsOf(path31).map((segment) => segment === ":id" ? segment : segmentId(key, segment.toLowerCase()));
  return `/${out.join("/")}`;
}
function evidenceTokens(key, evidence) {
  return [.../* @__PURE__ */ new Set([...evidence.keys.map((k) => tokenOf(key, k)), ...evidence.paths.map((p) => pathToken(key, p))])].sort();
}

// src/evidence/harness.ts
var NOT_HARNESS = /^(?:GITHUB_|RUNNER_|ACTIONS_|PEEPS_)|^CI$/;
function harnessEnvNames(extraEnv, referenced) {
  return [.../* @__PURE__ */ new Set([...extraEnv, ...referenced])].filter((name) => !NOT_HARNESS.test(name)).sort();
}
var byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== void 0);
    return `{${entries.sort(([a], [b]) => byText(a, b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
function harnessDigests(key, input2) {
  const of = (component, value) => ({ component, digest: keyedId(key, "harness", `${component}\0${canonical(value)}`).slice(0, 16) });
  const out = /* @__PURE__ */ new Map();
  out.set("app_start", of("app_start", input2.appStart));
  out.set(
    "environment",
    input2.env === "unreadable" ? { component: "environment", digest: null } : of("environment", [...new Set(input2.env.names)].sort(byText).map((name) => [name, input2.env === "unreadable" ? null : input2.env.values[name] ?? null]))
  );
  out.set(
    "fixtures",
    input2.fixtures === "unreadable" ? { component: "fixtures", digest: null } : of("fixtures", [...input2.fixtures].sort((a, b) => byText(a.file, b.file)).map((f) => [f.file, f.bytes]))
  );
  if (input2.projects)
    out.set(
      "project",
      of(
        "project",
        [...input2.projects].sort((a, b) => byText(a.name, b.name)).map((p) => ({ name: p.name, dependencies: [...p.dependencies ?? []].sort(byText), baseURL: p.use?.baseURL ?? null, extraHTTPHeaders: p.use?.extraHTTPHeaders ?? null }))
      )
    );
  out.set("matrix", of("matrix", input2.matrix));
  if (input2.workers !== void 0) out.set("workers", of("workers", input2.workers));
  if (input2.retries) out.set("retries", of("retries", [...input2.retries].sort((a, b) => byText(a.project, b.project)).map((r) => [r.project, r.retries])));
  return HARNESS_COMPONENTS.filter((c) => out.has(c)).map((c) => out.get(c));
}

// src/three-sets.ts
var THREE_SETS_LIMITS = {
  identities: 2e4,
  path: 600,
  titlePath: 2e3,
  /** Segments in one title path. */
  titleSegments: 50,
  /** One list, serialized, in UTF-8 bytes. */
  listBytes: 4 * 1024 * 1024,
  project: 200,
  repeat: 1e3,
  retries: 100
};
var MAX_BODY_BYTES = 8 * 1024 * 1024;
var TITLE_SEPARATOR = " \u203A ";
var identityKey = (identity2) => JSON.stringify([identity2.path, identity2.titlePath, identity2.project, identity2.repeat]);
var repoPath = (rootDir, file) => {
  const trimmed = rootDir.trim();
  const root = trimmed === "" || trimmed === "." || trimmed === "./" ? "" : trimmed.replace(/^\.\//, "").replace(/\/+$/, "");
  const rel = file.replace(/^\.\//, "");
  return root === "" ? rel : `${root}/${rel}`;
};
function inventoryOf(list2, rootDir) {
  const out = [];
  const seen = /* @__PURE__ */ new Map();
  const walk3 = (suite, titles, isFile) => {
    const here = isFile ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const identity2 = { path: repoPath(rootDir, spec.file), titlePath: [...here, spec.title], project: t.projectName ?? "" };
        const key = JSON.stringify([identity2.path, identity2.titlePath, identity2.project]);
        const repeat = seen.get(key) ?? 0;
        seen.set(key, repeat + 1);
        out.push({ ...identity2, repeat });
      }
    }
    for (const child of suite.suites ?? []) walk3(child, here, false);
  };
  for (const suite of list2.suites) walk3(suite, [], true);
  return out;
}
var TERMINAL_STATUSES = ["passed", "failed", "timedOut", "skipped", "interrupted"];
var EXPECTED_STATUSES = ["passed", "failed", "skipped"];
var FLAGS = ISOLATION_FLAGS;
var whole = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
var fits = (identity2) => typeof identity2 === "object" && identity2 !== null && typeof identity2.path === "string" && identity2.path.length >= 1 && identity2.path.length <= THREE_SETS_LIMITS.path && Array.isArray(identity2.titlePath) && identity2.titlePath.length <= THREE_SETS_LIMITS.titleSegments && identity2.titlePath.every((title) => typeof title === "string") && identity2.titlePath.reduce((n, title) => n + title.length, 0) <= THREE_SETS_LIMITS.titlePath && typeof identity2.project === "string" && identity2.project.length <= THREE_SETS_LIMITS.project && whole(identity2.repeat, THREE_SETS_LIMITS.repeat) && (!("retries" in identity2) || TERMINAL_STATUSES.includes(identity2.status) && EXPECTED_STATUSES.includes(identity2.expectedStatus) && whole(identity2.retries, THREE_SETS_LIMITS.retries));
function bounded(identities, keyOf = identityKey, fit = fits) {
  const why = identities.length > THREE_SETS_LIMITS.identities ? `${identities.length} identities, past ${THREE_SETS_LIMITS.identities}` : !identities.every(fit) ? "an identity past Peeps' bounds" : new Set(identities.map(keyOf)).size !== identities.length ? "an identity twice" : Buffer.byteLength(JSON.stringify(identities)) > THREE_SETS_LIMITS.listBytes ? `past ${THREE_SETS_LIMITS.listBytes} bytes` : null;
  if (why === null) return [...identities];
  console.log(`[peeps] not sending a list of ${identities.length} test(s): ${why}, so Peeps would read it as none`);
  return null;
}
function forBatch(identities, batches) {
  const owner = /* @__PURE__ */ new Map();
  for (const batch of batches) {
    for (const t of batch.tests) {
      const key = JSON.stringify([t.path, t.titlePath, t.pwProject]);
      if (!owner.get(key)?.includes(batch.batchId)) owner.set(key, [...owner.get(key) ?? [], batch.batchId]);
    }
  }
  const out = new Map(batches.map((b) => [b.batchId, []]));
  for (const identity2 of identities) {
    const owners = owner.get(JSON.stringify([identity2.path, identity2.titlePath.join(TITLE_SEPARATOR), identity2.project])) ?? batches.slice(0, 1).map((b) => b.batchId);
    for (const id of owners) out.get(id).push(identity2);
  }
  return out;
}
var asExpected = (identity2) => {
  const { status, expectedStatus } = identity2;
  return status === void 0 || status === (expectedStatus ?? "passed");
};
function mergeSets(parts) {
  if (parts.length === 0 || parts.some((part) => !Array.isArray(part))) return null;
  if (parts.some((part) => bounded(part) === null)) return null;
  const byKey = /* @__PURE__ */ new Map();
  for (const part of parts) {
    for (const identity2 of part) {
      const earlier = byKey.get(identityKey(identity2));
      if (!earlier || !asExpected(identity2) || asExpected(earlier)) byKey.set(identityKey(identity2), identity2);
    }
  }
  return bounded([...byKey.values()]);
}
var isolationFits = (entry) => fits(entry) && whole(entry.retry, THREE_SETS_LIMITS.retries) && Array.isArray(entry.flags) && entry.flags.every((flag2, at) => FLAGS.includes(flag2) && (at === 0 || FLAGS.indexOf(entry.flags[at - 1]) < FLAGS.indexOf(flag2)));
function boundedIsolation(entries) {
  return bounded(entries, (entry) => JSON.stringify([identityKey(entry), entry.retry]), isolationFits);
}
function withinWireCap(body, optional) {
  const out = { ...body };
  const dropped = [];
  for (const group of optional) {
    if (Buffer.byteLength(JSON.stringify(out)) <= MAX_BODY_BYTES) break;
    for (const key of group) {
      if (!(key in out)) continue;
      delete out[key];
      dropped.push(key);
    }
  }
  return { body: out, dropped };
}
function completionFields(batches, sets) {
  const effective = sets.effective ? forBatch(sets.effective, batches) : null;
  const terminals = sets.terminals ? forBatch(sets.terminals, batches) : null;
  const isolation = sets.isolation ? forBatch(sets.isolation, batches) : null;
  return new Map(
    batches.map((b) => [
      b.batchId,
      {
        ...effective ? { effective: effective.get(b.batchId) } : {},
        ...terminals ? { terminals: terminals.get(b.batchId) } : {},
        ...isolation ? { isolation: isolation.get(b.batchId) } : {}
      }
    ])
  );
}
function filterOf(config) {
  return config.shard && config.shard.total > 1 ? ["shard"] : [];
}
function legOf(input2) {
  const harness = input2.harness;
  if (!harness || harness.length === 0 || harness.some((p) => p.digests === null)) return null;
  const digests = [...harness].sort((a, b) => a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0).map((p) => [p.projectId, [...p.digests].map((d) => `${d.component}=${d.digest ?? ""}`).sort()]);
  const major = input2.node.replace(/^v/, "").split(".")[0] ?? "";
  const shard = input2.shard && input2.shard.total > 1 ? [[input2.shard.current, input2.shard.total]] : [];
  const entry = [...input2.matrix ? [["matrix", input2.matrix]] : [], ...input2.key ? [["key", input2.key]] : []];
  return (0, import_node_crypto5.createHash)("sha256").update(JSON.stringify(["leg", 1, input2.job, input2.platform, input2.arch, major, digests, ...shard, ...entry])).digest("hex");
}
function matrixLegOf(env) {
  const read = (name) => (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
  const hash = (value) => (0, import_node_crypto5.createHash)("sha256").update(value).digest("hex");
  const matrixText = read("leg-matrix");
  let matrixValue = null;
  try {
    matrixValue = matrixText ? JSON.parse(matrixText) : null;
  } catch {
    return { parts: {}, ambiguous: "a matrix the action couldn't read; give it a leg-key" };
  }
  const isEmpty = matrixValue === null || typeof matrixValue === "object" && !Array.isArray(matrixValue) && Object.keys(matrixValue).length === 0;
  const key = read("leg-key");
  const parts = { ...isEmpty ? {} : { matrix: hash(canonical(matrixValue)) }, ...key ? { key: hash(key) } : {} };
  if (key) return { parts, ambiguous: null };
  const total = Number(read("leg-job-total"));
  if (!parts.matrix && Number.isFinite(total) && total > 1) return { parts, ambiguous: "a matrix job whose matrix didn't reach the action; give it a leg-key" };
  const fileOf = (ref2) => ref2.replace(/@.*$/, "").toLowerCase();
  const ref = read("leg-workflow-ref");
  const runRef = (env.GITHUB_WORKFLOW_REF ?? "").trim();
  if (!runRef) return { parts, ambiguous: null };
  if (!ref) return { parts, ambiguous: "a job whose workflow file the runner didn't name (GitHub Enterprise Server, or an older runner), so a called workflow can't be told apart; give it a leg-key" };
  if (fileOf(ref) !== fileOf(runRef)) return { parts, ambiguous: "a job in a called workflow, whose caller may be a matrix; give it a leg-key" };
  return { parts, ambiguous: null };
}
var LEG_INPUTS = ["INPUT_LEG-MATRIX", "INPUT_LEG-JOB-TOTAL", "INPUT_LEG-WORKFLOW-REF", "INPUT_LEG-KEY"];
function takeMatrixLeg(env) {
  const leg = matrixLegOf(env);
  for (const name of LEG_INPUTS) delete env[name];
  return leg;
}
function legGate(negotiated, ambiguous, log) {
  if (ambiguous && negotiated.collect?.some((c) => c.codecVersion >= 3)) log(`recording at version 2 for verified selection because this job's leg can't be told apart: ${ambiguous}`);
  return capForLeg(negotiated, ambiguous);
}
function namedLegCodec(codecVersion, leg) {
  if (codecVersion < 3 || leg) return { codecVersion, log: null };
  return { codecVersion: 2, log: "recording at version 2 for verified selection because this job's leg couldn't be named (a project's harness wasn't read, or no fingerprint went up)" };
}
function capForLeg(negotiated, ambiguous) {
  if (!ambiguous || !negotiated.collect) return negotiated;
  return { ...negotiated, collect: negotiated.collect.map((c) => ({ ...c, codecVersion: Math.min(c.codecVersion, 2) })) };
}
function announceSetsOf(input2) {
  if (input2.codecVersion < 3 || !input2.whole) return {};
  const inventory = bounded(inventoryOf(input2.whole, input2.rootDir));
  if (!inventory) return {};
  return { inventory, filter: filterOf(input2.list.config), ...input2.leg ? { leg: input2.leg } : {} };
}
var SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
async function testedTreeSha(git, sha) {
  if (!SHA.test(sha)) return null;
  try {
    const tree = (await git("rev-parse", "--verify", "--quiet", `${sha}^{tree}`)).trim();
    return SHA.test(tree) ? tree : null;
  } catch {
    return null;
  }
}

// src/evidence/server/closure-sets.ts
function closureSetsOf(closures) {
  const groups = [];
  const groupOf = /* @__PURE__ */ new Map();
  closures.forEach((closure, route) => {
    const touched = /* @__PURE__ */ new Map();
    const fresh = [];
    for (const id of new Set(closure)) {
      const g = groupOf.get(id);
      if (g === void 0) fresh.push(id);
      else {
        let list2 = touched.get(g);
        if (!list2) touched.set(g, list2 = []);
        list2.push(id);
      }
    }
    for (const [g, ids] of touched) {
      const group = groups[g];
      if (ids.length === group.ids.size) group.routes.push(route);
      else {
        const at = groups.push({ ids: new Set(ids), routes: [...group.routes, route] }) - 1;
        for (const id of ids) {
          group.ids.delete(id);
          groupOf.set(id, at);
        }
      }
    }
    if (fresh.length > 0) {
      const at = groups.push({ ids: new Set(fresh), routes: [route] }) - 1;
      for (const id of fresh) groupOf.set(id, at);
    }
  });
  const sets = [];
  const byRoute = closures.map(() => []);
  for (const { ids, routes } of groups) {
    if (ids.size === 0) continue;
    const at = sets.push([...ids].sort()) - 1;
    for (const route of routes) byRoute[route].push(at);
  }
  return { sets, byRoute };
}

// src/evidence/enrich-wire.ts
function unfactor(factored) {
  const { sets, routes, ...rest } = factored;
  return { ...rest, routes: routes.map((r) => ({ ...r, closure: r.closure.flatMap((at) => sets[at] ?? []) })) };
}
var referencesOf = (factored) => factored.routes.reduce((n, r) => n + r.closure.length, 0);

// src/evidence/closed-world.ts
var MAX_DEPTH = 4;
var SHELL = /[|&;<>()$`\\'"*?[\]{}~!#\n\r]/;
var ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=[^\s]*$/;
var NODE_ASSIGNMENT = /^(?:NODE_OPTIONS|NODE_PATH|LD_PRELOAD)=|--(?:require|import|loader|conditions)\b/;
var PRELOAD = /^(?:-r|-C|--require|--import|--loader|--experimental-loader|--conditions)(?:=|$)/;
var NPX_PASSIVE = /* @__PURE__ */ new Set(["--no-install", "--yes", "-y", "--no", "--quiet", "-q", "--prefer-offline", "--prefer-online"]);
var STANDALONE = /^(?:\.\/)?(?:[\w@.-]+\/)*\.next\/standalone\/server\.js$/;
function kindOf2(command, scripts, depth) {
  if (depth > MAX_DEPTH) return null;
  const parts = command.trim().split("&&").map((part) => part.trim());
  if (parts.some((part) => part === "" || SHELL.test(part))) return null;
  const kinds = parts.map((part) => simpleKind(part.split(/\s+/), scripts, depth));
  if (kinds.slice(0, -1).some((kind) => kind !== "build")) return null;
  return kinds[kinds.length - 1];
}
function simpleKind(words, scripts, depth) {
  let rest = words;
  while (rest.length > 0 && ENV_ASSIGNMENT.test(rest[0])) {
    if (NODE_ASSIGNMENT.test(rest[0])) return null;
    rest = rest.slice(1);
  }
  const [head, ...args] = rest;
  if (head === void 0) return null;
  if (head === "npx") {
    const at = args.findIndex((word) => !word.startsWith("-"));
    if (at < 0 || args.slice(0, at).some((flag2) => !NPX_PASSIVE.has(flag2))) return null;
    return simpleKind(args.slice(at), scripts, depth);
  }
  if (head === "next") return args[0] === "start" || args[0] === "dev" ? "server" : args[0] === "build" ? "build" : null;
  if (head === "node") return args.length >= 1 && STANDALONE.test(args[0]) && !args[0].split("/").includes("..") ? "server" : null;
  if (["npm", "pnpm", "yarn", "bun"].includes(head) && args.some((word) => word.startsWith("-"))) return null;
  let name;
  if (head === "npm") name = args[0] === "start" ? "start" : args[0] === "run" || args[0] === "run-script" ? args[1] : void 0;
  else if (head === "pnpm" || head === "yarn" || head === "bun") name = args[0] === "run" ? args[1] : head === "bun" || args[0] === "workspace" ? void 0 : args[0];
  if (name === void 0 || scripts === null) return null;
  if (Object.hasOwn(scripts, `pre${name}`) || Object.hasOwn(scripts, `post${name}`)) return null;
  const script = Object.hasOwn(scripts, name) ? scripts[name] : void 0;
  return typeof script === "string" ? kindOf2(script, scripts, depth + 1) : null;
}
function preloaded(env) {
  if (!env) return false;
  if ((env.NODE_PATH ?? "") !== "" || (env.LD_PRELOAD ?? "") !== "") return true;
  return (env.NODE_OPTIONS ?? "").split(/\s+/).some((word) => PRELOAD.test(word));
}
function closedWorld(input2) {
  if (input2.start === null || input2.admission.includes("middleware") || input2.admission.includes("proxy")) return false;
  if (preloaded(input2.env)) return false;
  return kindOf2(input2.start, input2.scripts, 0) === "server";
}

// src/reach/adapters/hosts.ts
function hostsOf(urls) {
  const out = /* @__PURE__ */ new Set();
  for (const url of urls) {
    try {
      const host = new URL(url).host.toLowerCase();
      if (host !== "") out.add(host);
    } catch {
    }
  }
  return out;
}

// src/evidence/fingerprint/wire.ts
function toWire(fingerprint) {
  return {
    entities: [...fingerprint.entities],
    files: [...fingerprint.files],
    global: fingerprint.global,
    scripts: [...fingerprint.scripts],
    sheets: [...fingerprint.sheets]
  };
}
function fromWire(wire) {
  return {
    entities: new Map(wire.entities),
    files: new Map(wire.files),
    global: wire.global,
    scripts: new Map(wire.scripts),
    sheets: new Map(wire.sheets)
  };
}

// src/evidence/port.ts
var sortedUnique = (values) => [...new Set(values)].sort();
function unionEvidence(parts) {
  const partial2 = sortedUnique(parts.flatMap((p) => p.partial));
  const layers = new Set(parts.filter((p) => p.partial.length > 0).flatMap((p) => p.layers ?? LAYERS));
  return {
    keys: sortedUnique(parts.flatMap((p) => p.keys)),
    paths: sortedUnique(parts.flatMap((p) => p.paths)),
    partial: partial2,
    ...partial2.length > 0 ? { layers: LAYERS.filter((layer) => layers.has(layer)) } : {},
    reasons: sortedUnique(parts.flatMap((p) => p.reasons))
  };
}

// src/evidence/recording.ts
var VALUE_HEX = 16;
function layerOf(plain2) {
  if (plain2.startsWith("fn:browser:") || plain2.startsWith("css:")) return "browser";
  if (plain2.startsWith("out:")) return "build";
  return "server";
}
function fingerprintV3(fingerprint, key, input2) {
  const states = input2.closures.routes.map((route) => input2.states.get(route.id));
  if (states.some((state) => state === void 0)) return null;
  const records = new Set(input2.closures.routes.map((route) => route.id));
  if (input2.closures.admission.length === 0 && [...fingerprint.entities.keys()].some((id) => id.startsWith("route:") && !records.has(id))) return null;
  const keyed = (ids) => ids.map((id) => tokenOf(key, id));
  const extra = new Map(input2.extraEntities ?? []);
  const named3 = /* @__PURE__ */ new Set([...fingerprint.entities.keys(), ...[...fingerprint.files.values()].map((f) => `file:${f}`), ...extra.keys()]);
  const { sets, byRoute } = closureSetsOf(input2.closures.routes.map((route) => keyed(route.closure.filter((id) => named3.has(id)))));
  const routes = input2.closures.routes.map((route, i) => ({
    id: tokenOf(key, route.id),
    closure: byRoute[i],
    outputs: keyed(route.outputs.filter((id) => fingerprint.entities.has(id))),
    // A consumer is another route record (Peeps' check).
    consumers: keyed(route.consumers.filter((id) => records.has(id))),
    // A navigation's target is another route record too.
    navigates: keyed(route.navigates.filter((id) => records.has(id))),
    flags: [...route.flags],
    stores: states[i].stores.map((store) => ({ id: tokenOf(key, store.id), access: store.access })),
    guards: [...states[i].guards]
  }));
  return {
    closureSets: sets,
    routes,
    admission: [...input2.closures.admission],
    closureBudgetExceeded: input2.closures.closureBudgetExceeded,
    harness: input2.harness.map((h) => ({ ...h })),
    // Middleware or a proxy runs before every route: never a closed world, whatever the caller says.
    closedWorld: input2.closedWorld && !input2.closures.admission.includes("middleware") && !input2.closures.admission.includes("proxy")
  };
}
function fingerprintRecording(fingerprint, key, v3) {
  const entities = [];
  for (const [plain2, values] of fingerprint.entities) {
    const source = fingerprint.files.get(plain2);
    entities.push({
      id: tokenOf(key, plain2),
      file: source === void 0 ? null : tokenOf(key, `file:${source}`),
      layer: layerOf(plain2),
      valueHash: keyedId(key, "value", values).slice(0, VALUE_HEX)
    });
  }
  const global = fingerprint.global.filter((plain2) => fingerprint.entities.has(plain2)).map((plain2) => tokenOf(key, plain2));
  const sections = v3 ? fingerprintV3(fingerprint, key, v3) : null;
  if (sections && v3?.extraEntities) {
    for (const [plain2, hash] of v3.extraEntities) if (!fingerprint.entities.has(plain2)) entities.push({ id: tokenOf(key, plain2), file: null, layer: "server", valueHash: keyedId(key, "value", hash).slice(0, VALUE_HEX) });
  }
  return { kind: "fingerprint", entities, global, ...sections ?? {} };
}
function footprintsV3(key, members, input2) {
  const { inventory, contracts, invocations, qualification } = input2;
  if (!inventory || !contracts || !invocations || !qualification) return null;
  const route = (r) => tokenOf(key, `route:${r}`);
  const out = [];
  for (const member of members) {
    const bound = input2.bounds.get(member.run);
    const producers = input2.producers.get(member.run);
    const effects = input2.effects.get(member.run);
    const isolation = input2.isolation.get(member.run);
    if (!bound || !producers || !effects || !isolation || member.partialLayers === void 0) return null;
    out.push({
      ...member,
      bound: bound.state === "verified" ? { state: "verified", routes: bound.routes.map(route) } : bound,
      isolation: isolation.map((a) => ({ ...a, flags: [...a.flags] })),
      producers: producers.map((f) => tokenOf(key, f)),
      effects: { writes: effects.writes.map((s2) => tokenOf(key, s2)), reads: effects.reads.map((s2) => tokenOf(key, s2)) },
      landedOnRecorded: input2.landed.get(member.run) === true
    });
  }
  return {
    members: out,
    extra: {
      inventory: inventory.map((identity2) => identityToken(key, identity2)),
      contracts: [...contracts],
      invocations: invocations.map((i) => ({ runs: [...i.runs], excess: i.excess.map(route), servedUnexplained: i.servedUnexplained })),
      qualification: { cause: qualification.cause, run: qualification.run, file: qualification.file === null ? null : tokenOf(key, qualification.file) }
    }
  };
}
function footprintsRecording(key, input2) {
  const members = input2.members.map(({ run, attempts, evidence }) => {
    const layered = (input2.codecVersion ?? 1) >= 2;
    if (evidence.length === 0) return { run, attempts, partial: [...input2.measured], ...layered && input2.measured.length > 0 ? { partialLayers: [...LAYERS] } : layered ? { partialLayers: [] } : {}, tokens: [] };
    const union = unionEvidence(evidence);
    return { run, attempts, partial: union.partial, ...layered ? { partialLayers: union.layers ?? [] } : {}, tokens: evidenceTokens(key, union) };
  });
  const universe = { layers: input2.layers, measured: input2.measured, loadedFiles: (input2.loadedFiles ?? []).map((f) => tokenOf(key, f)), ambient: (input2.ambient ?? []).map((k) => tokenOf(key, k)) };
  const v3 = input2.v3 ? footprintsV3(key, members, input2.v3) : null;
  if (v3) return { kind: "footprints", browser: input2.browser ?? null, universe, members: v3.members, ...v3.extra };
  return { kind: "footprints", browser: input2.browser ?? null, universe, members };
}

// src/evidence/upload.ts
var import_node_crypto6 = require("node:crypto");
var import_node_zlib = require("node:zlib");
var FINGERPRINT_PATH = "/api/v1/ci/impact/fingerprint";
var evidencePath = (batchId) => `/api/v1/ci/batches/${encodeURIComponent(batchId)}/evidence`;
var UPLOAD_TIMEOUT_MS = 3e4;
var MAX_BLOB_BYTES = 8 * 1024 * 1024;
var MAX_MEMBERS = 16e3;
var PROTOCOL_VERSION = 2;
function peepsTransport(peepsUrl, token) {
  const send = async (path31, body, contentType, timeoutMs) => {
    const response = await fetch(`${peepsUrl}${path31}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await token()}`, "Content-Type": contentType, Accept: "application/json", "User-Agent": "peeps-action/0.1" },
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text4 = await response.text();
    if (!response.ok) throw new Error(`Peeps ${path31.split("?")[0]} \u2192 ${response.status}`);
    return text4 ? JSON.parse(text4) : {};
  };
  return {
    postBytes: (path31, bytes, timeoutMs) => send(path31, new Uint8Array(bytes), "application/octet-stream", timeoutMs),
    postJson: (path31, body, timeoutMs) => send(path31, JSON.stringify(body), "application/json", timeoutMs)
  };
}
var say = (message) => console.log(`[peeps] ${message}`);
async function uploadFingerprint(transport, input2, log = say) {
  try {
    const payload = encodePayload(input2.blob, input2.codecVersion, input2.writer);
    const digest = (0, import_node_crypto6.createHash)("sha256").update(payload).digest("hex");
    const bytes = (0, import_node_zlib.gzipSync)(payload);
    if (bytes.length > MAX_BLOB_BYTES) throw new Error(`the fingerprint is ${bytes.length} bytes, over ${MAX_BLOB_BYTES}`);
    const query = new URLSearchParams({ projectId: input2.projectId, protocolVersion: String(PROTOCOL_VERSION), binding: input2.binding, keyVersion: input2.keyVersion, digest });
    if (/^[0-9a-f]{40}$/.test(input2.base)) query.set("base", input2.base);
    if (input2.leg.length >= 1 && input2.leg.length <= 100 && !/[\u0000-\u001f\u007f]/.test(input2.leg)) query.set("leg", input2.leg);
    const answer = await transport.postBytes(`${FINGERPRINT_PATH}?${query}`, bytes, UPLOAD_TIMEOUT_MS);
    if (typeof answer?.uploadId !== "string" || answer.uploadId === "" || answer.uploadId.length > 64) throw new Error("Peeps gave no upload id");
    if (answer.digest !== void 0 && answer.digest !== digest) throw new Error("Peeps read other bytes than were sent");
    return { uploadId: answer.uploadId, digest };
  } catch (error) {
    log(`not recording what this job's tests ran: the build's fingerprint didn't upload (${String(error).slice(0, 300)})`);
    return null;
  }
}
async function uploadEvidence(transport, input2, log = say) {
  try {
    if (input2.members.length > MAX_MEMBERS) throw new Error(`${input2.members.length} tests, over ${MAX_MEMBERS}`);
    const writer = input2.writer ?? RECORDING_CODEC_VERSION;
    const negotiated = Math.min(input2.codecVersion ?? 1, writer);
    const recording = (v3) => footprintsRecording(input2.key, { layers: input2.layers, measured: input2.measured, loadedFiles: input2.loadedFiles, ambient: input2.ambient, browser: input2.browser, members: input2.members, codecVersion: input2.codecVersion, ...v3 && input2.v3 && negotiated >= 3 ? { v3: input2.v3 } : {} });
    let payload;
    try {
      payload = encodePayload(recording(true), input2.codecVersion, writer);
    } catch (error) {
      if (!input2.v3 || negotiated < 3) throw error;
      log(`recording these footprints as version 2: their version 3 parts don't hold together (${String(error).slice(0, 200)})`);
      payload = encodePayload(recording(false), input2.codecVersion, writer);
    }
    const bytes = (0, import_node_zlib.gzipSync)(payload);
    if (bytes.length > MAX_BLOB_BYTES) throw new Error(`the footprints are ${bytes.length} bytes, over ${MAX_BLOB_BYTES}`);
    await transport.postBytes(`${evidencePath(input2.batchId)}?protocolVersion=${PROTOCOL_VERSION}`, bytes, UPLOAD_TIMEOUT_MS);
    return true;
  } catch (error) {
    log(`not recording what this job's tests ran: the footprints didn't upload (${String(error).slice(0, 300)})`);
    return false;
  }
}

// src/evidence/job.ts
var toolchain = (codecVersion = RECORDING_CODEC_VERSION) => `peeps-action@${ACTION_VERSION}/codec${codecVersion}/routes${ROUTE_ENCODER_VERSION}`;
function ownHostsOf(harness) {
  if (!harness) return [];
  return [...hostsOf([...harness.appStart ? [harness.appStart.readyUrl] : [], ...(harness.projects ?? []).flatMap((p) => p.use?.baseURL === void 0 ? [] : [p.use.baseURL])])];
}
function harnessInputOf(job, enriched, read) {
  const sources = enriched.harness;
  let fixtures = "unreadable";
  if (sources && !sources.unreadable && !job.hooksUnreadable) {
    try {
      fixtures = sources.fixtures.map((file) => ({ file, bytes: read(file) }));
    } catch {
      fixtures = "unreadable";
    }
  }
  const env = sources && !sources.unreadable ? { names: harnessEnvNames(job.extraEnv, [...sources.envNames, ...enriched.envNames]), values: job.env } : "unreadable";
  return { appStart: job.appStart, env, fixtures, projects: job.projects, matrix: job.matrix, workers: job.workers, retries: job.retries };
}
function realOf(file) {
  try {
    return (0, import_node_fs3.realpathSync)(file);
  } catch {
    const parent = import_node_path8.default.dirname(file);
    return parent === file ? file : import_node_path8.default.join(realOf(parent), import_node_path8.default.basename(file));
  }
}
var FINGERPRINT_BUDGET_MS = 9e4;
var ENRICH_BUDGET_MS = 6e4;
async function scannerFingerprint(nextDir, sourcePrefix) {
  const answer = await runBundled(import_node_path8.default.join(__dirname, "reach.js"), { kind: "fingerprint", root: nextDir, nextDir, sourcePrefix }, FINGERPRINT_BUDGET_MS);
  return answer && answer !== "timeout" ? fromWire(answer) : null;
}
async function scannerEnrich(nextDir, sourcePrefix, fingerprint, extras) {
  const scratch = await (0, import_promises6.mkdtemp)(import_node_path8.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os3.tmpdir)(), "peeps-enrich-"));
  try {
    const fingerprintFile = import_node_path8.default.join(scratch, "fingerprint.json");
    await (0, import_promises6.writeFile)(fingerprintFile, JSON.stringify(toWire(fingerprint)), { mode: 384 });
    const answer = await runBundled(import_node_path8.default.join(__dirname, "reach.js"), { kind: "enrich", root: nextDir, nextDir, sourcePrefix, fingerprintFile, ...extras }, ENRICH_BUDGET_MS);
    return answer && answer !== "timeout" ? answer : null;
  } finally {
    await (0, import_promises6.rm)(scratch, { recursive: true, force: true }).catch(() => void 0);
  }
}
var say2 = (line) => console.log(`[peeps] ${line}`);
function statesOf(routes) {
  return new Map((routes.states ?? []).map(({ route, stores, guards }) => [route, { stores, guards }]));
}
function packageScripts(appDir) {
  try {
    const scripts = JSON.parse((0, import_node_fs3.readFileSync)(import_node_path8.default.join(appDir, "package.json"), "utf8")).scripts;
    if (scripts === void 0) return {};
    if (typeof scripts !== "object" || scripts === null) return null;
    return Object.fromEntries(Object.entries(scripts).filter((entry) => typeof entry[1] === "string"));
  } catch {
    return null;
  }
}
async function prepareImpact(input2, log = say2) {
  const asked = input2.collect.filter((c) => c.fingerprint);
  if (asked.length === 0) return null;
  const nextDir = import_node_path8.default.join(input2.appDir, ".next");
  if (!(0, import_node_fs3.existsSync)(import_node_path8.default.join(nextDir, "BUILD_ID"))) {
    log("not recording what this job's tests ran: no Next build in the working directory to fingerprint");
    return null;
  }
  let base;
  let sourcePrefix;
  try {
    const { git } = input2.repository;
    if ((await git("rev-parse", "HEAD")).trim() !== input2.sha) throw new Error("not the job's commit");
    const root = (0, import_node_fs3.realpathSync)((await git("rev-parse", "--show-toplevel")).trim());
    sourcePrefix = import_node_path8.default.relative(root, (0, import_node_fs3.realpathSync)(input2.appDir)).split(import_node_path8.default.sep).join("/");
    if (input2.eventName === "pull_request") {
      await git("rev-parse", "--verify", "--quiet", "HEAD^2");
      base = (await git("rev-parse", "--verify", "--quiet", "HEAD^1")).trim();
    } else {
      base = "";
    }
  } catch {
    log("not recording what this job's tests ran: the checkout isn't the job's commit, or a pull request's isn't GitHub's merge");
    return null;
  }
  let fingerprint;
  try {
    fingerprint = await (input2.fingerprint ?? scannerFingerprint)(nextDir, sourcePrefix);
    if (!fingerprint) throw new Error("no answer in time");
  } catch (error) {
    log(`not recording what this job's tests ran: the build couldn't be fingerprinted (${String(error).slice(0, 300)})`);
    return null;
  }
  const writer = input2.writer ?? RECORDING_CODEC_VERSION;
  const v3Wanted = asked.some((c) => Math.min(c.codecVersion, writer) >= 3);
  let enriched = null;
  let repoRootAbs = "";
  if (v3Wanted) {
    const started = Date.now();
    try {
      const repoRoot = (0, import_node_fs3.realpathSync)((await input2.repository.git("rev-parse", "--show-toplevel")).trim());
      repoRootAbs = repoRoot;
      const rel = (file) => import_node_path8.default.relative(repoRoot, realOf(file)).split(import_node_path8.default.sep).join("/");
      const suite = input2.harness ? { config: input2.harness.suite.config === null ? null : rel(input2.harness.suite.config), specs: input2.harness.suite.specs.map(rel), globalSetups: input2.harness.suite.globalSetups.map(rel) } : void 0;
      enriched = await (input2.enrich ?? scannerEnrich)(nextDir, sourcePrefix, fingerprint, { repoRoot, ...suite ? { suite } : {}, ownHosts: ownHostsOf(input2.harness) });
    } catch {
      enriched = null;
    }
    if (!enriched) log(`route evidence: couldn't be read in time, so this fingerprint stays at version 1 (${Date.now() - started} ms)`);
    else {
      const c = enriched.closures;
      const result = c.admission.includes("middleware") || c.admission.includes("proxy") ? ` (${c.admission.join(", ")}: no closures)` : c.closureBudgetExceeded ? " (over budget: no closures)" : c.admission.length > 0 ? ` (admission: ${c.admission.join(", ")})` : "";
      log(`route evidence: ${c.routes.length} route(s), ${c.sets.length} closure set(s), ${referencesOf(c)} reference(s), ${enriched.ms} ms${result}`);
      if (c.unplaced.length > 0) log(`${c.unplaced.length} route(s) Peeps can't place, such as ${c.unplaced[0]}`);
      if (enriched.wholeEnv.length > 0) log(`the app's server code reads the environment whole or by a computed name in ${enriched.wholeEnv.length} file(s), such as ${enriched.wholeEnv[0]}: those reads aren't bound`);
      if (enriched.states === null) log("route states: none read, route mode is refused");
      else if (enriched.states) log(`route states: ${enriched.states.length} route(s), ${enriched.states.filter((s2) => s2.stores.length > 0).length} with stores, ${enriched.states.filter((s2) => s2.guards.length > 0).length} with guards, ${enriched.statesMs} ms`);
      if (enriched.harness?.dynamic.length) log(`the suite's config reads the environment whole or by a computed name in ${enriched.harness.dynamic.length} file(s), such as ${enriched.harness.dynamic[0]}: those reads aren't bound`);
    }
  }
  const harnessInput = input2.harness && enriched ? { ...harnessInputOf(input2.harness, enriched, (file) => (0, import_node_fs3.readFileSync)(import_node_path8.default.join(repoRootAbs, ...file.split("/")), "utf8")), matrix: { ...input2.harness.matrix, leg: input2.leg } } : null;
  if (harnessInput) {
    const omitted = ["projects", "workers", "retries"].filter((k) => harnessInput[k] === void 0);
    if (omitted.length > 0) log(`the harness leaves out what the --list didn't say: ${omitted.join(", ")}`);
  }
  const closures = enriched ? unfactor(enriched.closures) : null;
  const digests = new Map(asked.map((collect) => [collect.projectId, harnessInput ? harnessDigests(collect.key, harnessInput) : null]));
  const leg = input2.legParts ? legOf({ ...input2.legParts, harness: asked.map((collect) => ({ projectId: collect.projectId, digests: digests.get(collect.projectId) ?? null })) }) : null;
  const unnamed = leg === null && asked.some((c) => Math.min(c.codecVersion, writer) >= 3);
  if (unnamed) log("recording at version 2 for verified selection because this job's leg couldn't be named (a project's harness wasn't read)");
  const serving = input2.harness?.appStart ? { start: input2.harness.appStart.start, dir: input2.appDir } : input2.harness?.webServer ? { start: input2.harness.webServer, dir: input2.harness.webServerDir ?? null } : null;
  const world = closures !== null && closedWorld({ start: serving?.start ?? null, scripts: serving?.dir ? packageScripts(serving.dir) : null, admission: closures.admission, env: input2.harness?.env ?? null });
  if (closures) log(`route evidence: ${world ? "Next itself serves the app (a closed world)" : "not proven that Next itself serves the app, so no closed world"}`);
  const projects = [];
  for (const asks of asked) {
    const collect = unnamed ? { ...asks, codecVersion: Math.min(asks.codecVersion, 2) } : asks;
    let blob = fingerprintRecording(fingerprint, collect.key);
    const harness = digests.get(collect.projectId) ?? null;
    const codecVersion = Math.min(collect.codecVersion, writer);
    const states = input2.states ?? (enriched?.states ? () => statesOf(enriched) : void 0);
    if (closures && enriched && harness && states && codecVersion >= 3) {
      const v3 = fingerprintRecording(fingerprint, collect.key, { closures, states: states(closures), harness, extraEntities: enriched.traceOnly, closedWorld: world });
      try {
        if (!("routes" in v3)) log("route evidence: a route has no closure or state, so this fingerprint goes up as version 1");
        else if ((0, import_node_zlib2.gzipSync)(encodePayload(v3, codecVersion, writer)).length <= MAX_BLOB_BYTES) blob = v3;
        else log("route evidence: the version 3 fingerprint is over the upload cap, so it goes up as version 1");
      } catch (error) {
        log(`route evidence: the version 3 fingerprint couldn't be encoded (${String(error).slice(0, 200)}), so it goes up as version 1`);
      }
    }
    const label = codecVersion >= 3 && leg ? leg : input2.leg;
    const receipt = await uploadFingerprint(input2.transport, { blob, projectId: collect.projectId, base, leg: label, keyVersion: collect.keyVersion, binding: toolchain(collect.codecVersion), codecVersion: collect.codecVersion, writer }, log);
    if (receipt) projects.push({ projectId: collect.projectId, collect, receipt, harness });
  }
  return projects.length > 0 ? { fingerprint, projects, states: enriched?.states ?? null, leg } : null;
}

// src/evidence/server/static-path.ts
function isBuildStatic(path31, basePath) {
  const base = basePath && basePath !== "/" ? basePath.replace(/\/+$/, "") : "";
  const bare = base && path31.startsWith(`${base}/`) ? path31.slice(base.length) : base ? null : path31;
  return bare !== null && bare.startsWith("/_next/static/") && bare.length > "/_next/static/".length;
}

// src/reach/match.ts
function surfaceMeetsPath(surface, path31) {
  const want = segments(surface);
  const have = segments(path31);
  if (want.includes(MANY)) return manyMeet(want, have);
  for (let i = 0; i < want.length; i++) {
    const segment = want[i];
    if (segment === "**") return true;
    if (segment === "*") return i < have.length;
    if (i >= have.length) return false;
    if (segment.startsWith(":") || have[i] === ":id") continue;
    const wanted = readable(segment);
    const had = readable(have[i]);
    if (wanted !== null && had !== null && wanted !== had) return false;
  }
  return want.length === have.length;
}
function segments(path31) {
  return path31.split("/").map((segment) => segment.split(";")[0]).filter((segment) => segment !== "");
}
function readable(segment) {
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return null;
  }
}
var MANY = "*+";
function segmentMeets(segment, had) {
  if (segment.startsWith(":") || had === ":id") return true;
  const wanted = readable(segment);
  const read = readable(had);
  return wanted === null || read === null || wanted === read;
}
function manyMeet(want, have) {
  const memo = /* @__PURE__ */ new Map();
  const meet = (i, j) => {
    const key = i * (have.length + 1) + j;
    const held = memo.get(key);
    if (held !== void 0) return held;
    let result;
    if (i === want.length) result = j === have.length;
    else {
      const segment = want[i];
      if (segment === "**") result = true;
      else if (segment === "*") result = j < have.length;
      else if (j >= have.length) result = false;
      else if (segment === MANY) result = meet(i, j + 1) || meet(i + 1, j + 1);
      else result = segmentMeets(segment, have[j]) && meet(i + 1, j + 1);
    }
    memo.set(key, result);
    return result;
  };
  return meet(0, 0);
}
function pieces(matcher) {
  const out = [];
  for (const raw of segments(matcher)) {
    if (raw === "**" || /^\[\[\.\.\.[^\]]+\]\]$/.test(raw)) {
      out.push({ kind: "any" });
      return out;
    }
    if (raw === "*" || /^\[\.\.\.[^\]]+\]$/.test(raw)) {
      out.push({ kind: "one" }, { kind: "any" });
      return out;
    }
    if (raw === MANY) out.push({ kind: "one" }, { kind: "any" });
    else if (raw.startsWith(":") || /^\[[^\]]+\]$/.test(raw)) out.push({ kind: "one" });
    else {
      const value = readable(raw);
      out.push(value === null ? { kind: "one" } : { kind: "literal", value });
    }
  }
  return out;
}
function patternsIntersect(a, b) {
  const left = pieces(a);
  const right = pieces(b);
  const memo = /* @__PURE__ */ new Map();
  const meet = (i, j) => {
    const key = i * (right.length + 1) + j;
    const held = memo.get(key);
    if (held !== void 0) return held;
    const x = left[i];
    const y = right[j];
    let result;
    if (!x && !y) result = true;
    else if (x?.kind === "any") result = meet(i + 1, j) || y !== void 0 && meet(i, j + 1);
    else if (y?.kind === "any") result = meet(i, j + 1) || x !== void 0 && meet(i + 1, j);
    else if (!x || !y) result = false;
    else result = (x.kind === "one" || y.kind === "one" || x.value === y.value) && meet(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return meet(0, 0);
}
function surfaceMeetsFetched(surface, fetched) {
  return segments(fetched).includes(MANY) ? patternsIntersect(surface, fetched) : surfaceMeetsPath(surface, fetched);
}

// src/evidence/server/attribution.ts
var ATTRIBUTION_BUDGET = 5e5;
var NEXT_DATA = /^\/_next\/data\/([^/]+)\/(.*)\.json$/;
var METADATA = /^\/(?:favicon\.ico|robots\.txt|sitemap(?:-\d+)?\.xml|manifest\.(?:json|webmanifest)|(?:apple-)?icon[^/]*\.(?:png|jpe?g|ico|svg)|(?:opengraph|twitter)-image[^/]*\.(?:png|jpe?g|gif))$/;
function normalisePath(path31) {
  const [bare, query] = path31.split("?", 2);
  const p = bare.length > 1 ? bare.replace(/\/+$/, "") : bare;
  if (p.endsWith("/_next/image") && query !== void 0) {
    const url = new URLSearchParams(query).get("url");
    return url && url.startsWith("/") && !url.startsWith("//") ? `${p}?url=${url}` : p;
  }
  return p;
}
function attribute(input2) {
  const budget = input2.budget ?? ATTRIBUTION_BUDGET;
  let spent2 = 0;
  let stopped = false;
  const over = () => {
    if (!stopped && (spent2 > budget || spent2 % 1024 === 0 && input2.shouldStop?.() === true)) stopped = true;
    return stopped;
  };
  let qualification = { cause: null, run: null, route: null };
  const refuse = (cause, run = null, route = null) => {
    if (qualification.cause === null) qualification = { cause, run: run === "" ? null : run, route };
  };
  const base = input2.basePath && input2.basePath !== "/" ? input2.basePath.replace(/\/+$/, "") : "";
  const knownRoute = (page) => input2.routes.find((r) => surfaceMeetsFetched(r, page));
  const pageOf = (raw) => {
    let path31 = normalisePath(raw);
    if (base && (path31 === base || path31.startsWith(`${base}/`))) path31 = path31.slice(base.length) || "/";
    if (path31.startsWith("/_next/image?url=")) {
      const inner = normalisePath(path31.slice("/_next/image?url=".length));
      return inner.startsWith("/_next/image") ? null : pageOf(inner);
    }
    if (path31 === "/_next/image" || isBuildStatic(path31) || input2.staticAssets.has(path31) || input2.publicFiles?.has(path31)) return "static";
    if (METADATA.test(path31) && !knownRoute(path31)) return "static";
    const data = NEXT_DATA.exec(path31);
    if (data) return data[1] === input2.buildId ? data[2] === "index" ? "/" : `/${data[2]}` : null;
    if (path31 === "/_next" || path31.startsWith("/_next/")) return null;
    return path31;
  };
  const covers = (bound, page) => bound.state === "verified" ? bound.routes.some((route) => surfaceMeetsFetched(route, page)) : knownRoute(page) !== void 0;
  const landed = {};
  const key = (method, path31) => `${(method ?? "GET").toUpperCase()} ${normalisePath(path31)}`;
  const invocations = [];
  for (const invocation of input2.invocations) {
    if (stopped) break;
    const runs = [...new Set(invocation.attempts.map((a) => a.run).filter((run) => run !== ""))].sort();
    if (invocation.buildChanged) refuse("build_changed");
    if (invocation.log.state === "request_log_lost") refuse("request_log_lost");
    if (invocation.log.state === "transport_uncounted") refuse("transport_uncounted");
    const seen = /* @__PURE__ */ new Map();
    for (const attempt of [...invocation.attempts].sort((a, b) => a.run < b.run ? -1 : a.run > b.run ? 1 : a.retry - b.retry)) {
      if (attempt.run !== "" && !(attempt.run in landed)) landed[attempt.run] = true;
      if (!attempt.complete) {
        refuse("exact_base_incomplete", attempt.run);
        if (attempt.run !== "") landed[attempt.run] = false;
      }
      for (const request of attempt.requests) {
        ++spent2;
        if (over()) break;
        if (!request.cached) {
          const k = key(request.method, request.path);
          seen.set(k, (seen.get(k) ?? 0) + 1);
        }
        const page = pageOf(request.path);
        if (page === "static") continue;
        const covered = page !== null && covers(attempt.bound, page);
        if (!covered && attempt.run !== "") landed[attempt.run] = false;
        if (page === null || !covered && attempt.bound.state === "verified") refuse("route_unexplained", attempt.run, page ?? normalisePath(request.path));
      }
    }
    const served2 = /* @__PURE__ */ new Map();
    for (const l of invocation.log.lines) {
      ++spent2;
      if (over()) break;
      const k = key(l.method, l.path);
      served2.set(k, (served2.get(k) ?? 0) + 1);
    }
    const excess = /* @__PURE__ */ new Set();
    let servedUnexplained = false;
    if (invocation.log.state === "ok" && !stopped) {
      for (const [k, count2] of seen) {
        if ((served2.get(k) ?? 0) < count2) refuse("served_unexplained", null, k.slice(k.indexOf(" ") + 1));
      }
      for (const [k, count2] of served2) {
        if (count2 <= (seen.get(k) ?? 0)) continue;
        const page = pageOf(k.slice(k.indexOf(" ") + 1));
        if (page === "static") continue;
        const route = page === null ? void 0 : knownRoute(page);
        if (route) excess.add(route);
        else {
          servedUnexplained = true;
          refuse("served_unexplained", null, page ?? k.slice(k.indexOf(" ") + 1));
        }
      }
    }
    invocations.push({ runs, excess: [...excess].sort(), servedUnexplained });
  }
  if (stopped) refuse("closure_over_budget");
  if (stopped) for (const run of Object.keys(landed)) landed[run] = false;
  return { qualification, invocations, landed };
}
var LOST = { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: false };
function attributionInputOf(gathered) {
  return {
    routes: gathered.routes,
    staticAssets: gathered.staticAssets,
    buildId: gathered.buildId,
    ...gathered.publicFiles ? { publicFiles: gathered.publicFiles } : {},
    ...gathered.basePath ? { basePath: gathered.basePath } : {},
    invocations: gathered.invocations.map((invocation) => {
      const tests = new Set(invocation.tests);
      return {
        log: invocation.log ?? LOST,
        buildChanged: invocation.buildChanged,
        attempts: gathered.records.filter((record) => tests.has(record.testId) && (record.invocation === void 0 || invocation.index === void 0 || record.invocation === invocation.index)).map((record) => ({
          run: record.runId,
          retry: record.retry,
          // An attempt Peeps never planned is bounded by nothing it selects: all routes, its HAR still checked.
          bound: (record.unplanned ? void 0 : gathered.boundFor(record)) ?? { state: "all_routes", cause: "address" },
          requests: record.har?.requests ?? [],
          // No HAR, a partial one, or one with no physical requests read: the check can't pass on it.
          // The physical capture's own flag (a whole trace, whatever paths it holds), not v2's "has paths" (review Fable B11).
          complete: record.har !== null && record.har.requests !== void 0 && (record.har.captured ?? record.har.complete !== false) === true
        }))
      };
    })
  };
}
function attributionLines(result, routes = []) {
  const shown = (path31) => routes.find((r) => surfaceMeetsFetched(r, path31)) ?? path31.split("/").map((seg) => /\d|^.{25,}$/.test(seg) ? ":id" : seg).join("/");
  const lines = result.invocations.map((invocation, i) => `invocation ${i + 1}: excess ${invocation.excess.length > 0 ? invocation.excess.join(", ") : "none"}, served unexplained: ${invocation.servedUnexplained ? "yes" : "no"}`);
  const { cause, run, route } = result.qualification;
  lines.push(cause === null ? "attribution: every request is in its test's bound" : `attribution refuses: ${cause}${run ? ` (run ${run})` : ""}${route ? ` at ${shown(route)}` : ""}`);
  return lines;
}

// src/evidence/browser/conflict.ts
var import_promises7 = require("node:fs/promises");
var import_node_path9 = __toESM(require("node:path"));
var SOURCE = /\.(?:[cm]?[jt]sx?)$/;
var STARTS_COVERAGE = /\b(?:startJSCoverage|startCSSCoverage)\b|Profiler\.(?:start|take)PreciseCoverage/;
var COVERAGE_PACKAGE = /monocart|playwright[\w./@-]*coverage|coverage[\w./@-]*playwright/i;
var SKIP = /* @__PURE__ */ new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", "playwright-report", "test-results"]);
function coverageConflict(sources, packages) {
  for (const source of sources) if (STARTS_COVERAGE.test(source.text)) return `${source.path} runs precise coverage itself`;
  for (const pkg of packages) {
    let json;
    try {
      json = JSON.parse(pkg.text);
    } catch {
      continue;
    }
    const name = Object.keys({ ...json.dependencies, ...json.devDependencies }).find((dep) => COVERAGE_PACKAGE.test(dep));
    if (name) return `${pkg.path} depends on ${name}, which collects browser coverage`;
  }
  return null;
}
async function coverageConflictIn(dirs, budget = {}) {
  const maxFiles = budget.maxFiles ?? 5e3;
  let bytesLeft = budget.maxBytes ?? 64 * 1024 * 1024;
  const sources = [];
  const packages = [];
  const seen = /* @__PURE__ */ new Set();
  const walk3 = async (dir) => {
    let entries;
    try {
      entries = await (0, import_promises7.readdir)(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = import_node_path9.default.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name)) continue;
        const refused = await walk3(full);
        if (refused) return refused;
      } else if (entry.isFile() && (SOURCE.test(entry.name) || entry.name === "package.json") && !seen.has(full)) {
        seen.add(full);
        if (seen.size > maxFiles) return `the suite has too many files to read (over ${maxFiles})`;
        const text4 = await (0, import_promises7.readFile)(full, "utf8").catch(() => "");
        bytesLeft -= text4.length;
        if (bytesLeft < 0) return "the suite is too large to read";
        (entry.name === "package.json" ? packages : sources).push({ path: full, text: text4 });
      }
    }
    return null;
  };
  for (const dir of dirs) {
    const refused = await walk3(dir);
    if (refused) return refused;
  }
  return coverageConflict(sources, packages);
}

// src/evidence/browser/rules.ts
var BUILT = "/_next/static/";
var PRECISE_COVERAGE = /* @__PURE__ */ new Set(["chromium"]);
function builtFileOf(url) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  const at = pathname.indexOf(BUILT);
  return at < 0 ? null : `static/${pathname.slice(at + BUILT.length)}`;
}
var withoutFragment = (url) => url.split("#", 1)[0];
function partialReasons(coverage) {
  if (coverage.refused) return [`refused:${coverage.refused}`];
  const reasons = [];
  if (coverage.lost > 0) reasons.push("target_lost");
  if ((coverage.late ?? 0) > 0) reasons.push("started_late");
  if ((coverage.sharedIsolate ?? 0) > 0) reasons.push("shared_isolate");
  if (coverage.errors.length > 0) reasons.push("take_error");
  if (coverage.navigations > 0) reasons.push("navigation");
  const covered = new Set(coverage.covered.map(withoutFragment));
  if (coverage.assets.some((url) => !covered.has(withoutFragment(url)))) reasons.push("asset_missing");
  return reasons;
}
var SYNTHETIC = /^<(?:static_initializer|instance_members_initializer)>$/;
function spanAt(index, fn) {
  const exact = index.spans.find((span) => span.start === fn.start) ?? index.spans.find((span) => span.end === fn.end);
  if (exact || !SYNTHETIC.test(fn.name)) return exact;
  let inner;
  for (const span of index.spans) if (span.start <= fn.start && fn.end <= span.end && (!inner || span.end - span.start < inner.end - inner.start)) inner = span;
  return inner;
}
function browserFootprint(coverage, index) {
  if (!PRECISE_COVERAGE.has(coverage.browser)) {
    return { keys: [], partial: ["code", "css"], reasons: ["browser_unsupported"], mapped: 0, unmapped: 0 };
  }
  const keys = /* @__PURE__ */ new Set();
  let mapped = 0;
  let unmapped = 0;
  for (const script of coverage.scripts) {
    const file = builtFileOf(script.url);
    if (file === null) continue;
    const scriptIndex = index.scripts.get(file);
    for (const fn of script.functions) {
      if (fn.start === 0 && fn.name === "") continue;
      if (scriptIndex?.whole) {
        keys.add(scriptIndex.whole);
        mapped++;
        continue;
      }
      const span = scriptIndex && spanAt(scriptIndex, fn);
      if (!span) {
        unmapped++;
        continue;
      }
      if (span.key === null) continue;
      keys.add(span.key);
      if (span.source !== null) keys.add(`file:${span.source}`);
      mapped++;
    }
  }
  for (const sheet of coverage.sheets) {
    const file = builtFileOf(sheet.url);
    if (file === null) continue;
    const sheetIndex = index.sheets.get(file);
    for (const used of sheet.used) {
      if (sheetIndex?.whole) {
        keys.add(sheetIndex.whole);
        continue;
      }
      const span = sheetIndex?.spans.find((s2) => s2.start <= used.start && used.start < s2.end);
      if (span?.key) keys.add(span.key);
      else unmapped++;
    }
  }
  const reasons = partialReasons(coverage);
  if (unmapped > 0) reasons.push("unmapped");
  return { keys: [...keys].sort(), partial: reasons.length > 0 ? ["code", "css"] : [], reasons, mapped, unmapped };
}

// src/evidence/browser/collector.ts
function browserCollector(index) {
  return {
    collect(coverage) {
      const { keys, partial: partial2, reasons } = browserFootprint(coverage, index);
      return { keys, paths: [], partial: partial2, reasons };
    }
  };
}

// src/evidence/members.ts
function firstAttempts(records) {
  const first = /* @__PURE__ */ new Map();
  for (const record of records) {
    const key = `${record.testId}\0${record.retry}`;
    const held = first.get(key);
    if (!held || (record.invocation ?? Number.POSITIVE_INFINITY) < (held.invocation ?? Number.POSITIVE_INFINITY)) first.set(key, record);
  }
  return records.filter((record) => first.get(`${record.testId}\0${record.retry}`) === record);
}
function membersOf(records, coverage, fingerprint, collected, contexts, taints = [], serverEvidence) {
  const server = serverEvidence && (collected.coverage || !collected.har) ? serverEvidence : void 0;
  const taintedAttempts = new Set(taints.map((t) => `${t.testId}\0${t.retry}`));
  const collector = browserCollector(fingerprint);
  const covered = /* @__PURE__ */ new Map();
  for (const file of coverage) {
    const key = `${file.testId}\0${file.retry}`;
    covered.set(key, [...covered.get(key) ?? [], file]);
  }
  const owed = /* @__PURE__ */ new Map();
  for (const marker of contexts) {
    const key = `${marker.testId}\0${marker.retry}`;
    owed.set(key, /* @__PURE__ */ new Set([...owed.get(key) ?? [], marker.contextId]));
  }
  const byRun = /* @__PURE__ */ new Map();
  for (const record of records) {
    let member = byRun.get(record.runId);
    if (!member) byRun.set(record.runId, member = { run: record.runId, attempts: [], evidence: [] });
    member.attempts.push({ retry: record.retry, passed: record.passed });
    if (collected.har) {
      const missing = { keys: [], paths: [], partial: ["route"], layers: ["browser"], reasons: ["har_missing"] };
      member.evidence.push(record.har ? { keys: [], paths: record.har.paths, partial: record.har.complete ? [] : ["route"], layers: ["browser"], reasons: record.har.complete ? [] : ["har_incomplete"] } : missing);
    }
    if (collected.coverage) {
      const files = covered.get(`${record.testId}\0${record.retry}`) ?? [];
      const arrived = new Set(files.map((file) => file.contextId));
      if (taintedAttempts.has(`${record.testId}\0${record.retry}`)) member.evidence.push({ keys: [], paths: [], partial: ["code", "css"], layers: ["browser"], reasons: ["marker_failed"] });
      if (files.length === 0) member.evidence.push({ keys: [], paths: [], partial: ["code", "css"], layers: ["browser"], reasons: ["coverage_missing"] });
      else if ([...owed.get(`${record.testId}\0${record.retry}`) ?? []].some((id) => !arrived.has(id)))
        member.evidence.push({ keys: [], paths: [], partial: ["code", "css"], layers: ["browser"], reasons: ["context_unfinished"] });
      for (const file of files) member.evidence.push({ ...collector.collect(file.coverage), layers: ["browser"] });
    }
    if (server) {
      const own = server.byTest.get(record.testId);
      member.evidence.push(
        own ? { keys: own.keys, paths: [], partial: own.partial, layers: ["server"], reasons: own.reasons.map((r) => `server_${r}`) } : { keys: [], paths: [], partial: ["code"], layers: ["server"], reasons: ["server_missing"] }
      );
      if (server.ambient.partial.length > 0) member.evidence.push({ keys: [], paths: [], partial: ["code"], layers: ["server"], reasons: server.ambient.reasons.map((r) => `ambient_${r}`) });
    }
  }
  for (const member of byRun.values()) member.attempts.sort((a, b) => a.retry - b.retry);
  const tables = collected.tables;
  const tablesWhole = tables !== void 0 && tables.partial.length === 0;
  if (tables && !tablesWhole) for (const member of byRun.values()) member.evidence.push({ keys: [], paths: [], partial: ["table"], layers: ["database"], reasons: tables.reasons });
  const loaded = /* @__PURE__ */ new Set();
  const browsers = /* @__PURE__ */ new Set();
  if (collected.coverage) {
    for (const file of coverage) {
      browsers.add(JSON.stringify([file.browser.name, file.browser.version]));
      for (const url of file.coverage.covered) {
        const built = builtFileOf(url);
        const index = built === null ? void 0 : fingerprint.scripts.get(built);
        for (const span of index?.spans ?? []) if (span.source !== null) loaded.add(`file:${span.source}`);
      }
    }
  }
  if (server) {
    for (const footprint of [server.ambient, ...server.byTest.values()]) for (const file of footprint.loaded) if (file.startsWith("file:")) loaded.add(file);
  }
  const [only] = browsers;
  const measured = [
    ...collected.coverage || server ? ["code"] : [],
    ...collected.coverage ? ["css"] : [],
    ...collected.har ? ["route"] : [],
    ...tablesWhole ? ["table"] : []
  ];
  const browserLayer = collected.coverage || collected.har;
  return {
    layers: [...browserLayer ? ["browser"] : [], ...server ? ["server"] : [], ...tablesWhole ? ["database"] : []],
    measured,
    loadedFiles: [...loaded].sort(),
    // Peeps takes code ids and tables here; a whole script's `out:` key stays in each member, whose invocation started the same app.
    ambient: [...server ? server.ambient.keys.filter((key) => key.startsWith("fn:") || key.startsWith("file:")) : [], ...tablesWhole ? tables.keys : []],
    members: [...byRun.values()],
    browser: browsers.size === 1 && only ? (([name, version]) => ({ name, version }))(JSON.parse(only)) : null
  };
}

// src/evidence/pg/collector.ts
var import_promises8 = require("node:fs/promises");
var import_node_path10 = __toESM(require("node:path"));

// src/evidence/pg/log.ts
var STATEMENT = /^(?:statement|execute (?!fetch from )[^:\n]*): /;
var PLAN = /^duration: \d+(?:\.\d+)? ms {2}plan:\n/;
function readJsonlog(text4) {
  const lines = text4.split("\n");
  const entries = [];
  for (const [index, line] of lines.entries()) {
    if (line === "" && index === lines.length - 1) continue;
    const entry = entryOf(line);
    if (entry === null) return null;
    entries.push(entry);
  }
  return entries;
}
function entryOf(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { timestamp, error_severity, session_id, message, application_name } = parsed;
  if (typeof timestamp !== "string" || typeof error_severity !== "string" || typeof session_id !== "string" || typeof message !== "string") return null;
  const app = typeof application_name === "string" ? application_name : "";
  const statement = STATEMENT.exec(message);
  if (statement) return { session: session_id, app, kind: "statement", text: message.slice(statement[0].length) };
  const plan = PLAN.exec(message);
  if (plan) return { session: session_id, app, kind: "plan", text: message.slice(plan[0].length) };
  if (error_severity === "ERROR") return { session: session_id, app, kind: "error", text: message };
  return { session: session_id, app, kind: "other", text: message };
}

// src/evidence/pg/plan.ts
var isNode = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function tablesOfPlan(json) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { reason: "pg_log_unreadable" };
  }
  const query = parsed?.["Query Text"];
  const root = parsed?.Plan;
  if (typeof query !== "string" || !isNode(root)) return { reason: "pg_log_unreadable" };
  const reads = /* @__PURE__ */ new Set();
  const writes = /* @__PURE__ */ new Set();
  let unqualified = false;
  let malformed = false;
  const nameOf2 = (node) => {
    if (typeof node["Relation Name"] !== "string") return null;
    if (typeof node.Schema === "string") return `${node.Schema}.${node["Relation Name"]}`;
    unqualified = true;
    return null;
  };
  const nodesOf = (value) => {
    if (value === void 0) return [];
    if (Array.isArray(value) && value.every(isNode)) return value;
    malformed = true;
    return [];
  };
  const walk3 = (node) => {
    const name = nameOf2(node);
    if (node["Node Type"] === "ModifyTable") {
      if (name) writes.add(name);
      for (const target of nodesOf(node["Target Tables"])) {
        const table = nameOf2(target);
        if (table) writes.add(table);
      }
    } else if (name) reads.add(name);
    for (const child of nodesOf(node.Plans)) walk3(child);
  };
  walk3(root);
  if (malformed) return { reason: "pg_log_unreadable" };
  if (unqualified) return { reason: "pg_plans_unqualified" };
  return { query, reads: [...reads].sort(), writes: [...writes].sort() };
}

// src/evidence/pg/statement.ts
var PLANNED = /* @__PURE__ */ new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "WITH", "VALUES", "TABLE", "EXECUTE"]);
var UNPLANNED = /* @__PURE__ */ new Set([
  // Transaction and session control.
  "BEGIN",
  "START",
  "COMMIT",
  "END",
  "ROLLBACK",
  "ABORT",
  "SAVEPOINT",
  "RELEASE",
  "PREPARE",
  "SET",
  "RESET",
  "SHOW",
  "DISCARD",
  "DEALLOCATE",
  "LISTEN",
  "UNLISTEN",
  "NOTIFY",
  "CHECKPOINT",
  // Schema.
  "CREATE",
  "ALTER",
  "DROP",
  "GRANT",
  "REVOKE",
  "COMMENT"
]);
function plansOwed(sql) {
  const statements = statementsOf(sql);
  if (statements === null) return null;
  let owed = 0;
  for (const statement of statements) {
    if (statement.trim() === "") continue;
    const verb = /^[\s(]*([A-Za-z]+)/.exec(statement)?.[1]?.toUpperCase();
    if (verb !== void 0 && PLANNED.has(verb)) owed += 1;
    else if (verb === void 0 || !UNPLANNED.has(verb)) return null;
  }
  return owed;
}
var DOLLAR_TAG = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;
var WORD = /[A-Za-z0-9_]/;
function statementsOf(sql) {
  const statements = [];
  let current = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    let end = i + 1;
    if (c === ";") {
      statements.push(current);
      current = "";
      i = end;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      const newline = sql.indexOf("\n", i);
      i = newline < 0 ? sql.length : newline;
      current += " ";
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      let depth = 0;
      for (end = i; end < sql.length; end++) {
        if (sql.startsWith("/*", end)) depth++, end++;
        else if (sql.startsWith("*/", end) && --depth === 0) break;
      }
      if (end >= sql.length) return null;
      i = end + 2;
      current += " ";
      continue;
    }
    if (c === "'" || c === '"') {
      const escapes = c === "'" && /[eE]/.test(sql[i - 1] ?? "") && !WORD.test(sql[i - 2] ?? "");
      for (end = i + 1; end < sql.length; end++) {
        if (escapes && sql[end] === "\\") end++;
        else if (sql[end] === c && sql[end + 1] === c) end++;
        else if (sql[end] === c) break;
      }
      if (end >= sql.length) return null;
      end += 1;
    } else if (c === "$" && !WORD.test(sql[i - 1] ?? "")) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag !== void 0) {
        const close = sql.indexOf(tag, i + tag.length);
        if (close < 0) return null;
        end = close + tag.length;
      }
    }
    current += sql.slice(i, end);
    i = end;
  }
  statements.push(current);
  return statements;
}

// src/evidence/pg/collector.ts
var partial = (reasons, errored = 0) => ({
  keys: [],
  partial: ["table"],
  reasons: [...new Set(reasons)].sort(),
  ...errored > 0 ? { errored } : {}
});
var SETTLE = { quietMs: 500, limitMs: 1e4, pollMs: 100 };
var jsonFiles = async (dir) => (await (0, import_promises8.readdir)(dir)).filter((n) => n.endsWith(".json")).sort();
async function signature(dir) {
  const parts = [];
  for (const name of await jsonFiles(dir)) {
    const { size, mtimeMs } = await (0, import_promises8.stat)(import_node_path10.default.join(dir, name));
    parts.push(`${name}\0${size}\0${mtimeMs}`);
  }
  return parts.join("\n");
}
async function settled(dir, { quietMs, limitMs, pollMs }) {
  const started = Date.now();
  let last = await signature(dir);
  let quietSince = started;
  while (Date.now() - quietSince < quietMs) {
    if (Date.now() - started >= limitMs) return false;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const now = await signature(dir);
    if (now !== last) {
      last = now;
      quietSince = Date.now();
    }
  }
  return true;
}
async function collectTables(dir, settle = SETTLE) {
  const texts2 = [];
  try {
    if (!await settled(dir, settle)) return partial(["pg_log_unsettled"]);
    for (const name of await jsonFiles(dir)) texts2.push(await (0, import_promises8.readFile)(import_node_path10.default.join(dir, name), "utf8"));
  } catch {
    return partial(["pg_log_unreadable"]);
  }
  return tablesOfLog(texts2);
}
function tablesOfLog(texts2) {
  const owing = /* @__PURE__ */ new Map();
  const count2 = (session, text4) => {
    const key = JSON.stringify([session, text4]);
    const tally = owing.get(key) ?? { owed: 0, plans: 0 };
    owing.set(key, tally);
    return tally;
  };
  const keys = /* @__PURE__ */ new Set();
  const reasons = [];
  let plans = 0;
  let statements = 0;
  let errored = 0;
  const justLogged = /* @__PURE__ */ new Map();
  for (const text4 of texts2) {
    const entries = readJsonlog(text4);
    if (entries === null) return partial(["pg_log_unreadable"]);
    for (const entry of entries) {
      const previous = justLogged.get(entry.session) ?? null;
      justLogged.set(entry.session, null);
      if (entry.kind === "other") continue;
      if (entry.kind === "error") {
        if (previous !== null) {
          count2(entry.session, previous.text).owed -= previous.owed;
          errored += 1;
        }
        continue;
      }
      if (entry.kind === "statement") {
        statements += 1;
        const owed = plansOwed(entry.text);
        if (owed === null) reasons.push("pg_statements_unexplained");
        else {
          count2(entry.session, entry.text).owed += owed;
          justLogged.set(entry.session, { text: entry.text, owed });
        }
        continue;
      }
      plans += 1;
      const tables = tablesOfPlan(entry.text);
      if ("reason" in tables) {
        reasons.push(tables.reason);
        continue;
      }
      count2(entry.session, tables.query).plans += 1;
      for (const name of tables.reads) keys.add(`table:r:${name}`);
      for (const name of tables.writes) keys.add(`table:w:${name}`);
    }
  }
  if (plans === 0) return partial(["pg_no_statements"], errored);
  if (statements === 0) return partial(["pg_statements_not_logged"], errored);
  for (const tally of owing.values()) if (tally.plans < tally.owed) reasons.push("pg_statements_unexplained");
  if (reasons.length > 0) return partial(reasons, errored);
  return { keys: [...keys].sort(), partial: [], reasons: [], ...errored > 0 ? { errored } : {} };
}

// src/evidence/scratch.ts
var import_node_fs4 = require("node:fs");
var import_promises9 = require("node:fs/promises");
var import_node_path11 = __toESM(require("node:path"));
async function openScratch(parent) {
  const dir = await (0, import_promises9.mkdtemp)(import_node_path11.default.join(parent, "peeps-evidence-"));
  const signals = ["SIGTERM", "SIGINT"];
  const onSignal = (signal) => {
    (0, import_node_fs4.rmSync)(dir, { recursive: true, force: true });
    for (const s2 of signals) process.off(s2, onSignal);
    process.kill(process.pid, signal);
  };
  for (const s2 of signals) process.on(s2, onSignal);
  return {
    dir,
    write(name, value) {
      const file = import_node_path11.default.join(dir, import_node_path11.default.basename(name));
      (0, import_node_fs4.writeFileSync)(file, JSON.stringify(value), { mode: 384, flag: "wx" });
      return file;
    },
    read(prefix) {
      const out = [];
      for (const name of (0, import_node_fs4.readdirSync)(dir).filter((n) => n.startsWith(prefix)).sort()) {
        try {
          out.push(JSON.parse((0, import_node_fs4.readFileSync)(import_node_path11.default.join(dir, name), "utf8")));
        } catch {
        }
      }
      return out;
    },
    async dispose() {
      for (const s2 of signals) process.off(s2, onSignal);
      await (0, import_promises9.rm)(dir, { recursive: true, force: true });
    }
  };
}

// src/evidence/server/record.ts
var import_node_path15 = __toESM(require("node:path"));

// src/evidence/server/build-dir.ts
var import_node_fs5 = require("node:fs");
var import_node_path12 = __toESM(require("node:path"));
function walk(dir, rel, out) {
  let entries;
  try {
    entries = (0, import_node_fs5.readdirSync)(import_node_path12.default.join(dir, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) walk(dir, child, out);
    else {
      const stat8 = (0, import_node_fs5.lstatSync)(import_node_path12.default.join(dir, child));
      out.set(child, `${stat8.size}:${stat8.mtimeMs}`);
    }
  }
}
function snapshotBuildDir(dir) {
  const out = /* @__PURE__ */ new Map();
  walk(dir, "", out);
  return out;
}
function settleBuildDir(dir, snapshot) {
  const now = snapshotBuildDir(dir);
  const created = [];
  const changed = [];
  for (const [file, stamp] of now) {
    const before = snapshot.get(file);
    if (before === void 0) created.push(file);
    else if (before !== stamp) changed.push(file);
  }
  for (const file of snapshot.keys()) if (!now.has(file)) changed.push(file);
  for (const file of created) (0, import_node_fs5.rmSync)(import_node_path12.default.join(dir, file), { force: true });
  return { created: created.sort(), changed: changed.sort() };
}

// src/evidence/server/lifecycle.ts
var import_node_child_process3 = require("node:child_process");
var import_node_crypto7 = require("node:crypto");
var import_node_fs6 = require("node:fs");
var import_node_path13 = __toESM(require("node:path"));

// src/evidence/server/request-log.ts
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var isNumOrNull = (v) => v === null || isNum(v);
function rawLine(v) {
  if (typeof v !== "object" || v === null) return false;
  const l = v;
  return isNum(l.seq) && typeof l.method === "string" && typeof l.path === "string" && (l.forwarded === null || typeof l.forwarded === "string") && typeof l.probe === "boolean" && isNum(l.startMs) && isNumOrNull(l.status) && isNumOrNull(l.endMs) && (l.handlerEndMs === void 0 || isNum(l.handlerEndMs));
}
function rawLog(v) {
  if (typeof v !== "object" || v === null) return false;
  const l = v;
  return l.complete === true && typeof l.overflow === "boolean" && Array.isArray(l.uncounted) && l.uncounted.every((u) => typeof u === "string") && isNum(l.inFlight) && Array.isArray(l.lines) && l.lines.every(rawLine);
}
function requestLog(started, logs) {
  const lost = { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: false };
  const lines = [];
  let probes = 0;
  let inFlight = 0;
  let overflow = false;
  let uncounted = false;
  let missing = started.length === 0;
  for (const pid of started) {
    const log = logs.get(pid);
    if (!rawLog(log)) {
      missing = true;
      continue;
    }
    overflow ||= log.overflow;
    uncounted ||= log.uncounted.length > 0;
    inFlight += log.inFlight;
    for (const { probe, ...line } of log.lines) {
      if (probe) probes++;
      else lines.push({ pid, ...line });
    }
  }
  if (uncounted) return { ...lost, state: "transport_uncounted", overflow };
  if (missing || overflow) return { ...lost, overflow };
  lines.sort((a, b) => a.startMs - b.startMs || a.pid - b.pid || a.seq - b.seq);
  return { state: "ok", lines, probes, inFlight, overflow };
}

// src/evidence/server/lifecycle.ts
var PROBE_HEADER = "x-peeps-probe";
var READY_TIMEOUT_MS = 18e4;
var STOP_TIMEOUT_MS = 3e4;
var say3 = (line) => console.log(`[peeps] ${line}`);
function shell(command, cwd, env) {
  return new Promise((resolve) => {
    const child = (0, import_node_child_process3.spawn)("sh", ["-c", command], { cwd, env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}
var groupAlive = (pid) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};
var sleep3 = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(done, timeoutMs, everyMs) {
  const deadline = Date.now() + timeoutMs;
  for (; ; ) {
    if (await done()) return true;
    if (Date.now() >= deadline) return false;
    await sleep3(everyMs);
  }
}
function readInvocationCoverage(dir, problems) {
  const names = (() => {
    try {
      return (0, import_node_fs6.readdirSync)(dir);
    } catch {
      return [];
    }
  })();
  const pids = (prefix) => names.filter((n) => n.startsWith(prefix)).map((n) => Number(n.slice(prefix.length, -".json".length))).filter(Number.isInteger);
  const files = [];
  let unreadable = 0;
  for (const name of names.filter((n) => n.startsWith("coverage-"))) {
    try {
      const parsed = JSON.parse((0, import_node_fs6.readFileSync)(import_node_path13.default.join(dir, name), "utf8"));
      if (!Array.isArray(parsed.result)) throw new Error("no result");
      files.push({ result: parsed.result });
    } catch {
      unreadable++;
    }
  }
  const logs = /* @__PURE__ */ new Map();
  for (const pid of pids("log-")) {
    try {
      logs.set(pid, JSON.parse((0, import_node_fs6.readFileSync)(import_node_path13.default.join(dir, `log-${pid}.json`), "utf8")));
    } catch {
    }
  }
  (0, import_node_fs6.rmSync)(dir, { recursive: true, force: true });
  const covered = [...new Set(names.filter((n) => n.startsWith("coverage-")).map((n) => Number(n.split("-")[1])).filter(Number.isInteger))];
  const started = pids("pid-");
  return { started, taken: pids("taken-"), covered, files, unreadable, problems, requests: requestLog(started, logs) };
}
async function runInvocation(app, options, tests) {
  const problems = [];
  const at = [Date.now()];
  (0, import_node_fs6.rmSync)(options.dir, { recursive: true, force: true });
  (0, import_node_fs6.mkdirSync)(options.dir, { recursive: true, mode: 448 });
  let probe = {};
  if (options.probe) {
    const nonce = (0, import_node_crypto7.randomBytes)(16).toString("hex");
    (0, import_node_fs6.writeFileSync)(import_node_path13.default.join(options.dir, "probe"), nonce, { mode: 384 });
    probe = { [PROBE_HEADER]: nonce };
  }
  const env = { ...app.env, PEEPS_INVOCATION: options.kind };
  if (app.reset !== null && await shell(app.reset, app.cwd, env) !== 0) {
    say3(`app-reset failed before this ${options.kind} invocation: its server evidence reads partial`);
    problems.push("reset_failed");
  }
  await options.startAfter?.catch(() => void 0);
  try {
    if ((await fetch(app.readyUrl, { headers: probe, signal: AbortSignal.timeout(2e3) })).ok) {
      say3(`something already answers ${app.readyUrl} before the app starts: this ${options.kind} invocation's server evidence reads partial`);
      problems.push("ready_before_start");
    }
  } catch {
  }
  at.push(Date.now());
  const child = (0, import_node_child_process3.spawn)("sh", ["-c", app.start], {
    cwd: app.cwd,
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...env,
      ...options.coverage === false ? {} : { NODE_V8_COVERAGE: options.dir },
      PEEPS_SERVER_COVERAGE: options.dir,
      NODE_OPTIONS: `${app.env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(options.preload)}`.trim()
    }
  });
  const signals = ["SIGTERM", "SIGINT"];
  const onSignal = (signal) => {
    if (child.pid !== void 0) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
      }
    }
    for (const s2 of signals) process.off(s2, onSignal);
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  for (const s2 of signals) process.on(s2, onSignal);
  let exited = false;
  child.on("exit", () => exited = true);
  child.on("error", () => exited = true);
  const ready = await waitUntil(
    async () => {
      if (exited) return true;
      try {
        return (await fetch(app.readyUrl, { headers: probe, signal: AbortSignal.timeout(5e3) })).ok;
      } catch {
        return false;
      }
    },
    options.readyTimeoutMs ?? READY_TIMEOUT_MS,
    250
  );
  if (exited) problems.push("app_exited");
  else if (!ready) {
    say3(`the app didn't answer ${app.readyUrl} in time: this invocation's server evidence reads partial`);
    problems.push("not_ready");
  }
  at.push(Date.now());
  let exitCode;
  try {
    exitCode = await tests();
    at.push(Date.now());
  } finally {
    for (const s2 of signals) process.off(s2, onSignal);
    if (exited && !problems.includes("app_exited")) problems.push("app_exited");
    const pid = child.pid;
    if (pid !== void 0 && groupAlive(pid)) {
      process.kill(-pid, "SIGTERM");
      if (!await waitUntil(() => !groupAlive(pid), options.stopTimeoutMs ?? STOP_TIMEOUT_MS, 100)) {
        process.kill(-pid, "SIGKILL");
        problems.push("killed");
        await waitUntil(() => !groupAlive(pid), 5e3, 100);
      }
    }
  }
  let coverage;
  let read;
  if (options.defer) {
    const aside = `${options.dir}.done`;
    (0, import_node_fs6.rmSync)(aside, { recursive: true, force: true });
    (0, import_node_fs6.renameSync)(options.dir, aside);
    read = () => readInvocationCoverage(aside, problems);
  } else coverage = readInvocationCoverage(options.dir, problems);
  at.push(Date.now());
  const [t0, t1, t2, t3, t4] = at;
  return { exitCode, coverage, read, timings: { resetMs: t1 - t0, readyMs: t2 - t1, testsMs: t3 - t2, stopMs: t4 - t3 } };
}

// src/evidence/server/rules.ts
var import_node_path14 = __toESM(require("node:path"));
var import_node_url2 = require("node:url");
function builtFileOf2(url, nextDir) {
  if (!url.startsWith("file:")) return null;
  let file;
  try {
    file = (0, import_node_url2.fileURLToPath)(url);
  } catch {
    return null;
  }
  const rel = import_node_path14.default.relative(nextDir, file);
  if (rel === "" || rel.startsWith("..") || import_node_path14.default.isAbsolute(rel)) return null;
  return rel.split(import_node_path14.default.sep).join("/");
}
var RUNTIME = /\/node_modules\/|\/corepack\/v\d+\//;
var NEXT_CONFIG = /^next\.config(?:\.compiled)?\.(?:js|mjs|cjs|ts|mts)$/;
function sourceFileOf(url) {
  if (!url.startsWith("file:")) return null;
  try {
    return (0, import_node_url2.fileURLToPath)(url).split(import_node_path14.default.sep).join("/");
  } catch {
    return null;
  }
}
function sourcesOf(file, byName) {
  return (byName.get(import_node_path14.default.posix.basename(file)) ?? []).filter((source) => file === source || file.endsWith(`/${source}`));
}
function byFileName(sources) {
  const out = /* @__PURE__ */ new Map();
  for (const source of sources) {
    const name = import_node_path14.default.posix.basename(source);
    out.set(name, [...out.get(name) ?? [], source]);
  }
  return out;
}
function serverFootprint(coverage, scripts, nextDir, sources = /* @__PURE__ */ new Set(), own = () => false, tracked = () => false) {
  const keys = /* @__PURE__ */ new Set();
  const loaded = /* @__PURE__ */ new Set();
  let unmapped = 0;
  let outside = 0;
  let builtLoaded = false;
  const named3 = byFileName(sources);
  for (const { result } of coverage.files) {
    for (const script of result) {
      const file = builtFileOf2(script.url, nextDir);
      if (file !== null) builtLoaded = true;
      if (file === null) {
        const rel = sourceFileOf(script.url);
        if (rel === null) continue;
        const ran = script.functions.some((fn) => (fn.ranges[0]?.count ?? 0) > 0);
        const matches = sourcesOf(rel, named3);
        for (const source of matches) {
          loaded.add(`file:${source}`);
          if (ran) keys.add(`file:${source}`);
        }
        if (ran && matches.length === 0 && !RUNTIME.test(rel) && !own(rel) && !tracked(rel) && !NEXT_CONFIG.test(import_node_path14.default.posix.basename(rel))) outside++;
        continue;
      }
      const index = scripts.get(file);
      if (index?.whole) loaded.add(index.whole);
      for (const span of index?.spans ?? []) if (span.source !== null) loaded.add(`file:${span.source}`);
      for (const fn of script.functions) {
        const range = fn.ranges[0];
        if (!range || range.count === 0) continue;
        if (index?.whole) {
          keys.add(index.whole);
          continue;
        }
        if (!index) {
          unmapped++;
          continue;
        }
        if (range.startOffset === 0 && fn.functionName === "") continue;
        const span = index && spanAt(index, { name: fn.functionName, start: range.startOffset, end: range.endOffset });
        if (!span) {
          unmapped++;
          continue;
        }
        if (span.key === null) continue;
        keys.add(span.key);
        if (span.source !== null) keys.add(`file:${span.source}`);
      }
    }
  }
  const reasons = [...coverage.problems];
  if (coverage.started.length === 0) reasons.push("no_process");
  const taken = new Set(coverage.taken);
  if (coverage.started.some((pid) => !taken.has(pid))) reasons.push("not_taken");
  const covered = new Set(coverage.covered);
  if (coverage.started.some((pid) => !covered.has(pid))) reasons.push("no_coverage");
  const registered = new Set(coverage.started);
  if (coverage.covered.some((pid) => !registered.has(pid))) reasons.push("unregistered");
  if (coverage.started.length > 0 && coverage.unreadable === 0 && !builtLoaded) reasons.push("no_build_ran");
  if (coverage.unreadable > 0) reasons.push("unreadable");
  if (unmapped > 0) reasons.push("unmapped");
  if (outside > 0) reasons.push("outside_build");
  return { keys: [...keys].sort(), loaded: [...loaded].sort(), partial: reasons.length > 0 ? ["code"] : [], reasons };
}

// src/evidence/server/record.ts
var say4 = (line) => console.log(`[peeps] ${line}`);
var FILES_PER_RUN = 2;
var MAP_AFTER_MS = 300;
function groupsOf(specs2, perRun = FILES_PER_RUN) {
  const groups = [];
  const size = Math.max(1, Math.floor(perRun));
  for (let i = 0; i < specs2.length; i += size) groups.push(specs2.slice(i, i + size));
  return groups;
}
function realBuildDir(nextDir) {
  let snapshot = snapshotBuildDir(nextDir);
  return { snapshot: () => snapshot = snapshotBuildDir(nextDir), settle: () => settleBuildDir(nextDir, snapshot) };
}
function settleBuild(build) {
  const { created, changed } = build.settle();
  if (created.length > 0) say4(`removed ${created.length} file(s) the app wrote into its build directory, before the next run`);
  if (changed.length > 0) say4(`the app rewrote ${changed.length} built file(s) (${changed.slice(0, 3).join(", ")}): later runs' server evidence reads partial`);
  return changed.length > 0;
}
function servedLine(name, coverage) {
  const log = coverage.requests;
  if (!log) return null;
  if (log.state === "request_log_lost") return `${name}: the app's request log was lost${log.overflow ? " (over its cap)" : ""}`;
  if (log.state === "transport_uncounted") return `${name}: the app took requests Peeps can't count, such as HTTP/2`;
  const inFlight = log.inFlight > 0 ? `, ${log.inFlight} still in flight at the stop` : "";
  return `${name}: the app served ${log.lines.length} request(s), ${log.probes} readiness probe(s) left out${inFlight}`;
}
var served = (name, coverage) => {
  const line = servedLine(name, coverage);
  if (line) say4(line);
};
var timing = (name, t) => t && say4(`${name}: reset ${(t.resetMs / 1e3).toFixed(1)} s, ready ${(t.readyMs / 1e3).toFixed(1)} s, tests ${(t.testsMs / 1e3).toFixed(1)} s, stop ${(t.stopMs / 1e3).toFixed(1)} s`);
async function runAmbient(input2) {
  const invoke = input2.invoke ?? runInvocation;
  const build = input2.buildDir ?? realBuildDir(input2.nextDir);
  build.snapshot();
  const run = await invoke(input2.app, { dir: import_node_path15.default.join(input2.coverageDir, "ambient"), preload: input2.preload, kind: "ambient", defer: true, startAfter: input2.startAfter, probe: true }, input2.runTests);
  timing("ambient", run.timings);
  const rewrote = settleBuild(build);
  return { exitCode: run.exitCode, read: run.read ?? (() => run.coverage), timings: run.timings, build, rewrote };
}
function specFilter(file) {
  return `^${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}
var elsewhere = { keys: [], loaded: [], partial: ["code"], reasons: ["other_invocation"] };
async function recordServer(input2) {
  const invoke = input2.invoke ?? runInvocation;
  const preload = input2.preload.split(import_node_path15.default.sep).join("/");
  const ownCode = (file) => file === preload;
  const footprint = (coverage) => serverFootprint(coverage, input2.scripts, input2.nextDir, input2.sources, ownCode, input2.tracked);
  const ambientRun = await (input2.ambient ?? runAmbient({ app: input2.app, preload: input2.preload, coverageDir: input2.coverageDir, nextDir: input2.nextDir, runTests: () => input2.runTests(null, 0), invoke, buildDir: input2.buildDir }));
  let exitCode = ambientRun.exitCode;
  let tainted = ambientRun.rewrote;
  const taint = (fp) => ({ ...fp, partial: ["code"], reasons: [...fp.reasons, "build_dir_changed"] });
  let ambient;
  let deferred = () => {
    const coverage = ambientRun.read();
    served("ambient", coverage);
    ambientInvocation.log = coverage.requests ?? null;
    ambientInvocation.problems = [...coverage.problems];
    ambient = footprint(coverage);
    if (ambient.reasons.length > 0) say4(`the ambient run's server evidence is partial (${ambient.reasons.join(", ")}): every test's is`);
  };
  const flush = () => {
    const work = deferred;
    deferred = null;
    work?.();
  };
  const byTest = /* @__PURE__ */ new Map();
  const ambientInvocation = { log: null, tests: [], buildChanged: ambientRun.rewrote, index: 0 };
  const invocations = [ambientInvocation];
  const counts = () => {
    const out = /* @__PURE__ */ new Map();
    for (const { testId, file, unplanned } of input2.attempts()) out.set(testId, { count: (out.get(testId)?.count ?? 0) + 1, file, unplanned: unplanned === true });
    return out;
  };
  for (const [i, files] of groupsOf(input2.specs, input2.perRun).entries()) {
    const before = counts();
    const run = await invoke(input2.app, { dir: import_node_path15.default.join(input2.coverageDir, `spec-${i}`), preload: input2.preload, kind: "spec", defer: true, probe: true }, () => {
      const tests = input2.runTests(files, i + 1);
      let failed;
      const work = setTimeout(() => {
        try {
          flush();
        } catch (error) {
          failed = error;
        }
      }, MAP_AFTER_MS);
      return tests.finally(() => {
        clearTimeout(work);
        if (failed !== void 0) throw failed;
        flush();
      });
    });
    if (run.exitCode !== 0) exitCode = run.exitCode;
    const label = files.map((file) => import_node_path15.default.basename(file)).join(", ");
    timing(label, run.timings);
    const after = counts();
    const rewrote = settleBuild(input2.buildDir ?? ambientRun.build);
    if (rewrote) tainted = true;
    const servedTainted = tainted;
    const invocation = { log: null, tests: [], buildChanged: servedTainted, index: i + 1 };
    invocations.push(invocation);
    const read = run.read ?? (() => run.coverage);
    flush();
    deferred = () => {
      const coverage = read();
      served(label, coverage);
      invocation.log = coverage.requests ?? null;
      invocation.problems = [...coverage.problems];
      const mapped = footprint(coverage);
      const own = servedTainted ? taint(mapped) : mapped;
      if (own.reasons.length > 0) say4(`${label}: server evidence partial (${own.reasons.join(", ")})`);
      for (const [id, { count: count2, file, unplanned }] of after) {
        if (count2 === (before.get(id)?.count ?? 0)) continue;
        if (unplanned) {
          invocation.tests.push(id);
          continue;
        }
        byTest.set(id, file !== null && files.includes(file) && !byTest.has(id) ? own : elsewhere);
        invocation.tests.push(id);
      }
    };
  }
  flush();
  return { exitCode, server: { ambient, byTest, invocations } };
}

// src/evidence/server/isolation.ts
var ordered = (set) => ISOLATION_FLAGS.filter((flag2) => set.has(flag2));
function attemptIsolation(attempts, log, options) {
  const sorted = attempts.filter((a) => !ranNothing(a)).sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  const clipped = /* @__PURE__ */ new Set();
  const ran = sorted.map((a, i) => {
    const next = sorted[i + 1];
    if (!next || a.endMs <= next.beginMs || a.slotEndMs === void 0 || a.slotEndMs >= a.endMs || a.slotEndMs > next.beginMs) return a;
    const kept = { ...a, endMs: a.slotEndMs };
    clipped.add(kept);
    return kept;
  });
  const slots = new Set(ran.map((a) => a.parallelIndex));
  const oneSlot = slots.size <= 1 && !slots.has(void 0);
  const usable = options.workers === 1 && oneSlot && log.state === "ok" && options.resetPath !== null;
  const none = (a) => ({ testId: a.testId, retry: a.retry, repeatEachIndex: a.repeatEachIndex, flags: [] });
  if (!usable) return ran.map(none);
  const lines = [...log.lines].sort((a, b) => a.startMs - b.startMs || a.pid - b.pid || a.seq - b.seq);
  const within = (a, l) => l.startMs >= a.beginMs && l.startMs < a.endMs;
  const inWindow = (a) => lines.filter((l) => within(a, l));
  const overlaps = (a) => ran.some((b) => b !== a && b.beginMs < a.endMs && a.beginMs < b.endMs);
  const isReset = (l) => options.resetIsTotal === true && l !== void 0 && l.method === "POST" && l.path === options.resetPath && l.status === 200 && l.endMs !== null;
  const first = (own) => {
    const head = own.find((l) => !own.some((m) => m.startMs < l.startMs || m.startMs === l.startMs && m.pid === l.pid && m.seq < l.seq));
    if (!head) return void 0;
    return own.some((m) => m !== head && m.startMs === head.startMs && m.pid !== head.pid) ? void 0 : head;
  };
  const openingReset = (own) => {
    const head = first(own);
    if (!isReset(head)) return void 0;
    return own.every((l) => l === head || l.pid === head.pid && l.startMs >= head.endMs) ? head : void 0;
  };
  return ran.map((a, index) => {
    if (overlaps(a)) return none(a);
    const own = inWindow(a);
    const next = ran[index + 1];
    const nextReset = next ? openingReset(inWindow(next)) : void 0;
    const boundary = next ? nextReset ? nextReset.startMs : next.beginMs : Number.POSITIVE_INFINITY;
    const flags = /* @__PURE__ */ new Set(["non_overlapping"]);
    if (openingReset(own)) flags.add("reset_first");
    if (options.teardownProven === true && !clipped.has(a) && !lines.some((l) => l.startMs >= a.endMs && l.startMs < boundary && !isBuildStatic(l.path, options.basePath))) flags.add("teardown_verified");
    const finished = (l) => l.status !== null && l.endMs !== null && l.endMs <= boundary || l.handlerEndMs !== void 0 && l.handlerEndMs <= boundary;
    const confined = (l) => nextReset !== void 0 && l.pid === nextReset.pid && options.confined?.(l) === true;
    if (!clipped.has(a) && own.every((l) => finished(l) || confined(l))) flags.add("work_drained");
    return { testId: a.testId, retry: a.retry, repeatEachIndex: a.repeatEachIndex, flags: ordered(flags) };
  });
}
function ranNothing(attempt) {
  return attempt.status === "skipped" && attempt.endMs === attempt.beginMs;
}
function ownedCleanly(problems) {
  return problems.length === 0;
}
function isolationNeeded(run) {
  return run.codecVersion >= 3 && run.appGiven && run.targeted && !run.ranFullSuite;
}
function windowsOf(records) {
  const out = [];
  for (const r of records) {
    if (typeof r.workerStartMs !== "number" || typeof r.workerEndMs !== "number" || typeof r.status !== "string") continue;
    const slot = typeof r.workerSlotEndMs === "number" && r.workerSlotEndMs < r.workerEndMs ? { slotEndMs: r.workerSlotEndMs } : {};
    out.push({ testId: r.testId, retry: r.retry, repeatEachIndex: r.repeatEachIndex ?? 0, beginMs: r.workerStartMs, endMs: r.workerEndMs, status: r.status, ...typeof r.parallelIndex === "number" ? { parallelIndex: r.parallelIndex } : {}, ...slot });
  }
  return out;
}
function routeMeetsPath(route, path31) {
  return surfaceMeetsPath(route.replace(/^route:/, ""), path31);
}
function resetIsTotal(states, resetPath) {
  if (!states || resetPath === null) return false;
  const serving = states.filter((state) => routeMeetsPath(state.route, resetPath));
  return serving.length > 0 && serving.every((state) => state.totalReset === true);
}
function resetNotTotalWhy(states, resetPath) {
  if (resetIsTotal(states, resetPath)) return null;
  const serving = (states ?? []).filter((state) => resetPath !== null && routeMeetsPath(state.route, resetPath));
  if (serving.length === 0) return "no route state for it";
  const reason = serving.find((state) => state.totalReset !== true && state.notTotal)?.notTotal;
  return reason ?? "no proven reset in its code";
}
function confinedBy(states) {
  if (!states) return () => false;
  return (line) => {
    const serving = states.filter((state) => routeMeetsPath(state.route, line.path));
    return serving.length > 0 && serving.every((state) => state.guards.length === 0 && !state.lateRegistration && state.stores.every((store) => store.id.startsWith("store:process:") && store.id !== "store:process:*"));
  };
}

// src/evidence/server/reset-route.ts
var import_node_path16 = __toESM(require("node:path"));
var BUDGET_MS2 = 1e4;
async function workspaceFixtureFacts(workspace, specs2, options = {}) {
  const answer = await runBundled(
    options.scanner ?? import_node_path16.default.join(__dirname, "reach.js"),
    { kind: "resetRoute", root: workspace, specs: specs2 },
    options.budgetMs ?? BUDGET_MS2
  ).catch(() => null);
  if (!answer || answer === "timeout" || typeof answer.resetPath !== "string") return { resetPath: null, teardownProven: false };
  return { resetPath: answer.resetPath, teardownProven: answer.teardownProven === true };
}
async function workspaceContracts(workspace, specs2, options = {}) {
  const answer = await runBundled(
    options.scanner ?? import_node_path16.default.join(__dirname, "reach.js"),
    { kind: "resetRoute", root: workspace, specs: specs2, direct: true, ...options.files ? { files: options.files } : {}, deadlineMs: Math.max(1e3, (options.budgetMs ?? BUDGET_MS2) - 2e3) },
    options.budgetMs ?? BUDGET_MS2
  ).catch(() => null);
  if (!answer || answer === "timeout") return null;
  const resetPath = typeof answer.resetPath === "string" ? answer.resetPath : null;
  const direct = answer.direct && typeof answer.direct === "object" ? answer.direct : null;
  return { resetPath, teardownProven: resetPath !== null && answer.teardownProven === true, resetBlind: resetPath !== null && answer.resetBlind === true, contracts: Array.isArray(answer.contracts) ? answer.contracts : null, direct };
}

// src/evidence/server/test-effects.ts
var ALL_STORES = "store:*";
var BLIND_IDS = /* @__PURE__ */ new Set([ALL_STORES, "store:process:*"]);
var ACCESS = { reader: "reader", registers: "registers" };
function testEffects(routes, reached, direct = { writes: [], reads: [] }, blind = /* @__PURE__ */ new Set()) {
  const table = new Map(routes.map((r) => [r.route, r.stores]));
  const writes = new Set(direct.writes);
  const reads = /* @__PURE__ */ new Set([...direct.reads, ...direct.writes]);
  for (const id of reached) {
    const stores = table.get(id);
    if (!stores) {
      writes.add(ALL_STORES);
      reads.add(ALL_STORES);
      continue;
    }
    for (const { id: store, access } of stores) {
      if (blind.has(id) && access === "writer" && BLIND_IDS.has(store)) {
        writes.add(store);
        continue;
      }
      reads.add(store);
      if (access !== ACCESS.reader && access !== ACCESS.registers) writes.add(store);
    }
  }
  return { writes: [...writes].sort(), reads: [...reads].sort() };
}

// src/evidence/compose-v3.ts
var EVERY_STORE = { writes: ["store:*"], reads: ["store:*"] };
var sameIdentity = (a, b) => a.path === b.path && a.project === b.project && a.repeat === b.repeat && a.titlePath.length === b.titlePath.length && a.titlePath.every((t, i) => t === b.titlePath[i]);
var canonical2 = (route) => route.replace(/%5f/gi, "_");
var WILDCARD = /(?:^|\/)(?:\*\*?\+?|:[^/]+)(?:\/|$)/;
var attemptKey = (testId, retry, repeat) => `${testId}\0${retry}\0${repeat}`;
var recordRanNothing = (r) => typeof r.workerStartMs === "number" && typeof r.workerEndMs === "number" && ranNothing({ status: r.status, beginMs: r.workerStartMs, endMs: r.workerEndMs });
function specOf(record, files) {
  if (record.identity && files.has(record.identity.path)) return record.identity.path;
  const file = (record.file ?? "").split("\\").join("/");
  return [...files.keys()].find((f) => file.endsWith(`/${f}`)) ?? null;
}
function reachedRoutes(paths, states, appRoutes) {
  const out = /* @__PURE__ */ new Set();
  for (const raw of paths) {
    const p = canonical2(raw);
    const meets = (route) => WILDCARD.test(p) ? patternsIntersect(route, p) : surfaceMeetsFetched(route, p);
    const serving = states.filter((state) => canonical2(state.route) === `route:${p}` || meets(canonical2(state.route).replace(/^route:/, "")));
    if (serving.length > 0) for (const state of serving) out.add(state.route);
    else if (appRoutes === null || appRoutes.some((route) => canonical2(route) === p || meets(canonical2(route)))) out.add(`route:unknown:${raw}`);
  }
  return [...out];
}
function composeV3Parts(input2) {
  const bounds = /* @__PURE__ */ new Map();
  const producers = /* @__PURE__ */ new Map();
  const planned = input2.records.filter((r) => r.runId !== "");
  const own = new Set(planned.map((r) => r.runId));
  for (const record of planned) {
    const found = input2.attributed.locate(record);
    bounds.set(record.runId, found?.bound ?? { state: "all_routes", cause: "address" });
    producers.set(record.runId, (found?.producers ?? []).map((f) => `file:${f}`));
  }
  const effects = /* @__PURE__ */ new Map();
  if (input2.states) {
    const table = input2.states.map(({ route, stores }) => ({ route, stores }));
    const resetPath = input2.isolation?.resetPath ?? null;
    const blindReset = input2.isolation?.resetBlind === true && resetPath !== null && resetIsTotal(input2.states, resetPath) ? new Set(input2.states.filter((st) => routeMeetsPath(st.route, resetPath)).map((st) => st.route)) : /* @__PURE__ */ new Set();
    const contractSpecs = new Set(input2.contractFiles ?? []);
    for (const [run2, bound] of bounds) {
      if (!input2.direct || bound.state === "unqualified") {
        if (bound.state !== "verified") effects.set(run2, EVERY_STORE);
        continue;
      }
      const record = planned.find((r) => r.runId === run2);
      const direct = specOf(record, input2.direct);
      const blind = direct !== null && input2.contractFiles !== null && !contractSpecs.has(direct) ? blindReset : /* @__PURE__ */ new Set();
      const reached = bound.state === "verified" ? bound.routes : resetPath !== null ? [resetPath] : [];
      effects.set(run2, testEffects(table, reachedRoutes(reached, input2.states, input2.routes), direct ? input2.direct.get(direct) : EVERY_STORE, blind));
    }
  }
  const isolation = /* @__PURE__ */ new Map();
  if (input2.isolation) {
    const options = { ...input2.isolation, resetIsTotal: resetIsTotal(input2.states, input2.isolation.resetPath), teardownProven: input2.isolation.teardownProven === true, confined: confinedBy(input2.states) };
    const seen = /* @__PURE__ */ new Map();
    for (const invocation of input2.invocations) for (const id of new Set(invocation.tests)) seen.set(id, (seen.get(id) ?? 0) + 1);
    const entries = /* @__PURE__ */ new Map();
    for (const invocation of input2.invocations) {
      const tests = new Set(invocation.tests);
      if (tests.size === 0) continue;
      if (!invocation.log || invocation.log.state !== "ok" || !invocation.problems || !ownedCleanly(invocation.problems)) continue;
      if ([...tests].some((id) => (seen.get(id) ?? 0) > 1)) continue;
      const ran = input2.jobRecords.filter((r) => tests.has(r.testId) && (r.invocation === void 0 || invocation.index === void 0 || r.invocation === invocation.index));
      if ([...tests].some((id) => !ran.some((r) => r.testId === id))) continue;
      const windows = windowsOf(ran);
      if (windows.length !== ran.length) continue;
      for (const attempt of attemptIsolation(windows, invocation.log, options)) entries.set(attemptKey(attempt.testId, attempt.retry, attempt.repeatEachIndex), { retry: attempt.retry, repeatEachIndex: attempt.repeatEachIndex, flags: attempt.flags });
    }
    const byRun = /* @__PURE__ */ new Map();
    for (const r of planned) byRun.set(r.runId, [...byRun.get(r.runId) ?? [], r]);
    const placed = new Set(input2.invocations.filter((i) => i.log && i.log.state === "ok" && i.problems && ownedCleanly(i.problems)).flatMap((i) => i.tests));
    for (const [run2, records] of byRun) {
      const retries = records.map((r) => r.retry);
      if (records.some((r) => (r.repeatEachIndex ?? 0) > 0) || new Set(retries).size !== retries.length) continue;
      const list2 = [];
      let whole3 = true;
      for (const r of records) {
        const entry = entries.get(attemptKey(r.testId, r.retry, r.repeatEachIndex ?? 0));
        if (entry) list2.push(entry);
        else if (!(recordRanNothing(r) && placed.has(r.testId) && (seen.get(r.testId) ?? 0) === 1)) whole3 = false;
      }
      if (whole3) isolation.set(run2, list2);
    }
  }
  let contracts;
  if (input2.inventory && input2.contractFiles) {
    const files = new Set(input2.contractFiles);
    const inContractFile = (r) => r.identity ? files.has(r.identity.path) : [...files].some((f) => (r.file ?? "").split("\\").join("/").endsWith(`/${f}`));
    const contract = planned.filter(inContractFile);
    const whole3 = contract.every((r) => r.identity && input2.inventory.some((i) => sameIdentity(i, r.identity)));
    if (whole3) contracts = [...new Set(contract.map((r) => r.runId))].sort();
  }
  const { cause, run } = input2.attributed.result.qualification;
  const verdicts = input2.attributed.result.landed ?? {};
  const landed = new Map([...bounds.keys()].map((run2) => [run2, Object.hasOwn(verdicts, run2) && verdicts[run2] === true]));
  return {
    bounds,
    producers,
    isolation,
    effects,
    landed,
    ...input2.inventory ? { inventory: input2.inventory } : {},
    ...contracts ? { contracts } : {},
    // Each invocation's runs of this batch only (another project's batch has its own footprints);
    // one with none of them (the ambient one, another project's) isn't written: the codec refuses
    // an invocation with no runs, and its verdict is already the qualification's.
    invocations: input2.attributed.result.invocations.map((i) => ({ ...i, runs: i.runs.filter((r) => own.has(r)) })).filter((i) => i.runs.length > 0),
    // A refusal another batch's run caused still refuses this one: its cause stays, its run isn't a member here.
    qualification: { cause, run: run !== null && own.has(run) ? run : null, file: null }
  };
}

// src/reach/index.ts
var import_node_path17 = __toESM(require("node:path"));

// src/reach/checkout.ts
async function readCheckout(repository, sha) {
  const { git, workspace } = repository;
  let root;
  let base;
  try {
    root = (await git("rev-parse", "--show-toplevel")).trim();
    if (root !== workspace) return { ok: false, why: "not_merge" };
    if ((await git("rev-parse", "HEAD")).trim() !== sha) return { ok: false, why: "not_merge" };
    if ((await git("rev-parse", "--is-shallow-repository")).trim() === "true") {
      await git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--deepen=1", "origin", sha);
    }
    await git("rev-parse", "--verify", "--quiet", "HEAD^2");
    base = (await git("rev-parse", "--verify", "--quiet", "HEAD^1")).trim();
  } catch {
    return { ok: false, why: "not_merge" };
  }
  let changes;
  try {
    changes = parseDiff(
      await git(
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "-U0",
        "-M",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "HEAD^1",
        "HEAD"
      )
    );
    const present = changes.filter((c) => c.status !== "deleted").map((c) => c.path);
    if (present.length > 0 && present.length <= 300) {
      const dirty = await git("diff", "--name-only", "HEAD", "--", ...present);
      if (dirty.trim() !== "") return { ok: false, why: "dirty_checkout" };
    }
  } catch {
    return { ok: false, why: "unreadable_diff" };
  }
  return { ok: true, root, base, changes };
}
function headerPath(line) {
  const rest = line.slice("diff --git a/".length);
  const middle = (rest.length - " b/".length) / 2;
  if (rest.slice(middle, middle + 3) === " b/" && rest.slice(0, middle) === rest.slice(middle + 3)) return rest.slice(0, middle);
  const match = /^(.+) b\/(.+)$/.exec(rest);
  if (!match) throw new Error(`An unreadable diff header: ${line}`);
  return match[2];
}
function parseDiff(diff) {
  const lines = diff.split("\n");
  const out = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("diff --git ")) {
      current = { path: headerPath(line), status: "modified", binary: false, hunks: [] };
      out.push(current);
    } else if (!current) {
      if (line !== "") throw new Error(`Diff text outside a file: ${line}`);
    } else if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = line.slice("rename from ".length);
    } else if (line.startsWith("rename to ")) {
      current.path = line.slice("rename to ".length);
    } else if (line.startsWith("deleted file mode ")) {
      current.status = "deleted";
    } else if (line.startsWith("new file mode ")) {
      current.status = "added";
    } else if (line.startsWith("Binary files ")) {
      current.binary = true;
    } else if (line.startsWith("@@ ")) {
      const header = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!header) throw new Error(`An unreadable hunk header: ${line}`);
      const hunk = { newStart: Number(header[2]), newCount: Number(header[3] ?? 1), removed: [], added: [] };
      const removed = Number(header[1] ?? 1);
      for (let n = 0; n < removed; n++) hunk.removed.push(lines[++i].slice(1));
      for (let n = 0; n < hunk.newCount; n++) hunk.added.push(lines[++i].slice(1));
      while (lines[i + 1]?.startsWith("\\")) i++;
      current.hunks.push(hunk);
    }
  }
  return out;
}

// src/reach/git.ts
var import_node_child_process4 = require("node:child_process");
var import_promises10 = require("node:fs/promises");
var import_node_util2 = require("node:util");
var execFileAsync2 = (0, import_node_util2.promisify)(import_node_child_process4.execFile);
var MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
async function localRepository(workspace, deadline = Number.POSITIVE_INFINITY) {
  return {
    workspace: await (0, import_promises10.realpath)(workspace),
    async git(...args) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("Out of time");
      const { stdout } = await execFileAsync2("git", args, {
        cwd: workspace,
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: Math.min(6e4, left),
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      });
      return stdout;
    }
  };
}

// src/reach/limits.ts
var MAX_REACH_BYTES = 256 * 1024;
function capReach(reach) {
  if (Buffer.byteLength(JSON.stringify(reach)) <= MAX_REACH_BYTES) return reach;
  return { ...reach, global: true, why: reach.why ?? "too_many_surfaces", surfaces: [], reasons: reach.reasons.slice(0, 1), changedFiles: [], changedTestFiles: [] };
}

// src/reach/index.ts
var REACH_BUDGET_MS = 9e4;
var widened = (why, base = null, changedFiles = []) => capReach({ global: true, why, surfaces: [], reasons: [], changedFiles, changedTestFiles: [], base });
async function computeReach(env, input2, options = {}) {
  if (env.platform !== "github" || env.eventName !== "pull_request" || !env.sha) return void 0;
  const budgetMs = options.budgetMs ?? REACH_BUDGET_MS;
  const started = Date.now();
  try {
    const repository = await localRepository(env.workspace, started + budgetMs);
    const checkout = await readCheckout(repository, env.sha);
    if (!checkout.ok) return widened(checkout.why);
    const changedFiles = checkout.changes.map((change) => change.path);
    const files = (await repository.git("ls-files", "-z")).split("\0").filter(Boolean);
    const remaining = budgetMs - (Date.now() - started);
    if (remaining <= 0) return widened("timeout", checkout.base, changedFiles);
    const answer = await runBundled(
      options.scanner ?? import_node_path17.default.join(__dirname, "reach.js"),
      { root: checkout.root, files, changes: checkout.changes, specFiles: input2.specFiles, base: checkout.base, deadlineMs: remaining },
      remaining
    );
    if (answer === "timeout") return widened("timeout", checkout.base, changedFiles);
    if (answer === null) return widened("scan_failed", checkout.base, changedFiles);
    return capReach(answer);
  } catch (error) {
    console.log(`[peeps] could not read what this pull request reaches, so everything runs: ${String(error).slice(0, 300)}`);
    return widened("scan_failed");
  }
}

// src/reach/preflight.ts
var PREFLIGHT_PATH = "/api/v1/ci/targeted-runs";
var PREFLIGHT_TIMEOUT_MS = 3e3;
var TARGETED_RUNS_PROTOCOL = 2;
var NONE = { protocol: false, scan: false };
function readPreflight(answer) {
  if (typeof answer !== "object" || answer === null) return NONE;
  const { scan, protocolVersion } = answer;
  if (typeof protocolVersion !== "number" || !Number.isSafeInteger(protocolVersion) || protocolVersion < TARGETED_RUNS_PROTOCOL) return NONE;
  const { projects } = answer;
  const collect = (Array.isArray(projects) ? projects : []).map(readCollect).filter((c) => c !== null);
  return { protocol: true, scan: scan === true, ...collect.length > 0 ? { collect } : {} };
}
function readCollect(project) {
  if (typeof project !== "object" || project === null) return null;
  const { projectId, collect } = project;
  if (typeof projectId !== "string" || projectId === "" || typeof collect !== "object" || collect === null) return null;
  const { coverage, fingerprint, tables, key, keyVersion, codecVersions } = collect;
  const parsed = typeof key === "string" && /^[0-9a-f]{64}$/.test(key) ? parseProjectKey(key) : null;
  if (!parsed || typeof keyVersion !== "string" || !/^V[1-9][0-9]*$/.test(keyVersion)) return null;
  if (coverage !== true && fingerprint !== true) return null;
  return { projectId, coverage: coverage === true, fingerprint: fingerprint === true, tables: tables === true, key: parsed, keyVersion, codecVersion: codecVersionOf(codecVersions) };
}
function codecVersionOf(offered) {
  const readable2 = Array.isArray(offered) ? offered.filter((v) => Number.isInteger(v) && v >= 1 && v <= RECORDING_CODEC_VERSION) : [];
  return readable2.length > 0 ? Math.max(...readable2) : 1;
}
var addMask = (line) => console.log(line);
function announceFieldsOf(negotiated) {
  return negotiated.protocol ? { canNarrow: true, protocolVersion: TARGETED_RUNS_PROTOCOL } : {};
}
async function negotiateTargetedRuns(env, peeps, log = addMask) {
  if (env.platform !== "github") return NONE;
  let timer;
  try {
    const answer = await Promise.race([
      peeps.get(PREFLIGHT_PATH, AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS)),
      // The token comes first, and its retries aren't under that signal.
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), PREFLIGHT_TIMEOUT_MS);
      })
    ]);
    const negotiated = readPreflight(answer);
    for (const { key } of negotiated.collect ?? []) for (const text4 of [key.toString("hex"), key.toString("base64url")]) log(`::add-mask::${text4}`);
    return { ...negotiated, scan: negotiated.scan && env.eventName === "pull_request" };
  } catch {
    return NONE;
  } finally {
    clearTimeout(timer);
  }
}

// src/mask-artifacts.ts
var import_node_child_process8 = require("node:child_process");
var import_node_crypto11 = require("node:crypto");
var import_node_fs11 = require("node:fs");
var import_promises15 = require("node:fs/promises");
var import_node_os8 = require("node:os");
var import_node_path23 = __toESM(require("node:path"));

// src/tools.ts
var import_node_child_process7 = require("node:child_process");
var import_node_crypto10 = require("node:crypto");
var import_node_fs10 = require("node:fs");
var import_promises14 = require("node:fs/promises");
var import_node_os7 = require("node:os");
var import_node_path22 = __toESM(require("node:path"));
var import_node_util3 = require("node:util");

// src/appium.ts
var import_node_child_process6 = require("node:child_process");
var import_node_crypto9 = require("node:crypto");
var import_node_fs9 = require("node:fs");
var import_promises12 = require("node:fs/promises");
var import_node_os5 = require("node:os");
var import_node_path20 = __toESM(require("node:path"));
var import_node_url3 = require("node:url");

// src/appium-reporter.ts
var import_node_fs7 = require("node:fs");
var import_node_path18 = __toESM(require("node:path"));
var TITLE_PATH_SEPARATOR = " \u203A ";
function repoRelative(workspace, abs) {
  const attempt = (root, file) => {
    const rel = import_node_path18.default.relative(root, file).split(import_node_path18.default.sep).join("/");
    return rel === "" || rel === ".." || rel.startsWith("../") || import_node_path18.default.isAbsolute(rel) ? null : rel;
  };
  const direct = attempt(workspace, abs);
  if (direct !== null) return direct;
  try {
    return attempt((0, import_node_fs7.realpathSync)(workspace), (0, import_node_fs7.realpathSync)(abs));
  } catch {
    return null;
  }
}
function identityKey2(test) {
  return `${test.path}
${test.titlePath}`;
}
var MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
function pageSourceExtension(source, context) {
  if (context && /^(WEBVIEW|CHROMIUM)/i.test(context)) return "html";
  const head = source.trimStart().slice(0, 512);
  if (/^<\?xml|^<hierarchy[\s>]|^<AppiumAUT[\s>]/i.test(head)) return "xml";
  if (/^<!doctype html|<html[\s>]/i.test(head)) return "html";
  return context && /^NATIVE/i.test(context) ? "xml" : "html";
}
var MAX_VIDEO_BYTES = 100 * 1024 * 1024;
var STOP_TIMEOUT_MS2 = 12e4;
var FRAME_TIMEOUT_MS = 1e4;
var VIDEO_HOOK_BUDGET_MS = STOP_TIMEOUT_MS2 + 8 * FRAME_TIMEOUT_MS + 3e4;

// src/environment.ts
function nameForLog(name) {
  return name.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/##\[/g, "## [");
}
function urlForLog(baseUrl) {
  if (baseUrl.includes("@")) return "<unreadable URL>";
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "<unreadable URL>";
    return url.pathname === "/" ? url.origin : `${url.origin}${url.pathname}`;
  } catch {
    return "<unreadable URL>";
  }
}
function hideEnvironmentUrls(vars) {
  const hidden = [...new Set(Object.values(vars).filter((v) => v.includes("@")))].sort((a, b) => b.length - a.length);
  return (text4) => hidden.reduce((out, value) => out.split(value).join("<unreadable URL>"), text4);
}
function planEnvironmentVariables(planEnv, current) {
  const preview = current.PEEPS_PREVIEW_URL;
  const previewFallback = (prefix) => preview && !current.BASE_URL ? { BASE_URL: preview, log: `${prefix}BASE_URL ${urlForLog(preview)} (the Vercel preview of the checked-out commit)` } : null;
  if (!planEnv) {
    const fallback = previewFallback("[peeps] no Peeps environment; ");
    return fallback ? { vars: { BASE_URL: fallback.BASE_URL }, log: fallback.log } : { vars: {}, log: "" };
  }
  const vars = { PEEPS_ENVIRONMENT: planEnv.name };
  const name = nameForLog(planEnv.name);
  if (!planEnv.baseUrl) {
    const fallback = previewFallback(`[peeps] environment ${name} (no BASE_URL in Peeps); `);
    if (fallback) return { vars: { ...vars, BASE_URL: fallback.BASE_URL }, log: fallback.log };
    return { vars, log: `[peeps] environment ${name} (no BASE_URL in Peeps)` };
  }
  vars.PEEPS_BASE_URL = planEnv.baseUrl;
  const url = urlForLog(planEnv.baseUrl);
  if (current.BASE_URL) {
    return {
      vars,
      log: `[peeps] environment ${name}; the workflow's BASE_URL runs, not ${url} (also in PEEPS_BASE_URL)`
    };
  }
  vars.BASE_URL = planEnv.baseUrl;
  return { vars, log: `[peeps] environment ${name}, BASE_URL ${url}` };
}

// src/json-fit.ts
function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}
function jsonFitLength(text4, offset, maxChars, maxBytes) {
  let lo = 0;
  let hi = Math.min(text4.length - offset, maxChars, maxBytes);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (jsonBytes(text4.slice(offset, offset + mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const last = text4.charCodeAt(offset + lo - 1);
  return lo > 0 && last >= 55296 && last <= 56319 ? lo - 1 : lo;
}

// src/plan.ts
async function requestPlan(peeps, sessionId, body) {
  let repeated = false;
  try {
    return await setupCall(peeps, `/api/v1/ci/batches/${sessionId}/plan`, body, { onRetry: () => repeated = true });
  } catch (error) {
    if (!repeated && error instanceof PeepsHttpError && error.status === 409 && error.code === "batch_closed") {
      console.log(
        "[peeps] Peeps closed this batch before the job started (it was cancelled, or Peeps stopped waiting for the job); nothing to run."
      );
      return null;
    }
    throw error;
  }
}

// src/pytest.ts
var import_node_child_process5 = require("node:child_process");
var import_node_crypto8 = require("node:crypto");
var import_node_fs8 = require("node:fs");
var import_promises11 = require("node:fs/promises");
var import_node_os4 = require("node:os");
var import_node_path19 = __toESM(require("node:path"));
var WDIO_CONFIG = /^wdio(\..+)?\.conf\.[cm]?[jt]s$/;
var PLUGIN_DIR = import_node_path19.default.join(__dirname, "..", "python");
var PLUGIN = "peeps_pytest_plugin";
var PLAYWRIGHT_CONFIG = /^playwright(\..+)?\.config\.[cm]?[jt]s$/;
function resolveFramework(env) {
  const declared = env.framework;
  if (declared === "playwright" || declared === "pytest" || declared === "appium") return declared;
  if (declared != null && declared !== "auto") {
    throw new Error(`unknown framework "${declared}": use playwright, pytest, appium or auto`);
  }
  if (env.configPath) return WDIO_CONFIG.test(import_node_path19.default.basename(env.configPath)) ? "appium" : "playwright";
  let names;
  try {
    names = (0, import_node_fs8.readdirSync)(env.workingDirectory);
  } catch {
    return "playwright";
  }
  if (names.some((name) => PLAYWRIGHT_CONFIG.test(name))) return "playwright";
  if (names.some((name) => WDIO_CONFIG.test(name))) return "appium";
  if (names.includes("pytest.ini") || names.includes("conftest.py")) return "pytest";
  const pyproject = import_node_path19.default.join(env.workingDirectory, "pyproject.toml");
  if ((0, import_node_fs8.existsSync)(pyproject) && /^\s*\[tool\.pytest(\.ini_options)?\]/m.test((0, import_node_fs8.readFileSync)(pyproject, "utf8"))) {
    return "pytest";
  }
  return "playwright";
}
var TITLE_PATH_SEPARATOR2 = " \u203A ";
function splitParameter(nodeId) {
  const open3 = nodeId.indexOf("[", Math.max(0, nodeId.indexOf("::")));
  if (open3 === -1 || !nodeId.endsWith("]")) return { head: nodeId, parameter: null };
  return { head: nodeId.slice(0, open3), parameter: nodeId.slice(open3 + 1, -1) };
}
function withoutBrowser(parameter, browser) {
  if (parameter === browser) return null;
  if (parameter.startsWith(`${browser}-`)) return parameter.slice(browser.length + 1);
  if (parameter.endsWith(`-${browser}`)) return parameter.slice(0, -browser.length - 1);
  return parameter;
}
function normalizeRoot(rootDir) {
  const trimmed = rootDir.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "./") return "";
  return trimmed.replace(/^\.\//, "").replace(/\/+$/, "");
}
function pytestNodeIdToTest(nodeId, options = {}) {
  const { head, parameter } = splitParameter(nodeId);
  const [file, ...scopes] = head.split("::");
  if (!file || scopes.length === 0 || scopes.some((scope) => scope === "")) {
    throw new Error(`not a pytest test node id: ${nodeId}`);
  }
  const kept = parameter !== null && options.browser ? withoutBrowser(parameter, options.browser) : parameter;
  const root = normalizeRoot(options.rootDir ?? ".");
  return {
    path: root === "" ? file : `${root}/${file}`,
    titlePath: scopes.join(TITLE_PATH_SEPARATOR2) + (kept === null ? "" : `[${kept}]`)
  };
}
function planKey(test) {
  return `${test.pwProject} ${test.path} ${test.titlePath}`;
}
function plannedPytestTests(collection, rootDir) {
  return collection.items.flatMap((item) => {
    try {
      return [
        {
          ...pytestNodeIdToTest(item.nodeId, { rootDir, browser: item.browser }),
          pwProject: item.browser ?? "",
          nodeId: item.nodeId
        }
      ];
    } catch {
      console.log(`[peeps] not a test node id, not reported: ${item.nodeId}`);
      return [];
    }
  });
}
function nodeIdsForRuns(planned, runs) {
  const nodeIdOf = new Map(planned.map((t) => [planKey(t), t.nodeId]));
  const byNodeId = {};
  const unmatched = [];
  for (const run of runs) {
    const nodeId = nodeIdOf.get(planKey(run));
    if (nodeId === void 0) unmatched.push(run);
    else byNodeId[nodeId] = run;
  }
  return { byNodeId, unmatched };
}
function pytestEnv(extra) {
  const env = { ...process.env, CI: "1", ...extra };
  env.PYTHONPATH = process.env.PYTHONPATH ? `${PLUGIN_DIR}${import_node_path19.default.delimiter}${process.env.PYTHONPATH}` : PLUGIN_DIR;
  if (!("PEEPS_PLAN_FILE" in extra)) delete env.PEEPS_PLAN_FILE;
  if (!("PEEPS_COLLECT_OUT" in extra)) delete env.PEEPS_COLLECT_OUT;
  if (!("PEEPS_SELECT_ONLY" in extra)) delete env.PEEPS_SELECT_ONLY;
  if (!("PEEPS_ARTIFACTS_DIR" in extra)) delete env.PEEPS_ARTIFACTS_DIR;
  if (!("PEEPS_WORKSPACE" in extra)) delete env.PEEPS_WORKSPACE;
  return env;
}
function spawnPytest(args, options) {
  const candidates = process.env.PEEPS_PYTHON ? [process.env.PEEPS_PYTHON] : ["python", "python3"];
  const attempt = (index) => new Promise((resolve, reject) => {
    const child = (0, import_node_child_process5.spawn)(candidates[index], ["-m", "pytest", ...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit"
    });
    let output = "";
    const keep = (chunk) => {
      output = (output + chunk.toString("utf8")).slice(-2e4);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", (error) => {
      if (error.code === "ENOENT" && index + 1 < candidates.length) {
        resolve(attempt(index + 1));
      } else {
        reject(new Error(`could not start ${candidates[index]}: ${error.message}`));
      }
    });
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
  return attempt(0);
}
function configArgs(env) {
  return env.configPath ? ["-c", env.configPath] : [];
}
async function collectPytest(env) {
  const scratch = await (0, import_promises11.mkdtemp)(import_node_path19.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os4.tmpdir)(), "peeps-collect-"));
  const out = import_node_path19.default.join(scratch, "collection.json");
  const { code, output } = await spawnPytest(
    ["--collect-only", "-q", "-p", PLUGIN, ...configArgs(env)],
    { cwd: env.workingDirectory, env: pytestEnv({ PEEPS_COLLECT_OUT: out }), capture: true }
  );
  if (![0, 2, 5].includes(code) || !(0, import_node_fs8.existsSync)(out)) {
    throw new Error(`pytest --collect-only exited with ${code}:
${output.slice(-4e3)}`);
  }
  const collection = JSON.parse(await (0, import_promises11.readFile)(out, "utf8"));
  for (const error of collection.errors) {
    console.log(`[peeps] collection error in ${error.nodeId}:
${error.message}`);
  }
  return collection;
}
function repoRelative2(env, abs) {
  let workspace = env.workspace;
  try {
    workspace = (0, import_node_fs8.realpathSync)(workspace);
  } catch {
  }
  const rel = import_node_path19.default.relative(workspace, abs).split(import_node_path19.default.sep).join("/");
  if (rel === ".." || rel.startsWith("../") || import_node_path19.default.isAbsolute(rel)) {
    throw new Error(`${abs} is outside the repository (${env.workspace})`);
  }
  return rel;
}
function repoRootDir(env, collection) {
  return repoRelative2(env, collection.rootDir) || ".";
}
async function moduleFilePayload(env, collection) {
  const modules = new Set(
    [...collection.items, ...collection.deselected ?? []].map((item) => item.nodeId.split("::")[0])
  );
  const files = [];
  for (const file of [...modules].sort()) {
    const abs = import_node_path19.default.join(collection.rootDir, file);
    const bytes = await (0, import_promises11.readFile)(abs);
    files.push({
      path: repoRelative2(env, abs),
      blobSha: gitBlobSha(bytes),
      content: bytes.toString("utf8")
    });
  }
  return files;
}
async function buildPytestInventoryRequest(env, collection) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  return {
    sha: env.sha,
    framework: "pytest",
    // Node ids are relative to pytest's rootdir; Peeps joins them onto this.
    rootDir: repoRootDir(env, collection),
    // Deselected tests too: they exist, and Peeps must not read their absence
    // from a module it received in full as their removal.
    items: [...collection.items, ...collection.deselected ?? []],
    // A module that failed to collect is present but unread: Peeps must not
    // take its tests' absence from `items` as their deletion.
    collectionErrors: collection.errors.map((error) => error.nodeId),
    files: await moduleFilePayload(env, collection)
  };
}
async function runPytestInventory(env, peeps) {
  const collection = await collectPytest(env);
  const request = await buildPytestInventoryRequest(env, collection);
  console.log(
    `[peeps] inventory: ${collection.items.length} pytest items in ${request.files.length} modules at ${request.sha.slice(0, 7)}`
  );
  const result = await setupCall(peeps, "/api/v1/ci/inventory", request);
  console.log(`[peeps] inventory accepted: ${JSON.stringify(result.results)}`);
}
async function runPytestReport(env, peeps) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const collection = await collectPytest(env);
  const rootDir = repoRootDir(env, collection);
  const planned = plannedPytestTests(collection, rootDir);
  console.log(`[peeps] report: ${planned.length} tests at ${env.sha.slice(0, 7)} (${env.ref ?? "?"})`);
  const jobUrl = env.runUrl;
  const response = await announceRun(peeps, {
    ...announceIdentity(),
    sha: env.sha,
    jobUrl,
    baseUrl: process.env.BASE_URL ?? null,
    tests: planned.map(({ path: p, titlePath, pwProject }) => ({ path: p, titlePath, pwProject })),
    files: await moduleFilePayload(env, collection)
  });
  const runs = response.batches.flatMap((b) => b.runs);
  const unmatched = response.batches.flatMap((b) => b.unmatched);
  console.log(
    `[peeps] planned ${runs.length} run(s) in ${response.batches.length} batch(es); ${unmatched.length} test(s) unknown to Peeps`
  );
  for (const u of unmatched.slice(0, 10)) console.log(`[peeps]   unknown: ${u.path} \u203A ${u.titlePath}`);
  const { byNodeId } = nodeIdsForRuns(planned, runs);
  await executePytestAndReport(env, peeps, {
    collection,
    byNodeId,
    batches: response.batches.map((b) => ({
      batchId: b.batchId,
      batchNumber: b.batchNumber,
      runIds: b.runs.map((r) => r.runId)
    }))
  });
}
async function runPytestDispatched(env, peeps) {
  if (!env.sessionId) throw new Error("`session-id` is required in run mode (Peeps passes it)");
  const collection = await collectPytest(env);
  const rootDir = repoRootDir(env, collection);
  const planned = plannedPytestTests(collection, rootDir);
  const plan = await requestPlan(peeps, env.sessionId, {
    tests: planned.map(({ path: p, titlePath, pwProject }) => ({ path: p, titlePath, pwProject })).slice(0, 2e3)
  });
  if (!plan) return;
  console.log(`[peeps] run: batch ${plan.batchNumber} holds ${plan.runs.length} run(s)`);
  const { byNodeId, unmatched } = nodeIdsForRuns(planned, plan.runs);
  for (const run of unmatched.slice(0, 10)) {
    console.log(`[peeps]   not collected here, not run: ${run.path} \u203A ${run.titlePath}`);
  }
  const nodeIds = Object.keys(byNodeId);
  if (nodeIds.length === 0) {
    await new Closing(peeps).complete(plan.batchId, { reportUploaded: false });
    if (plan.runs.length > 0) {
      throw new Error(`none of the ${plan.runs.length} planned test(s) were collected at this commit`);
    }
    return;
  }
  const environment = planEnvironmentVariables(plan.environment, process.env);
  if (environment.log) console.log(environment.log);
  await executePytestAndReport(env, peeps, {
    collection,
    byNodeId,
    batches: [{ batchId: plan.batchId, batchNumber: plan.batchNumber }],
    nodeIds,
    extraEnv: environment.vars
  });
}
function nodeIdArgument(nodeId, rootDirAbs, cwd) {
  const separator = nodeId.indexOf("::");
  const file = separator === -1 ? nodeId : nodeId.slice(0, separator);
  const rest = separator === -1 ? "" : nodeId.slice(separator);
  let from = cwd;
  try {
    from = (0, import_node_fs8.realpathSync)(cwd);
  } catch {
  }
  const relative = import_node_path19.default.relative(from, import_node_path19.default.join(rootDirAbs, file)).split(import_node_path19.default.sep).join("/");
  return relative + rest;
}
async function executePytestAndReport(env, peeps, input2) {
  const scratch = await (0, import_promises11.mkdtemp)(import_node_path19.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os4.tmpdir)(), "peeps-"));
  const planFile = import_node_path19.default.join(scratch, "plan.json");
  const undeliveredDir = import_node_path19.default.join(scratch, "undelivered");
  const resultsFile = import_node_path19.default.join(scratch, "results.json");
  const outputDir = import_node_path19.default.join(scratch, "output");
  const artifactsDir = import_node_path19.default.join(scratch, "evidence");
  await (0, import_promises11.mkdir)(artifactsDir);
  const runs = Object.fromEntries(
    Object.entries(input2.byNodeId).map(([nodeId, run]) => [
      nodeId,
      { runId: run.runId, credential: run.credential }
    ])
  );
  await (0, import_promises11.writeFile)(planFile, JSON.stringify({ peepsUrl: env.peepsUrl, runs, undeliveredDir }), { mode: 384 });
  const config = env.configPath ? configArgs(env) : input2.collection.iniPath ? ["-c", input2.collection.iniPath] : [];
  const args = ["-p", PLUGIN, "--rootdir", input2.collection.rootDir, ...config];
  if (input2.collection.playwright) args.push("--output", outputDir);
  if (input2.nodeIds) {
    args.push(
      "--",
      ...input2.nodeIds.map((id) => nodeIdArgument(id, input2.collection.rootDir, env.workingDirectory))
    );
  }
  const code = await spawnPytest(args, {
    cwd: env.workingDirectory,
    env: pytestEnv({
      ...input2.extraEnv,
      PEEPS_PLAN_FILE: planFile,
      PEEPS_RESULTS_OUT: resultsFile,
      PEEPS_ARTIFACTS_DIR: artifactsDir,
      // Attachments are refused outside the repository (and pytest's temp).
      PEEPS_WORKSPACE: env.workspace,
      // Run mode executes the plan and nothing else, whatever addopts adds.
      ...input2.nodeIds ? { PEEPS_SELECT_ONLY: "1" } : {}
    }),
    capture: false
  }).then(
    (result) => result.code,
    (error) => {
      console.log(`[peeps] ${String(error)}`);
      return 1;
    }
  );
  const closing = new Closing(peeps, { peepsUrl: env.peepsUrl, dir: undeliveredDir });
  const runIdByOutputDir = await readOutputDirs(resultsFile, input2.byNodeId);
  const uploadDir = await maskedCopy(outputDir, env.sharedSecrets);
  const evidence = await stagedEvidence(await maskedCopy(import_node_path19.default.join(artifactsDir, "upload"), env.sharedSecrets), input2.byNodeId);
  for (const b of input2.batches) {
    try {
      const uploaded = await uploadOutput(peeps, b.batchId, uploadDir, runIdByOutputDir);
      console.log(`[peeps] uploaded ${uploaded} artifact file(s) for batch ${b.batchNumber}`);
    } catch (error) {
      console.log(`[peeps] artifact upload failed for batch ${b.batchId}: ${String(error)}`);
    }
    const mine = evidence.filter(
      (file) => input2.batches.length === 1 || (b.runIds ?? []).includes(file.runId)
    );
    if (mine.length > 0) {
      const uploaded = await uploadEvidence2(peeps, b.batchId, mine);
      console.log(`[peeps] uploaded ${uploaded} test attachment(s) for batch ${b.batchNumber}`);
    }
    try {
      await closing.complete(b.batchId, { reportUploaded: false });
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
  console.log(`[peeps] pytest exited with ${code}`);
  if (code !== 0) process.exitCode = code;
}
async function readOutputDirs(resultsFile, byNodeId) {
  const map = /* @__PURE__ */ new Map();
  try {
    const results = JSON.parse(await (0, import_promises11.readFile)(resultsFile, "utf8"));
    for (const [nodeId, dir] of Object.entries(results.outputDirs ?? {})) {
      const run = byNodeId[nodeId];
      if (run) map.set(import_node_path19.default.basename(dir), run.runId);
    }
  } catch {
  }
  return map;
}
var MAX_UPLOAD_BYTES = 128 * 1024 * 1024;
function artifactName(rel, runIdByOutputDir) {
  const [dir, ...rest] = rel.split("/");
  const runId2 = rest.length > 0 ? runIdByOutputDir.get(dir) : void 0;
  const flat = (runId2 ? [runId2, ...rest] : [dir, ...rest]).join("-").replace(/[^A-Za-z0-9._-]/g, "_");
  if (flat.length <= 200) return `data/${flat}`;
  const ext = import_node_path19.default.extname(flat);
  return `data/${(0, import_node_crypto8.createHash)("sha1").update(rel).digest("hex")}${ext}`;
}
async function* walkOutput(dir, rel = "") {
  let entries;
  try {
    entries = await (0, import_promises11.readdir)(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = import_node_path19.default.join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walkOutput(abs, relPath);
    else if (entry.isFile()) yield { abs, rel: relPath };
  }
}
var MAX_EVIDENCE_BYTES = 25 * 1024 * 1024;
async function stagedEvidence(uploadDir, byNodeId) {
  try {
    if (!(await (0, import_promises11.lstat)(uploadDir)).isDirectory()) return [];
  } catch {
    return [];
  }
  const runIds = Object.values(byNodeId).map((run) => run.runId);
  const staged = [];
  for (const entry of await (0, import_promises11.readdir)(uploadDir, { withFileTypes: true })) {
    const name = entry.name;
    if (!entry.isFile() || !/^[A-Za-z0-9._-]{1,200}$/.test(name)) {
      console.log(`[peeps] not uploading ${JSON.stringify(name)}: not a staged attachment`);
      continue;
    }
    const runId2 = runIds.find((id) => name.startsWith(`${id}-evidence-`));
    if (runId2 === void 0) continue;
    staged.push({ abs: import_node_path19.default.join(uploadDir, name), name, runId: runId2 });
  }
  return staged.sort((a, b) => a.name.localeCompare(b.name));
}
async function uploadEvidence2(peeps, batchId, files) {
  let uploaded = 0;
  for (const file of files) {
    try {
      const info = await (0, import_promises11.lstat)(file.abs);
      const cap = /-evidence-video\.mp4$/.test(file.name) ? MAX_VIDEO_BYTES : MAX_EVIDENCE_BYTES;
      if (!info.isFile() || info.size > cap) {
        console.log(`[peeps] skipping attachment ${file.name}: not a file within ${cap} bytes`);
        continue;
      }
      await peeps.postBytes(
        `/api/v1/ci/batches/${batchId}/artifacts?path=${encodeURIComponent(`data/${file.name}`)}`,
        await (0, import_promises11.readFile)(file.abs)
      );
      uploaded += 1;
    } catch (error) {
      console.log(`[peeps] skipped attachment ${file.name}: ${String(error).slice(0, 200)}`);
    }
  }
  return uploaded;
}
async function uploadOutput(peeps, batchId, outputDir, runIdByOutputDir) {
  let uploaded = 0;
  for await (const file of walkOutput(outputDir)) {
    const info = await (0, import_promises11.stat)(file.abs);
    if (info.size > MAX_UPLOAD_BYTES) {
      console.log(`[peeps] skipping ${file.rel}: ${info.size} bytes exceeds the upload limit`);
      continue;
    }
    const name = artifactName(file.rel, runIdByOutputDir);
    try {
      await peeps.postBytes(
        `/api/v1/ci/batches/${batchId}/artifacts?path=${encodeURIComponent(name)}`,
        await (0, import_promises11.readFile)(file.abs)
      );
      uploaded += 1;
    } catch (error) {
      console.log(`[peeps] skipped ${file.rel}: ${String(error).slice(0, 200)}`);
    }
  }
  return uploaded;
}

// src/appium.ts
var COLLECTOR = import_node_path20.default.join(__dirname, "..", "dist", "appium-collect.mjs");
var APPIUM_REPORTER = import_node_path20.default.join(__dirname, "..", "dist", "appium-reporter.js");
var DEFAULT_CONFIGS = ["ts", "mts", "js", "mjs", "cjs", "cts"].map((ext) => `wdio.conf.${ext}`);
var COLLECT_TIMEOUT_MS = 10 * 60 * 1e3;
async function readAppiumCapabilities(env, configPath = wdioConfigPath(env), extraEnv = {}) {
  const read = await runCollector(env, ["--capabilities", configPath], "reading the WebdriverIO capabilities", extraEnv);
  for (const note of read.notes) console.log(`[peeps] ${note}`);
  return read;
}
var MAX_UPLOAD_BYTES2 = 128 * 1024 * 1024;
function wdioConfigPath(env) {
  if (env.configPath) return import_node_path20.default.resolve(env.workingDirectory, env.configPath);
  for (const name of DEFAULT_CONFIGS) {
    const candidate = import_node_path20.default.join(env.workingDirectory, name);
    if ((0, import_node_fs9.existsSync)(candidate)) return candidate;
  }
  let names = [];
  try {
    names = (0, import_node_fs9.readdirSync)(env.workingDirectory).filter((name) => WDIO_CONFIG.test(name)).sort();
  } catch {
  }
  if (names.length === 1) return import_node_path20.default.join(env.workingDirectory, names[0]);
  throw new Error(
    names.length > 1 ? `several WebdriverIO configs in ${env.workingDirectory} (${names.join(", ")}): set \`config\` to the one this job runs` : `no wdio.conf.ts (or .js, .mjs, .cjs) in ${env.workingDirectory}: set \`config\` to your WebdriverIO config`
  );
}
async function runCollector(env, args, what, extraEnv = {}) {
  const scratch = await (0, import_promises12.mkdtemp)(import_node_path20.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os5.tmpdir)(), "peeps-collect-"));
  const out = import_node_path20.default.join(scratch, "collection.json");
  const { code, output } = await new Promise((resolve, reject) => {
    const child = (0, import_node_child_process6.spawn)(process.execPath, [COLLECTOR, ...args, out], {
      cwd: env.workingDirectory,
      env: { ...process.env, CI: "1", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output2 = "";
    const keep = (chunk) => {
      output2 = (output2 + chunk.toString("utf8")).slice(-2e4);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      output2 += `
[peeps] ${what} did not finish in ${COLLECT_TIMEOUT_MS / 1e3}s`;
      child.kill("SIGKILL");
    }, COLLECT_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`could not start the collector: ${error.message}`));
    });
    child.on("close", (code2) => {
      clearTimeout(timer);
      resolve({ code: code2 ?? 1, output: output2 });
    });
  });
  if (code !== 0 || !(0, import_node_fs9.existsSync)(out)) {
    throw new Error(`${what} failed (${code}):
${output.slice(-4e3)}`);
  }
  return JSON.parse(await (0, import_promises12.readFile)(out, "utf8"));
}
async function collectAppium(env, configPath = wdioConfigPath(env)) {
  const collection = await runCollector(env, [configPath], "collecting the WebdriverIO suite");
  for (const note of collection.notes) console.log(`[peeps] ${note}`);
  for (const error of collection.errors) {
    console.log(`[peeps] collection error in ${error.file}:
${error.message}`);
  }
  return collection;
}
function repoPath2(env, abs) {
  if (import_node_path20.default.resolve(abs) === import_node_path20.default.resolve(env.workspace)) return "";
  const rel = repoRelative(env.workspace, abs);
  if (rel === null) throw new Error(`${abs} is outside the repository (${env.workspace})`);
  return rel;
}
function appiumRootDir(env, collection) {
  let root = repoPath2(env, collection.rootDir);
  const files = collection.specs.map((file) => repoPath2(env, file));
  const holds = (file) => root === "" || file.startsWith(`${root}/`);
  while (!files.every(holds)) {
    const parent = import_node_path20.default.posix.dirname(root);
    root = parent === "." ? "" : parent;
  }
  return root || ".";
}
function tagsOf(titles) {
  const tags = /* @__PURE__ */ new Set();
  for (const title of titles) for (const match of title.matchAll(/(?:^|\s)@([^\s@]+)/g)) tags.add(match[1]);
  return [...tags];
}
function lineOf(source, titles) {
  let from = 0;
  let found = -1;
  for (const title of titles) {
    let best = -1;
    for (const quote of ["'", '"', "`"]) {
      const index = source.indexOf(`${quote}${title}${quote}`, from);
      if (index !== -1 && (best === -1 || index < best)) best = index;
    }
    if (best === -1) return found === -1 ? 1 : source.slice(0, found).split("\n").length;
    found = best;
    from = best + 1;
  }
  return found === -1 ? 1 : source.slice(0, found).split("\n").length;
}
async function buildAppiumList(env, collection) {
  const rootDir = appiumRootDir(env, collection);
  const prefix = rootDir === "." ? "" : `${rootDir}/`;
  const relativeToRoot = (abs) => repoPath2(env, abs).slice(prefix.length);
  const sources = /* @__PURE__ */ new Map();
  const files = [];
  const fileSuites = /* @__PURE__ */ new Map();
  for (const test of collection.tests) {
    const file = relativeToRoot(test.file);
    let source = sources.get(test.file);
    if (source === void 0) {
      const bytes = await (0, import_promises12.readFile)(test.file);
      source = bytes.toString("utf8");
      sources.set(test.file, source);
      files.push({ path: prefix + file, blobSha: gitBlobSha(bytes), content: source });
    }
    let suite = fileSuites.get(file);
    if (!suite) {
      suite = { title: file, file, line: 0, specs: [], suites: [] };
      fileSuites.set(file, suite);
    }
    const describes = test.titlePath.slice(0, -1);
    for (let depth = 0; depth < describes.length; depth++) {
      const title = describes[depth];
      let child = suite.suites.find((s2) => s2.title === title);
      if (!child) {
        child = { title, file, line: lineOf(source, describes.slice(0, depth + 1)), specs: [], suites: [] };
        suite.suites.push(child);
      }
      suite = child;
    }
    suite.specs.push({
      title: test.titlePath[test.titlePath.length - 1] ?? "",
      file,
      line: lineOf(source, test.titlePath),
      tags: tagsOf(test.titlePath)
    });
  }
  const sorted = [...fileSuites.keys()].sort();
  return {
    rootDir,
    list: {
      config: { rootDir: import_node_path20.default.join(env.workspace, rootDir === "." ? "" : rootDir), projects: [] },
      suites: sorted.map((file) => fileSuites.get(file))
    },
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    collectionErrors: collection.errors.map((error) => relativeToRoot(error.file))
  };
}
async function buildAppiumInventoryRequest(env, collection) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const built = await buildAppiumList(env, collection);
  return {
    sha: env.sha,
    framework: "appium",
    rootDir: built.rootDir,
    list: built.list,
    // Spec files that did not load (relative to rootDir, as the list's
    // files are): present, but unread, so their tests' absence from the list
    // is not their deletion.
    collectionErrors: built.collectionErrors,
    files: built.files
  };
}
async function runAppiumInventory(env, peeps) {
  const collection = await collectAppium(env);
  const request = await buildAppiumInventoryRequest(env, collection);
  console.log(
    `[peeps] inventory: ${collection.tests.length} WebdriverIO tests in ${request.files.length} spec files at ${request.sha.slice(0, 7)}`
  );
  const result = await setupCall(peeps, "/api/v1/ci/inventory", request);
  console.log(`[peeps] inventory accepted: ${JSON.stringify(result.results)}`);
}
function recordVideoRunIdsOf(batches) {
  return batches.filter((b) => b.recordVideo === true).flatMap((b) => b.runs.map((r) => r.runId));
}
async function ffmpegAvailable(pathEnv = process.env.PATH ?? "") {
  const runs = (bin) => new Promise((resolve) => {
    (0, import_node_child_process6.execFile)(bin, ["-version"], { timeout: 1e4, env: { ...process.env, PATH: pathEnv } }, (error) => resolve(!error));
  });
  return await runs("ffmpeg") && await runs("ffprobe");
}
function ffmpegInstallCommand(platform = process.platform) {
  if (platform === "linux") {
    return "sudo -n apt-get update -qq && sudo -n apt-get install -y -qq --no-install-recommends ffmpeg";
  }
  if (platform === "darwin") return "HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install ffmpeg";
  return null;
}
var FFMPEG_INSTALL_TIMEOUT_MS = 10 * 60 * 1e3;
function installFfmpeg() {
  const command = ffmpegInstallCommand();
  if (!command) return Promise.reject(new Error(`no installer for ${process.platform}`));
  return new Promise((resolve, reject) => {
    (0, import_node_child_process6.execFile)(
      "bash",
      ["-c", command],
      { timeout: FFMPEG_INSTALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (error, _out, err) => error ? reject(new Error(err.trim().split("\n").pop() || error.message)) : resolve()
    );
  });
}
async function ensureFfmpeg(deps = {
  available: () => ffmpegAvailable(),
  install: installFfmpeg
}) {
  if (await deps.available()) return true;
  console.log("[peeps] Record video: ffmpeg is not on this runner; installing it");
  try {
    await deps.install();
  } catch (error) {
    console.log(`[peeps] Record video: could not install ffmpeg (${error instanceof Error ? error.message : String(error)})`);
    return false;
  }
  return deps.available();
}
async function runAppiumReport(env, peeps, runner, ffmpegCheck) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const configPath = wdioConfigPath(env);
  const collection = await collectAppium(env, configPath);
  const built = await buildAppiumList(env, collection);
  const tests = plannedTestsOf(built.list, built.rootDir);
  console.log(`[peeps] report: ${tests.length} tests at ${env.sha.slice(0, 7)} (${env.ref ?? "?"})`);
  const response = await announceRun(peeps, {
    ...announceIdentity(),
    sha: env.sha,
    jobUrl: env.runUrl,
    baseUrl: process.env.BASE_URL ?? null,
    tests,
    files: built.files,
    ...announceFieldsOf(await negotiateTargetedRuns(env, peeps))
  });
  const runs = response.batches.flatMap((b) => b.runs);
  const unmatched = response.batches.flatMap((b) => b.unmatched);
  console.log(
    `[peeps] planned ${runs.length} run(s) in ${response.batches.length} batch(es); ${unmatched.length} test(s) unknown to Peeps`
  );
  for (const u of unmatched.slice(0, 10)) console.log(`[peeps]   unknown: ${u.path} \u203A ${u.titlePath}`);
  const batches = response.batches.map((b) => ({
    batchId: b.batchId,
    batchNumber: b.batchNumber,
    runIds: b.runs.map((r) => r.runId)
  }));
  const recordVideoRunIds = recordVideoRunIdsOf(response.batches);
  if (!answeredNarrowed(response)) {
    await executeAppiumAndReport(env, peeps, { configPath, runs, batches, recordVideoRunIds, ffmpegCheck, runner });
    return;
  }
  const fallBack = (why) => {
    console.log(`[peeps] not narrowing, running the full suite: ${why}`);
    return executeAppiumAndReport(env, peeps, { configPath, runs, batches, recordVideoRunIds, ffmpegCheck, runner, ranFullSuite: true });
  };
  if (!isNarrowed(response)) return fallBack("Peeps did not narrow every project's batch");
  if (collection.errors.length > 0) return fallBack(`${collection.errors.length} spec file(s) did not load`);
  const selected = [...runs, ...unmatched];
  if (selected.length === 0) {
    console.log("[peeps] narrowed to 0 test(s) for this pull request");
    await completeBatches(peeps, batches);
    return;
  }
  if (collection.ownMochaFilter) return fallBack("the WebdriverIO config sets its own Mocha filter");
  const found = specsForRuns(env, collection, selected);
  for (const test of found.unmatched.slice(0, 10)) {
    console.log(`[peeps]   not collected here (or no capability runs its file), not run: ${test.path} \u203A ${test.titlePath}`);
  }
  if (found.matched.length === 0) return fallBack(`none of the ${selected.length} selected test(s) can run at this commit`);
  console.log(`[peeps] narrowed to ${selected.length} test(s) for this pull request`);
  const narrowedRuns = runs.filter((r) => found.matched.includes(r));
  await executeAppiumAndReport(env, peeps, {
    configPath,
    runs: narrowedRuns,
    recordVideoRunIds: recordVideoRunIds.filter((id) => narrowedRuns.some((r) => r.runId === id)),
    ffmpegCheck,
    batches,
    selection: {
      specs: found.specs,
      capabilitySpecs: found.capabilitySpecs,
      grep: exactMochaGrepFor(env, collection, found.matched),
      alsoRun: unmatched.filter((t) => found.matched.includes(t))
    },
    runner
  });
}
function specsForRuns(env, collection, runs) {
  const fileOf = /* @__PURE__ */ new Map();
  for (const test of collection.tests) {
    const rel = repoRelative(env.workspace, test.file);
    if (rel !== null) fileOf.set(`${rel}
${test.titlePath.join(TITLE_PATH_SEPARATOR)}`, test.file);
  }
  const perCapability = collection.capabilitySpecs ?? null;
  const scheduled = perCapability ? new Set(perCapability.flat()) : null;
  const specs2 = /* @__PURE__ */ new Set();
  const matched = [];
  const unmatched = [];
  for (const run of runs) {
    const file = fileOf.get(`${run.path}
${run.titlePath}`);
    if (file === void 0 || scheduled && !scheduled.has(file)) {
      unmatched.push(run);
      continue;
    }
    specs2.add(file);
    matched.push(run);
  }
  const sorted = [...specs2].sort();
  if (!perCapability) return { specs: sorted, matched, unmatched };
  return {
    specs: sorted,
    capabilitySpecs: perCapability.map((own) => sorted.filter((file) => own.includes(file))),
    matched,
    unmatched
  };
}
function escapeRegex2(value) {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function mochaGrepFor(titlePaths) {
  return fullTitleGrep(titlePaths.map((t) => t.split(TITLE_PATH_SEPARATOR).join(" ")));
}
function fullTitleGrep(fullTitles) {
  return `^(?:${[...new Set(fullTitles)].map(escapeRegex2).join("|")})$`;
}
function exactMochaGrepFor(env, collection, matched) {
  const wanted = new Set(matched.map(identityKey2));
  const collected = collection.tests.filter(
    (test) => wanted.has(identityKey2({ path: repoRelative(env.workspace, test.file) ?? "", titlePath: test.titlePath.join(TITLE_PATH_SEPARATOR) }))
  );
  return fullTitleGrep(collected.map((test) => test.titlePath.join(" ")));
}
async function runAppiumDispatched(env, peeps) {
  if (!env.sessionId) throw new Error("`session-id` is required in run mode (Peeps passes it)");
  const configPath = wdioConfigPath(env);
  const collection = await collectAppium(env, configPath);
  const built = await buildAppiumList(env, collection);
  const plan = await requestPlan(peeps, env.sessionId, {
    tests: plannedTestsOf(built.list, built.rootDir).slice(0, 2e3)
  });
  if (!plan) return;
  console.log(`[peeps] run: batch ${plan.batchNumber} holds ${plan.runs.length} run(s)`);
  const { specs: specs2, capabilitySpecs, matched, unmatched } = specsForRuns(env, collection, plan.runs);
  for (const run of unmatched.slice(0, 10)) {
    console.log(`[peeps]   not collected here (or no capability runs its file), not run: ${run.path} \u203A ${run.titlePath}`);
  }
  if (matched.length === 0) {
    await new Closing(peeps).complete(plan.batchId, { reportUploaded: false });
    if (plan.runs.length > 0) {
      throw new Error(`none of the ${plan.runs.length} planned test(s) were collected at this commit`);
    }
    return;
  }
  const environment = planEnvironmentVariables(plan.environment, process.env);
  if (environment.log) console.log(environment.log);
  await executeAppiumAndReport(env, peeps, {
    configPath,
    runs: matched,
    recordVideoRunIds: plan.recordVideo === true ? matched.map((r) => r.runId) : [],
    batches: [{ batchId: plan.batchId, batchNumber: plan.batchNumber }],
    selection: { specs: specs2, capabilitySpecs, grep: mochaGrepFor(matched.map((r) => r.titlePath)) },
    extraEnv: environment.vars
  });
}
function hasPackage(name, from) {
  for (let dir = from; ; dir = import_node_path20.default.dirname(dir)) {
    if ((0, import_node_fs9.existsSync)(import_node_path20.default.join(dir, "node_modules", name, "package.json"))) return true;
    if (import_node_path20.default.dirname(dir) === dir) return false;
  }
}
var liveWrappers = /* @__PURE__ */ new Set();
var liveGroups = /* @__PURE__ */ new Map();
function trackProcessGroup(child) {
  const pid = child.pid;
  if (pid === void 0) return;
  liveGroups.set(
    pid,
    new Promise((resolve) => {
      child.once("exit", () => {
        liveGroups.delete(pid);
        resolve();
      });
    })
  );
}
function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
  }
}
async function stopAppiumRuns(graceMs = 3e3) {
  for (const file of [...liveWrappers]) {
    try {
      (0, import_node_fs9.unlinkSync)(file);
    } catch {
    }
    liveWrappers.delete(file);
  }
  const groups = [...liveGroups];
  if (groups.length === 0) return;
  for (const [pid] of groups) killGroup(pid, "SIGTERM");
  let timer;
  await Promise.race([
    Promise.all(groups.map(([, exited]) => exited)),
    new Promise((resolve) => timer = setTimeout(resolve, graceMs))
  ]);
  clearTimeout(timer);
  for (const [pid] of groups) killGroup(pid, "SIGKILL");
}
function stopOnSignal() {
  const onSignal = (signal) => {
    console.log(`[peeps] ${signal}: stopping WebdriverIO and removing the temporary config`);
    void stopAppiumRuns().finally(() => process.exit(signal === "SIGINT" ? 130 : 143));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  return () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };
}
async function writeWrapperConfig(configPath, options) {
  const ts = /\.[cm]?ts$/.test(configPath);
  const wrapper = import_node_path20.default.join(import_node_path20.default.dirname(configPath), `.peeps-${(0, import_node_crypto9.randomUUID)()}.wdio.conf.${ts ? "mts" : "mjs"}`);
  const source = [
    "// Written by peeps-action for this run and removed after it; never committed.",
    'import { createRequire } from "node:module";',
    `import * as loaded from ${JSON.stringify((0, import_node_url3.pathToFileURL)(configPath).href)};`,
    "const require = createRequire(import.meta.url);",
    `const { withPeeps } = require(${JSON.stringify(APPIUM_REPORTER)});`,
    "const base = loaded.config ?? loaded.default?.config;",
    `export const config = withPeeps(base, ${JSON.stringify(options)});`,
    ""
  ].join("\n");
  await (0, import_promises12.writeFile)(wrapper, source, { flag: "wx", mode: 384 });
  liveWrappers.add(wrapper);
  return {
    configPath: wrapper,
    cleanup: async () => {
      liveWrappers.delete(wrapper);
      await (0, import_promises12.unlink)(wrapper).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  };
}
function runWdio(env, configPath, extraEnv) {
  return new Promise((resolve) => {
    const child = (0, import_node_child_process6.spawn)("npx", ["wdio", "run", configPath], {
      cwd: env.workingDirectory,
      stdio: "inherit",
      env: { ...process.env, CI: "1", ...extraEnv },
      // Its own process group, so a cancelled job stops it and every worker and service it started.
      detached: true
    });
    trackProcessGroup(child);
    child.on("error", (error) => {
      console.error(`[peeps] could not start WebdriverIO: ${String(error)}`);
      resolve(1);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}
async function executeAppiumAndReport(env, peeps, input2) {
  const scratch = await (0, import_promises12.mkdtemp)(import_node_path20.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os5.tmpdir)(), "peeps-"));
  const planFile = import_node_path20.default.join(scratch, "plan.json");
  const artifactsDir = import_node_path20.default.join(scratch, "evidence");
  await (0, import_promises12.mkdir)(artifactsDir);
  const undeliveredDir = import_node_path20.default.join(scratch, "undelivered");
  const plan = { peepsUrl: env.peepsUrl, workspace: env.workspace, runs: input2.runs, undeliveredDir };
  if (input2.selection) plan.onlyPlanned = true;
  if (input2.selection?.alsoRun?.length) plan.alsoRun = input2.selection.alsoRun;
  if (input2.recordVideoRunIds?.length) {
    plan.recordVideoRunIds = input2.recordVideoRunIds;
    plan.ffmpeg = await (input2.ffmpegCheck ?? (() => ensureFfmpeg()))();
    console.log(
      `[peeps] Record video is on: recording ${input2.recordVideoRunIds.length} run(s)` + (plan.ffmpeg ? "" : "; ffmpeg is not on this runner, so iOS does not record, Android stops at 3 minutes and no frames are cut")
    );
  }
  await (0, import_promises12.writeFile)(planFile, JSON.stringify(plan), { mode: 384 });
  const junitDir = hasPackage("@wdio/junit-reporter", import_node_path20.default.dirname(input2.configPath)) ? import_node_path20.default.join(scratch, "junit") : null;
  const options = { junitDir };
  if (input2.selection) {
    options.specs = input2.selection.specs.map((file) => (0, import_node_url3.pathToFileURL)(file).href);
    if (input2.selection.capabilitySpecs) {
      options.capabilitySpecs = input2.selection.capabilitySpecs.map((list2) => list2.map((file) => (0, import_node_url3.pathToFileURL)(file).href));
    }
    options.grep = input2.selection.grep;
    options.onlyPlanned = true;
  }
  let code = 1;
  let wrapper;
  const release = stopOnSignal();
  try {
    wrapper = await writeWrapperConfig(input2.configPath, options);
    const extraEnv = { ...input2.extraEnv, PEEPS_PLAN_FILE: planFile, PEEPS_ARTIFACTS_DIR: artifactsDir };
    code = await (input2.runner ?? ((config, extra) => runWdio(env, config, extra)))(wrapper.configPath, extraEnv);
  } catch (error) {
    console.log(`[peeps] could not run WebdriverIO: ${String(error)}`);
  } finally {
    release();
    await wrapper?.cleanup().catch((error) => {
      console.warn(`[peeps] could not remove the temporary wdio config: ${String(error)}`);
    });
  }
  const closing = new Closing(peeps, { peepsUrl: env.peepsUrl, dir: undeliveredDir });
  const byRunId = Object.fromEntries(input2.runs.map((run) => [run.runId, run]));
  const evidence = await stagedEvidence(await maskedCopy(import_node_path20.default.join(artifactsDir, "upload"), env.sharedSecrets), byRunId);
  if (junitDir && input2.batches.length > 1) {
    console.log(`[peeps] JUnit XML not uploaded: this run spans ${input2.batches.length} batches, and it holds every batch's tests`);
  }
  for (const b of input2.batches) {
    const mine = evidence.filter((file) => input2.batches.length === 1 || (b.runIds ?? []).includes(file.runId));
    if (mine.length > 0) {
      const uploaded = await uploadEvidence2(peeps, b.batchId, mine);
      console.log(`[peeps] uploaded ${uploaded} test attachment(s) for batch ${b.batchNumber}`);
    }
    if (junitDir && input2.batches.length === 1) await uploadJunit(peeps, b.batchId, await maskedCopy(junitDir, env.sharedSecrets));
    try {
      await closing.complete(b.batchId, {
        reportUploaded: false,
        ...input2.ranFullSuite ? { ranFullSuite: true } : {}
      });
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
  console.log(`[peeps] wdio exited with ${code}`);
  if (code !== 0) process.exitCode = code;
}
function junitArtifactName(file) {
  return `data/${file.replace(/[^A-Za-z0-9._-]/g, "_")}.dat`;
}
async function uploadJunit(peeps, batchId, junitDir) {
  let names;
  try {
    names = (await (0, import_promises12.readdir)(junitDir)).filter((name) => name.endsWith(".xml")).sort();
  } catch {
    return;
  }
  let uploaded = 0;
  for (const name of names) {
    const file = import_node_path20.default.join(junitDir, name);
    try {
      if ((await (0, import_promises12.stat)(file)).size > MAX_UPLOAD_BYTES2) continue;
      await peeps.postBytes(
        `/api/v1/ci/batches/${batchId}/artifacts?path=${encodeURIComponent(junitArtifactName(name))}`,
        await (0, import_promises12.readFile)(file)
      );
      uploaded += 1;
    } catch (error) {
      console.log(`[peeps] skipped ${name}: ${String(error).slice(0, 200)}`);
    }
  }
  if (uploaded > 0) console.log(`[peeps] uploaded ${uploaded} JUnit file(s)`);
}
var AGENT_RUN_TIMEOUT_MS = 10 * 60 * 1e3;
var AGENT_PAGE_SOURCE_CHARS = 1e5;
var AGENT_PAGE_SOURCE_TESTS = 3;
var AGENT_PAGE_SOURCE_BYTES = 256 * 1024;
var AGENT_RUN_TESTS_MAX_BYTES = 400 * 1024;
function mochaGrepFromRegex(grep) {
  return grep.replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function runWdioCaptured(env, configPath, extraEnv) {
  return new Promise((resolve) => {
    const child = (0, import_node_child_process6.spawn)("npx", ["wdio", "run", configPath], {
      cwd: env.workingDirectory,
      env: { ...process.env, CI: "1", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so a timeout (or a signal: `stopAppiumRuns`) also stops the Appium service it started.
      detached: true
    });
    trackProcessGroup(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => stdout = (stdout + d.toString("utf8")).slice(-2e5));
    child.stderr.on("data", (d) => stderr = (stderr + d.toString("utf8")).slice(-2e5));
    const timer = setTimeout(() => {
      stderr += `
[peeps] wdio did not finish in ${AGENT_RUN_TIMEOUT_MS / 1e3}s and was stopped`;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, AGENT_RUN_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}
could not start WebdriverIO: ${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
async function readLocalResults(resultsDir) {
  let names;
  try {
    names = (await (0, import_promises12.readdir)(resultsDir)).filter((name) => name.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
  const byRunId = /* @__PURE__ */ new Map();
  for (const name of names) {
    for (const raw of (await (0, import_promises12.readFile)(import_node_path20.default.join(resultsDir, name), "utf8")).split("\n")) {
      if (!raw.trim()) continue;
      let line;
      try {
        line = JSON.parse(raw);
      } catch {
        continue;
      }
      const seen = byRunId.get(line.runId);
      if (seen) seen.events.push(...line.events);
      else byRunId.set(line.runId, { ...line, events: [...line.events] });
    }
  }
  return [...byRunId.values()];
}
async function runAppiumTests(env, input2, options = {}) {
  const redact = options.redact ?? ((text4) => text4);
  const configPath = wdioConfigPath(env);
  const scratch = await (0, import_promises12.mkdtemp)(import_node_path20.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os5.tmpdir)(), "peeps-agent-run-"));
  const planFile = import_node_path20.default.join(scratch, "plan.json");
  const artifactsDir = import_node_path20.default.join(scratch, "evidence");
  const resultsDir = import_node_path20.default.join(scratch, "results");
  await (0, import_promises12.mkdir)(artifactsDir);
  const plan = { peepsUrl: env.peepsUrl, workspace: env.workspace, runs: [], resultsDir };
  await (0, import_promises12.writeFile)(planFile, JSON.stringify(plan), { mode: 384 });
  const wdioOptions = {
    junitDir: null,
    // As a file URL: WebdriverIO globs a plain path, and `[id].spec.ts` is a glob.
    specs: [(0, import_node_url3.pathToFileURL)(input2.file).href]
  };
  if (input2.grep) wdioOptions.grep = mochaGrepFromRegex(input2.grep);
  const started = Date.now();
  let run = { code: 1, stdout: "", stderr: "" };
  let wrapper;
  try {
    wrapper = await writeWrapperConfig(configPath, wdioOptions);
    const extraEnv = { ...input2.extraEnv, PEEPS_PLAN_FILE: planFile, PEEPS_ARTIFACTS_DIR: artifactsDir };
    run = await (options.runner ?? ((config, extra) => runWdioCaptured(env, config, extra)))(wrapper.configPath, extraEnv);
  } catch (error) {
    run = { ...run, stderr: `could not run WebdriverIO: ${String(error)}` };
  } finally {
    await wrapper?.cleanup().catch(() => void 0);
  }
  const sources = /* @__PURE__ */ new Map();
  const sourceOf = async (rel) => {
    if (!sources.has(rel)) sources.set(rel, await (0, import_promises12.readFile)(import_node_path20.default.join(env.workspace, rel), "utf8").catch(() => null));
    return sources.get(rel) ?? null;
  };
  const results = [];
  let inlined = 0;
  let inlineBytes = 0;
  for (const line of await readLocalResults(resultsDir)) {
    const end = line.events.filter((event) => event.type === "test_end").at(-1);
    if (!end) continue;
    const titles = line.titlePath.split(TITLE_PATH_SEPARATOR);
    const source = await sourceOf(line.path);
    const result = {
      title: line.titlePath,
      file: line.path,
      line: source === null ? 1 : lineOf(source, titles),
      status: end.status ?? "unknown"
    };
    if (end.error) result.error = redact(end.error.slice(0, 2e3));
    if (end.errorStack) result.errorStack = redact(end.errorStack.slice(0, 4e3));
    if (end.attachments?.length) {
      result.evidence = end.attachments.map((a) => ({
        name: a.name,
        path: import_node_path20.default.join(artifactsDir, "upload", import_node_path20.default.basename(a.path)),
        size: a.size
      }));
      const pageSource = result.evidence.find((e) => e.name.startsWith("page-source"));
      if (pageSource && inlined < AGENT_PAGE_SOURCE_TESTS && inlineBytes < AGENT_PAGE_SOURCE_BYTES) {
        const read = await (0, import_promises12.readFile)(pageSource.path, "utf8").catch(() => null);
        if (read !== null) {
          const text4 = redact(read);
          const length = jsonFitLength(text4, 0, AGENT_PAGE_SOURCE_CHARS, AGENT_PAGE_SOURCE_BYTES - inlineBytes);
          inlined += 1;
          result.pageSource = text4.slice(0, length);
          inlineBytes += jsonBytes(result.pageSource);
          if (text4.length > length) result.pageSourceTruncated = true;
        }
      }
    }
    results.push(result);
  }
  const outcome = {
    exitCode: run.code,
    durationMs: Date.now() - started,
    results,
    stderr: redact(run.stderr.slice(-8e3))
  };
  if (run.code !== 0 || results.length === 0) outcome.stdoutTail = redact(run.stdout.slice(-4e3));
  return fitAnswer(outcome);
}
function fitAnswer(outcome) {
  const results = outcome.results ?? [];
  let size = jsonBytes(outcome);
  for (let i = results.length - 1; i >= 0 && size > AGENT_RUN_TESTS_MAX_BYTES; i--) {
    if (results[i].pageSource === void 0) continue;
    const { pageSource: _dropped, ...rest } = results[i];
    results[i] = { ...rest, pageSourceTruncated: true };
    size = jsonBytes(outcome);
  }
  for (let i = results.length - 1; i >= 0 && size > AGENT_RUN_TESTS_MAX_BYTES; i--) {
    if (results[i].errorStack === void 0) continue;
    const { errorStack: _dropped, ...rest } = results[i];
    results[i] = { ...rest, errorStackOmitted: true };
    size = jsonBytes(outcome);
  }
  return outcome;
}

// src/pytest-run-tool.ts
var import_promises13 = require("node:fs/promises");
var import_node_os6 = require("node:os");
var import_node_path21 = __toESM(require("node:path"));
var RUN_TESTS_HOOK = ".peeps/run-tests";
var RUN_TESTS_TIMEOUT_MS = 90 * 60 * 1e3;
function redactHttpCalls(calls, redact) {
  return calls.map((x) => ({
    ...x,
    url: redact(x.url),
    requestHeaders: x.requestHeaders.map((h) => ({ name: h.name, value: redact(h.value) })),
    responseHeaders: x.responseHeaders.map((h) => ({ name: h.name, value: redact(h.value) })),
    ...x.requestBody !== void 0 ? { requestBody: redact(x.requestBody) } : {},
    ...x.responseBody !== void 0 ? { responseBody: redact(x.responseBody) } : {},
    ...x.error !== void 0 ? { error: redact(x.error) } : {}
  }));
}
var MAX_RESULTS_WITH_CALLS = 3;
function pytestNodeArgument(fileRelativeToCwd, titlePath, browser = null) {
  if (!titlePath) return fileRelativeToCwd;
  const scopes = titlePath.split(TITLE_PATH_SEPARATOR2);
  if (browser) {
    const last = scopes.length - 1;
    const bracket = scopes[last].indexOf("[");
    if (bracket !== -1) scopes[last] = scopes[last].slice(0, bracket);
  }
  return `${fileRelativeToCwd}::${scopes.join("::")}`;
}
var OUTPUT_TAIL_CHARS = 2e4;
var PENDING_MARKER = "peeps:pending";
function pendingMarkerNote(output) {
  let note = null;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === PENDING_MARKER) note = "";
    else if (line.startsWith(PENDING_MARKER) && /\s/.test(line[PENDING_MARKER.length] ?? "")) {
      note = line.slice(PENDING_MARKER.length).trim();
    }
  }
  return note;
}
var ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decodeEntities(text4) {
  return text4.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole3, code) => {
    if (code.startsWith("#x") || code.startsWith("#X")) return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith("#")) return String.fromCodePoint(parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? whole3;
  });
}
function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(/([A-Za-z_:][-\w:.]*)\s*=\s*"([^"]*)"/g)) out[m[1]] = decodeEntities(m[2]);
  return out;
}
function junitTitlePath(classname, name, file, requestedFile = null) {
  if (classname === "") return "";
  let scopes;
  const dotted = file?.replace(/\.py$/, "").split(/[\\/]/).join(".");
  const parts = classname.split(".");
  const stem2 = requestedFile ? import_node_path21.default.basename(requestedFile).replace(/\.py$/, "") : null;
  if (dotted && (classname === dotted || classname.startsWith(`${dotted}.`))) {
    scopes = classname.slice(dotted.length).split(".").filter(Boolean);
  } else if (stem2 && parts.includes(stem2)) {
    scopes = parts.slice(parts.lastIndexOf(stem2) + 1);
  } else {
    scopes = parts.filter((segment) => /^Test/.test(segment));
  }
  return [...scopes, name].join(TITLE_PATH_SEPARATOR2);
}
function parseJunitResults(xml, requestedFile = null) {
  const results = [];
  const cases = xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g);
  for (const m of cases) {
    const attrs = attributes(m[1] ?? "");
    const body = m[2] ?? "";
    const outcome = body.match(/<(failure|error|skipped)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/);
    const status = !outcome ? "passed" : outcome[1] === "skipped" ? "skipped" : "failed";
    const name = attrs.name ?? "";
    const file = attrs.file ?? (attrs.classname === "" ? `${name.split(".").join("/")}.py` : requestedFile ?? "");
    const error = outcome ? [attributes(outcome[2] ?? "").message, decodeEntities(outcome[3] ?? "")].filter((part) => part && part.trim()).join("\n").slice(0, 4e3) : void 0;
    results.push({
      title: junitTitlePath(attrs.classname ?? "", name, attrs.file, requestedFile),
      file,
      ...attrs.line ? { line: Number(attrs.line) } : {},
      status,
      ...error ? { error } : {}
    });
  }
  return results;
}
var RUN_ENV = { CI: "1", PYTHONDONTWRITEBYTECODE: "1" };
var defaultDeps = {
  run: async (cmd, args, cwd, timeoutMs, extraEnv) => {
    const { spawn: spawn10 } = await import("node:child_process");
    return new Promise((resolve) => {
      const child = spawn10(cmd, args, { cwd, env: { ...process.env, ...RUN_ENV, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const keep = (chunk) => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
      };
      const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ code: 127, output: `could not start ${cmd}: ${error.message}` });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, output });
      });
    });
  },
  pytest: (args, cwd, extraEnv) => spawnPytest(args, { cwd, env: { ...process.env, ...RUN_ENV, ...extraEnv }, capture: true })
};
function evidenceEnv(out) {
  const pythonPath = process.env.PYTHONPATH;
  return {
    PYTHONPATH: pythonPath ? `${PLUGIN_DIR}${import_node_path21.default.delimiter}${pythonPath}` : PLUGIN_DIR,
    PEEPS_EVIDENCE_OUT: out
  };
}
function withHttpCalls(results, evidenceJson) {
  if (evidenceJson === null) return results;
  let entries;
  try {
    entries = JSON.parse(evidenceJson);
  } catch {
    return results;
  }
  if (!Array.isArray(entries)) return results;
  const byTitle = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || typeof entry.nodeId !== "string") continue;
    if (!Array.isArray(entry.httpExchanges) || entry.httpExchanges.length === 0) continue;
    try {
      byTitle.set(pytestNodeIdToTest(entry.nodeId).titlePath, entry);
    } catch {
    }
  }
  let given = 0;
  return results.map((result) => {
    const entry = result.status === "failed" ? byTitle.get(result.title) : void 0;
    if (!entry || given === MAX_RESULTS_WITH_CALLS) return result;
    given++;
    return {
      ...result,
      httpExchanges: entry.httpExchanges,
      ...typeof entry.httpExchangesOmitted === "number" && entry.httpExchangesOmitted > 0 ? { httpExchangesOmitted: entry.httpExchangesOmitted } : {},
      ...entry.evidenceTrimmed === true ? { evidenceTrimmed: true } : {}
    };
  });
}
async function runPytestTool(env, input2, deps = defaultDeps) {
  const rel = import_node_path21.default.relative(env.workingDirectory, input2.fileAbs).split(import_node_path21.default.sep).join("/");
  const repoRel = import_node_path21.default.relative(env.workspace, input2.fileAbs).split(import_node_path21.default.sep).join("/");
  const browser = input2.browser ?? null;
  const extraEnv = input2.extraEnv ?? {};
  const target = pytestNodeArgument(rel, input2.titlePath, browser);
  const dir = await (0, import_promises13.mkdtemp)(import_node_path21.default.join((0, import_node_os6.tmpdir)(), "peeps-pytest-"));
  const junit = import_node_path21.default.join(dir, "junit.xml");
  const evidence = import_node_path21.default.join(dir, "http-calls.json");
  const started = Date.now();
  try {
    const plan = input2.hook ? await input2.hook(dir) : { kind: "none" };
    if (plan.kind === "changed") {
      return {
        exitCode: 1,
        durationMs: Date.now() - started,
        ranWith: RUN_TESTS_HOOK,
        pending: false,
        pendingNote: null,
        results: null,
        outputTail: `${RUN_TESTS_HOOK} differs from the commit under test, so Peeps did not run it. Undo the change under .peeps/ and run the test again.`
      };
    }
    const hook = plan.kind === "ready" ? plan.path : null;
    const ran = hook ? await deps.run(hook, [junit, target], env.workingDirectory, RUN_TESTS_TIMEOUT_MS, extraEnv) : await deps.pytest(
      [
        "-p",
        PLUGIN,
        ...configArgs(env),
        `--junitxml=${junit}`,
        "-o",
        "junit_family=legacy",
        ...input2.keyword ? ["-k", input2.keyword] : [],
        ...browser ? ["--browser", browser] : [],
        "--",
        target
      ],
      env.workingDirectory,
      { ...extraEnv, ...evidenceEnv(evidence) }
    );
    let xml = null;
    try {
      xml = await (0, import_promises13.readFile)(junit, "utf8");
    } catch {
    }
    let calls = null;
    if (!hook) {
      try {
        calls = await (0, import_promises13.readFile)(evidence, "utf8");
      } catch {
      }
    }
    const firstBreak = ran.output.indexOf("\n");
    const whole3 = ran.output.length < OUTPUT_TAIL_CHARS ? ran.output : firstBreak < 0 ? "" : ran.output.slice(firstBreak + 1);
    const note = hook && xml === null && ran.code === 0 ? pendingMarkerNote(whole3) : null;
    return {
      exitCode: ran.code,
      durationMs: Date.now() - started,
      ranWith: hook ? RUN_TESTS_HOOK : "pytest",
      pending: note !== null,
      pendingNote: note ? note : null,
      results: xml === null ? null : withHttpCalls(parseJunitResults(xml, repoRel), calls),
      outputTail: ran.output.slice(-8e3)
    };
  } finally {
    await (0, import_promises13.rm)(dir, { recursive: true, force: true });
  }
}

// src/tools.ts
var execFileAsync3 = (0, import_node_util3.promisify)(import_node_child_process7.execFile);
var MAX_FILE_BYTES = 512 * 1024;
var MAX_LIST = 2e3;
var MAX_GREP_MATCHES = 500;
var MAX_PATTERN_CHARS = 500;
var DENY_SEGMENTS = /* @__PURE__ */ new Set([".git", "node_modules"]);
var ToolError = class extends Error {
};
function str(args, key, required = true) {
  const v = args[key];
  if (typeof v === "string" && v.length > 0) return v;
  if (!required) return "";
  throw new ToolError(`argument "${key}" must be a non-empty string`);
}
function jail(workspace, relative) {
  const cleaned = relative.replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = import_node_path22.default.resolve(workspace, cleaned);
  const rel = import_node_path22.default.relative(workspace, abs);
  if (rel.startsWith("..") || import_node_path22.default.isAbsolute(rel)) {
    throw new ToolError(`path escapes the workspace: ${relative}`);
  }
  for (const seg of rel.split(import_node_path22.default.sep)) {
    if (DENY_SEGMENTS.has(seg)) throw new ToolError(`path is off limits: ${relative}`);
    if (/^\.env(\..*)?$/.test(seg)) throw new ToolError(`path is off limits: ${relative}`);
  }
  return abs;
}
function jailForWrite(workspace, relative) {
  const abs = jail(workspace, relative);
  const rel = import_node_path22.default.relative(workspace, abs).split(import_node_path22.default.sep).join("/");
  if (isCiConfiguration(rel)) {
    throw new ToolError(`workflow files are not writable by Peeps: ${relative}`);
  }
  const folded = rel.toLowerCase();
  if (folded === ".peeps" || folded.startsWith(".peeps/")) {
    throw new ToolError(`.peeps/ holds your own hooks and is not writable by Peeps: ${relative}`);
  }
  return abs;
}
function isCiConfiguration(rel) {
  if (rel === ".github/workflows" || rel.startsWith(".github/workflows/")) return true;
  if (rel === ".gitlab" || rel.startsWith(".gitlab/")) return true;
  const base = rel.split("/").pop() ?? "";
  if (base === ".gitlab-ci.yml" || base.endsWith(".gitlab-ci.yml")) return true;
  const configured = process.env.PEEPS_CI_CONFIG_PATH?.replace(/^\.?\/+/, "");
  return !!configured && rel === configured;
}
function authenticatedPushUrl(remote, token, platform) {
  const match = /^https:\/\/(?:[^@/]+@)?(.+)$/.exec(remote.trim());
  if (!match) throw new ToolError("the checkout's origin is not an https remote");
  const user = platform === "gitlab" ? "oauth2" : "x-access-token";
  return `https://${user}:${token}@${match[1]}`;
}
function maskUrlCredentials(text4) {
  return text4.replace(/https:\/\/[^@\s/]+@/g, "https://***@");
}
async function ensureParentDirInside(workspace, abs) {
  const parent = import_node_path22.default.dirname(abs);
  let existing = parent;
  for (; ; ) {
    try {
      await (0, import_promises14.stat)(existing);
      break;
    } catch {
      const up = import_node_path22.default.dirname(existing);
      if (up === existing) break;
      existing = up;
    }
  }
  const [realWorkspace, realExisting] = await Promise.all([(0, import_promises14.realpath)(workspace), (0, import_promises14.realpath)(existing)]);
  const rel = import_node_path22.default.relative(realWorkspace, realExisting);
  if (rel.startsWith("..") || import_node_path22.default.isAbsolute(rel)) {
    throw new ToolError(`path escapes the workspace: ${import_node_path22.default.relative(workspace, abs)}`);
  }
  if (existing !== parent) await (0, import_promises14.mkdir)(parent, { recursive: true });
}
var GREP_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|py|pyi|toml|ini|cfg)$/;
async function patchPaths(runGit, patchFile) {
  let stdout;
  try {
    ({ stdout } = await runGit(["apply", "--recount", "--numstat", patchFile]));
  } catch (error) {
    const e = error;
    throw new ToolError(`patch is not a valid diff: ${(e.stderr ?? e.message).slice(0, 500)}`);
  }
  const paths = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const field = line.split("	").slice(2).join("	");
    if (!field) continue;
    if (field.startsWith('"')) {
      throw new ToolError("patch touches a path this tool will not parse");
    }
    paths.push(...renameSides(field));
  }
  return paths;
}
function renameSides(field) {
  if (!field.includes(" => ")) return [field];
  const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(field);
  if (brace) {
    const [, pre = "", oldMid = "", newMid = "", post = ""] = brace;
    return [`${pre}${oldMid}${post}`, `${pre}${newMid}${post}`].map(
      (p) => p.replace(/\/{2,}/g, "/")
    );
  }
  const [oldPath = "", newPath = ""] = field.split(" => ");
  return [oldPath, newPath];
}
var MAX_HASH_BYTES = 5 * 1024 * 1024;
var DIGEST_BUDGET_MS = 2e4;
async function changedFilesWithDigests(workspace, runGit, limits = {}) {
  const started = Date.now();
  const { stdout } = await runGit(
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    { maxBuffer: 8 * 1024 * 1024, timeout: DIGEST_BUDGET_MS }
  );
  const fields = stdout.split("\0");
  const files = [];
  let truncated = false;
  const realWorkspace = await (0, import_promises14.realpath)(workspace);
  const hashing = {
    maxBytes: limits.maxHashBytes ?? MAX_HASH_BYTES,
    outOfTime: () => Date.now() - started >= (limits.budgetMs ?? DIGEST_BUDGET_MS)
  };
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.length < 4) continue;
    if (files.length >= MAX_LIST) {
      truncated = true;
      break;
    }
    const status = field.slice(0, 2);
    const entry = { path: field.slice(3), status, kind: "other", sha256: null };
    if (status.includes("R") || status.includes("C")) entry.from = fields[++i];
    Object.assign(entry, await digestOf(workspace, realWorkspace, entry.path, hashing));
    files.push(entry);
  }
  return { files, truncated };
}
function errorCode(error) {
  return error.code ?? String(error).slice(0, 100);
}
async function digestOf(workspace, realWorkspace, relative, hashing) {
  let abs;
  try {
    abs = jail(workspace, relative);
  } catch {
    return { kind: "off_limits", sha256: null };
  }
  const parent = import_node_path22.default.dirname(abs);
  let realParent;
  try {
    realParent = await (0, import_promises14.realpath)(parent);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "deleted", sha256: null };
    return { kind: "other", sha256: null, reason: `parent unreadable: ${code}` };
  }
  const resolved = import_node_path22.default.relative(realWorkspace, realParent);
  if (resolved !== import_node_path22.default.relative(workspace, parent)) {
    return resolved.startsWith("..") || import_node_path22.default.isAbsolute(resolved) ? { kind: "off_limits", sha256: null, reason: "under a symlinked directory that leads out of the workspace" } : { kind: "symlink", sha256: null, reason: "under a symlinked directory" };
  }
  let info;
  try {
    info = await (0, import_promises14.lstat)(abs);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT") return { kind: "deleted", sha256: null };
    return { kind: "other", sha256: null, reason: `unreadable: ${code}` };
  }
  if (info.isSymbolicLink()) return { kind: "symlink", sha256: null };
  if (!info.isFile()) return { kind: "other", sha256: null };
  if (info.size > hashing.maxBytes) {
    return { kind: "file", sha256: null, reason: `larger than ${hashing.maxBytes} bytes` };
  }
  if (hashing.outOfTime()) return { kind: "file", sha256: null, reason: "time budget for digests spent" };
  try {
    const hash = (0, import_node_crypto10.createHash)("sha256");
    for await (const chunk of (0, import_node_fs10.createReadStream)(abs)) hash.update(chunk);
    return { kind: "file", sha256: hash.digest("hex") };
  } catch (error) {
    return { kind: "file", sha256: null, reason: `unreadable: ${errorCode(error)}` };
  }
}
var MAX_COMMIT_PATHS = 200;
async function commitPaths(workspace, value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_COMMIT_PATHS || !value.every((p) => typeof p === "string" && p.length > 0)) {
    throw new ToolError(`argument "paths" must be an array of 1 to ${MAX_COMMIT_PATHS} non-empty strings`);
  }
  const realWorkspace = await (0, import_promises14.realpath)(workspace);
  const out = /* @__PURE__ */ new Set();
  for (const relative of value) {
    if (import_node_path22.default.isAbsolute(relative) || /^[\\/]/.test(relative) || /^[A-Za-z]:/.test(relative)) {
      throw new ToolError(`path must be repo-relative, not absolute: ${relative}`);
    }
    const abs = jailForWrite(workspace, relative);
    const info = await (0, import_promises14.lstat)(abs).catch(() => null);
    if (info?.isSymbolicLink()) throw new ToolError(`path is a symlink: ${relative}`);
    if (info?.isDirectory()) throw new ToolError(`path is a directory, not a file: ${relative}`);
    let existing = info ? abs : import_node_path22.default.dirname(abs);
    for (; ; ) {
      const found = await (0, import_promises14.lstat)(existing).then(() => true, () => false);
      if (found || import_node_path22.default.dirname(existing) === existing) break;
      existing = import_node_path22.default.dirname(existing);
    }
    const real = await (0, import_promises14.realpath)(existing).catch(() => null);
    if (real === null || import_node_path22.default.relative(realWorkspace, real) !== import_node_path22.default.relative(workspace, existing)) {
      throw new ToolError(
        `path does not resolve to itself (it is under a symlinked directory, or differs in case): ${relative}`
      );
    }
    out.add(import_node_path22.default.relative(workspace, abs).split(import_node_path22.default.sep).join("/"));
  }
  return [...out];
}
function makeRedactor(env, secrets = []) {
  const values = [
    .../* @__PURE__ */ new Set([
      ...Object.entries(env).filter(([k, v]) => v && v.length >= 8 && isSecretish(k)).map(([, v]) => v),
      // Values known to be secrets (Peeps' "Send to CI" variables), whatever
      // their name; anything shorter than this would cut up ordinary text.
      ...secrets.filter((v) => v.length >= MIN_SECRET_LENGTH)
    ])
  ].sort((a, b) => b.length - a.length);
  if (values.length === 0) return (t) => t;
  const escape = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    values.map((v) => v.length >= 8 ? escape(v) : `(?<![A-Za-z0-9_]|[A-Za-z0-9_][./-])${escape(v)}(?![A-Za-z0-9_]|[./-][A-Za-z0-9_])`).join("|"),
    "g"
  );
  return (text4) => text4.replace(pattern, REDACTED);
}
var REDACTED = "[redacted]";
var MASKED_WRITE = "refused: the content adds [redacted], which stands for a value masked in what you read, not text to save; write the real code, or leave those lines as they are";
function count(text4, needle) {
  return text4.split(needle).length - 1;
}
function longSecrets(secrets) {
  return secrets.filter((v) => v.length >= 8);
}
var MIN_SECRET_LENGTH = 3;
function isSecretish(key) {
  if (ALWAYS_MASK_KEYS.has(key)) return true;
  if (SAFE_ENV_KEYS.has(key)) return false;
  return !/^(GITHUB|RUNNER|ACTIONS|INPUT|CI)_/.test(key);
}
var ALWAYS_MASK_KEYS = /* @__PURE__ */ new Set([
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  "ACTIONS_RUNTIME_TOKEN",
  "GITHUB_TOKEN",
  // The `github-token` input. main.ts removes it before anything spawns; this
  // is the backstop should it ever reach an environment the redactor reads.
  "INPUT_GITHUB-TOKEN",
  // GitLab's `CI_` variables are exempt by prefix like GitHub's, except the
  // ones that are credentials: the job token (and the clone URL it is in),
  // the legacy job JWTs, and the registry, deploy and proxy passwords.
  "CI_JOB_TOKEN",
  "CI_REPOSITORY_URL",
  "CI_JOB_JWT",
  "CI_JOB_JWT_V1",
  "CI_JOB_JWT_V2",
  "CI_REGISTRY_PASSWORD",
  "CI_DEPLOY_PASSWORD",
  "CI_DEPENDENCY_PROXY_PASSWORD"
]);
var SAFE_ENV_KEYS = /* @__PURE__ */ new Set(["PATH", "HOME", "PWD", "SHELL", "LANG", "TERM", "NODE_OPTIONS", "CI", "BASE_URL", "PEEPS_API_URL", "PEEPS_PREVIEW_URL", "PEEPS_API", "PEEPS_RUN_ID"]);
function createToolServer(env, deps = {}) {
  const workspace = env.workspace;
  let secrets = [];
  let redact = makeRedactor(process.env, secrets);
  const sourceEnv = { ...process.env };
  let redactSource = makeRedactor(sourceEnv, longSecrets(secrets));
  let testEnv = {};
  const readablePageSources = /* @__PURE__ */ new Set();
  const runGit = (args, options = {}) => execFileAsync3("git", ["-c", `safe.directory=${workspace}`, ...args], {
    cwd: workspace,
    ...options
  });
  const repoRel = (rel) => import_node_path22.default.relative(workspace, jail(workspace, rel)).split(import_node_path22.default.sep).join("/");
  const redactorForFile = async (rel) => {
    try {
      await runGit(["check-ignore", "-q", "--", repoRel(rel)]);
      return redact;
    } catch (error) {
      return error.code === 1 ? redactSource : redact;
    }
  };
  const fileRedactor = async () => {
    let entries;
    try {
      const { stdout } = await runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { maxBuffer: 8 * 1024 * 1024 });
      entries = stdout.split("\0").filter(Boolean);
    } catch {
      return () => redact;
    }
    const files = new Set(entries.filter((e) => !e.endsWith("/")));
    const dirs = entries.filter((e) => e.endsWith("/"));
    return (rel) => {
      const r = repoRel(rel);
      return files.has(r) || dirs.some((d) => r.startsWith(d)) ? redact : redactSource;
    };
  };
  const commitUnderTest = runGit(["rev-parse", "HEAD"]).then(
    (r) => r.stdout.trim() || null,
    () => null
  );
  const hookAt = async (hook, scratchDir) => {
    const sha = await commitUnderTest;
    if (!sha) return { kind: "none" };
    const listed = await runGit(["ls-tree", sha, "--", hook]);
    if (!listed.stdout.startsWith("100755 blob ")) return { kind: "none" };
    try {
      await runGit(["diff", "--quiet", sha, "--", ".peeps"]);
      const untracked = await runGit(["ls-files", "--others", "--", ".peeps"]);
      if (untracked.stdout.trim() !== "") return { kind: "changed" };
    } catch {
      return { kind: "changed" };
    }
    const archive = import_node_path22.default.join(scratchDir, "peeps.tar");
    const copy = import_node_path22.default.join(scratchDir, "hook");
    await (0, import_promises14.mkdir)(copy);
    await runGit(["archive", "--format=tar", "-o", archive, sha, ".peeps"]);
    await execFileAsync3("tar", ["-xf", archive, "-C", copy]);
    return { kind: "ready", path: import_node_path22.default.join(copy, hook) };
  };
  const handlers = {
    async read_file(args) {
      const requested = str(args, "path");
      if (readablePageSources.has(requested)) {
        const info2 = await (0, import_promises14.stat)(requested);
        if (!info2.isFile()) throw new ToolError("not a file");
        if (info2.size > MAX_ATTACHMENT_BYTES) throw new ToolError(`file is ${info2.size} bytes; limit ${MAX_ATTACHMENT_BYTES}`);
        return pageSourcePart(requested, redact(await (0, import_promises14.readFile)(requested, "utf8")), offsetArg(args));
      }
      if (args.offset !== void 0) throw new ToolError("offset is only for a page-source evidence path");
      const abs = jail(workspace, requested);
      const info = await (0, import_promises14.stat)(abs);
      if (!info.isFile()) throw new ToolError("not a file");
      if (info.size > MAX_FILE_BYTES) throw new ToolError(`file is ${info.size} bytes; limit ${MAX_FILE_BYTES}`);
      const redactFor = await redactorForFile(str(args, "path"));
      return { path: str(args, "path"), content: redactFor(await (0, import_promises14.readFile)(abs, "utf8")) };
    },
    async list_files(args) {
      const dir = jail(workspace, str(args, "path", false) || ".");
      const out = [];
      const walk3 = async (d, rel, depth) => {
        if (out.length >= MAX_LIST || depth > 12) return;
        let entries;
        try {
          entries = await (0, import_promises14.readdir)(d, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (DENY_SEGMENTS.has(e.name) || e.name.startsWith(".env")) continue;
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) await walk3(import_node_path22.default.join(d, e.name), r, depth + 1);
          else if (e.isFile()) {
            out.push(r);
            if (out.length >= MAX_LIST) return;
          }
        }
      };
      await walk3(dir, str(args, "path", false).replace(/^\.\/?$/, ""), 0);
      return { files: out.sort(), truncated: out.length >= MAX_LIST };
    },
    async grep(args) {
      const source = str(args, "pattern");
      if (source.length > MAX_PATTERN_CHARS) {
        throw new ToolError(`pattern is longer than ${MAX_PATTERN_CHARS} characters`);
      }
      let pattern;
      try {
        pattern = new RegExp(source, args.ignoreCase ? "i" : "");
      } catch (error) {
        throw new ToolError(`pattern is not a valid regular expression: ${String(error).slice(0, 200)}`);
      }
      const matches = [];
      const listed = await handlers.list_files({ path: str(args, "path", false) || "." });
      const redactorOf = await fileRedactor();
      for (const rel of listed.files) {
        if (matches.length >= MAX_GREP_MATCHES) break;
        if (!GREP_FILE.test(rel)) continue;
        let text4;
        try {
          text4 = await (0, import_promises14.readFile)(jail(workspace, rel), "utf8");
        } catch {
          continue;
        }
        const lines = text4.split("\n");
        for (let i = 0; i < lines.length && matches.length < MAX_GREP_MATCHES; i++) {
          if (pattern.test(lines[i])) {
            const redactFor = redactorOf(rel);
            matches.push({ path: redactFor(rel), line: i + 1, text: redactFor(lines[i].slice(0, 300)) });
          }
        }
      }
      return { matches, truncated: matches.length >= MAX_GREP_MATCHES };
    },
    async write_file(args) {
      const rel = str(args, "path");
      const abs = jailForWrite(workspace, rel);
      const content = str(args, "content");
      if (content.length > MAX_FILE_BYTES) throw new ToolError("content too large");
      const before = await (0, import_promises14.readFile)(abs, "utf8").catch(() => "");
      if (count(content, REDACTED) > count(before, REDACTED)) throw new ToolError(MASKED_WRITE);
      await ensureParentDirInside(workspace, abs);
      await (0, import_promises14.writeFile)(abs, content, "utf8");
      return { path: rel, bytes: Buffer.byteLength(content) };
    },
    async apply_patch(args) {
      const patch = str(args, "patch");
      const lines = patch.split("\n");
      const markers = (sign, header) => lines.filter((l) => l.startsWith(sign) && !l.startsWith(header)).reduce((n, l) => n + count(l, REDACTED), 0);
      if (markers("+", "+++") > markers("-", "---")) throw new ToolError(MASKED_WRITE);
      const dir = await (0, import_promises14.mkdtemp)(import_node_path22.default.join((0, import_node_os7.tmpdir)(), "peeps-patch-"));
      const file = import_node_path22.default.join(dir, "change.patch");
      await (0, import_promises14.writeFile)(file, patch.endsWith("\n") ? patch : `${patch}
`, "utf8");
      for (const touched of await patchPaths(runGit, file)) {
        jailForWrite(workspace, touched);
      }
      try {
        await runGit(["apply", "--recount", "--whitespace=nowarn", file]);
      } catch (error) {
        const e = error;
        throw new ToolError(`git apply failed: ${redactSource((e.stderr ?? e.message).slice(0, 2e3))}`);
      }
      const { stdout } = await runGit(["status", "--porcelain"]);
      return {
        applied: true,
        changedFiles: stdout.trim().split("\n").filter(Boolean).map(redactSource)
      };
    },
    async run_tests(args) {
      const file = str(args, "file");
      if (resolveFramework(env) === "pytest") {
        const ran = await runPytestTool(env, {
          fileAbs: jail(workspace, file),
          titlePath: typeof args.test === "string" && args.test ? args.test : null,
          keyword: typeof args.grep === "string" && args.grep ? args.grep : null,
          browser: typeof args.project === "string" && args.project ? args.project : null,
          extraEnv: testEnv,
          hook: (scratchDir) => hookAt(RUN_TESTS_HOOK, scratchDir)
        });
        return {
          ...ran,
          // Redacted whole, then cut, so no secret is split past the redactor.
          pendingNote: ran.pendingNote === null ? null : redact(ran.pendingNote).slice(0, 500),
          results: ran.results?.map((r) => {
            const title = redact(r.title);
            const file2 = redact(r.file);
            return {
              ...r,
              title,
              ...title === r.title ? {} : { titleRedacted: true },
              file: file2,
              ...file2 === r.file ? {} : { fileRedacted: true },
              ...r.error ? { error: redact(r.error) } : {},
              ...r.httpExchanges ? { httpExchanges: redactHttpCalls(r.httpExchanges, redact) } : {}
            };
          }) ?? null,
          outputTail: redact(ran.outputTail)
        };
      }
      const abs = jail(workspace, file);
      if (resolveFramework(env) === "appium") {
        const ran = await runAppiumTests(
          env,
          { file: abs, grep: typeof args.grep === "string" && args.grep ? args.grep : void 0, extraEnv: testEnv },
          { redact, runner: deps.appiumRunner }
        );
        for (const result of ran.results ?? []) {
          for (const file2 of result.evidence ?? []) {
            if (file2.name.startsWith("page-source")) readablePageSources.add(file2.path);
          }
        }
        return ran;
      }
      const rel = import_node_path22.default.relative(env.workingDirectory, abs).split(import_node_path22.default.sep).join("/");
      const project = typeof args.project === "string" && args.project ? args.project : null;
      let owners = [];
      if (project) {
        const graph = await projectGraph(env, runCapture, testEnv, redact);
        if (!Array.isArray(graph)) throw new ToolError(`project_graph_unavailable: ${graph.unavailable}`);
        owners = teardownOwners(graph, project);
      }
      const cmd = ["playwright", "test", "--reporter=json"];
      if (owners.length === 0 && typeof args.grep === "string" && args.grep) cmd.push("--grep", args.grep);
      for (const p of owners.length > 0 ? owners : project ? [project] : []) cmd.push("--project", p);
      if (env.configPath) cmd.push("--config", env.configPath);
      if (owners.length === 0) cmd.push(specFilter(import_node_path22.default.join(await (0, import_promises14.realpath)(env.workingDirectory), rel)));
      const started = Date.now();
      const target = await jsonReportTarget();
      let run;
      let report = null;
      try {
        run = await runCapture("npx", cmd, env.workingDirectory, 10 * 60 * 1e3, { ...testEnv, ...target.env });
        report = await target.read(run.stdout);
      } finally {
        await target.cleanup();
      }
      const { code, stdout, stderr } = run;
      return {
        exitCode: code,
        durationMs: Date.now() - started,
        results: await playwrightResults(report, env, redact),
        stderr: redact(stderr.slice(-8e3)),
        stdoutTail: report ? void 0 : redact(stdout.slice(-4e3)),
        // Says the run was wider than asked, and why, so the results of the
        // owner's tests are not read as the target's.
        ...owners.length > 0 ? { ranUnder: { projects: owners.map(redact), reason: "teardown" } } : {}
      };
    },
    async git_status() {
      const { stdout } = await runGit(["status", "--porcelain"]);
      const changedFiles = stdout.trim().split("\n").filter(Boolean).map(redactSource);
      let digests;
      try {
        digests = await changedFilesWithDigests(workspace, runGit);
      } catch (error) {
        const e = error;
        return { changedFiles, filesTruncated: true, filesError: redact(String(e.message ?? error).slice(0, 300)) };
      }
      return {
        changedFiles,
        files: digests.files.map((f) => ({
          ...f,
          path: redactSource(f.path),
          ...f.from === void 0 ? {} : { from: redactSource(f.from) }
        })),
        filesTruncated: digests.truncated
      };
    },
    async git_diff() {
      const { stdout } = await runGit(["diff"], { maxBuffer: 8 * 1024 * 1024 });
      return { diff: redactSource(stdout.slice(0, MAX_FILE_BYTES)) };
    },
    async git_commit_push(args) {
      const branch = str(args, "branch");
      const message = str(args, "message");
      const token = str(args, "token");
      if (!branch.startsWith("peeps/")) throw new ToolError("branch must start with peeps/");
      await commitUnderTest;
      const paths = args.paths === void 0 ? null : await commitPaths(workspace, args.paths);
      const remote = await runGit(["remote", "get-url", "origin"]);
      const url = authenticatedPushUrl(remote.stdout, token, env.platform);
      const git = (...a) => runGit(a);
      const lit = (...a) => runGit(["--literal-pathspecs", ...a], { maxBuffer: 8 * 1024 * 1024 });
      const gitSaid = (error) => {
        const e = error;
        return redact(maskUrlCredentials(`${e.stderr ?? ""}${e.stdout ?? ""}`.trim())).slice(-500);
      };
      let skippedPaths = [];
      let stage = [];
      let add = [];
      if (paths !== null) {
        try {
          const tracked = new Set(
            (await lit("ls-files", "-z", "--with-tree=HEAD", "--", ...paths)).stdout.split("\0").filter(Boolean)
          );
          const present = await Promise.all(
            paths.map((p) => (0, import_promises14.lstat)(import_node_path22.default.join(workspace, p)).then(() => true, () => false))
          );
          const indexed = new Set(
            (await lit("ls-files", "-z", "--", ...paths)).stdout.split("\0").filter(Boolean)
          );
          stage = paths.filter((p, i) => present[i] || tracked.has(p));
          add = paths.filter((p, i) => present[i] || indexed.has(p));
          skippedPaths = paths.filter((p) => !stage.includes(p));
          if (stage.length > 0) {
            const ignored = (await lit("ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...stage)).stdout.split("\0").filter(Boolean);
            if (ignored.length > 0) {
              throw new ToolError(`path is not committed because it is ignored by .gitignore: ${ignored.slice(0, 10).map(redactSource).join(", ")}`);
            }
          }
        } catch (error) {
          if (error instanceof ToolError) throw error;
          throw new ToolError(`could not read the listed paths' state: ${gitSaid(error)}`);
        }
        if (stage.length === 0) {
          throw new ToolError(`nothing to commit? none of the listed paths exists or is tracked: ${skippedPaths.slice(0, 10).map(redactSource).join(", ")}`);
        }
      }
      await git("config", "user.name", "peeps[bot]");
      await git(
        "config",
        "user.email",
        env.platform === "gitlab" ? "peeps-bot@noreply.peepsai.com" : "peeps[bot]@users.noreply.github.com"
      );
      await git("checkout", "-B", branch);
      let commit;
      if (paths === null) {
        await git("add", "-A", "--", ".", ":(exclude,glob)**/.peeps-*.wdio.conf.*");
        commit = await git("commit", "-m", message).catch((e) => {
          throw new ToolError(`nothing to commit? ${redact((e.stderr ?? "").slice(0, 500))}`);
        });
      } else {
        const unstage = (extra = []) => lit("reset", "-q", "--", ...stage, ...extra).catch(() => void 0);
        const base = (await git("rev-parse", "HEAD")).stdout.trim();
        try {
          if (add.length > 0) await lit("add", "-A", "--", ...add);
          commit = await lit("commit", "-m", message, "--only", "--", ...stage);
        } catch (error) {
          await unstage();
          const said = gitSaid(error);
          if (/did not match/.test(said)) {
            throw new ToolError(
              `a listed path did not match a file git knows (a different case, or a file in a nested repository): ${said}`
            );
          }
          if (/nothing to commit|nothing added to commit|no changes added to commit/.test(said)) {
            throw new ToolError(`nothing to commit? ${said}`);
          }
          throw new ToolError(
            `git commit refused: ${said || "no output from git or a commit hook (a hook such as pre-commit may have failed)"}`
          );
        }
        const listed = new Set(stage);
        let contains = null;
        let oneCommit = false;
        try {
          oneCommit = (await git("rev-parse", "HEAD~1")).stdout.trim() === base;
          contains = await commitContents(base);
        } catch {
        }
        const unlisted = (contains ?? []).filter((p) => !listed.has(p));
        if (contains === null || unlisted.length > 0 || !oneCommit) {
          await git("reset", "-q", "--soft", base).catch(() => void 0);
          await unstage(unlisted);
          if (contains === null) {
            throw new ToolError("the commit could not be listed, so it is not pushed; the commit was undone");
          }
          if (unlisted.length > 0) {
            throw new ToolError(
              `the commit holds paths that were not listed: ${unlisted.slice(0, 10).map(redactSource).join(", ")}${unlisted.length > 10 ? ` and ${unlisted.length - 10} more` : ""} (a commit hook staged or committed them, or a listed file replaced a folder); nothing was pushed`
            );
          }
          throw new ToolError("a commit hook made another commit after this one; both were undone and nothing was pushed");
        }
      }
      let committed = [];
      let committedPathsTruncated = false;
      try {
        committed = await commitContents();
      } catch {
        committedPathsTruncated = true;
      }
      if (committed.length > MAX_COMMIT_PATHS) committedPathsTruncated = true;
      await git(
        "-c",
        "http.extraheader=",
        "-c",
        "http.https://github.com/.extraheader=",
        "push",
        "--force",
        url,
        `HEAD:refs/heads/${branch}`
      ).catch((e) => {
        const stderr = maskUrlCredentials((e.stderr ?? e.message ?? "").replaceAll(token, "***"));
        throw new ToolError(`git push refused: ${stderr.slice(-600)}`);
      });
      const sha = (await git("rev-parse", "HEAD")).stdout.trim();
      return {
        branch,
        sha,
        summary: redact(commit.stdout.split("\n")[0] ?? ""),
        committedPaths: committed.slice(0, MAX_COMMIT_PATHS).map(redactSource),
        ...committedPathsTruncated ? { committedPathsTruncated: true } : {},
        ...paths === null ? {} : { skippedPaths: skippedPaths.map(redactSource) }
      };
    }
  };
  async function commitContents(since) {
    const prefix = (await runGit(["rev-parse", "--show-prefix"])).stdout.trim().replace(/\/+$/, "");
    const { stdout } = await runGit(
      since ? ["diff", "--name-only", "--no-renames", "-z", since, "HEAD"] : ["diff-tree", "-r", "--no-commit-id", "--name-only", "-z", "--root", "HEAD"],
      { maxBuffer: 8 * 1024 * 1024 }
    );
    return stdout.split("\0").filter(Boolean).map((p) => prefix ? import_node_path22.default.posix.relative(prefix, p) : p);
  }
  const specs2 = [
    { name: "read_file", description: "Read a file in the repository (repo-relative path), up to 512 KB. Or the whole page source of a failed Appium test at the absolute evidence path run_tests named for it, in parts: when the answer has nextOffset, read again with that offset for the rest.", inputSchema: obj({ path: s("Repo-relative path, or a page-source evidence path from run_tests"), offset: { type: "integer", minimum: 0, description: "Page-source paths only: the character to start from (nextOffset from the previous part); default 0" } }, ["path"]) },
    { name: "list_files", description: "List files under a repository directory, recursively.", inputSchema: obj({ path: s("Repo-relative directory; default the repository root") }, []) },
    { name: "grep", description: "Search source files for a regular expression; returns matching lines.", inputSchema: obj({ pattern: s("JavaScript regular expression"), path: s("Repo-relative directory to search; default the root"), ignoreCase: { type: "boolean" } }, ["pattern"]) },
    { name: "write_file", description: "Replace a file's contents (repo-relative path). Creates the file if missing.", inputSchema: obj({ path: s("Repo-relative path"), content: s("Full new contents") }, ["path", "content"]) },
    { name: "apply_patch", description: "Apply a unified diff to the repository with git apply.", inputSchema: obj({ patch: s("Unified diff text") }, ["patch"]) },
    { name: "run_tests", description: "Run one test file with the repository's own config: a Playwright spec; in a pytest suite a test module (through the repository's .peeps/run-tests hook when it has one); in an Appium suite a WebdriverIO spec. Optionally narrow it: Playwright and Appium by grep (a regular expression over the test's full title), Playwright also by project; pytest by test (the title path, e.g. TestClass \u203A test_name[param]) or grep (a pytest -k expression). Returns per-test results and errors; a failing Playwright test also carries what it printed (output), a failing pytest test the HTTP calls it made through requests or httpx (httpExchanges, the last one usually the failing call), and a failing Appium test its evidence paths and page source (only its start, or none, when pageSourceTruncated is set: read_file its page-source evidence path for the whole screen, whose tab bar often comes last).", inputSchema: obj({ file: s("Repo-relative spec or test module path"), grep: s("Optional filter: Playwright or Appium --grep regular expression, or pytest -k expression"), project: s("Optional Playwright project name (ignored for Appium)"), test: s("Optional pytest title path of one test, scopes joined by ' \u203A '") }, ["file"]) },
    { name: "git_status", description: "Files changed in the working tree: git's porcelain lines, and each changed file with its kind and the sha256 of its bytes.", inputSchema: obj({}, []) },
    { name: "git_diff", description: "Unified diff of the working tree against HEAD.", inputSchema: obj({}, []) },
    { name: "git_commit_push", description: "Commit on a new peeps/* branch and push it, using the token Peeps provides for this call: every change, or with `paths` only those files. Returns the paths the commit contains.", inputSchema: obj({ branch: s("Branch name starting with peeps/"), message: s("Commit message"), token: s("The token Peeps minted for this push"), paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_COMMIT_PATHS, description: "Optional. Repo-relative paths to commit; nothing else is staged or committed. Omit to commit every change." } }, ["branch", "message", "token"]) }
  ];
  return {
    specs: specs2,
    handlers,
    setTestEnv: (vars) => {
      testEnv = vars;
    },
    addSecrets: (values) => {
      secrets = [...secrets, ...values];
      redact = makeRedactor(process.env, secrets);
      redactSource = makeRedactor(sourceEnv, longSecrets(secrets));
    },
    redactSource: (text4) => redactSource(text4),
    hookAt
  };
}
function obj(properties, required) {
  return { type: "object", properties, required, additionalProperties: false };
}
function s(description) {
  return { type: "string", description };
}
var ERROR_CONTEXT_MAX_BYTES = 16 * 1024;
var ERROR_CONTEXT_MAX_READ_BYTES = 1024 * 1024;
var ERROR_CONTEXT_TOTAL_BYTES = 128 * 1024;
var RUN_TESTS_RESULT_MAX_BYTES = 400 * 1024;
var PAGE_SOURCE_PART_BYTES = 256 * 1024;
function offsetArg(args) {
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    throw new ToolError("offset must be a whole number of characters, 0 or more");
  }
  return offset;
}
function pageSourcePart(file, text4, offset) {
  if (offset > text4.length) throw new ToolError(`offset ${offset} is past the end (${text4.length} characters)`);
  const lo = jsonFitLength(text4, offset, PAGE_SOURCE_PART_BYTES, PAGE_SOURCE_PART_BYTES);
  const end = offset + lo;
  return {
    path: file,
    content: text4.slice(offset, end),
    offset,
    totalChars: text4.length,
    ...end < text4.length ? { nextOffset: end } : {}
  };
}
async function readErrorContext(file, redact, allowedRoots) {
  if (import_node_path22.default.basename(file) !== "error-context.md") return null;
  let handle;
  try {
    if (!(await (0, import_promises14.lstat)(file)).isFile()) return null;
    const real = await (0, import_promises14.realpath)(file);
    const roots = await Promise.all(allowedRoots.map((r) => (0, import_promises14.realpath)(r).catch(() => null)));
    const inside = roots.some((root) => {
      if (root === null) return false;
      const rel = import_node_path22.default.relative(root, real);
      return rel !== "" && !rel.startsWith("..") && !import_node_path22.default.isAbsolute(rel);
    });
    if (!inside) return null;
    handle = await (0, import_promises14.open)(file, import_node_fs10.constants.O_RDONLY | import_node_fs10.constants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > ERROR_CONTEXT_MAX_READ_BYTES) return "too_large";
    const raw = await handle.readFile();
    if (raw.length > ERROR_CONTEXT_MAX_READ_BYTES) return "too_large";
    let text4 = raw.toString("utf8");
    if (text4.startsWith("# Instructions\n")) {
      const next = text4.indexOf("\n# ");
      if (next === -1) return null;
      text4 = text4.slice(next + 1);
    }
    const bytes = Buffer.from(redact(text4), "utf8");
    if (bytes.length <= ERROR_CONTEXT_MAX_BYTES) return { text: bytes.toString("utf8"), truncated: false };
    let end = ERROR_CONTEXT_MAX_BYTES;
    while (end > 0 && (bytes[end] & 192) === 128) end--;
    return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
async function playwrightResults(report, env, redact) {
  const summaries = summarizeReport(report);
  if (summaries === null) return null;
  const config = report.config;
  const rootDir = config?.rootDir;
  const outputDirs = (config?.projects ?? []).flatMap((p) => typeof p.outputDir === "string" ? [p.outputDir] : []);
  const allowedRoots = [env.workspace, ...outputDirs];
  const real = (p) => (0, import_promises14.realpath)(p).catch(() => p);
  const workspace = await real(env.workspace);
  let budget = ERROR_CONTEXT_TOTAL_BYTES;
  const results = [];
  for (const { test, specFile, errorContextPath } of summaries) {
    let file = null;
    if (typeof rootDir === "string" && specFile !== "") {
      const rel = import_node_path22.default.relative(workspace, await real(import_node_path22.default.resolve(rootDir, specFile)));
      if (rel !== "" && !rel.startsWith("..") && !import_node_path22.default.isAbsolute(rel)) file = rel.split(import_node_path22.default.sep).join("/");
    }
    let evidence = {};
    if (errorContextPath !== null) {
      const read = budget > 0 ? await readErrorContext(errorContextPath, redact, allowedRoots) : null;
      if (read === "too_large") {
        evidence = { errorContextOmitted: true };
      } else if (read !== null && jsonBytes(read.text) <= budget) {
        budget -= jsonBytes(read.text);
        evidence = { errorContext: read.text, errorContextTruncated: read.truncated };
      } else if (read !== null || budget <= 0) {
        budget = 0;
        evidence = { errorContextOmitted: true };
      }
    }
    const title = redact(test.title);
    results.push({
      ...test,
      // Redacted whole, then cut, so no secret is split past the redactor.
      title,
      ...title === test.title ? {} : { titleRedacted: true },
      error: test.error === void 0 ? void 0 : redact(test.error).slice(0, 2e3),
      errorSnippet: test.errorSnippet === void 0 ? void 0 : redact(test.errorSnippet).slice(0, 2e3),
      ...test.output === void 0 ? {} : { output: redact(test.output).slice(-TEST_OUTPUT_MAX_CHARS) },
      ...file === null ? {} : { file: redact(file), ...redact(file) === file ? {} : { fileRedacted: true } },
      ...evidence
    });
  }
  let size = jsonBytes(results);
  for (let i = results.length - 1; i >= 0 && size > RUN_TESTS_RESULT_MAX_BYTES; i--) {
    const r = results[i];
    if (r.errorContext === void 0) continue;
    const { errorContext: _dropped, errorContextTruncated: _cut, ...rest } = r;
    results[i] = { ...rest, errorContextOmitted: true };
    size = jsonBytes(results);
  }
  for (let i = results.length - 1; i >= 0 && size > RUN_TESTS_RESULT_MAX_BYTES; i--) {
    if (results[i].output === void 0) continue;
    const { output: _dropped, ...rest } = results[i];
    results[i] = rest;
    size = jsonBytes(results);
  }
  return results;
}
var TEST_OUTPUT_MAX_CHARS = 4e3;
function printed(stdout) {
  const text4 = (stdout ?? []).map((chunk) => chunk.text ?? (chunk.buffer ? Buffer.from(chunk.buffer, "base64").toString("utf8") : "")).join("");
  return text4.trim() === "" ? void 0 : text4;
}
function summarizeReport(report) {
  if (!report || typeof report !== "object" || !("suites" in report)) return null;
  const tests = [];
  const walk3 = (suite, titles, isFile) => {
    const next = isFile ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      const last = spec.tests?.[0]?.results?.at(-1);
      const failed = last !== void 0 && last.status !== "passed" && last.status !== "skipped";
      const context = failed ? last.attachments?.find((a) => a.name === "error-context" && typeof a.path === "string") : void 0;
      tests.push({
        specFile: typeof spec.file === "string" ? spec.file : "",
        errorContextPath: context?.path ?? null,
        test: {
          title: [...next, spec.title].join(" \u203A "),
          line: spec.line,
          status: last?.status ?? "unknown",
          // The final attempt's index (0 = no retry), so a pass after a retry
          // is not read as a clean one. Absent when Playwright ran no attempt.
          ...typeof last?.retry === "number" ? { retry: last.retry } : {},
          // Cut to 2000 in `playwrightResults`, after redaction.
          error: last?.error?.message,
          errorSnippet: last?.error?.snippet,
          // What a failing test printed: an API test's probe of the response
          // it got is the only way to see that response. Cut in
          // `playwrightResults`, after redaction.
          ...failed && printed(last?.stdout) !== void 0 ? { output: printed(last?.stdout) } : {}
        }
      });
    }
    for (const child of suite.suites ?? []) walk3(child, next, false);
  };
  for (const suite of report.suites) walk3(suite, [], true);
  return tests;
}
var GRAPH_MARKER = "peeps:project-graph:";
var PROJECT_GRAPH_REPORTER = `
class PeepsProjectGraph {
  printsToStdio() { return true; }
  onBegin(config) {
    const projects = config.projects.map((p) => ({ name: p.name, dependencies: p.dependencies || [], teardown: p.teardown || null }));
    process.stdout.write("\\n" + ${JSON.stringify(GRAPH_MARKER)} + JSON.stringify(projects) + "\\n");
  }
}
module.exports = PeepsProjectGraph;
`;
async function projectGraph(env, run = runCapture, extraEnv = {}, scrub = (text4) => text4) {
  let dir = null;
  const limitMs = 2 * 60 * 1e3;
  try {
    dir = await (0, import_promises14.mkdtemp)(import_node_path22.default.join((0, import_node_os7.tmpdir)(), "peeps-graph-"));
    const reporter = import_node_path22.default.join(dir, "graph-reporter.cjs");
    await (0, import_promises14.writeFile)(reporter, PROJECT_GRAPH_REPORTER);
    const cmd = ["playwright", "test", "--list", `--reporter=${reporter}`];
    if (env.configPath) cmd.push("--config", env.configPath);
    const started = Date.now();
    const { code, stdout, stderr } = await run("npx", cmd, env.workingDirectory, limitMs, extraEnv);
    const ended = Date.now() - started >= limitMs ? "timed out after 2 minutes" : `exit ${code}`;
    const why = (what) => ({
      unavailable: `${what} (\`playwright test --list\` ${ended}): ${scrub(stderr).trim().slice(-2e3)}`
    });
    const line = stdout.split("\n").find((l) => l.startsWith(GRAPH_MARKER));
    if (!line) return why("no project graph in the listing");
    let parsed;
    try {
      parsed = JSON.parse(line.slice(GRAPH_MARKER.length));
    } catch {
      return why("unreadable project graph");
    }
    if (!Array.isArray(parsed)) return why("unreadable project graph");
    return parsed.flatMap((p) => {
      if (typeof p !== "object" || p === null || typeof p.name !== "string") return [];
      const { name, dependencies, teardown } = p;
      return [{
        name,
        dependencies: Array.isArray(dependencies) ? dependencies.filter((d) => typeof d === "string") : [],
        teardown: typeof teardown === "string" ? teardown : null
      }];
    });
  } catch (error) {
    return { unavailable: `the listing did not start: ${scrub(String(error.message ?? error)).slice(0, 500)}` };
  } finally {
    if (dir) await (0, import_promises14.rm)(dir, { recursive: true, force: true }).catch(() => {
    });
  }
}
function teardownOwners(graph, project) {
  const ownersOf = (name) => graph.filter((p) => p.teardown === name).map((p) => p.name);
  const roots = /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set([project]);
  const visit = (name) => {
    for (const owner of ownersOf(name)) {
      if (seen.has(owner)) continue;
      seen.add(owner);
      if (ownersOf(owner).length > 0) visit(owner);
      else roots.add(owner);
    }
  };
  visit(project);
  return [...roots];
}
function runCapture(cmd, args, cwd, timeoutMs, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = (0, import_node_child_process7.spawn)(cmd, args, { cwd, env: { ...process.env, CI: "1", ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => stdout += d.toString());
    child.stderr.on("data", (d) => stderr += d.toString());
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

// src/mask-artifacts.ts
var MASKER = import_node_path23.default.join(__dirname, "..", "vendor", "artifact-scrubber.mjs");
var MASK_BUDGET_MS = 5 * 6e4;
var STOP_GRACE_MS = 5e3;
var SECRET_NAME = /TOKEN|SECRET|PASSW(OR)?D|API_?KEY|PRIVATE|CREDENTIAL|COOKIE|SESSION|_KEY$|^KEY$/i;
var NOT_SECRET = /* @__PURE__ */ new Set(["PEEPS_SESSION_ID", "INPUT_SESSION-ID"]);
var MIN_NAMED_LENGTH = 8;
function jobSecrets(env, shared = []) {
  return [
    .../* @__PURE__ */ new Set([
      ...Object.entries(env).flatMap(([name, value]) => value && value.length >= MIN_NAMED_LENGTH && SECRET_NAME.test(name) && !NOT_SECRET.has(name) ? [value] : []),
      ...shared.filter((value) => value.length >= MIN_SECRET_LENGTH)
    ])
  ];
}
async function maskInto({ dir, to, spec, secrets }, { budgetMs = MASK_BUDGET_MS, signal } = {}) {
  let code = null;
  let child;
  let deadline;
  const kill = () => void child?.kill("SIGKILL");
  process.once("exit", kill);
  signal?.addEventListener("abort", kill);
  try {
    await (0, import_promises15.writeFile)(spec, JSON.stringify({ headers: [], baseUrls: [], secrets }), { mode: 384 });
    signal?.throwIfAborted();
    code = await new Promise((resolve) => {
      const env = { ...process.env, NODE_OPTIONS: "" };
      child = (0, import_node_child_process8.spawn)(process.execPath, [MASKER, spec, dir, to], { stdio: "ignore", env });
      deadline = setTimeout(() => {
        child?.kill("SIGTERM");
        deadline = setTimeout(kill, STOP_GRACE_MS);
      }, budgetMs);
      child.on("error", () => resolve(null));
      child.on("close", resolve);
    });
  } catch {
  }
  clearTimeout(deadline);
  process.off("exit", kill);
  signal?.removeEventListener("abort", kill);
  await (0, import_promises15.rm)(spec, { force: true }).catch(() => {
  });
  return code === 0;
}
async function maskedCopy(dir, shared = [], budgetMs = MASK_BUDGET_MS) {
  const secrets = jobSecrets(process.env, shared);
  if (secrets.length === 0 || !(0, import_node_fs11.existsSync)(dir)) return dir;
  const scratch = import_node_path23.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os8.tmpdir)(), `peeps-masked-${(0, import_node_crypto11.randomUUID)()}`);
  const masked = import_node_path23.default.join(scratch, "files");
  await (0, import_promises15.mkdir)(scratch, { mode: 448 }).catch(() => {
  });
  const done = maskInto({ dir, to: masked, spec: import_node_path23.default.join(scratch, "secrets.json"), secrets }, { budgetMs });
  process.once("exit", () => {
    try {
      (0, import_node_fs11.rmSync)(scratch, { recursive: true, force: true });
    } catch {
    }
  });
  if (!await done) console.log("::warning::Peeps could not mask the job's secrets in all of the run's files, so some of them are not uploaded.");
  return masked;
}

// src/report.ts
var MAX_UPLOAD_BYTES3 = 128 * 1024 * 1024;
var NARROWED_DEFAULT_RETRIES = 1;
function plannedTestsOf(list2, rootDir) {
  return listedTestsOf(list2, rootDir).map(({ path: path31, titlePath, pwProject }) => ({ path: path31, titlePath, pwProject }));
}
function listedTestsOf(list2, rootDir) {
  const out = [];
  const trimmed = rootDir.trim();
  const root = trimmed === "" || trimmed === "." || trimmed === "./" ? "" : trimmed.replace(/^\.\//, "").replace(/\/+$/, "");
  const walk3 = (suite, titles, isFile) => {
    const next = isFile ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      const file = spec.file.replace(/^\.\//, "");
      const specPath = root === "" ? file : `${root}/${file}`;
      const projects = (spec.tests ?? []).map(
        (t) => t.projectName ?? ""
      );
      for (const pwProject of projects.length ? [...new Set(projects)] : [""]) {
        const specTitles = [...next, spec.title];
        const tags = (spec.tags ?? []).map((tag) => `@${tag}`);
        out.push({ path: specPath, titlePath: specTitles.join(" \u203A "), pwProject, file, titles: specTitles, tags });
      }
    }
    for (const child of suite.suites ?? []) walk3(child, next, false);
  };
  for (const suite of list2.suites) walk3(suite, [], true);
  return out;
}
function singleWebServer(webServer) {
  if (typeof webServer !== "object" || webServer === null || Array.isArray(webServer)) return null;
  const { command, cwd } = webServer;
  return typeof command === "string" && cwd === void 0 ? command : null;
}
function harnessJobOf(env, list2, rootDirAbs, specFiles) {
  const abs = (file) => import_node_path24.default.resolve(rootDirAbs, file);
  const projects = list2.config.projects ?? [];
  const hooks = list2.config.globalSetups && list2.config.globalTeardowns ? [...list2.config.globalSetups, ...list2.config.globalTeardowns] : null;
  return {
    appStart: env.app ? { start: env.app.start, readyUrl: env.app.readyUrl } : null,
    webServer: singleWebServer(list2.config.webServer),
    webServerDir: list2.config.configFile ? import_node_path24.default.dirname(abs(list2.config.configFile)) : null,
    extraEnv: [],
    env: { ...process.env, CI: "1" },
    // Absolute: the job makes them relative to the repository's root, wherever the workspace sits (review opus #6).
    suite: {
      config: list2.config.configFile ? abs(list2.config.configFile) : null,
      specs: specFiles.map((file) => import_node_path24.default.resolve(env.workspace, file)),
      globalSetups: (hooks ?? [list2.config.globalSetup ?? [], list2.config.globalTeardown ?? []].flat()).map(abs)
    },
    hooksUnreadable: hooks === null,
    projects: projects.length > 0 ? projects.map((p) => ({ name: p.name, dependencies: p.dependencies, use: p.use })) : void 0,
    workers: list2.config.workers,
    retries: projects.every((p) => typeof p.retries === "number") && projects.length > 0 ? projects.map((p) => ({ project: p.name, retries: p.retries })) : void 0,
    matrix: { leg: process.env.GITHUB_JOB ?? "", values: null }
  };
}
async function runReport(env, peeps, options) {
  if (!env.sha) throw new Error("The commit sha is not set (GITHUB_SHA / CI_COMMIT_SHA, or PEEPS_SHA on Peeps runners)");
  const list2 = await listTests(env);
  const rootDirAbs = list2.config.rootDir ?? env.workingDirectory;
  const rootDir = import_node_path24.default.relative(env.workspace, rootDirAbs).split(import_node_path24.default.sep).join("/") || ".";
  const tests = plannedTestsOf(list2, rootDir);
  console.log(`[peeps] report: ${tests.length} tests at ${env.sha.slice(0, 7)} (${env.ref ?? "?"})`);
  const jobUrl = env.runUrl;
  const files = await specFilePayload(env, list2);
  const specFiles = specFilesOf(list2).map((file) => import_node_path24.default.relative(env.workspace, import_node_path24.default.join(rootDirAbs, file)).split(import_node_path24.default.sep).join("/"));
  const started = Date.now();
  const matrixLeg = options.matrixLeg;
  const negotiated = legGate(await (options.negotiate ?? negotiateTargetedRuns)(env, peeps), matrixLeg.ambiguous, (line) => console.log(`[peeps] ${line}`));
  const computed = negotiated.scan ? await computeReach(env, { specFiles }) : void 0;
  if (computed) console.log(`[peeps] reach in ${Date.now() - started} ms: ${computed.global ? `everything (${computed.why})` : `${computed.surfaces.length} surface(s)`}`);
  let codecVersion = Math.max(0, ...(negotiated.collect ?? []).map((c) => c.codecVersion));
  const sharded = filterOf(list2.config).length > 0;
  const whole3 = codecVersion < 3 ? null : sharded ? await wholeList(env) : list2;
  let setsFields = announceSetsOf({ codecVersion, list: list2, whole: whole3, rootDir, leg: null });
  if (codecVersion >= 3 && !setsFields.inventory) console.log("[peeps] not sending the test inventory: it couldn't be listed whole, or it is past what Peeps reads");
  let fingerprinted;
  const fingerprintRead = new Promise((resolve) => fingerprinted = resolve);
  const earlyAmbient = negotiated.collect ? startEarlyAmbient(env, negotiated.collect, list2, fingerprintRead) : void 0;
  try {
    let impact = negotiated.collect ? await (options.prepareImpact ?? prepareImpact)({
      appDir: env.workingDirectory,
      sha: env.sha,
      eventName: env.eventName,
      leg: process.env.GITHUB_JOB ?? "",
      collect: negotiated.collect,
      repository: await localRepository(env.workspace),
      transport: peepsTransport(env.peepsUrl, () => peeps.token()),
      harness: harnessJobOf(env, list2, rootDirAbs, specFiles),
      legParts: { job: process.env.GITHUB_JOB ?? "", platform: process.platform, arch: process.arch, node: process.versions.node, shard: list2.config.shard, ...matrixLeg.parts }
    }) : null;
    fingerprinted();
    const leg = impact?.leg ?? null;
    const named3 = namedLegCodec(codecVersion, leg);
    if (named3.log) console.log(`[peeps] ${named3.log}`);
    if (named3.codecVersion !== codecVersion) {
      codecVersion = named3.codecVersion;
      setsFields = announceSetsOf({ codecVersion, list: list2, whole: whole3, rootDir, leg: null });
    }
    const treeSha = codecVersion >= 3 ? await testedTreeSha((await localRepository(env.workspace)).git, env.sha) : null;
    const announce = {
      sha: env.sha,
      jobUrl,
      baseUrl: process.env.BASE_URL ?? null,
      tests,
      files,
      ...announceFieldsOf(negotiated),
      ...setsFields,
      // The leg whenever there is one: the fingerprint went up under it, so the exact base finds it (Fable N11).
      ...codecVersion >= 3 && leg ? { leg } : {},
      // The tested tree, for S3b (review sol 15).
      ...treeSha ? { treeSha } : {},
      ...announceIdentity()
    };
    let reach = computed;
    let saidTooLarge = false;
    const sized = (body) => {
      const fit = withinWireCap(body, [["inventory", "filter"]]);
      if (fit.dropped.length > 0 && !saidTooLarge) console.log("[peeps] not sending the test inventory: the announce would be past what Peeps takes in one request");
      saidTooLarge ||= fit.dropped.length > 0;
      return fit.body;
    };
    let response;
    try {
      response = await announceRun(peeps, sized({ ...announce, ...reach ? { reach } : {}, ...impact ? { impact: { receipts: impact.projects.slice(0, MAX_RECEIPTS).map(({ receipt }) => receipt) } } : {} }));
    } catch (error) {
      if (!reach && !impact || !(error instanceof PeepsHttpError) || error.status >= 500 || error.status === 401 || error.status === 403) throw error;
      console.log(`[peeps] Peeps refused what this ${reach ? "pull request reaches" : "job recorded"} (${error.status}), so everything runs and nothing is recorded`);
      reach = void 0;
      impact = null;
      response = await announceRun(peeps, sized(announce));
    }
    const recorded = impact?.projects.slice(0, MAX_RECEIPTS).map((project) => ({ project, batch: response.batches.find((b) => b.projectId === project.projectId) })).filter((p) => p.batch !== void 0).map(({ project, batch }) => ({ ...project, batchId: batch.batchId, runIds: batch.runs.map((run) => run.runId) }));
    const conflict = recorded?.some((p) => p.collect.coverage) ? await coverageConflictIn([rootDirAbs, env.workingDirectory]) : null;
    if (conflict) console.log(`[peeps] not recording browser coverage: ${conflict}`);
    const planned = recorded && recorded.length > 0 ? serverPlanOf(env, recorded, rootDirAbs, testFilesOf(list2), list2.config.shard, shardHoldsWholeFiles(list2, whole3, rootDir)) : null;
    const server = planned && earlyAmbient ? { ...planned, ambient: earlyAmbient } : planned;
    if (earlyAmbient && !server) await earlyAmbient;
    const wantsV3 = (recorded ?? []).some((p) => Math.min(p.collect.codecVersion, RECORDING_CODEC_VERSION) >= 3);
    const [read, contracts] = await Promise.all([boundsBeforeTests(wantsV3, () => boundsOf(env, specFiles, list2)), wantsV3 ? workspaceContracts(env.workspace, specFiles) : Promise.resolve(null)]);
    const bounds = read ? Promise.resolve(read.bounds) : void 0;
    const v3 = bounds ? { inventory: whole3 ? bounded(inventoryOf(whole3, rootDir)) : null, states: impact?.states ?? null, workers: list2.config.workers ?? null, contracts } : void 0;
    const recording = impact && recorded && recorded.length > 0 ? { impact: { fingerprint: impact.fingerprint, projects: recorded, coverage: conflict === null, ...server ? { server } : {}, ...bounds ? { bounds } : {}, ...v3 ? { v3 } : {} } } : {};
    const runs = response.batches.flatMap((b) => b.runs);
    const unmatched = response.batches.flatMap((b) => b.unmatched);
    console.log(
      `[peeps] planned ${runs.length} run(s) in ${response.batches.length} batch(es); ${unmatched.length} test(s) unknown to Peeps`
    );
    for (const u of unmatched.slice(0, 10)) console.log(`[peeps]   unknown: ${u.path} \u203A ${u.titlePath}`);
    const batches = response.batches.map((b) => ({ batchId: b.batchId, batchNumber: b.batchNumber }));
    const sets = codecVersion >= 3 ? response.batches.map((b) => ({ batchId: b.batchId, tests: [...b.runs, ...b.unmatched] })) : void 0;
    let footprints;
    if (negotiated.protocol && response.batches.some((b) => b.collectFootprints === true)) {
      const globalSetups = [list2.config.globalSetup ?? []].flat().map((file) => import_node_path24.default.relative(env.workspace, import_node_path24.default.resolve(rootDirAbs, file)).split(import_node_path24.default.sep).join("/"));
      const sources = await workspaceTestSources(env.workspace, specFiles, globalSetups);
      for (const { file, why } of sources.reasons.slice(0, 5)) console.log(`[peeps] not recording footprints: ${file}: ${why}`);
      if (sources.reasons.length > 0) console.log("[peeps] so every test here reads unknown, and always runs");
      footprints = { origins: response.batches.flatMap((b) => b.footprintOrigins ?? []), hiddenRequests: sources.hiddenRequests, record: sources.reasons.length === 0 };
    }
    const listed = listedTestsOf(list2, rootDir);
    const reporterRuns = withReporterTitles(runs, listed);
    if (!answeredNarrowed(response)) {
      await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, footprints, executed: reach && { mode: "full", tests: tests.length } });
      return;
    }
    if (!isNarrowed(response)) {
      console.log("[peeps] not narrowing, running the full suite: Peeps did not narrow every project's batch");
      await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, ranFullSuite: true, executed: reach && { mode: "full", tests: tests.length } });
      return;
    }
    const selected = [...runs, ...unmatched];
    if (selected.length === 0) {
      console.log("[peeps] narrowed to 0 test(s) for this pull request");
      await completeBatches(peeps, batches, reach && { mode: "targeted", tests: 0 }, sets);
      return;
    }
    const grep = await verifiedGrep(env, selected, listed, rootDir, sharded ? list2 : null);
    if (grep === null) {
      await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, ranFullSuite: true, executed: reach && { mode: "full", tests: tests.length } });
      return;
    }
    console.log(`[peeps] narrowed to ${selected.length} test(s) for this pull request`);
    const workers = typeof list2.config.workers === "number" ? list2.config.workers : null;
    await executeAndReport(env, peeps, { ...recording, sets, rootDir, runs: reporterRuns, batches, selection: { files: [], grep, ...sharded ? { unshard: true } : {} }, narrowed: true, executed: reach && { mode: "targeted", tests: selected.length }, isolation: { codecVersion, workers, specFiles, states: impact?.states ?? null, allTests: tests.length } });
  } finally {
    fingerprinted();
    await earlyAmbient;
  }
}
var named = (tests) => tests.slice(0, 10).map((test) => `${test.path} \u203A ${test.titlePath}`).join("; ");
var instancesOf = (list2, rootDir) => inventoryOf(list2, rootDir).map((test) => ({ path: test.path, titlePath: test.titlePath.join(" \u203A "), pwProject: test.project }));
async function verifiedGrep(env, selected, listed, rootDir, own = null) {
  const fallBack = (why) => {
    console.log(`[peeps] not narrowing, running the full suite: ${why}`);
    return null;
  };
  const unlisted = selectionDifference(selected, listed).missing;
  if (unlisted.length > 0) {
    return fallBack(`${unlisted.length} selected test(s) not in Playwright's list: ${named(unlisted)}`);
  }
  const grep = exactGrepFor(selected, listed);
  const bytes = Buffer.byteLength(grep);
  if (bytes > MAX_GREP_BYTES) return fallBack(`its grep is ${bytes} bytes, over the limit of ${MAX_GREP_BYTES}`);
  let foundList;
  try {
    foundList = await listTests(env, [...own ? [UNSHARD] : [], "--grep", grep, "--no-deps"]);
  } catch (error) {
    const why = error.stderr || String(error);
    return fallBack(`Playwright could not list the grep's tests: ${why.slice(0, 500)}`);
  }
  const { missing, extra } = selectionDifference(selected, listedTestsOf(foundList, rootDir));
  if (missing.length > 0) return fallBack(`${missing.length} test(s) not selected by its grep: ${named(missing)}`);
  if (extra.length > 0) return fallBack(`${extra.length} other test(s) also selected by its grep: ${named(extra)}`);
  const repeated = own ? unshardedRepeats(selected, instancesOf(own, rootDir), instancesOf(foundList, rootDir)) : [];
  if (repeated.length > 0) return fallBack(`${repeated.length} selected test(s) repeat, and the config's shards may split their repeats: ${named(repeated)}`);
  return grep;
}
async function completeBatches(peeps, batches, executed, sets) {
  const closing = new Closing(peeps);
  for (const b of batches) {
    try {
      await closing.complete(b.batchId, { reportUploaded: false, ...executed ? { executed } : {}, ...sets ? { effective: [], terminals: [] } : {} });
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
}
async function executeAndReport(env, peeps, input2) {
  const scratch = await (0, import_promises16.mkdtemp)(import_node_path24.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os9.tmpdir)(), "peeps-"));
  const planFile = import_node_path24.default.join(scratch, "plan.json");
  const reportDir = import_node_path24.default.join(scratch, "report");
  const undeliveredDir = import_node_path24.default.join(scratch, "undelivered");
  const wantsIsolation = env.app && input2.isolation && isolationNeeded({ codecVersion: input2.isolation.codecVersion, appGiven: true, targeted: input2.selection !== void 0 && input2.narrowed === true, ranFullSuite: input2.ranFullSuite === true }) ? { app: env.app, ...input2.isolation } : null;
  const notOwned = wantsIsolation !== null && !await ownable(env);
  if (notOwned) console.log("[peeps] running every test: the action couldn't take Playwright's webServer over, so the selection can't be checked");
  const isolating = notOwned ? null : wantsIsolation;
  const narrowed = input2.narrowed === true && !notOwned;
  const plan = { peepsUrl: env.peepsUrl, rootDir: input2.rootDir, runs: input2.runs, undeliveredDir };
  if (narrowed) plan.narrowed = true;
  if (input2.footprints) plan.footprints = { origins: input2.footprints.origins, hiddenRequests: input2.footprints.hiddenRequests };
  const evidence = input2.impact || isolating ? await openScratch(process.env.RUNNER_TEMP ?? (0, import_node_os9.tmpdir)()).catch(() => null) : null;
  if (evidence) plan.evidence = { dir: evidence.dir, ...input2.impact?.bounds ? { physical: true } : {} };
  const physical = plan.evidence?.physical === true;
  const setsDir = input2.sets ? import_node_path24.default.join(scratch, "sets") : null;
  if (setsDir) {
    await (0, import_promises16.mkdir)(setsDir, { recursive: true, mode: 448 });
    plan.sets = { dir: setsDir };
  }
  let isolationEntries = null;
  let invocations = 1;
  await (0, import_promises16.writeFile)(planFile, JSON.stringify(plan), { mode: 384 });
  let exitCode;
  let ranFullSuite = input2.ranFullSuite === true || notOwned;
  let executed = notOwned && input2.executed && input2.isolation?.allTests !== void 0 ? { mode: "full", tests: input2.isolation.allTests } : input2.executed;
  const fullRun = () => {
    ranFullSuite = true;
    if (executed && input2.isolation?.allTests !== void 0) executed = { mode: "full", tests: input2.isolation.allTests };
  };
  try {
    const coverage = evidence && input2.impact?.coverage && input2.impact.projects.some((p) => p.collect.coverage) ? { worker: import_node_path24.default.join(__dirname, "evidence-worker.js"), dir: evidence.dir } : void 0;
    const plan2 = input2.impact?.server;
    let server;
    const ambient = plan2?.ambient ? await plan2.ambient : null;
    const ambientFailed = plan2?.ambient !== void 0 && ambient === null;
    if (evidence && plan2 && !input2.selection && coverage !== void 0 && !ambientFailed) {
      const blobDir = import_node_path24.default.join(scratch, "blobs");
      invocations = 0;
      const recorded = await recordServer({
        app: { ...plan2.app, cwd: env.workingDirectory, env: { ...process.env, ...input2.extraEnv, CI: "1" } },
        specs: plan2.specs,
        preload: realOr(import_node_path24.default.join(__dirname, "evidence-preload.js")),
        coverageDir: import_node_path24.default.join(scratch, "server-coverage"),
        scripts: input2.impact.fingerprint.scripts,
        sources: new Set(input2.impact.fingerprint.files.values()),
        tracked: plan2.tracked,
        nextDir: plan2.nextDir,
        ...ambient ? { ambient: Promise.resolve(ambient) } : {},
        runTests: (files, index) => {
          if (files !== null) invocations += 1;
          return runPlaywright(env, planFile, reportDir, void 0, { ...input2.extraEnv, PEEPS_INVOCATION: files === null ? "ambient" : "spec", ...files === null ? {} : { PEEPS_INVOCATION_INDEX: String(index) } }, input2.narrowed, input2.footprints?.record === true, coverage, { files, blobFile: files === null ? null : import_node_path24.default.join(blobDir, `report-${index}.zip`), ...plan2.unshard ? { unshard: true } : {} }, false, physical);
        },
        // Every attempt: an unplanned one is in its invocation's tests (attribution checks its requests as all-routes; its window bounds isolation), but holds no server footprint.
        attempts: () => evidence.read("att-").map((record) => ({ testId: record.testId, file: typeof record.file === "string" ? realOr(record.file) : null, ...record.unplanned ? { unplanned: true } : {} }))
      });
      exitCode = recorded.exitCode;
      server = recorded.server;
      await mergeReports(env, blobDir, reportDir);
    } else if (isolating && evidence) {
      let run = null;
      try {
        run = await runInvocation(
          { ...isolating.app, cwd: env.workingDirectory, env: { ...process.env, ...input2.extraEnv, CI: "1" } },
          { dir: import_node_path24.default.join(scratch, "requests"), preload: realOr(import_node_path24.default.join(__dirname, "evidence-preload.js")), kind: "targeted", coverage: false, probe: true },
          () => runPlaywright(env, planFile, reportDir, input2.selection, input2.extraEnv, input2.narrowed, input2.footprints?.record === true, coverage, void 0, true)
        );
      } catch (error) {
        if (!(error instanceof AppNotOwned)) throw error;
        console.log("[peeps] running every test: the action couldn't take Playwright's webServer over, so the selection can't be checked");
        fullRun();
      }
      if (!run) exitCode = await runPlaywright(env, planFile, reportDir, void 0, input2.extraEnv, false, input2.footprints?.record === true, coverage);
      else exitCode = run.exitCode;
      const problems = run ? run.coverage?.problems ?? ["unread"] : ["not_owned"];
      const requests = run && ownedCleanly(problems) ? run.coverage?.requests : void 0;
      const facts = await workspaceFixtureFacts(env.workspace, isolating.specFiles);
      const attempts = windowsOf(evidence.read("att-"));
      const records = evidence.read("att-");
      const isolation = requests ? attemptIsolation(attempts, requests, { resetPath: facts.resetPath, workers: isolating.workers, resetIsTotal: resetIsTotal(isolating.states, facts.resetPath), teardownProven: facts.teardownProven, confined: confinedBy(isolating.states) }) : [];
      const identityOf = new Map(records.flatMap((r) => r.identity ? [[r.testId, r.identity]] : []));
      isolationEntries = isolation.flatMap((a) => {
        const identity2 = identityOf.get(a.testId);
        return identity2 ? [{ ...identity2, retry: a.retry, flags: [...a.flags] }] : [];
      });
      const whole3 = isolation.filter((a) => a.flags.length === 4).length;
      console.log(`[peeps] isolation: ${isolation.length} attempt(s), ${whole3} with every bit${facts.resetPath ? ` (reset ${facts.resetPath}${isolating.states ? resetIsTotal(isolating.states, facts.resetPath) ? "" : `, not proven a total reset: ${resetNotTotalWhy(isolating.states, facts.resetPath)}` : ", no route states to prove it a total reset, so no bits"})` : ", no reset route found"}${facts.teardownProven ? "" : "; the fixture's teardown isn't proven"}${isolating.workers === 1 ? "" : "; more than one worker, so no bits"}${requests && requests.state !== "ok" ? `; request log ${requests.state}` : ""}${ownedCleanly(problems) ? "" : `; the app wasn't the action's alone (${problems.join(", ")}), so no bits`}`);
    } else {
      exitCode = await runPlaywright(env, planFile, reportDir, notOwned ? void 0 : input2.selection, input2.extraEnv, narrowed, input2.footprints?.record === true, coverage, void 0, false, physical);
    }
    if (evidence && input2.impact) {
      await recordEvidence(env, peeps, input2.impact, evidence, { coverage: coverage !== void 0, har: input2.footprints?.record === true }, server).catch((error) => {
        console.log(`[peeps] not recording what this job's tests ran: ${String(error).slice(0, 300)}`);
      });
    }
  } finally {
    await evidence?.dispose().catch((error) => console.log(`[peeps] could not remove the evidence scratch directory: ${String(error).slice(0, 300)}`));
  }
  const read = input2.sets ? await readSets(setsDir, invocations).catch(() => ({ effective: null, terminals: null })) : null;
  const completion = input2.sets ? completionFields(input2.sets, { ...read, isolation: isolationEntries && boundedIsolation(isolationEntries) }) : null;
  const closing = new Closing(peeps, { peepsUrl: env.peepsUrl, dir: undeliveredDir });
  const uploadDir = await maskedCopy(reportDir, env.sharedSecrets);
  let reportUploaded = false;
  for (const b of input2.batches) {
    try {
      const uploaded = await uploadReport(peeps, b.batchId, uploadDir);
      reportUploaded = uploaded > 0;
      console.log(`[peeps] uploaded ${uploaded} report file(s) for batch ${b.batchNumber}`);
    } catch (error) {
      console.log(`[peeps] report upload failed for batch ${b.batchId}: ${String(error)}`);
    }
    try {
      const fit = withinWireCap(
        {
          reportUploaded,
          ...ranFullSuite ? { ranFullSuite: true } : {},
          ...executed ? { executed } : {},
          ...completion?.get(b.batchId) ?? {}
        },
        [["isolation"], ["effective", "terminals"]]
      );
      if (fit.dropped.length > 0) console.log(`[peeps] not sending ${fit.dropped.join(", ")} for batch ${b.batchNumber}: past what Peeps takes in one request`);
      await closing.complete(b.batchId, fit.body);
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
  console.log(`[peeps] playwright exited with ${exitCode}`);
  if (exitCode !== 0) process.exitCode = exitCode;
}
var MAX_RECEIPTS = 16;
async function basePathOf(nextDir) {
  try {
    const manifest = JSON.parse(await (0, import_promises16.readFile)(import_node_path24.default.join(nextDir, "routes-manifest.json"), "utf8"));
    return typeof manifest.basePath === "string" ? manifest.basePath : "";
  } catch {
    return "";
  }
}
var BOUNDS_BUDGET_MS = 2e4;
function unionBounds(results) {
  const out = /* @__PURE__ */ new Map();
  for (const r of results) {
    const key = `${r.file}:${r.line}`;
    const had = out.get(key);
    const producers = [.../* @__PURE__ */ new Set([...had?.producers ?? [], ...r.producers ?? []])].sort();
    if (!had) out.set(key, { bound: r.bound, producers });
    else if (had.bound.state !== "verified") out.set(key, { bound: had.bound, producers });
    else if (r.bound.state !== "verified") out.set(key, { bound: r.bound, producers });
    else out.set(key, { bound: { state: "verified", routes: [.../* @__PURE__ */ new Set([...had.bound.routes, ...r.bound.routes])].sort() }, producers });
  }
  return out;
}
async function boundsBeforeTests(wanted, read) {
  return wanted ? { bounds: await read() } : void 0;
}
function boundsRequestOf(env, specFiles, list2, files) {
  const rel = (file) => import_node_path24.default.relative(env.workspace, file).split(import_node_path24.default.sep).join("/");
  const appRoot = rel(env.workingDirectory);
  const hooks = [...list2.config.globalSetups ?? [], ...list2.config.globalTeardowns ?? []];
  const ownHosts = [...hostsOf([...env.app ? [env.app.readyUrl] : [], ...(list2.config.projects ?? []).flatMap((p) => p.use?.baseURL === void 0 ? [] : [p.use.baseURL])])];
  return {
    kind: "testBounds",
    root: env.workspace,
    specs: specFiles,
    appRoots: [appRoot === "" || appRoot === "." ? "" : appRoot],
    files,
    globalSetups: hooks.map(rel),
    // Hooks the --list couldn't list while the config names one: what they do is unknown.
    ...list2.config.globalSetups === void 0 && (list2.config.globalSetup || list2.config.globalTeardown) ? { hooksUnread: true } : {},
    ...list2.config.configFile ? { config: rel(list2.config.configFile) } : {},
    // The app's own hosts (the ready URL, a project's baseURL): a literal URL on one is this app's edge (review Fable final, non-blocking 5).
    ...ownHosts.length > 0 ? { ownHosts } : {}
  };
}
async function boundsOf(env, specFiles, list2) {
  const files = await localRepository(env.workspace).then((repo) => repo.git("ls-files", "-z")).then((out) => out.split("\0").filter(Boolean)).catch(() => null);
  if (!files) return null;
  const answer = await runBundled(import_node_path24.default.join(__dirname, "reach.js"), boundsRequestOf(env, specFiles, list2, files), BOUNDS_BUDGET_MS).catch(() => null);
  if (!answer || answer === "timeout") return null;
  return { byLocation: unionBounds(answer.results), routes: answer.routes, publicFiles: answer.publicFiles ?? [] };
}
async function recordEvidence(env, peeps, impact, scratch, collected, server, writer) {
  const records = scratch.read("att-");
  const coverage = scratch.read("cov-");
  const contexts = scratch.read("ctx-");
  const taints = scratch.read("taint-");
  let attributed = null;
  if (server?.invocations && impact.bounds) {
    const started = Date.now();
    const got = await impact.bounds;
    if (!got) console.log("[peeps] attribution: the tests' bounds couldn't be read in time, so these footprints stay at version 2");
    else {
      const staticAssets = new Set([...impact.fingerprint.scripts.keys(), ...impact.fingerprint.sheets.keys()].filter((f) => f.startsWith("static/")).map((f) => `/_next/${f}`));
      let buildId = "";
      try {
        buildId = (await (0, import_promises16.readFile)(import_node_path24.default.join(env.workingDirectory, ".next", "BUILD_ID"), "utf8")).trim();
      } catch {
        buildId = "";
      }
      const basePath = await basePathOf(import_node_path24.default.join(env.workingDirectory, ".next"));
      const locate = (record) => record.file && record.line ? got.byLocation.get(`${import_node_path24.default.relative(env.workspace, record.file).split(import_node_path24.default.sep).join("/")}:${record.line}`) : void 0;
      const deadline = Date.now() + 5e3;
      const result = attribute({
        ...attributionInputOf({ invocations: server.invocations, records, boundFor: (record) => locate(record)?.bound, routes: got.routes, staticAssets, buildId, publicFiles: new Set(got.publicFiles ?? []), basePath }),
        shouldStop: () => Date.now() > deadline
      });
      for (const line of attributionLines(result, got.routes)) console.log(`[peeps] ${line}`);
      console.log(`[peeps] attribution took ${Date.now() - started} ms`);
      attributed = { result, bounds: got, locate, basePath };
    }
  }
  const contracts = attributed && impact.v3 ? impact.v3.contracts : null;
  if (attributed && impact.v3 && (!contracts || contracts.contracts === null)) console.log("[peeps] the contract tests couldn't be read, so these footprints stay at version 2");
  if (attributed && impact.v3 && contracts && contracts.direct === null) console.log("[peeps] what the tests' own code touches couldn't be read in time, so these footprints stay at version 2");
  const transport = peepsTransport(env.peepsUrl, () => peeps.token());
  const pgLog = process.env.PEEPS_PG_LOG;
  const tables = pgLog && impact.projects.some((p) => p.collect.tables) ? await collectTables(import_node_path24.default.resolve(env.workspace, pgLog)) : void 0;
  if (tables) console.log(tables.partial.length === 0 ? `[peeps] read ${tables.keys.length} table key(s) from the Postgres log${tables.errored ? ` (${tables.errored} statement(s) that errored left out)` : ""}` : `[peeps] not recording tables: the Postgres log doesn't prove them (${tables.reasons.join(", ")})`);
  for (const project of impact.projects) {
    const runs = new Set(project.runIds);
    const own = records.filter((record) => runs.has(record.runId));
    const tests = new Set(own.map((record) => record.testId));
    let job;
    try {
      job = membersOf(
        firstAttempts(own),
        coverage.filter((file) => tests.has(file.testId)),
        impact.fingerprint,
        { coverage: collected.coverage && project.collect.coverage, har: collected.har, tables: project.collect.tables ? tables : void 0 },
        contexts,
        taints,
        project.collect.coverage ? server : void 0
      );
    } catch (error) {
      console.log(`[peeps] not recording what this job's tests ran: its evidence couldn't be read (${String(error).slice(0, 300)})`);
      continue;
    }
    if (job.measured.length === 0) continue;
    const ok = await uploadEvidence(transport, {
      batchId: project.batchId,
      key: project.collect.key,
      layers: job.layers,
      measured: job.measured,
      loadedFiles: job.loadedFiles,
      ambient: job.ambient,
      browser: job.browser,
      codecVersion: project.collect.codecVersion,
      members: job.members,
      ...writer !== void 0 ? { writer } : {},
      // Version 3 (A12): A4's bounds, producers, invocations and verdict (refusal included,
      // review sol 17), A7's inventory, A11's contracts and isolation, A9's effects. Any part
      // missing or unproven, and the composer writes version 2.
      ...attributed ? {
        v3: composeV3Parts({
          records: own,
          // Every attempt that ran against the app bounds this project's isolation: other projects' and unplanned ones too.
          jobRecords: records,
          attributed,
          inventory: impact.v3?.inventory ?? null,
          contractFiles: contracts?.contracts ?? null,
          invocations: server?.invocations ?? [],
          isolation: contracts ? { resetPath: contracts.resetPath, teardownProven: contracts.teardownProven, resetBlind: contracts.resetBlind, workers: impact.v3?.workers ?? null, basePath: attributed.basePath } : null,
          states: impact.v3?.states ?? null,
          routes: attributed.bounds.routes,
          direct: contracts?.direct ? new Map(Object.entries(contracts.direct)) : null
        })
      } : {}
    });
    if (ok) console.log(`[peeps] recorded what ${job.members.length} test(s) ran`);
  }
}
var UNSHARD = "--shard=1/1";
function selectionArgs(selection) {
  return [...selection.unshard ? [UNSHARD] : [], "--grep", selection.grep, ...selection.files.map(specFilter)];
}
function invocationArgs(invocation) {
  if (invocation.files === null) return ["--grep", "(?!)", "--pass-with-no-tests"];
  return [...invocation.unshard ? [UNSHARD] : [], ...invocation.files.map(specFilter)];
}
async function wholeList(env) {
  try {
    return await listTests(env, [UNSHARD]);
  } catch (error) {
    console.log(`[peeps] could not list the whole suite past the config's shard: ${String(error.stderr || error).slice(0, 300)}`);
    return null;
  }
}
var AppNotOwned = class extends Error {
  constructor() {
    super("the action couldn't take Playwright's webServer over");
  }
};
async function ownable(env) {
  try {
    const capture = await prepareCaptureConfig(env, { ownsApp: true });
    await capture.cleanup();
    return true;
  } catch (error) {
    console.warn(`[peeps] the wrapper config that lifts Playwright's webServer couldn't be built: ${String(error).slice(0, 300)}`);
    return false;
  }
}
async function runPlaywright(env, planFile, reportDir, selection, extraEnv = {}, narrowed = false, collectFootprints = false, coverage, invocation, ownsApp = false, physical = false) {
  const reporterPath = import_node_path24.default.join(__dirname, "reporter.js");
  const reporters = invocation ? invocation.files === null ? "list" : `${reporterPath},list${invocation.blobFile ? ",blob" : ""}` : `${reporterPath},list,html`;
  const args = ["playwright", "test", `--reporter=${reporters}`];
  let capture;
  try {
    capture = await prepareCaptureConfig(env, {
      ...narrowed ? { defaultRetries: NARROWED_DEFAULT_RETRIES } : {},
      ...collectFootprints ? { collectFootprints } : {},
      ...physical ? { physical } : {},
      ...coverage ? { coverage } : {},
      ...invocation || ownsApp ? { ownsApp: true } : {}
    });
  } catch (error) {
    console.warn(`[peeps] screenshot/video defaults could not be applied; using the original config: ${String(error)}`);
  }
  if (ownsApp && !capture) throw new AppNotOwned();
  const configPath = capture?.configPath ?? env.configPath;
  if (configPath) args.push("--config", configPath);
  if (selection) args.push(...selectionArgs(selection));
  if (invocation) args.push(...invocationArgs(invocation));
  try {
    return await new Promise((resolve) => {
      const couldNotStart = (error) => {
        console.error(`[peeps] could not start Playwright: ${String(error)}`);
        resolve(1);
      };
      try {
        const child = (0, import_node_child_process9.spawn)("npx", args, {
          cwd: env.workingDirectory,
          stdio: "inherit",
          env: {
            ...process.env,
            ...extraEnv,
            CI: "1",
            PEEPS_PLAN_FILE: planFile,
            PLAYWRIGHT_HTML_OUTPUT_DIR: reportDir,
            PLAYWRIGHT_HTML_OPEN: "never",
            ...invocation?.blobFile ? { PLAYWRIGHT_BLOB_OUTPUT_FILE: invocation.blobFile } : {}
          }
        });
        child.on("error", couldNotStart);
        child.on("close", (code) => resolve(code ?? 1));
      } catch (error) {
        couldNotStart(error);
      }
    });
  } finally {
    await capture?.cleanup().catch((error) => {
      console.warn(`[peeps] could not remove temporary capture config: ${String(error)}`);
    });
  }
}
function realOr(file) {
  try {
    return (0, import_node_fs12.realpathSync)(file);
  } catch {
    return file;
  }
}
function startEarlyAmbient(env, collect, list2, startAfter) {
  if (!env.app || !collect.some((c) => c.coverage) || process.env.NODE_V8_COVERAGE || list2.config.shard) return void 0;
  let nextDir;
  try {
    nextDir = (0, import_node_fs12.realpathSync)(import_node_path24.default.join(env.workingDirectory, ".next"));
  } catch {
    return void 0;
  }
  const app = env.app;
  return (async () => {
    const dir = await (0, import_promises16.mkdtemp)(import_node_path24.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os9.tmpdir)(), "peeps-ambient-"));
    return runAmbient({
      app: { ...app, cwd: env.workingDirectory, env: { ...process.env, CI: "1" } },
      preload: realOr(import_node_path24.default.join(__dirname, "evidence-preload.js")),
      coverageDir: dir,
      nextDir,
      startAfter,
      runTests: () => runPlaywright(env, "", "", void 0, { PEEPS_INVOCATION: "ambient" }, false, false, void 0, { files: null, blobFile: null })
    });
  })().catch((error) => {
    console.log(`[peeps] not recording server evidence: the ambient run failed (${String(error).slice(0, 200)})`);
    return null;
  });
}
function trackedFiles(dir) {
  try {
    const root = (0, import_node_fs12.realpathSync)((0, import_node_child_process9.execFileSync)("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
    const listed = (0, import_node_child_process9.execFileSync)("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    return new Set(listed.split("\0").filter(Boolean).map((file) => import_node_path24.default.join(root, file).split(import_node_path24.default.sep).join("/")));
  } catch {
    return /* @__PURE__ */ new Set();
  }
}
function serverPlanOf(env, recorded, rootDirAbs, specFiles, shard, wholeFiles = false) {
  if (!env.app || !recorded.some((project) => project.collect.coverage)) return null;
  if (shard && !wholeFiles) {
    console.log("[peeps] not recording server evidence: the config shards its suite, and this shard holds only part of a file");
    return null;
  }
  if (process.env.NODE_V8_COVERAGE) {
    console.log("[peeps] not recording server evidence: NODE_V8_COVERAGE is already set in this job");
    return null;
  }
  let nextDir;
  try {
    nextDir = (0, import_node_fs12.realpathSync)(import_node_path24.default.join(env.workingDirectory, ".next"));
  } catch {
    console.log("[peeps] not recording server evidence: no Next build in the working directory");
    return null;
  }
  const specs2 = [...new Set(specFiles.map((file) => realOr(import_node_path24.default.resolve(rootDirAbs, file))))].sort();
  console.log(`[peeps] recording server evidence: ${specs2.length} test file(s) in runs of ${FILES_PER_RUN}, each run with the app to itself, after one ambient run`);
  const tracked = trackedFiles(env.workingDirectory);
  return { app: env.app, specs: specs2, nextDir, tracked: (file) => tracked.has(file), ...shard ? { unshard: true } : {} };
}
function shardHoldsWholeFiles(list2, whole3, rootDir) {
  if (!whole3) return false;
  const byFile = (identities) => {
    const out = /* @__PURE__ */ new Map();
    for (const identity2 of identities) out.set(identity2.path, [...out.get(identity2.path) ?? [], identityKey(identity2)]);
    for (const keys of out.values()) keys.sort();
    return out;
  };
  const mine = byFile(inventoryOf(list2, rootDir));
  const all = byFile(inventoryOf(whole3, rootDir));
  return [...mine].every(([file, keys]) => {
    const every = all.get(file) ?? [];
    return every.length === keys.length && every.every((key, i) => key === keys[i]);
  });
}
async function readSets(dir, expected) {
  const names = await (0, import_promises16.readdir)(dir).catch(() => []);
  const read = async (set) => {
    const files = names.flatMap((name) => {
      const at = new RegExp(`^${set}-(\\d+)-(\\d+)\\.json$`).exec(name);
      return at ? [{ name, pid: Number(at[1]), ms: Number(at[2]) }] : [];
    }).sort((a, b) => a.ms - b.ms || a.pid - b.pid);
    if (files.length !== expected) {
      console.log(`[peeps] not sending the ${set} set: ${files.length} of ${expected} Playwright process(es) wrote it`);
      return null;
    }
    const parts = await Promise.all(files.map(({ name }) => (0, import_promises16.readFile)(import_node_path24.default.join(dir, name), "utf8").then((text4) => JSON.parse(text4)).catch(() => void 0)));
    return mergeSets(parts);
  };
  return { effective: await read("effective"), terminals: await read("terminals") };
}
async function mergeReports(env, blobDir, reportDir) {
  if (!(0, import_node_fs12.existsSync)(blobDir)) return;
  const code = await new Promise((resolve) => {
    const child = (0, import_node_child_process9.spawn)("npx", ["playwright", "merge-reports", "--reporter=html", blobDir], {
      cwd: env.workingDirectory,
      stdio: "inherit",
      env: { ...process.env, PLAYWRIGHT_HTML_OUTPUT_DIR: reportDir, PLAYWRIGHT_HTML_OPEN: "never" }
    });
    child.on("error", () => resolve(1));
    child.on("close", (c) => resolve(c ?? 1));
  });
  if (code !== 0) console.log(`[peeps] could not merge the invocations' reports (${code}): the HTML report may be missing`);
}
async function* walk2(dir, rel = "") {
  let entries;
  try {
    entries = await (0, import_promises16.readdir)(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = import_node_path24.default.join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walk2(abs, relPath);
    else if (entry.isFile()) yield { abs, rel: relPath };
  }
}
async function uploadReport(peeps, batchId, reportDir) {
  let uploaded = 0;
  for await (const file of walk2(reportDir)) {
    const info = await (0, import_promises16.stat)(file.abs);
    if (info.size > MAX_UPLOAD_BYTES3) {
      console.log(`[peeps] skipping ${file.rel}: ${info.size} bytes exceeds the upload limit`);
      continue;
    }
    const bytes = await (0, import_promises16.readFile)(file.abs);
    try {
      await peeps.postBytes(
        `/api/v1/ci/batches/${batchId}/artifacts?path=${encodeURIComponent(file.rel)}`,
        bytes
      );
      uploaded += 1;
    } catch (error) {
      console.log(`[peeps] skipped ${file.rel}: ${String(error).slice(0, 200)}`);
    }
  }
  return uploaded;
}

// src/run.ts
var import_node_path25 = __toESM(require("node:path"));
function escapeRegex3(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function grepFor(titlePaths) {
  const alternatives = [...new Set(titlePaths)].map(
    (t) => escapeRegex3(t.split(" \u203A ").join(" ")) + "(?: @[^ ]+)*$"
  );
  return `(?:^| )(?:${alternatives.join("|")})`;
}
async function runDispatched(env, peeps) {
  if (!env.sessionId) throw new Error("`session-id` is required in run mode (Peeps passes it)");
  const list2 = await listTests(env);
  const rootDirAbs = list2.config.rootDir ?? env.workingDirectory;
  const rootDir = import_node_path25.default.relative(env.workspace, rootDirAbs).split(import_node_path25.default.sep).join("/") || ".";
  const plan = await requestPlan(peeps, env.sessionId, {
    tests: plannedTestsOf(list2, rootDir).slice(0, 2e3)
  });
  if (!plan) return;
  console.log(`[peeps] run: batch ${plan.batchNumber} holds ${plan.runs.length} run(s)`);
  if (plan.runs.length === 0) {
    await new Closing(peeps).complete(plan.batchId, { reportUploaded: false });
    return;
  }
  const files = [...new Set(plan.runs.map((r) => import_node_path25.default.join(env.workspace, r.path)))];
  const environment = planEnvironmentVariables(plan.environment, process.env);
  if (environment.log) console.log(environment.log);
  await executeAndReport(env, peeps, {
    rootDir,
    runs: plan.runs,
    batches: [{ batchId: plan.batchId, batchNumber: plan.batchNumber }],
    selection: { files, grep: grepFor(plan.runs.map((r) => r.titlePath)) },
    extraEnv: environment.vars
  });
}

// src/shared-variables.ts
var KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
var VARIABLES_BUDGET_MS = 1e4;
var RESERVED = /^(?:BASE_URL|PEEPS_.*|GITHUB_.*|RUNNER_.*|ACTIONS_.*|INPUT_.*|CI|PATH|HOME|SHELL|USER|TMPDIR|IFS|CDPATH|GLOBIGNORE|SHELLOPTS|BASHOPTS|PS[0-4]|BASH_.*|PROMPT_COMMAND|ENV|EDITOR|VISUAL|PAGER|BROWSER|SSH_.*|NODE_.*|NPM_.*|YARN_.*|PNPM_.*|BUN_.*|DENO_.*|ELECTRON_.*|LD_.*|DYLD_.*|GCONV_PATH|LOCPATH|MALLOC_.*|PYTHON.*|PIP_.*|PYTEST_.*|UV_.*|VIRTUAL_ENV|CONDA_.*|PERL.*|RUBY.*|GEM_.*|BUNDLE_.*|JAVA_.*|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|MAVEN_.*|GRADLE_.*|DOTNET_.*|COMPLUS_.*|CORECLR_.*|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_.*|OPENSSL_.*|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|PLAYWRIGHT_.*|PW_.*|GIT_.*|XDG_.*)$/i;
function escapeCommandData(value) {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function maskCommands(value) {
  const parts = new Set([value, ...value.split(/\r?\n/)].filter((p) => p.trim() !== ""));
  return [...parts].map((p) => `::add-mask::${escapeCommandData(p)}`);
}
function exportSharedVariables(variables, options) {
  const current = options.current ?? process.env;
  const write = options.write ?? ((line) => console.log(line));
  const set = [];
  const kept = [];
  const refused = [];
  if (current.GITHUB_ACTIONS !== "true") {
    if (variables.length > 0) {
      write(
        `[peeps] ${variables.length} variable(s) from Peeps not set: only GitHub Actions can mask them in the job log.`
      );
    }
    return { set, kept, refused: variables.map((v) => v.key) };
  }
  const usable = variables.filter((v) => typeof v.key === "string" && typeof v.value === "string");
  for (const v of usable) for (const line of maskCommands(v.value)) write(line);
  for (const v of usable) {
    if (!KEY.test(v.key) || RESERVED.test(v.key)) {
      refused.push(v.key);
    } else if (current[v.key] !== void 0 && current[v.key] !== "") {
      kept.push(v.key);
    } else {
      current[v.key] = v.value;
      set.push(v.key);
    }
  }
  const names = (keys) => keys.map(nameForLog).join(", ");
  if (set.length > 0) write(`[peeps] variables from ${options.source}, masked: ${names(set)}`);
  if (kept.length > 0) write(`[peeps] the workflow's own value runs for ${names(kept)}`);
  if (refused.length > 0) write(`[peeps] not set (reserved name): ${names(refused)}`);
  return { set, kept, refused };
}
async function fetchAndExport(peeps, body, options) {
  let answer;
  try {
    await peeps.token();
    answer = await setupCall(peeps, "/api/v1/ci/environment-variables", body, {
      budgetMs: VARIABLES_BUDGET_MS,
      alone: true
    });
  } catch (error) {
    if (error instanceof PeepsHttpError && options.quietWhen.includes(error.status)) {
      console.log("[peeps] no variables from Peeps for this run");
      return [];
    }
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      `::warning::Could not get the variables of ${options.asked}; the tests run without them. ${nameForLog(message)}`
    );
    return [];
  }
  const variables = Array.isArray(answer.variables) ? answer.variables : [];
  const where = `Peeps ${nameForLog(answer.project ?? "")} environment ${nameForLog(answer.environment ?? "")}`;
  if (variables.length === 0) {
    console.log(`[peeps] ${where} has no variables switched on for CI`);
    return [];
  }
  const { set } = exportSharedVariables(variables, { source: where });
  return variables.filter((v) => set.includes(v.key) && v.secret !== false).map((v) => v.value);
}
async function exportWorkflowVariables(env, peeps) {
  const from = env.sharedVariablesFrom;
  if (!from) return [];
  if (env.platform !== "github") {
    console.log("[peeps] peeps-environment is ignored outside GitHub Actions: GitLab cannot mask a value in the job log.");
    return [];
  }
  return fetchAndExport(
    peeps,
    { environment: from.environment, project: from.project },
    { asked: `Peeps environment ${nameForLog(from.environment)}`, quietWhen: [] }
  );
}
async function exportDispatchedVariables(env, peeps) {
  if (env.platform !== "github" || !env.sessionId) return [];
  return fetchAndExport(
    peeps,
    { batchId: env.sessionId },
    { asked: "this run's Peeps environment", quietWhen: [404] }
  );
}
async function exportAgentVariables(env, peeps, options) {
  if (!options.handed) return exportWorkflowVariables(env, peeps);
  if (env.platform !== "github" || !env.sessionId) return [];
  return fetchAndExport(
    peeps,
    { sessionId: env.sessionId },
    { asked: "this session's Peeps environment", quietWhen: [400, 404] }
  );
}

// src/agent.ts
var import_node_child_process14 = require("node:child_process");
var import_promises24 = require("node:fs/promises");
var import_node_util7 = require("node:util");

// src/campaign/edge-hash.ts
var EDGE_HASH = "a494b5dbc07034e6ed84dc5d36bf37cab56b3d5dc2ffa293e2b8023bb1159442";

// src/campaign/tools.ts
var import_node_child_process12 = require("node:child_process");
var import_node_crypto13 = require("node:crypto");
var import_promises22 = require("node:fs/promises");
var import_node_os11 = require("node:os");
var import_node_path28 = __toESM(require("node:path"));
var import_node_util6 = require("node:util");

// src/campaign/call.ts
var MAX_RUN_MS = 14 * 6e4;
var MAX_LIST2 = 1e3;
var MAX_TEXT = 1e4;
var MAX_OVERLAY = 512 * 1024;
var bad = (name, what) => new ToolError(`argument "${name}" must be ${what}`);
function object(value, name, required, optional = []) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw bad(name, "an object");
  const unknown = Object.keys(value).find((key) => !required.includes(key) && !optional.includes(key));
  if (unknown !== void 0) throw new ToolError(`argument "${name}" has a field this action does not know: ${unknown.slice(0, 60)}`);
  const missing = required.find((key) => !(key in value));
  if (missing !== void 0) throw new ToolError(`argument "${name}" has no "${missing}"`);
  return value;
}
function text(value, name, max = MAX_TEXT) {
  if (typeof value !== "string" || value === "" || value.length > max) throw bad(name, `a text of 1 to ${max} characters`);
  return value;
}
function whole2(value, name, min) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw bad(name, `a whole number, ${min} or more`);
  return value;
}
function list(value, name, item, max = MAX_LIST2) {
  if (!Array.isArray(value) || value.length > max) throw bad(name, `a list of at most ${max}`);
  return value.map((entry, i) => item(entry, `${name}[${i}]`));
}
function matching(value, name, pattern, what) {
  if (typeof value !== "string" || !pattern.test(value)) throw bad(name, what);
  return value;
}
var runId = (value, name) => matching(value, name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "a short name of letters, digits, - and _");
var role = (value, name) => matching(value, name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "a role's id of letters, digits, - and _");
function regExp(value, name, flags = "") {
  const source = text(value, name);
  try {
    new RegExp(source, flags);
    return source;
  } catch (error) {
    throw new ToolError(`argument "${name}" is not a valid regular expression: ${String(error).slice(0, 200)}`);
  }
}
function origin(value, name) {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.origin !== value) throw bad(name, "an http or https origin, like https://staging.example.com");
  return url.origin;
}
function wireApp(value) {
  const app = object(value, "app", ["origin", "allowedHosts", "shared", "notWrites", "answerWithinMs"]);
  return {
    origin: origin(app.origin, "app.origin"),
    allowedHosts: list(
      app.allowedHosts,
      "app.allowedHosts",
      (host, name) => matching(host, name, /^([A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?$/, "a host, or host:port").toLowerCase()
    ),
    shared: app.shared === null ? null : { neverDo: list(object(app.shared, "app.shared", ["neverDo"]).neverDo, "app.shared.neverDo", text) },
    notWrites: list(app.notWrites, "app.notWrites", (source, name) => regExp(source, name)),
    answerWithinMs: whole2(app.answerWithinMs, "app.answerWithinMs", 1)
  };
}
function occurrence(value, name) {
  const o = object(value, name, ["key", "after"]);
  return { key: text(o.key, `${name}.key`), after: whole2(o.after, `${name}.after`, 0) };
}
function recordedAt(value, name) {
  const r = object(value, name, ["runId", "index"]);
  return { runId: runId(r.runId, `${name}.runId`), index: whole2(r.index, `${name}.index`, 0) };
}
function textPattern(value, name) {
  const t = object(value, name, ["source", "flags", "label"], ["regex"]);
  if (t.regex !== void 0 && t.regex !== true) throw bad(`${name}.regex`, "true, or left out");
  const flags = matching(t.flags, `${name}.flags`, /^[dimsuvy]*$/, "a regular expression's flags, without g");
  return {
    source: regExp(t.source, `${name}.source`, flags),
    flags,
    label: text(t.label, `${name}.label`),
    ...t.regex === true && { regex: true }
  };
}
function wireBreak(value) {
  if (value === null) return null;
  const kind = value?.kind;
  const requests = (edge) => list(edge.requests, "edge.requests", occurrence);
  switch (kind) {
    case "refuse_write":
    case "refuse_read":
      return { kind, requests: requests(object(value, "edge", ["kind", "requests"])) };
    case "lose_write":
    case "stale_read": {
      const edge = object(value, "edge", ["kind", "requests", "recorded"]);
      return { kind, requests: requests(edge), recorded: list(edge.recorded, "edge.recorded", recordedAt) };
    }
    case "ignore_action":
      object(value, "edge", ["kind"]);
      return { kind };
    case "hide_text": {
      const edge = object(value, "edge", ["kind", "texts", "from"]);
      return {
        kind,
        texts: list(edge.texts, "edge.texts", textPattern),
        from: edge.from === null ? null : occurrence(edge.from, "edge.from")
      };
    }
    case "let_in": {
      const edge = object(value, "edge", ["kind", "refused", "allowed"], ["hold"]);
      return {
        kind,
        refused: edge.refused === null ? null : role(edge.refused, "edge.refused"),
        allowed: role(edge.allowed, "edge.allowed"),
        ...edge.hold !== void 0 && { hold: list(edge.hold, "edge.hold", text) }
      };
    }
    default:
      throw bad("edge.kind", "a break this action knows");
  }
}
function uploadAddress(value) {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== "https:") throw bad("token", "an https address");
  return url.href;
}
function campaignRunCall(args) {
  const call = object(args, "campaign_run", ["runId", "files", "app", "edge", "overlay", "timeoutMs"], ["token"]);
  const files = list(call.files, "files", text, 200);
  if (files.length === 0) throw bad("files", "at least one spec");
  let overlay = null;
  if (call.overlay !== null) {
    const given = object(call.overlay, "overlay", ["file", "text"]);
    overlay = { file: text(given.file, "overlay.file"), text: text(given.text, "overlay.text", MAX_OVERLAY) };
  }
  return {
    runId: runId(call.runId, "runId"),
    files,
    app: wireApp(call.app),
    edge: wireBreak(call.edge),
    overlay,
    timeoutMs: Math.min(whole2(call.timeoutMs, "timeoutMs", 1), MAX_RUN_MS),
    ...call.token !== void 0 && { token: uploadAddress(call.token) }
  };
}
function campaignSignInsCall(args) {
  const call = object(args, "campaign_sign_ins", ["app", "roles"]);
  const roles = list(call.roles, "roles", role, 50);
  if (roles.length === 0 || new Set(roles).size < roles.length) throw bad("roles", "at least one role, each named once");
  return { app: { origin: origin(object(call.app, "app", ["origin"]).origin, "app.origin") }, roles };
}

// src/campaign/edge/breaking-proxy.ts
var import_node_child_process10 = require("node:child_process");
var import_promises17 = __toESM(require("node:fs/promises"));
var import_node_http = __toESM(require("node:http"));
var import_node_https = __toESM(require("node:https"));
var import_node_net2 = __toESM(require("node:net"));
var import_node_os10 = __toESM(require("node:os"));
var import_node_path26 = __toESM(require("node:path"));
var import_node_stream = require("node:stream");
var import_promises18 = require("node:stream/promises");
var tls = __toESM(require("node:tls"));
var import_node_util4 = require("node:util");

// src/campaign/edge/words.ts
var SMALL_WORDS = new Set(
  "a an the and or of to in on at for from by with it its this that any all".split(
    " "
  )
);
var inWords = (name) => name.replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, "$1$3-$2").toLowerCase().replace(/\./g, "/").replace(/_/g, "-");
var stem = (word) => word.replace(/ies$/, "y").replace(/(?<=ss|sh|ch|us|[xz])es$/, "").replace(new RegExp("(?<=\\p{L}{2})(?<!s)s$", "u"), "").replace(new RegExp("(?<=\\p{L}{3})ing$", "u"), "").replace(new RegExp("(?<=\\p{L}{3})e$", "u"), "").replace(/([^aeiou\d])\1$/, "$1");
var mainWords = (text4) => (inWords(text4).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !SMALL_WORDS.has(w)).map(stem);
function saysPhrase(text4, phrase) {
  const said = mainWords(text4);
  const words = mainWords(phrase);
  return words.length > 0 && words.every((w) => said.includes(w));
}

// src/campaign/edge/request-rules.ts
var READ_METHODS = /* @__PURE__ */ new Set(["GET", "HEAD", "OPTIONS"]);
var isReadMethod = (method) => READ_METHODS.has(method.toUpperCase());
function hostRefusal(settings, url, now) {
  if (!URL.canParse(url))
    return { rule: "host", why: "the address can't be read" };
  const parsed = new URL(url);
  if (parsed.username || parsed.password)
    return { rule: "host", why: "the address carries a user name or password" };
  const origin2 = parsed.origin;
  const host = settings.hosts.find((h) => h.origin === origin2);
  if (!host)
    return {
      rule: "host",
      why: `${parsed.protocol}//${parsed.host} is not one of the project's own hosts`
    };
  if (!host.production) return null;
  const allowance = settings.productionAllowance;
  if (!allowance?.hosts.includes(origin2))
    return {
      rule: "production",
      why: `${origin2} is production and no Owner has allowed it`
    };
  if (Date.parse(allowance.until) <= now.getTime())
    return {
      rule: "production",
      why: `the Owner's permission for ${origin2} has ended`
    };
  return null;
}
var DESTROYS = /delet|remov|destroy|purge|erase|wipe|truncat|revok|deactivat|archiv|unsubscribe|disconnect|uninstall/i;
var DESTROYS_BY_WRITE = /cancel|close|transfer|reset|clear/i;
var PAYS_OR_WRITES_TO_PEOPLE = /billing|payment|payout|refund|stripe|checkout|subscription|invit|e-?mail|notif|resend|send-|\/send|magic-?link|forgot|reset-?password|password-?reset|request-?password/i;
var ACTS_WHEN_OPENED = /(^|[/_\s-])(re-?send|send|checkout|accept|confirm|approve|make|promote|magic-?link|(sign|log)[\s-]?out)([/_\s-]|$)/i;
var actsWhenOpened = (text4) => ACTS_WHEN_OPENED.test(text4);
function decoded(text4) {
  for (let i = 0; i < 2; i++)
    text4 = text4.replace(
      /%([0-9a-f]{2})/gi,
      (_, hex) => String.fromCharCode(parseInt(hex, 16))
    );
  return text4;
}
var underPath = (path31, base) => path31 === base || path31.startsWith(`${base}/`);
var PAST_TENSE = /(delet|remov|archiv|revok|purg|deactivat)ed/gi;
var asksForAnotherMethod = (request) => Object.keys(request.headers ?? {}).some(
  (h) => /^x-(http-)?method(-override)?$/i.test(h)
) || new URL(request.url).searchParams.has("_method") || /["&?]?_method["=]/.test(request.body ?? "");
var destroysBy = (text4, read) => DESTROYS.test(text4) || !read && DESTROYS_BY_WRITE.test(text4);
function requestRefusal(settings, request, now) {
  const host = hostRefusal(settings, request.url, now);
  if (host) return host;
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const path31 = decoded(url.pathname);
  const address = path31 + decoded(url.search);
  if (path31.split(/[\\/]/).includes(".."))
    return { rule: "action", why: "its address climbs out of its own path" };
  if (method === "DELETE")
    return { rule: "delete", why: "it is a delete, and nothing is deleted" };
  if (asksForAnotherMethod(request))
    return { rule: "action", why: "it asks the server to run another method" };
  const read = isReadMethod(method);
  if (!read && !settings.allowWrites)
    return { rule: "write", why: "this check may only read" };
  if (read && !streams(request) && settings.trpcPath && underPath(path31, settings.trpcPath))
    return null;
  const destroys = (text4) => destroysBy(text4, read);
  if (destroys(read ? address.replace(PAST_TENSE, "") : address))
    return { rule: "delete", why: "its address names a destructive action" };
  if (PAYS_OR_WRITES_TO_PEOPLE.test(address) && (!read || underPath(path31, "/api")))
    return {
      rule: "action",
      why: "its address names billing, an invitation or a message to a person"
    };
  if (read && actsWhenOpened(path31))
    return {
      rule: "action",
      why: "its address names something done just by opening it"
    };
  const body = read ? "" : actionInBody(request.body, { whole: true });
  if (destroys(body) || PAYS_OR_WRITES_TO_PEOPLE.test(body))
    return { rule: "action", why: "its body names a refused action" };
  return null;
}
var streams = (request) => Object.entries(request.headers ?? {}).some(
  ([k, v]) => /^accept$/i.test(k) && v.includes("text/event-stream")
);
var named2 = (words) => new RegExp(`(^|[-/])(${words})(?![a-z])`);
var READS = /(^|\/)(get|list|search|find|count|preview)(?![a-z]|(-one)?-(and|or)-)[^/]*$/;
var MEMBERS = named2("members?|memberships?|roles?|seats?|super-?admins?");
var SIGNS_OUT = named2("(sign|log)-?out");
var OWNERS = named2(
  "orgs?|organi[sz]ations?|workspaces?|tenants?|accounts?|users?"
);
var SESSIONS = named2("sessions?");
function sharedAppRefusal({ neverDo }, request, notWrites = []) {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const path31 = decoded(url.pathname);
  const said = (at, why) => `${method} ${at}: ${why}`;
  if (asksForAnotherMethod(request))
    return said(path31, "it asks the server to run another method");
  const read = isReadMethod(method);
  const trpc = /^(.*\/trpc\/)(.+)$/.exec(path31);
  const actions = trpc ? trpc[2].split(",").map((name) => trpc[1] + name) : [path31];
  const query = trpc ? "" : inWords(decoded(url.search));
  for (const at of actions) {
    const name = inWords(at);
    if (READS.test(name) || notWrites.some((p) => p.test(at))) continue;
    if (!read || streams(request)) {
      const does = trpc ? at : `${at} ${actionInBody(request.body)}`;
      const entry = neverDo.find((e) => saysPhrase(does, e));
      if (entry) return said(at, `this app's settings forbid "${entry}"`);
    }
    if (read && trpc) continue;
    if (read ? /\/(sign|log)-?out(\/|$)/.test(name) : SIGNS_OUT.test(name))
      return said(at, "it ends a sign-in that others use");
    if (!read) {
      const text4 = name.replace(/sign-?in\/email$/, "") + query + inWords(trpc ? "" : " " + actionInBody(request.body));
      if (MEMBERS.test(text4))
        return said(at, "it changes who is a member or what they may do");
      if (PAYS_OR_WRITES_TO_PEOPLE.test(text4))
        return said(at, "it pays, invites or writes to a person");
    } else if (!underPath(path31, "/api")) continue;
    const what = name.split("/").concat(method === "DELETE" ? "delete" : []).slice(-3).join("/") + query;
    if (OWNERS.test(what) && destroysBy(what, read) || SESSIONS.test(what) && DESTROYS.test(what))
      return said(at, "it ends an organization, an account or a session");
  }
  return null;
}
function actionInBody(body, { whole: whole3 = false } = {}) {
  if (!body || !/^\s*[[{]/.test(body)) return "";
  let sent;
  try {
    sent = JSON.parse(body);
  } catch {
    return whole3 ? body : "";
  }
  return [sent].flat().flatMap((call) => {
    if (typeof call !== "object" || call === null) return [];
    const { query, variables, ...rest } = call;
    const names = ["method", "op", "operation", "operationName", "action"].map((key) => rest[key]).filter((name) => typeof name === "string");
    if (typeof query !== "string" || !/\bmutation\b/.test(query))
      return names;
    return [query, ...names, ...whole3 ? [JSON.stringify(variables)] : []];
  }).join(" ");
}

// src/campaign/edge/exchange.ts
var WRITE_METHODS = /* @__PURE__ */ new Set(["POST", "PUT", "PATCH", "DELETE"]);
var SENT_BY_ITSELF = /\/auth\/(get-session|session|refresh|csrf|_log)\b|\/(telemetry|analytics|monitoring|beacon|collect|heartbeat|envelope|track|log|vitals|presence|ingest\/e)(\/|$)/i;
var pathOf = (url) => new URL(url).pathname;
var isId = (part) => /^\d+$/.test(part) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part) || /^(?=.*\d)[A-Za-z0-9_-]{20,}$/.test(part);
function requestKeys(r) {
  const path31 = pathOf(r.url);
  const trpc = /^(.*\/trpc)\/([\w.,-]+)$/.exec(path31);
  if (trpc)
    return trpc[2].split(",").map((p) => `${r.method} ${trpc[1]}/${p}`);
  const plain2 = path31.split("/").map((part) => isId(part) ? ":id" : part).join("/");
  const action = r.requestHeaders["next-action"];
  if (action) return [`${r.method} ${plain2} action ${action}`];
  const operation = graphqlOperation(r.requestBody);
  if (operation) return [`${r.method} ${plain2} ${operation}`];
  const rsc = r.requestHeaders.rsc ? " rsc" : "";
  return [`${r.method} ${plain2}${rsc}`];
}
function graphqlOperation(body) {
  if (!body?.includes('"query"')) return null;
  try {
    const { query, operationName } = JSON.parse(body);
    if (typeof query !== "string") return null;
    const plain2 = query.replace(/"""[^]*?"""|"(?:[^"\\\n]|\\.)*"|#.*/g, "").replace(/\bfragment\s+\w+/g, "");
    let outside = "";
    let depth = 0;
    for (const part of plain2.split(/([(){}])/)) {
      if (part === "(" || part === "{") depth++;
      else if (part === ")" || part === "}") depth--;
      else if (depth === 0) outside += `${part};`;
    }
    const operations = [
      ...outside.matchAll(/\b(query|mutation|subscription)\b\s*(\w*)/g)
    ];
    const sent = operations.find(([, , name]) => name === operationName) ?? operations.find(([, type]) => type === "mutation") ?? operations[0];
    return sent ? `${sent[1]} ${sent[2]}` : "query";
  } catch {
    return null;
  }
}
var cookiesOf = (header) => header.split(/;\s*/).filter(Boolean);
var hasCookies = (header, signIn) => {
  const sent = cookiesOf(header);
  return cookiesOf(signIn).every((c) => sent.includes(c));
};
function isWrite(r, notWrites) {
  if (!WRITE_METHODS.has(r.method)) return false;
  const path31 = pathOf(r.url);
  if (SENT_BY_ITSELF.test(path31)) return false;
  if (notWrites.some((p) => p.test(path31))) return false;
  return !requestKeys(r).some((k) => / query( |$)/.test(k));
}
var isScript = (e) => String(e.responseHeaders["content-type"]).includes("javascript");
var regExp2 = (t, flags = "") => new RegExp(t.source, t.flags + flags);
var ESCAPED = {
  "&": "(?:&amp;|\\\\+u0026|&)",
  "<": "(?:&lt;|\\\\+u003[cC]|<)",
  ">": "(?:&gt;|\\\\+u003[eE]|>)",
  '"': '(?:&quot;|\\\\+"|\\\\+u0022|")',
  "'": "(?:&#x27;|&#39;|\\\\+u0027|')",
  " ": "(?:\\s|&nbsp;|\\\\+n)+"
};
var inBody = (t) => new RegExp(
  t.regex ? t.source : t.source.replace(/["'&<> ]/g, (c) => ESCAPED[c]),
  t.flags + "g"
);
var scramble = (text4) => text4.replace(
  /\\+u[0-9a-f]{4}|&#?\w+;|\\+.|[A-Za-z]|\d/gi,
  (c) => c.length > 1 ? c : /\d/.test(c) ? c === "9" ? "8" : String(Number(c) + 1) : c === "x" || c === "X" ? "z" : "x"
);
var hidable = (found) => found.length >= 3 && new RegExp("\\p{L}", "u").test(found) && scramble(found) !== found;
function withinItsText(body, offset, found) {
  const opened = /["'`>](?=[^"'`>]*$)/.exec(
    body.slice(Math.max(0, offset - 500), offset)
  )?.[0];
  const end = { '"': '"', "'": "'", "`": "`|\\$\\{", ">": "<" }[opened ?? ""];
  if (!end) return found;
  const close = new RegExp(`(?<!\\\\)(?:${end})`).exec(found);
  return close ? found.slice(0, close.index) : found;
}
function hideText(body, texts2, script = false) {
  let out = body;
  for (const t of texts2) {
    const find = inBody(t);
    for (let match = find.exec(out); match; match = find.exec(out)) {
      const at = match.index;
      const found = t.regex ? withinItsText(out, at, match[0]) : match[0];
      const end = at + found.length;
      find.lastIndex = Math.max(end, at + 1);
      const oneWord = !/\s/.test(found);
      const whole3 = [out[at - 1], out[end]].every((c) => /["'`]/.test(c ?? ""));
      if (!hidable(found) || script && oneWord && !whole3) continue;
      const hidden = scramble(found);
      if (!regExp2(t).test(hidden))
        out = out.slice(0, at) + hidden + out.slice(end);
    }
  }
  return out;
}
function answerFor(recorded, requestBody) {
  let answer = recorded.responseBody ?? "";
  if (recorded.requestBody === requestBody) return answer;
  let was;
  let is;
  try {
    was = JSON.parse(recorded.requestBody ?? "");
    is = JSON.parse(requestBody ?? "");
  } catch {
    return null;
  }
  const quoted = (s2) => JSON.stringify(s2).slice(1, -1);
  const swap = (a, b) => {
    if (a === b) return true;
    if (typeof a === "string" && typeof b === "string" && a.length >= 3) {
      answer = answer.replaceAll(quoted(a), quoted(b));
      return true;
    }
    if (a && b && typeof a === "object" && typeof b === "object")
      return Object.keys({ ...a, ...b }).every(
        (k) => swap(a[k], b[k])
      );
    return typeof a === "number" && typeof b === "number" && !answer.includes(String(a));
  };
  return swap(was, is) ? answer : null;
}

// src/campaign/edge/no-proxy.ts
var import_node_net = __toESM(require("node:net"));
var inRange = (host, base, bits) => {
  const kind = import_node_net.default.isIP(base);
  if (!kind || import_node_net.default.isIP(host) !== kind || !/^\d+$/.test(bits)) return false;
  if (Number(bits) > (kind === 4 ? 32 : 128)) return false;
  const family = kind === 4 ? "ipv4" : "ipv6";
  const range = new import_node_net.default.BlockList();
  range.addSubnet(base, Number(bits), family);
  return range.check(host, family);
};
function goesDirect(hostname, port, noProxy) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (noProxy ?? "").split(/[\s,]+/).some((entry) => {
    const all = entry.toLowerCase();
    const [, inside, plain2, at] = /^(?:\[(.*)\]|([^:]*|.*:.*:.*))(?::(\d+))?$/.exec(all) ?? [];
    const name = inside ?? plain2;
    if (!name || at && Number(at) !== port) return false;
    if (name === "*" || name === host) return true;
    const [base, bits] = name.split("/");
    if (bits !== void 0) return inRange(host, base, bits);
    return !import_node_net.default.isIP(host) && host.endsWith(`.${name.replace(/^\*?\./, "")}`);
  });
}

// src/campaign/edge/breaking-proxy.ts
var ASSET = /\.(m?js|css|map|svg|png|jpe?g|gif|webp|ico|woff2?)$/i;
var GOES_ON = /event-stream|ndjson|jsonl/;
var TRPC = /^(.*\/trpc)\//;
var ANSWER_WITHIN_MS = 5e3;
var TEXT = /^(text\/(?!event-stream)|application\/(json|javascript|xml|.*\+json|jsonl))/;
var HOP_BY_HOP = /* @__PURE__ */ new Set([
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
  "content-length"
]);
var without = (headers, names) => Object.fromEntries(
  Object.entries(headers).filter(
    ([k, v]) => !names.has(k) && v !== void 0
  )
);
var readAll = async (stream) => {
  const parts = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
};
var shortHost = (host) => host.replace(/:(80|443)$/, "");
var connectTls = tls.connect;
var portOf = (url) => Number(url.port || (url.protocol === "https:" ? 443 : 80));
var TUNNEL_MS = 3e4;
function tunnel(proxy, host, port) {
  const { hostname, port: at, username, password } = new URL(proxy);
  const who = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
  return new Promise((ok, no) => {
    const asked = import_node_http.default.request({
      host: hostname,
      port: at || 80,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers: {
        host: `${host}:${port}`,
        ...username && {
          "proxy-authorization": `Basic ${Buffer.from(who).toString("base64")}`
        }
      },
      agent: false
    });
    asked.on("connect", (answer, socket) => {
      if (answer.statusCode === 200) return ok(socket);
      socket.destroy();
      no(new Error(`The outbound proxy answered ${answer.statusCode}`));
    });
    asked.on("error", no);
    asked.setTimeout(
      TUNNEL_MS,
      () => asked.destroy(new Error("The outbound proxy did not answer"))
    );
    asked.end();
  });
}
var secured = (socket, host, opened) => (
  // An address can't be a server name, and without either the certificate would
  // be held against the outbound proxy's own name.
  connectTls(
    { socket, host, ...!import_node_net2.default.isIP(host) && { servername: host } },
    opened
  )
);
var dial = (host, port) => new Promise((ok, no) => {
  const socket = import_node_net2.default.connect(port, host, () => ok(socket));
  socket.once("error", no);
});
var TunnelAgent = class extends import_node_https.default.Agent {
  constructor(proxy, keepAlive = true) {
    super({ keepAlive });
    this.proxy = proxy;
  }
  createConnection(to, done) {
    const host = to.host;
    tunnel(this.proxy, host, Number(to.port ?? 443)).then(
      (socket) => done(null, secured(socket, host)),
      done
    );
    return void 0;
  }
};
async function makeCertificate(host) {
  const dir = await import_promises17.default.mkdtemp(import_node_path26.default.join(import_node_os10.default.tmpdir(), "breaking-proxy-"));
  const [key, cert] = [import_node_path26.default.join(dir, "key.pem"), import_node_path26.default.join(dir, "cert.pem")];
  try {
    await (0, import_node_util4.promisify)(import_node_child_process10.execFile)("openssl", [
      ..."req -x509 -nodes -days 2 -subj /CN=breaking-proxy".split(" "),
      ..."-newkey ec -pkeyopt ec_paramgen_curve:prime256v1".split(" "),
      ...["-addext", `subjectAltName=${import_node_net2.default.isIP(host) ? "IP" : "DNS"}:${host}`],
      ...["-keyout", key, "-out", cert]
    ]);
    return { key: await import_promises17.default.readFile(key), cert: await import_promises17.default.readFile(cert) };
  } finally {
    await import_promises17.default.rm(dir, { recursive: true, force: true });
  }
}
var SIGN_OUT = /(sign|log)[-_]?out|revoke[-_]?(other[-_]?)?sessions?/i;
function harmAsAllowed({ method, url, requestHeaders, requestBody }, shared, notWrites = []) {
  const { origin: origin2, pathname } = new URL(url);
  if (SIGN_OUT.test(pathname)) return "it would end a sign-in";
  const request = { method, url, headers: requestHeaders, body: requestBody };
  const refusal = requestRefusal(
    {
      hosts: [{ origin: origin2, production: false }],
      productionAllowance: null,
      allowWrites: true,
      // A tRPC query only reads, whatever its name says.
      trpcPath: TRPC.exec(pathname)?.[1] ?? null
    },
    request,
    /* @__PURE__ */ new Date()
  );
  if (refusal && (shared || refusal.rule !== "delete")) return refusal.why;
  return shared ? sharedAppRefusal(shared, request, notWrites) : null;
}
var nameOf = (cookie) => cookie.split("=")[0];
function swapSignIn(sent, { refused, allowed }) {
  const have = cookiesOf(sent);
  const theirs = cookiesOf(allowed).map(nameOf);
  const isRefused = refused ? hasCookies(sent, refused) : !have.some((c) => theirs.includes(nameOf(c)));
  if (!isRefused) return null;
  const dropped = [...theirs, ...cookiesOf(refused ?? "").map(nameOf)];
  return [
    ...have.filter((c) => !dropped.includes(nameOf(c))),
    ...cookiesOf(allowed)
  ].join("; ");
}
async function startBreakingProxy({
  appOrigin,
  edge,
  allowedHosts,
  shared,
  notWrites = [],
  outboundProxy = null,
  noProxy,
  answerWithinMs = ANSWER_WITHIN_MS
}) {
  const exchanges = [];
  const app = new URL(appOrigin);
  const secure = app.protocol === "https:";
  const wayTo = (host, port) => goesDirect(host, port, noProxy) ? null : outboundProxy;
  const wayToApp = wayTo(app.hostname, portOf(app));
  const agents = {
    "http:": new import_node_http.default.Agent({ keepAlive: true }),
    "https:": wayToApp ? new TunnelAgent(wayToApp) : new import_node_https.default.Agent({ keepAlive: true })
  };
  const fresh = wayToApp ? new TunnelAgent(wayToApp, false) : null;
  const sockets = /* @__PURE__ */ new Set();
  const counts = /* @__PURE__ */ new Map();
  const waits = [];
  let hiding = false;
  let broken = 0;
  let spoiled = null;
  let heldBack = null;
  const refusedHosts = /* @__PURE__ */ new Set();
  const refusedRequests = /* @__PURE__ */ new Set();
  const isApp = (url) => url.hostname === app.hostname && portOf(url) === portOf(app);
  const allowed = new Set(allowedHosts.map(shortHost));
  allowed.delete(shortHost(app.host));
  const isAllowed = (url) => {
    if (isApp(url)) return true;
    const name = shortHost(url.host);
    if (allowed.has(name)) return true;
    refusedHosts.add(
      name === shortHost(app.host) ? `${name}:${portOf(url)}` : name
    );
    return false;
  };
  const isMet = (keys, named3) => named3.some(
    (o) => keys.includes(o.key) && (counts.get(o.key) ?? 0) >= o.after
  );
  const handle = async (req, res) => {
    const url = new URL(req.url, appOrigin);
    if (!isAllowed(url)) {
      res.writeHead(403).end(`${url.host} is not an allowed host.`);
      return;
    }
    const toApp = isApp(url);
    const body = await readAll(req);
    const exchange = {
      at: Date.now(),
      method: req.method,
      url: url.href,
      requestHeaders: without(req.headers, HOP_BY_HOP),
      requestBody: body.length > 0 ? body.toString() : null,
      status: 0,
      responseHeaders: {},
      responseBody: null
    };
    if (toApp) exchanges.push(exchange);
    const keys = requestKeys(exchange);
    const answer = (status, headers2, text4) => {
      Object.assign(exchange, {
        status,
        responseHeaders: headers2,
        responseBody: text4
      });
      res.writeHead(status, headers2).end(text4);
    };
    const forbidden = shared && toApp ? sharedAppRefusal(
      shared,
      {
        method: req.method,
        url: url.href,
        headers: exchange.requestHeaders,
        body: exchange.requestBody
      },
      notWrites
    ) : null;
    if (forbidden) {
      refusedRequests.add(forbidden);
      return answer(
        403,
        { "content-type": "text/plain" },
        `Not sent to the app, which other people use too. ${forbidden}.`
      );
    }
    if (toApp && edge?.kind === "let_in" && keys.some((k) => edge.hold?.includes(k)) && hasCookies(req.headers.cookie ?? "", edge.refused ?? "")) {
      broken++;
      return;
    }
    const lost = toApp && edge && "requests" in edge && isMet(keys, edge.requests);
    if (toApp && edge?.kind === "hide_text" && edge.from)
      hiding ||= isMet(keys, [edge.from]);
    if (toApp)
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    if (lost && !("recorded" in edge)) {
      broken++;
      return answer(
        500,
        { "content-type": "application/json" },
        '{"error":{"message":"Internal Server Error"}}'
      );
    }
    if (lost && "recorded" in edge) {
      const same = edge.recorded.find(
        (r) => requestKeys(r).join() === keys.join()
      );
      const text4 = !same ? null : edge.kind === "stale_read" ? same.responseBody : answerFor(same, exchange.requestBody);
      if (!same || text4 === null) {
        spoiled = `${keys.join(", ")} was sent another way this time and no recorded answer fits it, so it was refused instead.`;
        return answer(502, {}, spoiled);
      }
      broken++;
      return answer(
        same.status,
        // The recorded run's session is not this one's.
        without(
          same.responseHeaders,
          /* @__PURE__ */ new Set([...HOP_BY_HOP, "set-cookie"])
        ),
        text4
      );
    }
    const headers = without(
      req.headers,
      /* @__PURE__ */ new Set([...HOP_BY_HOP, "if-none-match", "if-modified-since"])
    );
    headers["accept-encoding"] = "identity";
    headers.host = url.host;
    if (body.length > 0) headers["content-length"] = String(body.length);
    let swapped = toApp && edge?.kind === "let_in" && !SIGN_OUT.test(url.pathname) ? swapSignIn(req.headers.cookie ?? "", edge) : null;
    const read = isReadMethod(req.method);
    const harm = swapped !== null && (read ? !ASSET.test(url.pathname) : isWrite(exchange, notWrites)) ? harmAsAllowed(exchange, shared, notWrites) : null;
    const why = harm ?? // Its name is a hash, so nothing says what it would do.
    (swapped !== null && shared && req.headers["next-action"] ? "it is a server action, which could do anything" : null);
    if (why) {
      const cannot = `${keys.join(", ")} can't be tried as someone who is let in: ${why}.`;
      if (read) heldBack = cannot;
      else spoiled = cannot;
      swapped = null;
    }
    if (swapped !== null) {
      headers.cookie = swapped;
      broken++;
    }
    const wait = {
      what: `${req.method} ${url.pathname}`,
      from: Date.now(),
      to: Infinity
    };
    if (toApp) waits.push(wait);
    const answered = () => wait.to = Math.min(wait.to, Date.now());
    res.on("close", answered);
    const ask = (agent, drop) => new Promise((ok, no) => {
      const { request } = url.protocol === "https:" ? import_node_https.default : import_node_http.default;
      const out = request(url, { method: req.method, headers, agent }, ok);
      drop?.addEventListener("abort", () => out.destroy());
      out.on("error", no);
      res.on("close", () => out.destroy());
      out.end(body);
    });
    const whole3 = async (agent, drop) => {
      const upstream2 = await ask(agent, drop);
      if (GOES_ON.test(upstream2.headers["content-type"] ?? ""))
        return { upstream: upstream2, body: upstream2 };
      const dropped = new Promise(
        (_, no) => drop.addEventListener("abort", () => no(new Error("not needed")))
      );
      const bytes = await Promise.race([readAll(upstream2), dropped]);
      return { upstream: upstream2, body: import_node_stream.Readable.from([bytes]) };
    };
    const readTwice = async () => {
      const drops = [];
      const attempt = async (agent) => {
        const drop = new AbortController();
        drops.push(drop);
        const got = await whole3(agent, drop.signal);
        for (const other of drops) if (other !== drop) other.abort();
        return got;
      };
      const first = attempt(pooled);
      let timer;
      const late = new Promise((ok) => {
        timer = setTimeout(() => ok(null), answerWithinMs);
      });
      const early = await Promise.race([first.catch(() => null), late]);
      clearTimeout(timer);
      if (early || res.destroyed) return early ?? first;
      return Promise.any([first, attempt(fresh)]).catch((error) => {
        throw error.errors.at(-1);
      });
    };
    const asked = async (agent) => {
      const upstream2 = await ask(agent);
      return { upstream: upstream2, body: upstream2 };
    };
    const isTunneled = fresh && url.protocol === "https:";
    const pooled = agents[url.protocol === "https:" ? "https:" : "http:"];
    const { upstream, body: arriving } = !isTunneled ? await asked(pooled) : !read || actsWhenOpened(url.pathname) ? await asked(fresh) : await readTwice();
    if (GOES_ON.test(upstream.headers["content-type"] ?? "")) answered();
    exchange.status = upstream.statusCode;
    exchange.responseHeaders = without(upstream.headers, HOP_BY_HOP);
    if (swapped !== null) delete exchange.responseHeaders["set-cookie"];
    const isText = TEXT.test(String(upstream.headers["content-type"] ?? "")) && !upstream.headers["content-encoding"];
    const script = isScript(exchange);
    if (toApp && isText && edge?.kind === "hide_text" && (hiding || script)) {
      const bytes = await readAll(arriving);
      const text4 = bytes.toString();
      const hidden = hideText(text4, edge.texts, script);
      exchange.responseBody = text4;
      if (hidden !== text4) broken++;
      res.writeHead(exchange.status, exchange.responseHeaders).end(hidden === text4 ? bytes : hidden);
      return;
    }
    res.writeHead(exchange.status, exchange.responseHeaders);
    await (0, import_promises18.pipeline)(
      arriving,
      async function* (parts) {
        const kept = [];
        for await (const part of parts) {
          if (isText) kept.push(part);
          yield part;
        }
        if (isText) exchange.responseBody = Buffer.concat(kept).toString();
      },
      res
    );
  };
  const onRequest = (req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end(`The app did not answer: ${String(error)}`);
    });
  };
  const server = import_node_http.default.createServer(onRequest);
  const reader = secure ? import_node_https.default.createServer(await makeCertificate(app.hostname), onRequest) : server;
  const track = (...pair) => {
    for (const s2 of pair) {
      sockets.add(s2);
      s2.on("error", () => pair.forEach((x) => x.destroy()));
      s2.on("close", () => sockets.delete(s2));
    }
  };
  const reach = (host, port) => {
    const by = wayTo(host, port);
    return by ? tunnel(by, host, port) : dial(host, port);
  };
  const join = (client, opening, opened) => {
    track(client);
    opening.then(
      (out) => {
        track(client, out);
        if (client.destroyed) out.destroy();
        else opened(out);
      },
      () => client.destroy()
    );
  };
  server.on("connect", (req, client, head) => {
    const target = new URL(`http://${req.url}`);
    if (!isAllowed(target)) {
      track(client);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const own = reader.address();
    const opening = isApp(target) ? dial(own.address, own.port) : reach(target.hostname, portOf(target));
    join(client, opening, (out) => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      out.write(head);
      out.pipe(client).pipe(out);
    });
  });
  const onUpgrade = (req, client, head) => {
    const url = new URL(req.url, appOrigin);
    if (!isAllowed(url)) {
      track(client);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const opened = (out) => {
      const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      out.write(lines.join("\r\n") + "\r\n\r\n");
      out.write(head);
      out.pipe(client).pipe(out);
    };
    const [host, port] = [url.hostname, portOf(url)];
    const opening = url.protocol === "https:" ? reach : dial;
    join(client, opening(host, port), (socket) => {
      if (url.protocol !== "https:") return opened(socket);
      const out = secured(socket, host, () => opened(out));
      track(client, out);
    });
  };
  const servers = /* @__PURE__ */ new Set([server, reader]);
  for (const s2 of servers) {
    s2.on("upgrade", onUpgrade);
    await new Promise((ok, no) => {
      s2.once("error", no);
      s2.listen(0, "127.0.0.1", ok);
    });
  }
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    exchanges,
    broken: () => broken,
    spoiled: () => spoiled,
    heldBack: () => heldBack,
    refusedHosts: () => [...refusedHosts],
    refusedRequests: () => refusedRequests.size > 0 ? `Other people use this app, so a run that sends this does not count, and it was not sent on: ${[...refusedRequests].join("; ")}. Test what can be seen without it.` : null,
    waits: () => waits.map(({ to, ...wait }) => ({
      ...wait,
      to: Math.min(to, Date.now()),
      over: to < Infinity
    })),
    async close() {
      for (const a of Object.values(agents)) a.destroy();
      fresh?.destroy();
      for (const s2 of sockets) s2.destroy();
      await Promise.all(
        [...servers].map((s2) => {
          s2.closeAllConnections();
          return new Promise((done) => s2.close(done));
        })
      );
    }
  };
}

// src/campaign/playwright.ts
var import_promises21 = require("node:fs/promises");
var import_node_path27 = __toESM(require("node:path"));

// src/campaign/processes.ts
var import_node_crypto12 = require("node:crypto");
var import_node_child_process11 = require("node:child_process");
var import_promises19 = require("node:fs/promises");
var import_promises20 = require("node:timers/promises");
var import_node_util5 = require("node:util");
var GRACE_MS = 3e3;
var signalGroup = (group, signal) => {
  try {
    return process.kill(-group, signal);
  } catch {
    return false;
  }
};
async function groupsUnder(groups) {
  const { stdout } = await (0, import_node_util5.promisify)(import_node_child_process11.execFile)("ps", ["-A", "-o", "pid=,ppid=,pgid="], { maxBuffer: 8 * 1024 * 1024 }).catch(() => ({ stdout: "" }));
  const all = stdout.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const groupOf = new Map(all.map(([pid, , group]) => [pid, group]));
  const found = new Set(groups);
  for (let before = 0; before < found.size; ) {
    before = found.size;
    for (const [, parent, group] of all) if (group && found.has(groupOf.get(parent) ?? 0)) found.add(group);
  }
  return found;
}
async function marked(mark) {
  const pids = (await (0, import_promises19.readdir)("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  const has = await Promise.all(pids.map((pid) => (0, import_promises19.readFile)(`/proc/${pid}/environ`, "latin1").then((env) => env.split("\0").includes(mark), () => false)));
  return pids.filter((_, i) => has[i]).map(Number);
}
async function endAll(leader, mark, graceMs) {
  let groups = /* @__PURE__ */ new Set([leader]);
  if (graceMs > 0) {
    groups = await groupsUnder(groups);
    signalGroup(leader, "SIGTERM");
    for (const until = Date.now() + graceMs; Date.now() < until && signalGroup(leader, 0); ) await (0, import_promises20.setTimeout)(50);
  }
  for (const group of await groupsUnder(groups)) signalGroup(group, "SIGKILL");
  for (const pid of await marked(mark)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }
}
async function runToTheEnd(command, args, options) {
  const { cwd, env, signal } = options;
  signal.throwIfAborted();
  const log = await (0, import_promises19.open)(options.log, "wx", 384);
  const id = (0, import_node_crypto12.randomUUID)();
  const child = (0, import_node_child_process11.spawn)(command, args, { cwd, env: { ...env, PEEPS_CAMPAIGN_RUN: id }, stdio: ["ignore", log.fd, log.fd], detached: true });
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", () => resolve(null));
  });
  await log.close();
  let timer;
  let stop;
  const ended = await Promise.race([
    exited.then(() => "by itself"),
    new Promise((resolve) => timer = setTimeout(() => resolve("out of time"), options.timeoutMs)),
    new Promise((resolve) => {
      signal.addEventListener("abort", stop = () => resolve("stopped"));
      if (signal.aborted) stop();
    })
  ]);
  clearTimeout(timer);
  signal.removeEventListener("abort", stop);
  if (child.pid !== void 0) await endAll(child.pid, `PEEPS_CAMPAIGN_RUN=${id}`, ended === "by itself" ? 0 : GRACE_MS);
  return { code: await exited, ended };
}
async function tailOf(log) {
  const text4 = await (0, import_promises19.readFile)(log, "utf8").catch(() => "");
  const end = text4.length <= 4e3 ? text4 : text4.slice(-4e3).replace(/^.*\n?/, "");
  return end.replace(/\u001b\[[0-9;]*m/g, "").trim();
}

// src/campaign/playwright.ts
var overConfig = (proxy, outputDir, reporter) => `
const behind = (use) => {
  const { proxy, ...launchOptions } = use?.launchOptions ?? {};
  return { ...use, ...(use?.launchOptions && { launchOptions }), proxy: { server: ${JSON.stringify(proxy)} }, ignoreHTTPSErrors: true, trace: "on", screenshot: "off", video: "off" };
};
const once = { outputDir: ${JSON.stringify(outputDir)}, retries: 0, repeatEach: 1 };
withEvidence.use = behind(config.use);
if (Array.isArray(config.projects))
  withEvidence.projects = config.projects.map((project) => ({ ...project, ...once, use: behind(project?.use) }));
Object.assign(withEvidence, once, {
  workers: 1, fullyParallel: false, maxFailures: 0, shard: null, preserveOutput: "always",
  reporter: [["json"], [${JSON.stringify(reporter)}]],
});
delete withEvidence.webServer;
`;
var REPORTER = (out) => `
const fs = require("node:fs");
const put = (line) => fs.appendFileSync(${JSON.stringify(out)}, JSON.stringify(line) + "\\n");
const failedAt = new Map();
module.exports = class {
  printsToStdio() { return true; }
  onBegin(config, suite) { this.suite = suite; }
  onError(error) { put({ error: String(error.message ?? error.value) }); }
  onStepEnd(test, result, step) {
    if (!step.error || !/^(expect|pw:api)$/.test(step.category) || failedAt.has(result)) return;
    for (let up = step.parent; up; up = up.parent) if (/^(hook|expect)$/.test(up.category)) return;
    failedAt.set(result, step.startTime.getTime() + step.duration);
  }
  onTestEnd(test, result) {
    // A spec can still ask for retries itself: only the first try counts.
    if (result.retry > 0) return;
    // As Playwright counts it, for one marked \`test.fail()\` too; one that was skipped showed nothing.
    const passed = result.status === test.expectedStatus && result.status !== "skipped";
    const failure = passed ? null : (result.error?.message ?? result.error?.value ?? "It ended as " + result.status + (test.expectedStatus === "failed" ? ", and it is marked to fail." : "."));
    put({ test: { file: test.location.file, title: test.title, project: test.parent.project()?.name ?? "", passed, failure, failedAt: passed ? null : (failedAt.get(result) ?? null), durationMs: Math.round(result.duration) } });
  }
  onEnd() {
    for (const test of this.suite?.allTests() ?? [])
      if (test.results.length === 0)
        put({ test: { file: test.location.file, title: test.title, project: test.parent.project()?.name ?? "", passed: false, failure: "It did not run.", failedAt: null, durationMs: 0 } });
    put({ ended: true });
  }
};
`;
var plain = (text4) => text4.replace(/\u001b\[[0-9;]*m/g, "");
async function runPlaywright2(env, input2) {
  const at = (name) => import_node_path27.default.join(input2.dir, name);
  await (0, import_promises21.writeFile)(at("reporter.cjs"), REPORTER(at("results.jsonl")), { mode: 384 });
  const config = await prepareCaptureConfig(env, { last: overConfig(input2.proxy, at("test-results"), at("reporter.cjs")) });
  const started = Date.now();
  let ended;
  try {
    ({ ended } = await runToTheEnd("npx", ["playwright", "test", "--config", config.configPath, ...input2.files.map(specFilter)], {
      cwd: env.workingDirectory,
      env: { ...process.env, CI: "1", ...input2.vars, PLAYWRIGHT_JSON_OUTPUT_FILE: at("report.json"), PLAYWRIGHT_JSON_OUTPUT_NAME: at("report.json") },
      log: at("playwright.log"),
      timeoutMs: input2.timeoutMs,
      signal: input2.signal
    }));
  } finally {
    await config.cleanup();
  }
  const durationMs = Date.now() - started;
  const results = [];
  const errors = [];
  let finished = false;
  for (const line of (await (0, import_promises21.readFile)(at("results.jsonl"), "utf8").catch(() => "")).split("\n")) {
    let said;
    try {
      said = JSON.parse(line);
    } catch {
      continue;
    }
    if (said.test) results.push({ ...said.test, failure: said.test.failure && plain(said.test.failure) });
    if (said.error !== void 0) errors.push(plain(said.error));
    finished ||= said.ended === true;
  }
  let error = null;
  if (ended === "out of time") error = `The time ran out after ${Math.round(input2.timeoutMs / 1e3)} s, so not everything ran.`;
  else if (results.length === 0 || !finished) {
    const said = errors.join("\n") || await tailOf(at("playwright.log"));
    error = `${results.length === 0 ? "No test ran." : "Playwright stopped before every test had run."} ${said}`.trim();
  }
  return { results, error, durationMs, ended };
}

// src/campaign/sign-ins.ts
var SIGN_IN_HOOK = ".peeps/campaign/sign-in";
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var listOf = (value, ok) => Array.isArray(value) && value.every((entry) => isRecord(entry) && ok(entry));
var texts = (entry, ...keys) => keys.every((key) => typeof entry[key] === "string");
function parseStorageState(text4) {
  let state;
  try {
    state = JSON.parse(text4);
  } catch {
    return null;
  }
  const whole3 = isRecord(state) && listOf(
    state.cookies,
    (c) => texts(c, "name", "value", "domain", "path") && (c.expires === void 0 || typeof c.expires === "number") && (c.secure === void 0 || typeof c.secure === "boolean")
  ) && listOf(state.origins, (o) => texts(o, "origin") && listOf(o.localStorage, (entry) => texts(entry, "name", "value")));
  return whole3 ? state : null;
}
function textsIn(value) {
  if (Array.isArray(value)) return value.flatMap(textsIn);
  if (isRecord(value)) return Object.values(value).flatMap(textsIn);
  if (typeof value !== "string") return [];
  try {
    const inner = JSON.parse(value);
    if (typeof inner === "object") return [value, ...textsIn(inner)];
  } catch {
  }
  return [value];
}
var mayLetIn = (min) => (text4) => text4.length >= min && !/\s/.test(text4) && !/^[^@]+@[^@]+$/.test(text4);
function decoded2(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
function secretsOf(state) {
  const cookies = state.cookies.flatMap(({ value }) => [value, ...textsIn(decoded2(value))]).filter(mayLetIn(8));
  const stored = state.origins.flatMap(({ origin: _name, localStorage, ...rest }) => [
    ...localStorage.flatMap(({ value }) => textsIn(value)),
    // Such as IndexedDB, which newer Playwrights save too.
    ...textsIn(rest)
  ]);
  return [.../* @__PURE__ */ new Set([...cookies, ...stored.filter(mayLetIn(16))])];
}
function cookieHeader(state, origin2, now = Date.now()) {
  const { hostname, protocol } = new URL(origin2);
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
  return state.cookies.filter(
    (c) => (c.domain.startsWith(".") ? `.${hostname}`.endsWith(c.domain) : c.domain === hostname) && c.path === "/" && (!c.secure || protocol === "https:" || local) && (c.expires === void 0 || c.expires <= 0 || c.expires * 1e3 > now)
  ).map((c) => `${c.name}=${c.value}`).join("; ");
}
var SIGNED_IN_AS = "peeps-signed-in-as";
function rolesOf(header, signIns) {
  const sent = header.split(/;\s*/);
  return signIns.filter(({ cookies }) => cookies !== "" && cookies.split("; ").every((cookie) => sent.includes(cookie))).map(({ role: role2 }) => role2);
}

// src/campaign/tools.ts
var ANSWER_MAX_BYTES = 240 * 1024;
var REPORT_MAX_BYTES = 100 * 1024 * 1024;
var MASK_MS = 6e4;
var PACK_MS = 6e4;
var UPLOAD_MS = 2 * 6e4;
var SIGN_IN_MS = 5 * 6e4;
var MAX_STATE_BYTES = 1024 * 1024;
function createCampaignTools(env, deps) {
  const stopping = new AbortController();
  const running = /* @__PURE__ */ new Set();
  const signedInWith = /* @__PURE__ */ new Set();
  let home = null;
  const privateFolder = () => home ??= (0, import_promises22.mkdtemp)(import_node_path28.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os11.tmpdir)(), "peeps-campaign-")).then((dir) => (0, import_promises22.realpath)(dir));
  const keep = (file, text4) => (0, import_promises22.writeFile)(file, text4, { mode: 384 });
  const exchangesOf = async (runId2) => import_node_path28.default.join(await privateFolder(), "runs", runId2, "exchanges.json");
  const stateOf = async (role2) => import_node_path28.default.join(await privateFolder(), "states", `${role2}.json`);
  async function recorded(places) {
    const runs = /* @__PURE__ */ new Map();
    const found = [];
    for (const { runId: runId2, index } of places) {
      if (!runs.has(runId2)) {
        const text4 = await (0, import_promises22.readFile)(await exchangesOf(runId2), "utf8").catch(() => null);
        if (text4 === null) throw new ToolError(`this job has no run "${runId2}" to take a recorded answer from`);
        runs.set(runId2, JSON.parse(text4));
      }
      const exchange = runs.get(runId2)[index];
      if (!exchange) throw new ToolError(`run "${runId2}" recorded ${runs.get(runId2).length} requests, so it has none at ${index}`);
      found.push(exchange);
    }
    return found;
  }
  async function cookiesOf2(role2, origin2) {
    const text4 = await (0, import_promises22.readFile)(await stateOf(role2), "utf8").catch(() => null);
    if (text4 === null) throw new ToolError(`this job has no sign-in for the role "${role2}": ask campaign_sign_ins for it first`);
    const header = cookieHeader(JSON.parse(text4), origin2);
    if (header === "") throw new ToolError(`the sign-in for the role "${role2}" holds no cookie for ${origin2}`);
    return header;
  }
  async function edgeOf({ edge, app }) {
    if (edge === null) return null;
    if (edge.kind === "lose_write" || edge.kind === "stale_read") return { ...edge, recorded: await recorded(edge.recorded) };
    if (edge.kind !== "let_in") return edge;
    return {
      ...edge,
      refused: edge.refused === null ? null : await cookiesOf2(edge.refused, app.origin),
      allowed: await cookiesOf2(edge.allowed, app.origin)
    };
  }
  const jobsOwn = () => jobSecrets(process.env, deps.secrets().filter((value) => !signedInWith.has(value)));
  function secretsIn(exchanges, origin2) {
    const asked = [...new Set(exchanges.map(({ url }) => decoded2(url.split("?")[0])))];
    const isAddress = (value) => new URL(origin2).host === value || asked.some((address) => address.startsWith(value) || address.startsWith(origin2 + value));
    return [...jobsOwn(), ...[...signedInWith].filter((value) => !isAddress(decoded2(value)))];
  }
  async function nameRequests(copy, exchanges, origin2) {
    const files = await (0, import_promises22.readdir)(import_node_path28.default.dirname(await stateOf("any"))).catch(() => []);
    const signIns = await Promise.all(
      files.map(async (file) => {
        const role2 = import_node_path28.default.basename(file, ".json");
        return { role: role2, cookies: cookieHeader(JSON.parse(await (0, import_promises22.readFile)(await stateOf(role2), "utf8")), origin2) };
      })
    );
    const masked = JSON.parse(await (0, import_promises22.readFile)(copy, "utf8"));
    const own = jobsOwn().filter((secret) => secret.length >= 8);
    masked.forEach((copied, i) => {
      const { url, requestHeaders: { cookie } } = exchanges[i];
      const [address, ...query] = copied.url.split("?");
      const asked = url.split("?")[0];
      if (asked !== address && !own.some((secret) => decoded2(asked).includes(secret))) copied.url = [asked, ...query].join("?");
      if (cookie) copied.requestHeaders.cookie = [copied.requestHeaders.cookie, ...rolesOf(cookie, signIns).map((role2) => `${SIGNED_IN_AS}=${role2}`)].join("; ");
    });
    await (0, import_promises22.rm)(copy);
    await keep(copy, JSON.stringify(masked));
  }
  async function sendReport(dir, address, origin2) {
    const notSent = (why) => {
      console.log(`[peeps] the campaign run's report was not sent: ${why}`);
      return null;
    };
    const report = await (0, import_promises22.readFile)(import_node_path28.default.join(dir, "report.json"), "utf8").catch(() => null);
    if (report !== null) await keep(import_node_path28.default.join(dir, "report.json"), report.replaceAll(JSON.stringify(`${dir}/`).slice(1, -1), ""));
    const traces = (await (0, import_promises22.readdir)(import_node_path28.default.join(dir, "test-results"), { recursive: true }).catch(() => [])).filter((file) => import_node_path28.default.basename(file) === "trace.zip").map((file) => import_node_path28.default.join("test-results", file));
    const archive = import_node_path28.default.join(dir, "report.tar.gz");
    const names = [...report === null ? [] : ["report.json"], "exchanges.json", "waits.json", ...traces];
    const exchanges = JSON.parse(await (0, import_promises22.readFile)(import_node_path28.default.join(dir, "exchanges.json"), "utf8"));
    const secrets = secretsIn(exchanges, origin2);
    const masked = secrets.length === 0 ? dir : import_node_path28.default.join(dir, "masked");
    if (masked !== dir) {
      const whole3 = import_node_path28.default.join(dir, "whole");
      try {
        for (const name of names) {
          await (0, import_promises22.mkdir)(import_node_path28.default.dirname(import_node_path28.default.join(whole3, name)), { recursive: true, mode: 448 });
          await (0, import_promises22.link)(import_node_path28.default.join(dir, name), import_node_path28.default.join(whole3, name));
        }
        const done = await maskInto({ dir: whole3, to: masked, spec: import_node_path28.default.join(dir, "secrets.json"), secrets }, { budgetMs: MASK_MS, signal: stopping.signal });
        if (!done) return notSent("its secrets could not be masked");
        await nameRequests(import_node_path28.default.join(masked, "exchanges.json"), exchanges, origin2);
      } catch {
        return notSent("what it recorded could not be masked");
      }
    }
    try {
      await (0, import_node_util6.promisify)(import_node_child_process12.execFile)("tar", ["-czf", archive, "-C", masked, "--", ...names], { timeout: PACK_MS, signal: stopping.signal });
    } catch {
      return notSent("it could not be packed");
    }
    const { size } = await (0, import_promises22.stat)(archive);
    const most = deps.reportMaxBytes ?? REPORT_MAX_BYTES;
    if (size > most) return notSent(`it is ${size} bytes, and ${most} is the most`);
    const bytes = await (0, import_promises22.readFile)(archive);
    try {
      const answer = await (deps.fetch ?? fetch)(address, {
        method: "PUT",
        body: new Uint8Array(bytes),
        redirect: "error",
        signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(UPLOAD_MS)])
      });
      await answer.body?.cancel();
      if (!answer.ok) return notSent(`the storage answered ${answer.status}`);
    } catch {
      return notSent("the storage could not be reached, or did not take it in time");
    }
    return { bytes: size, sha256: (0, import_node_crypto13.createHash)("sha256").update(bytes).digest("hex") };
  }
  async function campaignRun(args) {
    const call = campaignRunCall(args);
    const { app, overlay } = call;
    const root = await (0, import_promises22.realpath)(env.workspace);
    const files = await commitPaths(env.workspace, call.files);
    const placed = overlay && import_node_path28.default.join(root, (await commitPaths(env.workspace, [overlay.file]))[0]);
    if (overlay?.text.includes(REDACTED)) throw new ToolError(MASKED_WRITE);
    const edge = await edgeOf(call);
    const dir = import_node_path28.default.dirname(await exchangesOf(call.runId));
    await (0, import_promises22.mkdir)(import_node_path28.default.dirname(dir), { recursive: true, mode: 448 });
    await (0, import_promises22.mkdir)(dir, { mode: 448 }).catch((error) => {
      throw error.code === "EEXIST" ? new ToolError(`this job already has a run "${call.runId}"`) : error;
    });
    const behindProxy = async () => {
      for (const file of files) {
        const info = await (0, import_promises22.lstat)(import_node_path28.default.join(root, file)).catch(() => null);
        if (!info?.isFile()) throw new ToolError(`no such file: ${file}`);
      }
      const proxy = await startBreakingProxy({
        appOrigin: app.origin,
        edge,
        allowedHosts: app.allowedHosts,
        shared: app.shared,
        notWrites: app.notWrites.map((source) => new RegExp(source)),
        outboundProxy: process.env.HTTPS_PROXY ?? process.env.https_proxy ?? null,
        // This machine's own addresses are never behind that proxy.
        noProxy: `localhost,127.0.0.0/8,::1,${process.env.NO_PROXY ?? process.env.no_proxy ?? ""}`,
        answerWithinMs: app.answerWithinMs
      });
      try {
        const run = await runPlaywright2(env, {
          dir,
          files: files.map((file) => import_node_path28.default.join(root, file)),
          proxy: proxy.url,
          vars: deps.testEnv(),
          timeoutMs: call.timeoutMs,
          signal: stopping.signal
        });
        const waits = proxy.waits();
        await keep(import_node_path28.default.join(dir, "exchanges.json"), JSON.stringify(proxy.exchanges));
        await keep(import_node_path28.default.join(dir, "waits.json"), JSON.stringify(waits));
        return {
          run,
          waits,
          broken: proxy.broken(),
          spoiled: proxy.spoiled(),
          heldBack: proxy.heldBack(),
          refusedHosts: proxy.refusedHosts(),
          refusedRequests: proxy.refusedRequests()
        };
      } finally {
        await proxy.close();
      }
    };
    try {
      let seen;
      if (placed) {
        await (0, import_promises22.writeFile)(placed, overlay.text, { flag: "wx" }).catch(async (error) => {
          if (error.code !== "EEXIST") await (0, import_promises22.rm)(placed, { force: true });
          throw new ToolError(`the overlay could not be written (${error.code ?? "unknown"}): ${overlay.file}`);
        });
      }
      try {
        seen = await behindProxy();
      } finally {
        if (placed) await (0, import_promises22.rm)(placed, { force: true });
      }
      const { run, waits } = seen;
      if (run.ended === "stopped") throw new ToolError("the job is stopping, so the run was stopped too");
      const masked = (text4) => text4 && deps.redact(text4);
      return fitted({
        runId: call.runId,
        results: run.results.map((result) => ({
          ...result,
          file: deps.redactSource(import_node_path28.default.relative(root, result.file).split(import_node_path28.default.sep).join("/")),
          title: deps.redactSource(result.title),
          project: deps.redactSource(result.project),
          failure: masked(result.failure)
        })),
        error: masked(run.error),
        durationMs: run.durationMs,
        broken: seen.broken,
        spoiled: masked(seen.spoiled),
        heldBack: masked(seen.heldBack),
        refusedHosts: seen.refusedHosts.map(deps.redact),
        refusedRequests: masked(seen.refusedRequests),
        slow: waits.filter(({ from, to }) => to - from > app.answerWithinMs).map((wait) => ({ ...wait, what: deps.redact(wait.what) })),
        report: call.token === void 0 ? null : await sendReport(dir, call.token, app.origin)
      });
    } finally {
      for (const name of await (0, import_promises22.readdir)(dir)) if (name !== "exchanges.json") await (0, import_promises22.rm)(import_node_path28.default.join(dir, name), { recursive: true, force: true });
    }
  }
  async function campaignSignIns(args) {
    const { app, roles } = campaignSignInsCall(args);
    const dir = await (0, import_promises22.mkdtemp)(import_node_path28.default.join(await privateFolder(), "sign-in-"));
    try {
      const hook = await deps.hookAt(SIGN_IN_HOOK, dir);
      if (hook.kind === "none") throw new ToolError(`the commit under test has no executable ${SIGN_IN_HOOK}`);
      if (hook.kind === "changed") throw new ToolError(`.peeps/ differs from the commit under test, so ${SIGN_IN_HOOK} was not run`);
      const out = import_node_path28.default.join(dir, "out");
      await (0, import_promises22.mkdir)(out, { mode: 448 });
      const log = import_node_path28.default.join(dir, "log");
      const { code, ended } = await runToTheEnd(hook.path, [out, app.origin, ...roles], {
        cwd: env.workingDirectory,
        env: { ...process.env, CI: "1", ...deps.testEnv() },
        log,
        timeoutMs: SIGN_IN_MS,
        signal: stopping.signal
      });
      if (ended === "stopped") throw new ToolError("the job is stopping, so the sign-in was stopped too");
      const made = [];
      for (const role2 of roles) {
        const file = import_node_path28.default.join(out, `${role2}.json`);
        const info = await (0, import_promises22.lstat)(file).catch(() => null);
        const state = info?.isFile() && info.size <= MAX_STATE_BYTES ? parseStorageState(await (0, import_promises22.readFile)(file, "utf8")) : null;
        if (state) {
          const values = secretsOf(state);
          for (const value of values) signedInWith.add(value);
          deps.addSecrets(values);
        }
        made.push({ role: role2, state: state && JSON.stringify(state), why: info ? `it wrote no Playwright storageState for this role, or one over ${MAX_STATE_BYTES / 1024} KB` : "it wrote no file for this role" });
      }
      const ending = ended === "out of time" ? `it did not finish in ${SIGN_IN_MS / 6e4} minutes` : `it ended with ${code ?? "no exit code"}`;
      const said = deps.redact(await tailOf(log));
      const problem = (why) => `${SIGN_IN_HOOK}: ${why}; ${ending}. ${said}`.trim().slice(0, 1e3);
      const answer = { signIns: [] };
      const states = import_node_path28.default.dirname(await stateOf("any"));
      await (0, import_promises22.mkdir)(states, { recursive: true, mode: 448 });
      for (const { role: role2, state, why } of made) {
        if (state !== null) await keep(import_node_path28.default.join(states, `${role2}.json`), state);
        const whole3 = { role: role2, storageState: state, problem: state === null ? problem(why) : null };
        answer.signIns.push(whole3);
        if (jsonBytes(answer) > ANSWER_MAX_BYTES)
          Object.assign(whole3, { storageState: null, problem: "This sign-in is too big to send together with the others." });
      }
      return answer;
    } finally {
      await (0, import_promises22.rm)(dir, { recursive: true, force: true });
    }
  }
  const tracked = (tool2) => async (args) => {
    stopping.signal.throwIfAborted();
    const call = tool2(args);
    running.add(call);
    try {
      return await call;
    } finally {
      running.delete(call);
    }
  };
  return {
    specs,
    handlers: { campaign_run: tracked(campaignRun), campaign_sign_ins: tracked(campaignSignIns) },
    async close() {
      stopping.abort(new ToolError("the job is stopping"));
      await Promise.allSettled(running);
      if (home) await (0, import_promises22.rm)(await home, { recursive: true, force: true });
    }
  };
}
function fitted(answer) {
  const cut = (text4, max) => text4 && text4.slice(0, max);
  const longestFirst = [...answer.slow].sort((a, b) => b.to - b.from - (a.to - a.from));
  const fits2 = {
    ...answer,
    error: cut(answer.error, 4e3),
    spoiled: cut(answer.spoiled, 2e3),
    heldBack: cut(answer.heldBack, 2e3),
    refusedRequests: cut(answer.refusedRequests, 4e3),
    refusedHosts: answer.refusedHosts.slice(0, 100).map((host) => host.slice(0, 260)),
    slow: longestFirst.slice(0, 100).map((wait) => ({ ...wait, what: wait.what.slice(0, 300) }))
  };
  for (let max = 4e3; max > 100; max /= 2) {
    fits2.results = answer.results.map((result) => ({ ...result, failure: cut(result.failure, max) }));
    if (jsonBytes(fits2) <= ANSWER_MAX_BYTES) return fits2;
  }
  const all = fits2.results;
  const said = fits2.error ? `${fits2.error} ` : "";
  for (let count2 = all.length; count2 > 0 && jsonBytes(fits2) > ANSWER_MAX_BYTES; ) {
    count2 = Math.floor(count2 / 2);
    fits2.results = all.slice(0, count2);
    fits2.error = `${said}Only the first ${count2} of ${all.length} results fit in this answer.`;
  }
  return fits2;
}
var text2 = (description) => ({ type: "string", description });
var tool = (properties, required) => ({ type: "object", properties, required, additionalProperties: false });
var specs = [
  {
    name: "campaign_run",
    description: "Run these Playwright specs once, one after the other, with the repository's own config, behind a proxy that lets them reach only the app and can break one thing in its answers. Returns each test's result, what the proxy changed and refused, and what the app was slow to answer.",
    inputSchema: tool(
      {
        runId: text2("Peeps' name for this run, new for each call"),
        files: { type: "array", items: { type: "string" }, description: "Repo-relative spec paths" },
        app: { type: "object", description: "The app a run may reach, and what it may do there" },
        edge: { type: ["object", "null"], description: "What to break, or null" },
        overlay: { type: ["object", "null"], description: "A new file that is in the checkout for this run only, or null" },
        timeoutMs: { type: "integer", description: "At most 14 minutes" },
        token: text2("Optional signed https address to put the run's report at")
      },
      ["runId", "files", "app", "edge", "overlay", "timeoutMs"]
    )
  },
  {
    name: "campaign_sign_ins",
    description: `Sign in to the app as each role, with the repository's own ${SIGN_IN_HOOK}. Returns Playwright's storageState for each, or what went wrong.`,
    inputSchema: tool(
      {
        app: { type: "object", description: "The app's origin" },
        roles: { type: "array", items: { type: "string" }, description: "Role ids" }
      },
      ["app", "roles"]
    )
  }
];

// src/device-tools.ts
var import_node_child_process13 = require("node:child_process");
var import_node_fs13 = require("node:fs");
var import_promises23 = require("node:fs/promises");
var import_node_net3 = require("node:net");
var import_node_os12 = require("node:os");
var import_node_path29 = __toESM(require("node:path"));
var DEFAULT_DEVICE_LIMITS = {
  readyWaitMs: 6e4,
  callMs: 5e4,
  requestMs: 3e4,
  sessionCreateMs: 6 * 6e4,
  // GitHub gives a cancelled job about 7 s between SIGINT and SIGTERM: the
  // delete (3 s) and Appium's stop (SIGTERM, SIGKILL after 2 s, 1 s more)
  // fit inside it.
  closeMs: 3e3
};
var CLOSE_STARTUP_WAIT_MS = 500;
var PAGE_SOURCE_DEFAULT_CHARS = 6e4;
var PAGE_SOURCE_MAX_CHARS = 15e4;
var SCREENSHOT_INLINE_BASE64 = 18e4;
var SESSION_IDLE_SECONDS = 1800;
var ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";
var SENSITIVE = { "X-Appium-Is-Sensitive": "true" };
var W3C_CAPABILITIES = /* @__PURE__ */ new Set([
  "browserName",
  "browserVersion",
  "platformName",
  "acceptInsecureCerts",
  "pageLoadStrategy",
  "proxy",
  "setWindowRect",
  "timeouts",
  "strictFileInteractability",
  "unhandledPromptBehavior",
  "webSocketUrl"
]);
var DEVICE_STRATEGIES = [
  "accessibility id",
  "id",
  "xpath",
  "class name",
  "-android uiautomator",
  "-ios predicate string",
  "-ios class chain",
  "css selector"
];
var DIRECTIONS = ["up", "down", "left", "right"];
function sessionCapabilities(raw) {
  const caps = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith("wdio:")) continue;
    caps[W3C_CAPABILITIES.has(key) || key.includes(":") ? key : `appium:${key}`] = value;
  }
  const idle = Number(caps["appium:newCommandTimeout"]);
  if (idle !== 0 && !(idle >= SESSION_IDLE_SECONDS)) caps["appium:newCommandTimeout"] = SESSION_IDLE_SECONDS;
  return caps;
}
function pngSize(bytes) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 2303741511 || bytes.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
var DeviceError = class extends Error {
  constructor(message, code = null) {
    super(message);
    this.code = code;
  }
};
var sleep5 = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var duration = (ms) => ms >= 1e3 ? `${Math.round(ms / 1e3)} s` : `${ms} ms`;
function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DeviceError(message)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
async function webdriver(url, method, body, timeoutMs, headers = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: body === void 0 ? headers : { "Content-Type": "application/json; charset=utf-8", ...headers },
      body: body === void 0 ? void 0 : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    const name = error.name;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new DeviceError(`Appium did not answer ${method} ${new URL(url).pathname} within ${duration(timeoutMs)}`);
    }
    throw new DeviceError(`could not reach Appium: ${error.message}`);
  }
  const text4 = await response.text();
  let json = null;
  try {
    json = JSON.parse(text4);
  } catch {
  }
  const value = json?.value;
  if (!response.ok || value && typeof value === "object" && typeof value.error === "string") {
    const code = typeof value?.error === "string" ? value.error : `HTTP ${response.status}`;
    const message = String(value?.message ?? text4).split("\n")[0].slice(0, 500);
    throw new DeviceError(`${code}: ${message}`, code);
  }
  return { value: json?.value ?? null, sessionId: json?.sessionId };
}
function elementIdOf(value) {
  if (!value || typeof value !== "object") return null;
  const record = value;
  const id = record[ELEMENT_KEY] ?? record.ELEMENT;
  return typeof id === "string" ? id : null;
}
function stringArg(args, key, required) {
  const value = args[key];
  if (typeof value === "string" && value.length > 0) return value;
  if (value === void 0 && !required) return null;
  throw new DeviceError(`argument "${key}" must be a non-empty string`);
}
function numberArg(args, key, min, max, fallback) {
  const value = args[key];
  if (value === void 0) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new DeviceError(`argument "${key}" must be a number from ${min} to ${max}`);
  }
  return value;
}
function enumArg(args, key, allowed, fallback) {
  const value = args[key];
  if (value === void 0 && fallback !== null) return fallback;
  if (value === void 0) return null;
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new DeviceError(`argument "${key}" must be one of: ${allowed.join(", ")}`);
  }
  return value;
}
function obj2(properties, required = []) {
  return { type: "object", properties, required, additionalProperties: false };
}
var str2 = (description) => ({ type: "string", description });
var strategy = { type: "string", enum: [...DEVICE_STRATEGIES], description: "Locator strategy. Prefer accessibility id; css selector only in a WEBVIEW context" };
var direction = (description) => ({ type: "string", enum: [...DIRECTIONS], description });
var DEVICE_TOOL_SPECS = [
  {
    name: "device_page_source",
    description: "The current screen's page source: the native view hierarchy as XML, or the page's HTML in a WEBVIEW context. Truncated to maxChars.",
    inputSchema: obj2({ maxChars: { type: "integer", minimum: 1e3, maximum: PAGE_SOURCE_MAX_CHARS, description: `Default ${PAGE_SOURCE_DEFAULT_CHARS}` } })
  },
  {
    name: "device_screenshot",
    description: "A PNG screenshot of the device screen, returned as an image when it is small enough; always saved on the runner.",
    inputSchema: obj2({})
  },
  {
    name: "device_find",
    description: "Find elements on the current screen. Returns each element's id (for device_tap / device_type), text, rect and whether it is displayed.",
    inputSchema: obj2({ strategy, selector: str2("The selector for that strategy, e.g. `signIn` for accessibility id"), limit: { type: "integer", minimum: 1, maximum: 50, description: "Most elements described; default 10" } }, ["strategy", "selector"])
  },
  {
    name: "device_tap",
    description: "Tap an element (elementId from device_find), or a point on the screen (x, y in screen pixels).",
    inputSchema: obj2({ elementId: str2("An element id from device_find"), x: { type: "number", minimum: 0 }, y: { type: "number", minimum: 0 } })
  },
  {
    name: "device_type",
    description: "Type text into an element (elementId from device_find), optionally clearing it first. The text is never echoed; a value typed into a secure field is masked in later results.",
    inputSchema: obj2({ elementId: str2("An element id from device_find"), text: str2("The text to type"), clear: { type: "boolean", description: "Clear the field first" } }, ["elementId", "text"])
  },
  {
    name: "device_swipe",
    description: "Swipe a finger across the screen, or across one element, in a direction (the direction the finger moves).",
    inputSchema: obj2({ direction: direction("The way the finger moves"), elementId: str2("Swipe within this element instead of the whole screen"), distance: { type: "number", minimum: 0.1, maximum: 0.95, description: "Fraction of the area to travel; default 0.6" } }, ["direction"])
  },
  {
    name: "device_scroll",
    description: "Scroll the screen to reveal content in a direction (down reveals what is below), optionally until an element is displayed.",
    inputSchema: obj2({ direction: direction("The content to reveal: down scrolls toward the end"), strategy, selector: str2("Stop when an element matching this is displayed"), maxSwipes: { type: "integer", minimum: 1, maximum: 10, description: "Default 5" } }, ["direction"])
  },
  { name: "device_back", description: "Press the system back button (Android), or navigate back.", inputSchema: obj2({}) },
  { name: "device_contexts", description: "The available contexts (NATIVE_APP, WEBVIEW_\u2026) and the current one.", inputSchema: obj2({}) },
  {
    name: "device_switch_context",
    description: "Switch to a context from device_contexts: a WEBVIEW_\u2026 one to use css selectors and read the page's HTML, NATIVE_APP to return.",
    inputSchema: obj2({ name: str2("The context name") }, ["name"])
  },
  {
    name: "device_launch_app",
    description: "Bring an app to the foreground, launching it if needed. Defaults to the app under test (appium:appPackage / appium:bundleId).",
    inputSchema: obj2({ appId: str2("Android package or iOS bundle id; default the app under test") })
  },
  {
    name: "device_terminate_app",
    description: "Stop an app. Defaults to the app under test (appium:appPackage / appium:bundleId).",
    inputSchema: obj2({ appId: str2("Android package or iOS bundle id; default the app under test") })
  },
  {
    name: "device_logs",
    description: "The device log since the last read: logcat on Android, syslog on iOS, by default. The last maxLines entries.",
    inputSchema: obj2({ type: str2("Log type, e.g. logcat, syslog, crashlog, server"), maxLines: { type: "integer", minimum: 1, maximum: 1e3, description: "Default 200" } })
  }
];
function text3(value) {
  return { content: [{ type: "text", text: value }] };
}
function failure(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}
function createDeviceTools(env, options = {}) {
  const limits = { ...DEFAULT_DEVICE_LIMITS, ...options.limits };
  const redact = options.redact ?? ((t) => t);
  const deps = {
    readCapabilities: options.deps?.readCapabilities ?? ((extraEnv) => defaultReadCapabilities(env, extraEnv)),
    startAppium: options.deps?.startAppium ?? ((signal) => startAppiumServer(env, signal))
  };
  let ready = null;
  let startError = null;
  let appium = null;
  let sessionId = null;
  let caps = {};
  let closing = null;
  let ended = false;
  const stopping = new AbortController();
  const typedSecrets = /* @__PURE__ */ new Set();
  let screenshots = 0;
  let testEnv = {};
  let forLog = (text4) => text4;
  const mask = (value) => {
    let out = redact(value);
    for (const secret of [...typedSecrets].sort((a, b) => b.length - a.length)) out = out.split(secret).join("[redacted]");
    return out;
  };
  const platform = () => String(caps.platformName ?? "").toLowerCase();
  async function startup() {
    const raw = await deps.readCapabilities(testEnv);
    if (!raw) throw new DeviceError("the WebdriverIO config names no capabilities to open a device session with");
    caps = sessionCapabilities(raw);
    if (stopping.signal.aborted) return;
    appium = await deps.startAppium(stopping.signal);
    if (stopping.signal.aborted) {
      await appium.stop();
      return;
    }
    const created = await webdriver(
      `${appium.url}/session`,
      "POST",
      { capabilities: { alwaysMatch: caps, firstMatch: [{}] } },
      limits.sessionCreateMs
    );
    const value = created.value;
    sessionId = value?.sessionId ?? created.sessionId ?? null;
    if (!sessionId) throw new DeviceError("Appium answered the new session without a session id");
    console.log(
      `[peeps] device session ${sessionId} open (${String(caps.platformName ?? "?")}, ${String(caps["appium:automationName"] ?? "?")}); Appium log: ${appium.logFile}`
    );
  }
  function start(vars) {
    if (ready) return;
    if (vars) {
      testEnv = vars;
      forLog = hideEnvironmentUrls(vars);
    }
    console.log("[peeps] device tools: reading capabilities, starting Appium and a device session");
    ready = startup().catch(async (error) => {
      startError = error instanceof Error ? error : new Error(String(error));
      if (!stopping.signal.aborted) console.log(`[peeps] device session could not start: ${forLog(mask(startError.message)).slice(0, 2e3)}`);
      await appium?.stop().catch(() => void 0);
    });
  }
  async function session() {
    if (ended || stopping.signal.aborted) throw new DeviceError("the device session has ended");
    if (!ready) start();
    await withTimeout(
      ready,
      limits.readyWaitMs,
      "the device session is still starting (Appium and the app launch can take a few minutes); call again shortly"
    );
    if (startError) throw new DeviceError(`the device session could not start: ${startError.message.slice(0, 1500)}`);
    if (ended || stopping.signal.aborted || !appium || !sessionId) throw new DeviceError("the device session has ended");
    return { url: `${appium.url}/session/${sessionId}` };
  }
  async function wd(method, route, body, timeoutMs = limits.requestMs, headers) {
    const { url } = await session();
    return (await webdriver(`${url}${route}`, method, body, timeoutMs, headers)).value;
  }
  async function currentContext() {
    const value = await wd("GET", "/context").catch(() => null);
    return typeof value === "string" ? value : null;
  }
  async function findElements(using, value) {
    const found = await wd("POST", "/elements", { using, value });
    return (Array.isArray(found) ? found : []).map(elementIdOf).filter((id) => id !== null);
  }
  async function describe(id) {
    const quick = Math.min(limits.requestMs, 1e4);
    const [elementText, rect, displayed] = await Promise.all([
      wd("GET", `/element/${encodeURIComponent(id)}/text`, void 0, quick).catch(() => null),
      wd("GET", `/element/${encodeURIComponent(id)}/rect`, void 0, quick).catch(() => null),
      wd("GET", `/element/${encodeURIComponent(id)}/displayed`, void 0, quick).catch(() => null)
    ]);
    return {
      elementId: id,
      text: typeof elementText === "string" ? mask(elementText).slice(0, 500) : null,
      rect: rect && typeof rect === "object" ? rect : null,
      displayed: typeof displayed === "boolean" ? displayed : null
    };
  }
  async function performTouch(points, moveMs) {
    const [first, ...rest] = points;
    const actions = [
      { type: "pointerMove", duration: 0, x: Math.round(first.x), y: Math.round(first.y), origin: "viewport" },
      { type: "pointerDown", button: 0 },
      { type: "pause", duration: 100 },
      ...rest.map((p) => ({ type: "pointerMove", duration: moveMs, x: Math.round(p.x), y: Math.round(p.y), origin: "viewport" })),
      { type: "pointerUp", button: 0 }
    ];
    await wd("POST", "/actions", {
      actions: [{ type: "pointer", id: "finger1", parameters: { pointerType: "touch" }, actions }]
    });
    await wd("DELETE", "/actions").catch(() => void 0);
  }
  async function areaOf(elementId) {
    const rect = await wd("GET", elementId ? `/element/${encodeURIComponent(elementId)}/rect` : "/window/rect");
    const n = (key) => typeof rect?.[key] === "number" ? rect[key] : 0;
    if (!(n("width") > 0 && n("height") > 0)) throw new DeviceError("could not read the size of the area to swipe");
    return { x: n("x"), y: n("y"), width: n("width"), height: n("height") };
  }
  async function swipe(area, finger, distance) {
    const cx = area.x + area.width / 2;
    const cy = area.y + area.height / 2;
    const dx = area.width * distance / 2;
    const dy = area.height * distance / 2;
    const from = { up: { x: cx, y: cy + dy }, down: { x: cx, y: cy - dy }, left: { x: cx + dx, y: cy }, right: { x: cx - dx, y: cy } }[finger];
    const to = { up: { x: cx, y: cy - dy }, down: { x: cx, y: cy + dy }, left: { x: cx - dx, y: cy }, right: { x: cx + dx, y: cy } }[finger];
    await performTouch([from, to], 500);
    return { from: { x: Math.round(from.x), y: Math.round(from.y) }, to: { x: Math.round(to.x), y: Math.round(to.y) } };
  }
  function appIdFor(args) {
    const ios = platform() === "ios";
    const id = stringArg(args, "appId", false) ?? String(caps[ios ? "appium:bundleId" : "appium:appPackage"] ?? "");
    if (!id) {
      throw new DeviceError(
        `pass appId: the capabilities name no ${ios ? "appium:bundleId" : "appium:appPackage"} for the app under test`
      );
    }
    return { key: ios ? "bundleId" : "appId", id };
  }
  async function readLogs(type) {
    try {
      return await wd("POST", "/se/log", { type });
    } catch (error) {
      const code = error.code ?? "";
      if (!/unknown (command|method)|HTTP 404/.test(code)) throw error;
      return wd("POST", "/log", { type });
    }
  }
  const tools = {
    async device_page_source(args) {
      const maxChars = numberArg(args, "maxChars", 1e3, PAGE_SOURCE_MAX_CHARS, PAGE_SOURCE_DEFAULT_CHARS);
      const [source, context] = await Promise.all([wd("GET", "/source"), currentContext()]);
      const masked = mask(String(source ?? ""));
      const kind = pageSourceExtension(masked, context);
      const cut = masked.length > maxChars;
      return text3(
        `Page source (${kind}, context ${context ?? "unknown"}, ${masked.length} characters${cut ? `; the first ${maxChars} follow` : ""}):
${masked.slice(0, maxChars)}`
      );
    },
    async device_screenshot() {
      const data = String(await wd("GET", "/screenshot") ?? "");
      const bytes = Buffer.from(data, "base64");
      const size = pngSize(bytes);
      const dir = import_node_path29.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os12.tmpdir)(), "peeps-device");
      await (0, import_promises23.mkdir)(dir, { recursive: true });
      screenshots += 1;
      const file = import_node_path29.default.join(dir, `screenshot-${screenshots}.png`);
      await (0, import_promises23.writeFile)(file, bytes);
      const inline = data.length <= SCREENSHOT_INLINE_BASE64;
      const info = {
        width: size?.width ?? null,
        height: size?.height ?? null,
        bytes: bytes.length,
        savedOnRunner: file,
        returned: inline,
        ...inline ? {} : { note: `larger than ${SCREENSHOT_INLINE_BASE64} base64 characters, so not returned; read the screen with device_page_source` }
      };
      const parts = [{ type: "text", text: JSON.stringify(info) }];
      if (inline) parts.unshift({ type: "image", data, mimeType: "image/png" });
      return { content: parts };
    },
    async device_find(args) {
      const using = enumArg(args, "strategy", DEVICE_STRATEGIES, null);
      if (!using) throw new DeviceError('argument "strategy" is required');
      const selector = stringArg(args, "selector", true);
      const limit = numberArg(args, "limit", 1, 50, 10);
      const ids = await findElements(using, selector);
      const elements = await Promise.all(ids.slice(0, limit).map(describe));
      return text3(JSON.stringify({ strategy: using, selector: mask(selector), count: ids.length, truncated: ids.length > limit, elements }));
    },
    async device_tap(args) {
      const elementId = stringArg(args, "elementId", false);
      if (elementId) {
        await wd("POST", `/element/${encodeURIComponent(elementId)}/click`, {});
        return text3(`Tapped element ${elementId}.`);
      }
      const x = numberArg(args, "x", 0, 1e5, null);
      const y = numberArg(args, "y", 0, 1e5, null);
      if (x === null || y === null) throw new DeviceError("pass elementId, or both x and y");
      await performTouch([{ x, y }], 0);
      return text3(`Tapped at (${Math.round(x)}, ${Math.round(y)}).`);
    },
    async device_type(args) {
      const elementId = stringArg(args, "elementId", true);
      const value = args.text;
      if (typeof value !== "string") throw new DeviceError('argument "text" must be a string');
      if (value.length > 1e4) throw new DeviceError('argument "text" is longer than 10000 characters');
      const element = `/element/${encodeURIComponent(elementId)}`;
      const quick = Math.min(limits.requestMs, 1e4);
      const [password, type] = await Promise.all([
        wd("GET", `${element}/attribute/password`, void 0, quick).catch(() => null),
        wd("GET", `${element}/attribute/type`, void 0, quick).catch(() => null)
      ]);
      const secure = String(password) === "true" || /SecureTextField|^password$/i.test(String(type ?? ""));
      if (secure && value.length >= 3) typedSecrets.add(value);
      if (args.clear === true) await wd("POST", `${element}/clear`, {});
      await wd("POST", `${element}/value`, { text: value, value: Array.from(value) }, limits.requestMs, SENSITIVE);
      return text3(
        `Typed ${Array.from(value).length} characters into element ${elementId}${secure ? " (a secure field: the value is masked in later results)" : ""}.`
      );
    },
    async device_swipe(args) {
      const finger = enumArg(args, "direction", DIRECTIONS, null);
      if (!finger) throw new DeviceError('argument "direction" is required');
      const distance = numberArg(args, "distance", 0.1, 0.95, 0.6);
      const elementId = stringArg(args, "elementId", false);
      const moved = await swipe(await areaOf(elementId), finger, distance);
      return text3(`Swiped ${finger} ${elementId ? `within element ${elementId}` : "across the screen"}, from (${moved.from.x}, ${moved.from.y}) to (${moved.to.x}, ${moved.to.y}).`);
    },
    async device_scroll(args) {
      const reveal = enumArg(args, "direction", DIRECTIONS, null);
      if (!reveal) throw new DeviceError('argument "direction" is required');
      const using = enumArg(args, "strategy", DEVICE_STRATEGIES, null);
      const selector = stringArg(args, "selector", false);
      if (using === null !== (selector === null)) throw new DeviceError("pass strategy and selector together, or neither");
      const maxSwipes = numberArg(args, "maxSwipes", 1, 10, 5);
      const finger = { down: "up", up: "down", right: "left", left: "right" }[reveal];
      const visible = async () => {
        if (!using || !selector) return [];
        const shown = [];
        for (const id of (await findElements(using, selector)).slice(0, 10)) {
          const element = await describe(id);
          if (element.displayed !== false) shown.push(element);
        }
        return shown;
      };
      const area = await areaOf(null);
      for (let swipes = 0; ; swipes++) {
        const shown = await visible();
        if (shown.length > 0) return text3(JSON.stringify({ found: true, swipes, elements: shown }));
        if (swipes >= maxSwipes) break;
        await swipe(area, finger, 0.5);
      }
      return text3(JSON.stringify(using ? { found: false, swipes: maxSwipes } : { scrolled: reveal, swipes: maxSwipes }));
    },
    async device_back() {
      await wd("POST", "/back", {});
      return text3("Pressed back.");
    },
    async device_contexts() {
      const [contexts, current] = await Promise.all([wd("GET", "/contexts"), currentContext()]);
      const names = (Array.isArray(contexts) ? contexts : []).map((c) => typeof c === "string" ? c : String(c?.id ?? c));
      return text3(JSON.stringify({ current, contexts: names }));
    },
    async device_switch_context(args) {
      const name = stringArg(args, "name", true);
      await wd("POST", "/context", { name });
      return text3(`Switched to context ${name}.`);
    },
    async device_launch_app(args) {
      const { key, id } = appIdFor(args);
      await wd("POST", "/execute/sync", { script: "mobile: activateApp", args: [{ [key]: id }] });
      return text3(`Brought ${id} to the foreground.`);
    },
    async device_terminate_app(args) {
      const { key, id } = appIdFor(args);
      const stopped = await wd("POST", "/execute/sync", { script: "mobile: terminateApp", args: [{ [key]: id }] });
      return text3(stopped === false ? `${id} was not running.` : `Stopped ${id}.`);
    },
    async device_logs(args) {
      const type = stringArg(args, "type", false) ?? (platform() === "ios" ? "syslog" : "logcat");
      const maxLines = numberArg(args, "maxLines", 1, 1e3, 200);
      const entries = await readLogs(type);
      const list2 = Array.isArray(entries) ? entries : [];
      const lines = list2.slice(-maxLines).map((entry) => {
        const at = typeof entry.timestamp === "number" ? new Date(entry.timestamp).toISOString() : "";
        return `${at} ${String(entry.level ?? "")} ${mask(String(entry.message ?? "")).slice(0, 500)}`.trim();
      });
      return text3(`${type}: ${list2.length} entr${list2.length === 1 ? "y" : "ies"} since the last read${list2.length > maxLines ? `, the last ${maxLines} follow` : ""}:
${lines.join("\n")}`);
    }
  };
  const handlers = {};
  for (const [name, tool2] of Object.entries(tools)) {
    handlers[name] = async (args) => {
      try {
        await session();
        return await withTimeout(tool2(args ?? {}), limits.callMs, `${name} did not finish within ${duration(limits.callMs)}`);
      } catch (error) {
        return failure(mask(error instanceof Error ? error.message : String(error)));
      }
    };
  }
  async function close(reason) {
    if (closing) return closing;
    closing = (async () => {
      ended = true;
      const live = appium && sessionId ? `${appium.url}/session/${sessionId}` : null;
      if (live) {
        await webdriver(live, "DELETE", void 0, limits.closeMs).catch((error) => {
          console.log(`[peeps] could not delete the device session: ${forLog(mask(String(error))).slice(0, 200)}`);
        });
      }
      stopping.abort();
      if (ready) await withTimeout(ready, CLOSE_STARTUP_WAIT_MS, "startup did not stop").catch(() => void 0);
      await appium?.stop().catch(() => void 0);
      if (ready) console.log(`[peeps] device session closed (${reason})`);
    })();
    return closing;
  }
  return {
    specs: DEVICE_TOOL_SPECS,
    handlers,
    start,
    close,
    info: () => ({ tools: DEVICE_TOOL_SPECS.map((t) => t.name) })
  };
}
async function defaultReadCapabilities(env, extraEnv) {
  return (await readAppiumCapabilities(env, wdioConfigPath(env), extraEnv)).capabilities;
}
function resolveAppiumBinary(from, pathEnv = process.env.PATH ?? "") {
  for (let dir = import_node_path29.default.resolve(from); ; dir = import_node_path29.default.dirname(dir)) {
    const candidate = import_node_path29.default.join(dir, "node_modules", ".bin", "appium");
    if ((0, import_node_fs13.existsSync)(candidate)) return candidate;
    if (import_node_path29.default.dirname(dir) === dir) break;
  }
  for (const dir of pathEnv.split(import_node_path29.default.delimiter)) {
    if (!dir) continue;
    const candidate = import_node_path29.default.join(dir, "appium");
    if ((0, import_node_fs13.existsSync)(candidate)) return candidate;
  }
  return null;
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = (0, import_node_net3.createServer)();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
var APPIUM_START_MS = 12e4;
async function startAppiumServer(env, signal, startMs = APPIUM_START_MS) {
  const bin = resolveAppiumBinary(env.workingDirectory);
  if (!bin) {
    throw new Error(
      "Appium is not installed where the job runs: add it to the working directory (npm i -D appium) and install your driver (npx appium driver install uiautomator2, or xcuitest) before the action runs"
    );
  }
  const port = await freePort();
  const logFile = import_node_path29.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os12.tmpdir)(), `peeps-appium-${port}.log`);
  const child = (0, import_node_child_process13.spawn)(
    bin,
    // `warn`: at its default (debug) and at info Appium logs every request
    // body, so the text device_type types would land in this file.
    [
      "--address",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-path",
      "/",
      "--log",
      logFile,
      "--log-level",
      "warn",
      "--log-no-colors",
      "--log-timestamp"
    ],
    { cwd: env.workingDirectory, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true }
  );
  let output = "";
  const keep = (chunk) => {
    output = (output + chunk.toString("utf8")).slice(-4e3);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  let exited = null;
  const exitedPromise = new Promise((resolve) => {
    child.on("exit", (code, sig) => {
      exited = String(code ?? sig);
      resolve();
    });
    child.on("error", (error) => {
      exited = error.message;
      resolve();
    });
  });
  const kill = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
      }
    }
  };
  let stopped = null;
  const stop = () => {
    stopped ??= (async () => {
      if (exited !== null) return;
      kill("SIGTERM");
      await Promise.race([exitedPromise, sleep5(2e3)]);
      if (exited === null) {
        kill("SIGKILL");
        await Promise.race([exitedPromise, sleep5(1e3)]);
      }
    })();
    return stopped;
  };
  signal.addEventListener("abort", () => void stop(), { once: true });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + startMs;
  for (; ; ) {
    if (signal.aborted) {
      await stop();
      throw new Error("stopped while Appium was starting");
    }
    if (exited !== null) throw new Error(`Appium exited before it was ready (${exited}):
${output.slice(-2e3)}`);
    try {
      const response = await fetch(`${url}/status`, { signal: AbortSignal.timeout(2e3) });
      if (response.ok) break;
    } catch {
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`Appium did not answer on port ${port} within ${Math.round(startMs / 1e3)} s:
${output.slice(-2e3)}`);
    }
    await sleep5(500);
  }
  console.log(`[peeps] Appium ${bin} listening on ${url}; log ${logFile}`);
  return { url, logFile, stop };
}

// src/agent.ts
var execFileAsync4 = (0, import_node_util7.promisify)(import_node_child_process14.execFile);
function frameworkOf(env) {
  try {
    return resolveFramework(env);
  } catch (error) {
    return `unknown (${error instanceof Error ? error.message : String(error)})`;
  }
}
async function runAgent(env, peeps, options = {}) {
  if (!env.sessionId) throw new Error("`session-id` is required in agent mode (Peeps passes it)");
  const server = createToolServer(env);
  let jobRedact = makeRedactor(process.env);
  const framework = frameworkOf(env);
  let device = null;
  if (env.deviceTools) {
    if (framework === "appium") {
      device = createDeviceTools(env, { redact: (text4) => jobRedact(text4), deps: options.deviceDeps });
    } else {
      console.log(`[peeps] device-tools is for Appium suites; this one is ${framework}, so no device tools are offered`);
    }
  }
  let secrets = [];
  let testVars = {};
  let campaign = null;
  if (process.env.PEEPS_CAMPAIGN === "1" && framework === "playwright") {
    campaign = createCampaignTools(env, {
      redact: (text4) => jobRedact(text4),
      redactSource: server.redactSource,
      addSecrets: (values) => {
        secrets = [...secrets, ...values];
        jobRedact = makeRedactor(process.env, secrets);
        server.addSecrets(values);
      },
      secrets: () => secrets,
      hookAt: server.hookAt,
      testEnv: () => testVars
    });
  }
  const specs2 = [...server.specs, ...device?.specs ?? [], ...campaign?.specs ?? []];
  const handlers = { ...server.handlers, ...device?.handlers ?? {} };
  const attach = await setupCall(
    peeps,
    `/api/v1/bridge/sessions/${env.sessionId}/attach`,
    {
      tools: specs2,
      runnerInfo: {
        ...await runnerInfoFor(env),
        framework,
        ...device ? { deviceTools: device.info() } : {},
        ...campaign ? { campaign: { protocol: 1, edgeHash: EDGE_HASH } } : {}
      }
    }
  );
  const expiresAt = new Date(attach.expiresAt).getTime();
  console.log(`[peeps] agent session ${attach.sessionId} (${attach.kind}) attached; ${specs2.length} tools; cap ${attach.expiresAt}`);
  if (attach.kind === "campaign") Object.assign(handlers, NOT_IN_A_CAMPAIGN, campaign?.handlers);
  const handed = attachEnvironment(attach.environment);
  const environment = planEnvironmentVariables(handed, process.env);
  if (environment.log) console.log(environment.log);
  secrets = await exportAgentVariables(env, peeps, { handed: handed !== null });
  jobRedact = makeRedactor(process.env, secrets);
  server.addSecrets(secrets);
  server.setTestEnv(environment.vars);
  testVars = environment.vars;
  const host = device;
  const onSignal = (signal) => {
    console.log(`[peeps] ${signal}: stopping what the session started`);
    void Promise.allSettled([stopForSignal(host, signal), campaign?.close()]).finally(() => process.exit(signal === "SIGINT" ? 130 : 143));
  };
  const handleSignals = options.handleSignals !== false;
  if (handleSignals) {
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
  }
  host?.start(environment.vars);
  try {
    await serve(env, peeps, handlers, expiresAt, hideEnvironmentUrls(environment.vars));
  } finally {
    if (handleSignals) {
      process.off("SIGTERM", onSignal);
      process.off("SIGINT", onSignal);
    }
    await campaign?.close();
    await host?.close("agent session over");
  }
}
var NOT_IN_A_CAMPAIGN = Object.fromEntries(
  ["run_tests", "git_commit_push"].map((tool2) => [
    tool2,
    async () => {
      throw new ToolError(`${tool2} is not available in a campaign's session`);
    }
  ])
);
async function stopForSignal(device, signal) {
  await Promise.allSettled([stopAppiumRuns(), device?.close(signal)]);
}
async function serve(env, peeps, handlers, expiresAt, forLog) {
  let transportErrors = 0;
  let handled = 0;
  for (; ; ) {
    if (Date.now() > expiresAt) {
      console.log("[peeps] session cap reached; leaving");
      return;
    }
    let call;
    try {
      call = await peeps.getOrNull(`/api/v1/bridge/sessions/${env.sessionId}/calls?wait=25`).then((r) => r?.call ?? null);
      transportErrors = 0;
    } catch (error) {
      const message = String(error);
      if (message.includes("\u2192 410")) {
        console.log(`[peeps] session ended by Peeps after ${handled} call(s)`);
        return;
      }
      transportErrors += 1;
      console.log(`[peeps] poll failed (${transportErrors}): ${message.slice(0, 200)}`);
      if (transportErrors >= 8) throw new Error("lost contact with Peeps");
      await new Promise((r) => setTimeout(r, 2e3 * transportErrors));
      continue;
    }
    if (!call) continue;
    const started = Date.now();
    const handler = handlers[call.tool];
    let outcome;
    if (!handler) {
      outcome = { ok: false, error: `unknown tool ${call.tool}` };
    } else {
      try {
        outcome = { ok: true, result: await handler(call.args) };
      } catch (error) {
        outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    handled += 1;
    console.log(
      `[peeps] #${call.seq} ${call.tool}(${summarizeArgs(call.args)}) \u2192 ${describeOutcome(outcome, forLog)} in ${Date.now() - started} ms`
    );
    try {
      await peeps.post(`/api/v1/bridge/sessions/${env.sessionId}/calls/${call.id}/result`, outcome);
    } catch (error) {
      console.log(`[peeps] could not deliver result for #${call.seq}: ${String(error).slice(0, 200)}`);
    }
  }
}
function attachEnvironment(value) {
  if (value === void 0 || value === null) return null;
  const { name, baseUrl } = value;
  if (typeof name === "string" && name && !name.includes("\0") && (baseUrl === null || typeof baseUrl === "string" && !baseUrl.includes("\0"))) {
    return { name, baseUrl };
  }
  throw new Error("Peeps named an environment this action cannot read; stopping before any test runs");
}
async function runnerInfoFor(env) {
  const info = {
    workingDirectory: env.workingDirectory,
    configPath: env.configPath,
    node: process.version,
    sha: env.sha,
    ref: env.ref,
    actionVersion: ACTION_VERSION,
    // What this runner's tools can do beyond the basics, so Peeps need not
    // infer it from the version. `commit_paths`: git_commit_push takes
    // `paths` and commits only those files (PQA-2695). On a Playwright job,
    // `result_files`: each run_tests result's `file` is the repo-relative spec
    // it came from (PQA-2733); `error_context`: a failed one carries
    // Playwright's error-context.md as `errorContext` (PQA-2737). `environment`:
    // run_tests applies the environment the attach answer names (PQA-3033),
    // as do Appium's run_tests and the device session's capabilities.
    capabilities: ["commit_paths", "environment", ...playwrightJob(env) ? ["result_files", "error_context"] : []]
  };
  try {
    const { stdout } = await execFileAsync4(
      "git",
      ["-c", `safe.directory=${env.workspace}`, "rev-parse", "--show-toplevel", "HEAD"],
      { cwd: env.workspace }
    );
    const [toplevel = "", sha = ""] = stdout.trim().split("\n");
    const [realTop, realWorkspace] = await Promise.all([(0, import_promises24.realpath)(toplevel), (0, import_promises24.realpath)(env.workspace)]);
    if (realTop === realWorkspace && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) info.checkoutSha = sha;
  } catch {
  }
  return info;
}
function describeOutcome(outcome, forLog = (text4) => text4) {
  if (!outcome.ok) return `error: ${forLog(outcome.error).slice(0, 120)}`;
  const result = outcome.result;
  if (result?.isError === true) {
    const first = result.content?.find((part) => part.type === "text")?.text;
    return `error: ${forLog(String(first ?? "")).slice(0, 120)}`;
  }
  return "ok";
}
function summarizeArgs(args) {
  return Object.entries(args).filter(([k]) => k !== "token" && k !== "content" && k !== "patch" && k !== "text" && k !== "overlay").map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 60)}`).join(", ");
}
function playwrightJob(env) {
  try {
    return resolveFramework(env) === "playwright";
  } catch {
    return false;
  }
}

// src/attach.ts
var import_node_crypto14 = require("node:crypto");
var import_promises25 = require("node:fs/promises");
var import_node_os13 = require("node:os");
var import_node_path30 = __toESM(require("node:path"));
var import_node_url4 = require("node:url");

// src/chromium-env.ts
var CHROMIUM_ENV_VAR = "FC_FONTATIONS";
function presetChromiumEnv(env) {
  env[CHROMIUM_ENV_VAR] ??= "1";
}

// src/attach.ts
var ATTACH_STATE_FILE = "state.json";
var CONFIG_RECORD = "config-path";
async function exportVariables(vars) {
  const file = process.env.GITHUB_ENV;
  const lines = Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  if (!file) {
    console.log(`[peeps] GITHUB_ENV is not set; export these yourself:
${lines}`);
    return;
  }
  await (0, import_promises25.appendFile)(file, lines);
}
function attachConfigSource(input2) {
  const load = !input2.original ? "const loaded = {};" : input2.esm ? `import * as loaded from ${JSON.stringify((0, import_node_url4.pathToFileURL)(input2.original).href)};` : `const loaded = await require(${JSON.stringify(input2.original)});`;
  const body = `
const config = await (loaded && typeof loaded === "object" && "default" in loaded ? loaded.default : loaded);
if (!config || typeof config !== "object") throw new Error("Playwright config must export a single object");
const reporters = config.reporter === undefined
  ? [[process.env.CI ? "dot" : "list"]]
  : typeof config.reporter === "string"
    ? [[config.reporter]]
    : config.reporter;
const withPeeps = {
  ...config,
  reporter: [...reporters, [${JSON.stringify(input2.reporterPath)}, { attachDir: ${JSON.stringify(input2.stateDir)} }]],
};
`;
  return input2.esm ? `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
${load}
${body}
export default withPeeps;
` : `module.exports = (async () => {
${load}
${body}
return { default: withPeeps };
})();
`;
}
async function runAttachStart(env) {
  const stateDir = import_node_path30.default.join(process.env.RUNNER_TEMP ?? (0, import_node_os13.tmpdir)(), `peeps-attach-${(0, import_node_crypto14.randomUUID)()}`);
  await (0, import_promises25.mkdir)(stateDir, { recursive: true, mode: 448 });
  const { dir, file } = await configLocation(env);
  const esm = file ? await isModule(file) : false;
  const configPath = import_node_path30.default.join(dir, `.peeps-attach-${(0, import_node_crypto14.randomUUID)()}.config.${esm ? "mjs" : "cjs"}`);
  const reporterPath = import_node_path30.default.join(__dirname, "reporter.js");
  try {
    await (0, import_promises25.writeFile)(configPath, attachConfigSource({ original: file, esm, reporterPath, stateDir }), {
      flag: "wx",
      mode: 384
    });
  } catch (error) {
    if (error.code !== "EEXIST") await (0, import_promises25.unlink)(configPath).catch(() => {
    });
    throw error;
  }
  await (0, import_promises25.writeFile)(import_node_path30.default.join(stateDir, CONFIG_RECORD), configPath, { mode: 384 });
  await exportVariables({
    PEEPS_ATTACH_CONFIG: configPath,
    PEEPS_ATTACH_DIR: stateDir,
    PEEPS_API_URL: env.peepsUrl,
    // Their step starts the browser, so it needs main.ts's preset too. Any other value is
    // the job's own, which that step already has.
    ...process.env[CHROMIUM_ENV_VAR] === "1" ? { [CHROMIUM_ENV_VAR]: "1" } : {}
  });
  console.log(`[peeps] attach: the run reports to Peeps when Playwright is given --config ${configPath}`);
}
async function runAttachFinish(env, peeps) {
  const stateDir = process.env.PEEPS_ATTACH_DIR;
  if (!stateDir) {
    console.log("[peeps] attach: no PEEPS_ATTACH_DIR (attach-start did not run); nothing to finish");
    return;
  }
  const configPath = await (0, import_promises25.readFile)(import_node_path30.default.join(stateDir, CONFIG_RECORD), "utf8").catch(() => null);
  if (configPath) await (0, import_promises25.unlink)(configPath).catch(() => {
  });
  const raw = await (0, import_promises25.readFile)(import_node_path30.default.join(stateDir, ATTACH_STATE_FILE), "utf8").catch(() => null);
  if (!raw) {
    console.log("[peeps] attach: the run planned nothing with Peeps (no tests ran, or Peeps was unreachable)");
    return;
  }
  const state = JSON.parse(raw);
  const closing = new Closing(peeps, { peepsUrl: env.peepsUrl, dir: import_node_path30.default.join(stateDir, UNDELIVERED_DIR) });
  const uploadDir = state.reportDir && await maskedCopy(state.reportDir);
  for (const b of state.batches) {
    let reportUploaded = false;
    if (uploadDir) {
      try {
        const uploaded = await uploadReport(peeps, b.batchId, uploadDir);
        reportUploaded = uploaded > 0;
        console.log(`[peeps] uploaded ${uploaded} report file(s) for batch ${b.batchNumber}`);
      } catch (error) {
        console.log(`[peeps] report upload failed for batch ${b.batchId}: ${String(error)}`);
      }
    }
    try {
      await closing.complete(b.batchId, { reportUploaded });
    } catch (error) {
      console.log(`[peeps] could not complete batch ${b.batchId}: ${describeError(error)}`);
    }
  }
}
var ATTACH_START_DEADLINE_MS = 6e4;
var ATTACH_FINISH_DEADLINE_MS = 8 * 6e4;
async function runAttachStep(step, deadlineMs) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`gave up after ${deadlineMs / 1e3}s without an answer from Peeps`)), deadlineMs);
  });
  try {
    await Promise.race([step(), expired]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`::warning::Peeps could not report this run: ${message}`);
  } finally {
    clearTimeout(timer);
  }
}

// src/browser-check.ts
var import_node_child_process15 = require("node:child_process");
var import_node_fs14 = require("node:fs");
var import_node_util8 = require("node:util");
var execFileAsync5 = (0, import_node_util8.promisify)(import_node_child_process15.execFile);
var PROBE = `
const { createRequire } = require("node:module");
const path = require("node:path");
const from = (file) => createRequire(file);
const here = path.join(process.cwd(), "noop.js");
let pkg;
try {
  pkg = from(here).resolve("playwright-core/package.json");
} catch {
  const test = from(here).resolve("@playwright/test/package.json");
  const pw = from(test).resolve("playwright/package.json");
  pkg = from(pw).resolve("playwright-core/package.json");
}
const core = require(path.dirname(pkg));
const browsers = [];
for (const name of ["chromium", "firefox", "webkit"]) {
  try { browsers.push({ name, executablePath: core[name].executablePath() }); } catch {}
}
process.stdout.write(JSON.stringify({ version: require(pkg).version, browsers }));
`;
async function probePlaywright(workingDirectory, env = process.env) {
  try {
    const { stdout } = await execFileAsync5(process.execPath, ["-e", PROBE], {
      cwd: workingDirectory,
      env,
      timeout: 2e4
    });
    const parsed = JSON.parse(stdout);
    return typeof parsed.version === "string" && Array.isArray(parsed.browsers) ? parsed : null;
  } catch {
    return null;
  }
}
var BROWSER_DIR = /^(chromium|chromium_headless_shell|firefox|webkit)-\d+$/;
function installOf(executablePath) {
  const parts = executablePath.split(/[\\/]/);
  const at = parts.findIndex((p) => BROWSER_DIR.test(p));
  if (at < 0) return null;
  return { root: parts.slice(0, at).join("/") || "/", dir: parts[at] };
}
function listDir(dir) {
  try {
    return (0, import_node_fs14.readdirSync)(dir);
  } catch {
    return [];
  }
}
function missingBrowsersMessage(probe, fs2) {
  if (probe.browsers.length === 0) return null;
  const list2 = fs2.list ?? listDir;
  const installs = probe.browsers.map((b) => ({ ...b, install: installOf(b.executablePath) }));
  for (const b of installs) {
    if (fs2.exists(b.executablePath)) return null;
    if (b.name === "chromium" && b.install) {
      const shell2 = b.install.dir.replace(/^chromium-/, "chromium_headless_shell-");
      if (fs2.exists(`${b.install.root}/${shell2}`)) return null;
    }
  }
  const expected = installs.map((b) => b.install?.dir ?? b.name).join(", ");
  const root = installs.find((b) => b.install)?.install?.root;
  const found = root ? list2(root).filter((d) => BROWSER_DIR.test(d)).sort() : [];
  const where = root ? found.length > 0 ? ` ${root} has ${found.join(", ")}.` : ` ${root} has no Playwright browsers.` : "";
  return `Playwright ${probe.version} is installed, but none of its browsers (${expected}) are on this runner.${where} Run the job in mcr.microsoft.com/playwright:v${probe.version}-jammy, the image for your @playwright/test version, or add \`npx playwright install --with-deps\` before the Peeps step. If your Playwright config launches a browser channel such as Chrome, you can ignore this.`;
}
async function warnIfBrowsersMissing(workingDirectory, platform) {
  const probe = await probePlaywright(workingDirectory);
  if (!probe) return;
  const message = missingBrowsersMessage(probe, { exists: import_node_fs14.existsSync });
  if (!message) return;
  console.log(platform === "github" ? `::warning title=Playwright browsers missing::${message}` : `[peeps] warning: ${message}`);
}

// src/preview.ts
var import_node_child_process16 = require("node:child_process");
var import_node_fs15 = require("node:fs");
var GITHUB_TOKEN_INPUT = "INPUT_GITHUB-TOKEN";
function takeGithubToken(env) {
  const token = env[GITHUB_TOKEN_INPUT]?.trim() || null;
  delete env[GITHUB_TOKEN_INPUT];
  return token;
}
function readPreviewRequest(env, githubToken) {
  const provider = env["INPUT_PREVIEW"]?.trim().toLowerCase();
  if (!provider) return null;
  if (provider !== "vercel") throw new Error(`preview: "${nameForLog(provider)}" is not supported (supported: vercel)`);
  if (env.GITHUB_EVENT_NAME === "pull_request_target") {
    throw new Error(
      "preview: vercel does not run on pull_request_target: that event has the base repository's secrets, and a fork's preview runs the fork's code. Use pull_request."
    );
  }
  if (env.GITHUB_EVENT_NAME !== "pull_request") return null;
  const repository = githubRepository(env);
  const head = pullRequestHead(env.GITHUB_EVENT_PATH);
  if (!head || !repository) throw new Error("preview: vercel needs a pull_request event with a head commit");
  if (head.repository && head.repository.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(
      `preview: vercel tests previews of this repository's own branches; this pull request comes from ${nameForLog(head.repository)}.`
    );
  }
  if (!githubToken) throw new Error("preview: vercel needs the github-token input (it defaults to the job's GITHUB_TOKEN)");
  const timeoutS = Number(env["INPUT_PREVIEW-TIMEOUT"]?.trim() || "600");
  if (!Number.isFinite(timeoutS) || timeoutS <= 0) throw new Error("preview-timeout must be a positive number of seconds");
  return {
    provider: "vercel",
    repository,
    sha: head.sha,
    token: githubToken,
    timeoutMs: timeoutS * 1e3,
    apiUrl: (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, ""),
    project: env["INPUT_PREVIEW-PROJECT"]?.trim() || null
  };
}
function pullRequestHead(eventPath) {
  if (!eventPath) return null;
  try {
    const payload = JSON.parse((0, import_node_fs15.readFileSync)(eventPath, "utf8"));
    const head = payload.pull_request?.head;
    const sha = head?.sha;
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) return null;
    const repository = head?.repo?.full_name;
    return { sha, repository: typeof repository === "string" ? repository : null };
  } catch {
    return null;
  }
}
var VERCEL_BOT = "vercel[bot]";
var PREVIEW_PREFIX = "Preview \u2013 ";
function isVercelContextFor(context, project) {
  if (project === null) return context === "Vercel" || context.startsWith("Vercel \u2013 ");
  return context === `Vercel \u2013 ${project}`;
}
function latestPerContext(statuses) {
  const seen = /* @__PURE__ */ new Set();
  return statuses.filter((s2) => seen.has(s2.context) ? false : (seen.add(s2.context), true));
}
function previewProject(d) {
  if (d.creator?.login !== VERCEL_BOT) return null;
  if (d.environment === "Preview") return "";
  return d.environment.startsWith(PREVIEW_PREFIX) ? d.environment.slice(PREVIEW_PREFIX.length) : null;
}
function previewUrl(raw) {
  if (!raw || raw.includes("@")) return null;
  try {
    return new URL(raw).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}
function verdictOf(statuses) {
  const latest = statuses[0];
  if (!latest) return { kind: "pending" };
  const success = latest.state === "success" || latest.state === "inactive" ? statuses.find((s2) => s2.state === "success") : void 0;
  if (success) {
    const raw = success.environment_url || success.target_url;
    const url = previewUrl(raw);
    return url ? { kind: "ready", url } : { kind: "failed", detail: `has no https URL to test: ${urlForLog(raw ?? "")}` };
  }
  if (latest.state === "failure" || latest.state === "error") {
    return { kind: "failed", detail: `failed: ${urlForLog(latest.target_url ?? "")}` };
  }
  return { kind: "pending" };
}
async function waitForVercelPreview(request, deps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const sleep6 = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 1e4;
  const short = request.sha.slice(0, 7);
  const github = async (path31) => {
    const res = await doFetch(`${request.apiUrl}/repos/${request.repository}${path31}`, {
      headers: {
        authorization: `Bearer ${request.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28"
      }
    });
    if ((res.status === 403 || res.status === 429) && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after"))) {
      throw new Error(`GitHub's API rate limit ran out while waiting for the Vercel preview of ${short}`);
    }
    if (res.status === 403 || res.status === 404) {
      throw new Error(
        `GitHub refused ${path31} (${res.status}). Give the job \`deployments: read\` and \`statuses: read\` in its permissions.`
      );
    }
    if (!res.ok) throw new Error(`GitHub ${path31}: ${res.status} ${nameForLog((await res.text()).slice(0, 300))}`);
    return await res.json();
  };
  const deadline = now() + request.timeoutMs;
  for (; ; ) {
    const all = await github(`/deployments?sha=${request.sha}&per_page=100`);
    const previews = all.map((d) => ({ d, project: previewProject(d) })).filter((p) => p.project !== null);
    const projects = [...new Set(previews.map((p) => p.project))];
    if (request.project === null && projects.length > 1) {
      throw new Error(
        `This commit has Vercel previews of ${projects.length} projects (${projects.map((p) => nameForLog(p) || "Preview").join(", ")}). Name the one to test with preview-project.`
      );
    }
    const candidates = previews.filter((p) => request.project === null || p.project === request.project).sort((a, b) => b.d.id - a.d.id);
    const failures = [];
    for (const { d } of candidates) {
      const verdict = verdictOf(await github(`/deployments/${d.id}/statuses?per_page=20`));
      if (verdict.kind === "ready") {
        if (request.project === null) {
          const statuses = latestPerContext(
            await github(`/commits/${request.sha}/statuses?per_page=100`)
          );
          const own = previewProject(d);
          const building = statuses.filter(
            (s2) => s2.state === "pending" && isVercelContextFor(s2.context, null) && s2.context !== (own ? `Vercel \u2013 ${own}` : "Vercel")
          );
          if (building.length > 0) {
            throw new Error(
              `This commit has Vercel previews of more than one project (${[own || "Preview", ...building.map((s2) => s2.context)].map((c) => nameForLog(c)).join(", ")}). Name the one to test with preview-project.`
            );
          }
        }
        return verdict.url;
      }
      if (verdict.kind === "pending") {
        failures.length = 0;
        break;
      }
      failures.push(`${nameForLog(d.environment)} deployment of ${short} ${verdict.detail}`);
    }
    if (candidates.length > 0 && failures.length === candidates.length) {
      throw new Error(`Vercel's ${failures[0]}`);
    }
    if (candidates.length === 0) {
      const statuses = await github(`/commits/${request.sha}/statuses?per_page=100`);
      const vercelStatuses = latestPerContext(statuses).filter((s2) => isVercelContextFor(s2.context, request.project));
      const onlyOtherEnvironments = all.some(
        (d) => d.creator?.login === VERCEL_BOT && (request.project === null || d.environment.endsWith(` \u2013 ${request.project}`))
      );
      if (!onlyOtherEnvironments && vercelStatuses.some((s2) => s2.state === "success")) {
        throw new Error(
          `Vercel deployed ${short} but recorded no GitHub deployment${request.project ? ` for ${nameForLog(request.project)}` : ""}, so there is no preview URL to test. Turn on "deployment_status Events" in the Vercel project (Settings > Git) and push again.`
        );
      }
      if (deps.onlyIfDeploying && (onlyOtherEnvironments || !vercelStatuses.some((s2) => s2.state === "pending"))) {
        throw new Error(`Vercel is not deploying a preview of ${short}`);
      }
    }
    if (now() >= deadline) {
      const others = request.project && projects.length > 0 ? ` This commit has previews of: ${projects.map((p) => nameForLog(p) || "Preview").join(", ")}; check preview-project.` : "";
      throw new Error(`No successful Vercel preview of ${short}${request.project ? ` for ${nameForLog(request.project)}` : ""} after ${Math.round(request.timeoutMs / 1e3)}s.${others}`);
    }
    await sleep6(pollMs);
  }
}
async function previewBaseUrl(mode, env, githubToken, deps = {}, log = console.log) {
  if (mode !== "report" || env.BASE_URL) return null;
  const request = readPreviewRequest(env, githubToken);
  if (!request) return null;
  log(`[peeps] waiting for the Vercel preview of ${request.sha.slice(0, 7)}`);
  const url = await waitForVercelPreview(request, deps);
  log(`[peeps] BASE_URL ${urlForLog(url)} (Vercel preview of ${request.sha.slice(0, 7)})`);
  return url;
}
var PREVIEW_URL_VAR = "PEEPS_PREVIEW_URL";
async function dispatchedPreviewUrl(mode, env, githubToken, checkedOutSha, deps = {}, log = console.log) {
  if (mode !== "run" && mode !== "agent" || env.BASE_URL) return null;
  if (env["INPUT_PREVIEW"]?.trim().toLowerCase() !== "vercel") return null;
  const repository = githubRepository(env);
  if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" || !githubToken || !repository) return null;
  const sha = checkedOutSha();
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
    log("[peeps] preview: vercel could not read the checked-out commit (git rev-parse HEAD), so no preview is looked up");
    return null;
  }
  const short = sha.slice(0, 7);
  const timeoutS = Number(env["INPUT_PREVIEW-TIMEOUT"]?.trim() || "600");
  const validTimeout = Number.isFinite(timeoutS) && timeoutS > 0;
  if (!validTimeout) log("[peeps] preview-timeout must be a positive number of seconds; waiting up to 600");
  try {
    const url = await waitForVercelPreview(
      {
        provider: "vercel",
        repository,
        sha,
        token: githubToken,
        timeoutMs: (validTimeout ? timeoutS : 600) * 1e3,
        apiUrl: (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, ""),
        project: env["INPUT_PREVIEW-PROJECT"]?.trim() || null
      },
      { ...deps, onlyIfDeploying: true }
    );
    log(`[peeps] Vercel preview of ${short}: ${urlForLog(url)} (used when Peeps sends no BASE_URL)`);
    return url;
  } catch (error) {
    log(`[peeps] no Vercel preview of ${short} to test: ${nameForLog(error instanceof Error ? error.message : String(error))}`);
    return null;
  }
}
function headSha(cwd) {
  try {
    return (0, import_node_child_process16.execFileSync)("git", ["-c", `safe.directory=${cwd}`, "rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return null;
  }
}

// src/main.ts
function onDefaultBranch(env) {
  if (env.defaultBranch) return env.ref === `refs/heads/${env.defaultBranch}`;
  return env.ref === "refs/heads/main" || env.ref === "refs/heads/master";
}
async function main() {
  const githubToken = takeGithubToken(process.env);
  const matrixLeg = takeMatrixLeg(process.env);
  presetChromiumEnv(process.env);
  const requested = resolveMode(process.env).trim();
  const attach = (process.env["INPUT_MODE"] ?? process.env.PEEPS_MODE ?? "").trim();
  if (attach === "attach-start" || attach === "attach-finish") {
    const deadline = Number(process.env.PEEPS_ATTACH_DEADLINE_MS) || (attach === "attach-start" ? ATTACH_START_DEADLINE_MS : ATTACH_FINISH_DEADLINE_MS);
    await runAttachStep(async () => {
      const env2 = readRunnerEnv();
      if (attach === "attach-start") await runAttachStart(env2);
      else await runAttachFinish(env2, new PeepsClient(env2));
    }, deadline);
    process.exit(0);
  }
  if (requested === "load") {
    console.error("::error::Load testing isn't available for this repository yet.");
    process.exit(1);
  }
  const env = readRunnerEnv();
  const peeps = new PeepsClient(env);
  const mode = env.mode === "ci" ? "report" : env.mode;
  console.log(
    `[peeps] mode=${mode} repo=${env.repository ?? "?"} sha=${env.sha?.slice(0, 7) ?? "?"} ref=${env.ref ?? "?"} peeps=${env.peepsUrl}`
  );
  if (mode === "run") env.sharedSecrets = await exportDispatchedVariables(env, peeps);
  if (mode === "report") env.sharedSecrets = await exportWorkflowVariables(env, peeps);
  const previewUrl2 = await previewBaseUrl(mode, process.env, githubToken);
  if (previewUrl2) process.env.BASE_URL = previewUrl2;
  const dispatched = await dispatchedPreviewUrl(mode, process.env, githubToken, () => headSha(env.workspace));
  if (dispatched) process.env[PREVIEW_URL_VAR] = dispatched;
  const framework = mode === "agent" ? "playwright" : resolveFramework(env);
  if (framework === "pytest" || framework === "appium") {
    console.log(`[peeps] framework=${framework}`);
    const path31 = framework === "pytest" ? { inventory: runPytestInventory, report: runPytestReport, run: runPytestDispatched } : { inventory: runAppiumInventory, report: runAppiumReport, run: runAppiumDispatched };
    switch (mode) {
      case "inventory":
        await path31.inventory(env, peeps);
        return;
      case "report":
        if (onDefaultBranch(env)) {
          await path31.inventory(env, peeps).catch(
            (error) => console.log(`[peeps] inventory skipped: ${String(error)}`)
          );
        }
        await path31.report(env, peeps);
        return;
      case "run":
        await path31.run(env, peeps);
        return;
      default:
        throw new Error(`unknown mode ${mode}`);
    }
  }
  const agentFramework = mode === "agent" ? resolveFramework(env) : null;
  if (mode !== "inventory" && agentFramework !== "pytest" && agentFramework !== "appium") {
    await warnIfBrowsersMissing(env.workingDirectory, env.platform);
  }
  switch (mode) {
    case "inventory":
      await runInventory(env, peeps);
      return;
    case "report":
      if (onDefaultBranch(env)) {
        await runInventory(env, peeps).catch(
          (error) => console.log(`[peeps] inventory skipped: ${String(error)}`)
        );
      }
      await runReport(env, peeps, { matrixLeg });
      return;
    case "run":
      await runDispatched(env, peeps);
      return;
    case "agent":
      await runAgent(env, peeps);
      return;
    default:
      throw new Error(`unknown mode ${mode}`);
  }
}
main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`::error::${message}`);
  process.exit(1);
});
