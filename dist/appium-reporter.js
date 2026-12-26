"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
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
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/appium-reporter.ts
var appium_reporter_exports = {};
__export(appium_reporter_exports, {
  DATA_EXTENSIONS: () => DATA_EXTENSIONS,
  MAX_ATTACHMENT_BYTES: () => MAX_ATTACHMENT_BYTES,
  MAX_VIDEO_BYTES: () => MAX_VIDEO_BYTES,
  PeepsAppiumReporter: () => PeepsAppiumReporter,
  TITLE_PATH_SEPARATOR: () => TITLE_PATH_SEPARATOR,
  captureEvidence: () => captureEvidence,
  evidenceFileName: () => evidenceFileName,
  failureEvidence: () => failureEvidence,
  identityKey: () => identityKey,
  localRunId: () => localRunId,
  mochaHooks: () => mochaHooks,
  pageSourceExtension: () => pageSourceExtension,
  peepsAfterHook: () => peepsAfterHook,
  peepsAfterTest: () => peepsAfterTest,
  peepsBeforeHook: () => peepsBeforeHook,
  peepsBeforeTest: () => peepsBeforeTest,
  recordingOptions: () => recordingOptions,
  repoRelative: () => repoRelative,
  resetForTests: () => resetForTests,
  setVideoToolsForTests: () => setVideoToolsForTests,
  videoFrameOffsets: () => videoFrameOffsets,
  withPeeps: () => withPeeps
});
module.exports = __toCommonJS(appium_reporter_exports);
var import_node_child_process = require("node:child_process");
var import_node_crypto = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_path2 = __toESM(require("node:path"));
var import_node_url = require("node:url");

// src/delivery.ts
var import_node_fs = require("node:fs");
var import_node_path = __toESM(require("node:path"));
var TRIES = 3;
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
var EventDelivery = class {
  constructor(peepsUrl, undeliveredDir) {
    this.peepsUrl = peepsUrl;
    this.undeliveredDir = undeliveredDir;
  }
  /** Sent and not yet answered for: neither delivered, refused nor kept. */
  inFlight = /* @__PURE__ */ new Set();
  /** Each run's latest request. Its next one waits for it: a `run_end` that overtook its `test_end` would settle the run without it. */
  latest = /* @__PURE__ */ new Map();
  get idle() {
    return this.inFlight.size === 0;
  }
  /** Never rejects: a result that can't be sent is kept, or said to be lost. */
  send(batch) {
    this.inFlight.add(batch);
    const sending = (this.latest.get(batch.runId) ?? Promise.resolve()).then(() => this.deliver(batch));
    this.latest.set(batch.runId, sending);
    return sending;
  }
  async deliver(batch) {
    const marker = this.keptMarker(batch.runId);
    if (marker && (0, import_node_fs.existsSync)(marker) && this.inFlight.has(batch)) {
      this.keep(batch, "earlier events of this run are waiting");
      return;
    }
    let failure;
    for (let attempt = 1; attempt <= TRIES && this.inFlight.has(batch); attempt++) {
      try {
        await postEvents(this.peepsUrl, batch);
        this.inFlight.delete(batch);
        return;
      } catch (error) {
        failure = error;
      }
      if (attempt < TRIES) await new Promise((r) => setTimeout(r, 1e3 * attempt));
    }
    if (this.inFlight.has(batch)) this.keep(batch, describeError(failure));
  }
  /** The process is about to end: keep what no answer came for. */
  keepInFlight(why) {
    for (const batch of [...this.inFlight]) this.keep(batch, why);
  }
  /**
   * Exists once a run has kept events: its later ones are kept behind them. A file, because
   * WebdriverIO runs a spec file's retry in a new process.
   */
  keptMarker(runId) {
    return this.undeliveredDir && import_node_path.default.join(this.undeliveredDir, `kept-${runId}`);
  }
  keep(batch, why) {
    try {
      if (!this.undeliveredDir) throw new Error("nowhere to keep them");
      (0, import_node_fs.mkdirSync)(this.undeliveredDir, { recursive: true, mode: 448 });
      const { runId, credential, events } = batch;
      (0, import_node_fs.appendFileSync)(import_node_path.default.join(this.undeliveredDir, `events-${process.pid}.jsonl`), `${JSON.stringify({ runId, credential, events })}
`, { mode: 384 });
      (0, import_node_fs.writeFileSync)(this.keptMarker(runId), "", { mode: 384 });
      console.log(`[peeps] events for ${batch.runId} not delivered yet, sending them again when the run is over: ${why}`);
    } catch (error) {
      console.log(`[peeps] events for ${batch.runId} failed: ${why}; not kept: ${String(error)}`);
    }
    this.inFlight.delete(batch);
  }
};

// src/appium-reporter.ts
var TITLE_PATH_SEPARATOR = " \u203A ";
function localRunId(relPath, titlePath) {
  return `local-${(0, import_node_crypto.createHash)("sha1").update(`${relPath}
${titlePath}`).digest("hex").slice(0, 16)}`;
}
function repoRelative(workspace, abs) {
  const attempt = (root, file) => {
    const rel = import_node_path2.default.relative(root, file).split(import_node_path2.default.sep).join("/");
    return rel === "" || rel === ".." || rel.startsWith("../") || import_node_path2.default.isAbsolute(rel) ? null : rel;
  };
  const direct = attempt(workspace, abs);
  if (direct !== null) return direct;
  try {
    return attempt((0, import_node_fs2.realpathSync)(workspace), (0, import_node_fs2.realpathSync)(abs));
  } catch {
    return null;
  }
}
function identityKey(test) {
  return `${test.path}
${test.titlePath}`;
}
function workerId() {
  return process.env.WDIO_WORKER_ID || `pid-${process.pid}`;
}
var fileSafe = (value) => value.replace(/[^A-Za-z0-9._-]/g, "_");
var Plan = class {
  constructor(file, claimsDir = null) {
    this.file = file;
    this.claimsDir = claimsDir;
    for (const run2 of file.runs) {
      const key = identityKey(run2);
      if (!this.entries.has(key)) this.entries.set(key, run2);
    }
    this.alsoRun = new Set((file.alsoRun ?? []).map(identityKey));
  }
  entries = /* @__PURE__ */ new Map();
  alsoRun;
  /** Whether a test with no run of its own still runs (`AppiumPlanFile.alsoRun`). */
  runsUnreported(file, titles) {
    if (!file || this.alsoRun.size === 0) return false;
    const rel = repoRelative(this.file.workspace, file.startsWith("file://") ? (0, import_node_url.fileURLToPath)(file) : file);
    return rel !== null && this.alsoRun.has(identityKey({ path: rel, titlePath: titles.join(TITLE_PATH_SEPARATOR) }));
  }
  /**
   * Claim `runId` for `worker` by creating its owner file exclusively, so
   * exactly one worker reports each run however many capabilities run its
   * test; a later attempt of the same worker (a specFileRetries retry keeps
   * its cid) continues it. Without a usable claims directory, every worker
   * reports, as before.
   */
  claim(runId, worker) {
    if (!this.claimsDir) return { state: "new" };
    const owner = import_node_path2.default.join(this.claimsDir, `${fileSafe(runId)}.owner`);
    try {
      (0, import_node_fs2.mkdirSync)(this.claimsDir, { recursive: true });
      (0, import_node_fs2.writeFileSync)(owner, worker, { flag: "wx" });
      return { state: "new" };
    } catch (error) {
      if (error.code !== "EEXIST") {
        console.log(`[peeps] could not claim ${runId}, reporting it anyway: ${String(error)}`);
        return { state: "new" };
      }
    }
    const holder = (0, import_node_fs2.readFileSync)(owner, "utf8");
    if (holder !== worker) return { state: "other", owner: holder };
    return { state: (0, import_node_fs2.existsSync)(import_node_path2.default.join(this.claimsDir, `${fileSafe(runId)}.ended`)) ? "ended" : "continue" };
  }
  /** Whether Peeps asked for this run to be recorded. */
  recordsVideo(runId) {
    return this.file.recordVideoRunIds?.includes(runId) ?? false;
  }
  /** The run's `run_end` was sent: a later attempt of its worker must not reopen it. */
  markEnded(runId) {
    if (!this.claimsDir) return;
    try {
      (0, import_node_fs2.writeFileSync)(import_node_path2.default.join(this.claimsDir, `${fileSafe(runId)}.ended`), "");
    } catch {
    }
  }
  /** This worker's attempt number, 1 for its first (a specFileRetries retry keeps the cid). */
  nextAttempt(worker) {
    if (!this.claimsDir) return 1;
    const file = import_node_path2.default.join(this.claimsDir, `attempts-${fileSafe(worker)}`);
    try {
      (0, import_node_fs2.mkdirSync)(this.claimsDir, { recursive: true });
      const attempt = (Number((0, import_node_fs2.existsSync)(file) ? (0, import_node_fs2.readFileSync)(file, "utf8") : "0") || 0) + 1;
      (0, import_node_fs2.writeFileSync)(file, String(attempt));
      return attempt;
    } catch {
      return 1;
    }
  }
  /** The run a test reports to: its spec file (absolute) and title chain. */
  entryFor(file, titles) {
    if (!file) return null;
    const rel = repoRelative(this.file.workspace, file.startsWith("file://") ? (0, import_node_url.fileURLToPath)(file) : file);
    if (rel === null) return null;
    const titlePath = titles.join(TITLE_PATH_SEPARATOR);
    const key = identityKey({ path: rel, titlePath });
    const planned = this.entries.get(key);
    if (planned || !this.file.resultsDir) return planned ?? null;
    const entry = {
      runId: localRunId(rel, titlePath),
      path: rel,
      titlePath,
      pwProject: "",
      credential: { exp: 0, sig: "" }
    };
    this.entries.set(key, entry);
    this.file.runs.push(entry);
    return entry;
  }
};
var cachedPlan;
function loadPlan() {
  if (cachedPlan !== void 0) return cachedPlan;
  const planPath = process.env.PEEPS_PLAN_FILE;
  if (!planPath) {
    cachedPlan = null;
    return null;
  }
  cachedPlan = new Plan(JSON.parse((0, import_node_fs2.readFileSync)(planPath, "utf8")), import_node_path2.default.join(import_node_path2.default.dirname(planPath), "claims"));
  return cachedPlan;
}
var specFileRetries = 0;
function resetForTests() {
  cachedPlan = void 0;
  captured.clear();
  specFileRetries = 0;
  recording = null;
  recorderBroken = null;
  videoTools = defaultVideoTools;
}
var DATA_EXTENSIONS = /* @__PURE__ */ new Set([
  "dat",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "webm",
  "mp4",
  "zip",
  "md",
  "txt",
  "log",
  "json",
  "csv",
  "har",
  "pdf"
]);
var MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
var CAPTURE_TIMEOUT_MS = 2e4;
function evidenceFileName(runId, name) {
  let flat = name.replace(/\//g, "-").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "file";
  const ext = import_node_path2.default.extname(flat).slice(1).toLowerCase();
  if (!DATA_EXTENSIONS.has(ext)) flat = `${flat}.dat`;
  return `${runId}-evidence-${flat}`;
}
function pageSourceExtension(source, context) {
  if (context && /^(WEBVIEW|CHROMIUM)/i.test(context)) return "html";
  const head = source.trimStart().slice(0, 512);
  if (/^<\?xml|^<hierarchy[\s>]|^<AppiumAUT[\s>]/i.test(head)) return "xml";
  if (/^<!doctype html|<html[\s>]/i.test(head)) return "html";
  return context && /^NATIVE/i.test(context) ? "xml" : "html";
}
var captured = /* @__PURE__ */ new Map();
function discardCaptured(runId) {
  for (const file of captured.get(runId)?.files ?? []) {
    try {
      (0, import_node_fs2.unlinkSync)(file);
    } catch {
    }
  }
  captured.delete(runId);
}
function withTimeout(promise, label, ms = CAPTURE_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
function reasonOf(error) {
  return `capture failed: ${(error instanceof Error ? error.message : String(error)).split("\n")[0].slice(0, 200)}`;
}
async function captureEvidence(runId, browser, options = {}) {
  const artifacts = process.env.PEEPS_ARTIFACTS_DIR;
  if (!artifacts) return;
  const noted = options.keepVideo ? [...captured.get(runId)?.omitted ?? []] : [];
  discardCaptured(runId);
  const dir = import_node_path2.default.join(artifacts, "upload");
  const out = { attachments: [], omitted: [], context: null, files: [] };
  const keep = (name, file) => {
    out.files.push(file);
    const size = (0, import_node_fs2.statSync)(file).size;
    if (size > MAX_ATTACHMENT_BYTES) {
      (0, import_node_fs2.unlinkSync)(file);
      out.omitted.push({ name, reason: `larger than ${MAX_ATTACHMENT_BYTES} bytes` });
      return;
    }
    out.attachments.push({ name, path: `data/${import_node_path2.default.basename(file)}`, size });
  };
  try {
    (0, import_node_fs2.mkdirSync)(dir, { recursive: true });
    try {
      const file = import_node_path2.default.join(dir, evidenceFileName(runId, "screenshot.png"));
      await withTimeout(Promise.resolve(browser.saveScreenshot(file)), "saveScreenshot");
      keep("screenshot.png", file);
    } catch (error) {
      out.omitted.push({ name: "screenshot.png", reason: reasonOf(error) });
    }
    if (browser.isMobile && typeof browser.getContext === "function") {
      try {
        const context = await withTimeout(Promise.resolve(browser.getContext()), "getContext");
        const id = typeof context === "string" ? context : context?.id;
        out.context = typeof id === "string" ? id : null;
      } catch {
      }
    }
    let name = "page-source";
    try {
      const source = String(await withTimeout(Promise.resolve(browser.getPageSource()), "getPageSource"));
      name = `page-source.${pageSourceExtension(source, out.context)}`;
      const file = import_node_path2.default.join(dir, evidenceFileName(runId, name));
      (0, import_node_fs2.writeFileSync)(file, source);
      keep(name, file);
    } catch (error) {
      out.omitted.push({ name, reason: reasonOf(error) });
    }
  } catch (error) {
    console.log(`[peeps] evidence for ${runId} not captured: ${String(error)}`);
  }
  out.omitted.push(...noted);
  captured.set(runId, out);
}
function workerBrowser() {
  const browser = globalThis.browser;
  return browser && typeof browser.saveScreenshot === "function" && typeof browser.getPageSource === "function" ? browser : null;
}
var MAX_VIDEO_BYTES = 100 * 1024 * 1024;
var VIDEO_TIME_LIMIT_S = 1800;
var ANDROID_LIMIT_WITHOUT_FFMPEG_S = 180;
var START_TIMEOUT_MS = 15e3;
var STOP_TIMEOUT_MS = 12e4;
var FRAME_TIMEOUT_MS = 1e4;
var VIDEO_HOOK_BUDGET_MS = STOP_TIMEOUT_MS + 8 * FRAME_TIMEOUT_MS + 3e4;
var FRAME_OFFSETS_MS = [2e4, 12e3, 8e3, 5e3, 3e3, 2e3, 1e3, 200];
var FRAME_WIDTH = 720;
function recordingOptions(browser, ffmpeg) {
  if (browser.isIOS) {
    if (!ffmpeg) return null;
    return {
      videoType: "libx264",
      videoQuality: "medium",
      videoFps: 10,
      videoScale: `${FRAME_WIDTH}:-2`,
      pixelFormat: "yuv420p",
      timeLimit: VIDEO_TIME_LIMIT_S,
      forceRestart: true
    };
  }
  return { bitRate: 1e6, timeLimit: ffmpeg ? VIDEO_TIME_LIMIT_S : ANDROID_LIMIT_WITHOUT_FFMPEG_S, forceRestart: true };
}
function videoFrameOffsets(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const positions = /* @__PURE__ */ new Set();
  for (const before of FRAME_OFFSETS_MS) positions.add(Math.max(0, Math.round(durationMs - before)));
  return [...positions].sort((a, b) => a - b);
}
function run(file, args, timeout) {
  return new Promise((resolve, reject) => {
    (0, import_node_child_process.execFile)(file, args, { timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}
var defaultVideoTools = {
  async durationMs(video) {
    const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video], FRAME_TIMEOUT_MS);
    return Math.round(Number.parseFloat(out.trim()) * 1e3);
  },
  async frame(video, positionMs, out) {
    await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-ss",
        (positionMs / 1e3).toFixed(3),
        "-i",
        video,
        "-frames:v",
        "1",
        "-vf",
        `scale='min(${FRAME_WIDTH},iw)':-2`,
        "-q:v",
        "4",
        out
      ],
      FRAME_TIMEOUT_MS
    );
  }
};
var videoTools = defaultVideoTools;
function setVideoToolsForTests(tools) {
  videoTools = tools ?? defaultVideoTools;
}
var recording = null;
var recorderBroken = null;
function capturedFor(runId) {
  let out = captured.get(runId);
  if (!out) {
    out = { attachments: [], omitted: [], context: null, files: [] };
    captured.set(runId, out);
  }
  return out;
}
function canRecord(browser) {
  return Boolean(browser.isMobile) && typeof browser.startRecordingScreen === "function" && typeof browser.stopRecordingScreen === "function";
}
async function startVideo(plan, runId, browser) {
  if (!plan.recordsVideo(runId) || !canRecord(browser) || recording?.runId === runId) return;
  recording = null;
  discardCaptured(runId);
  if (recorderBroken) {
    capturedFor(runId).omitted.push({ name: "video.mp4", reason: recorderBroken });
    return;
  }
  const options = recordingOptions(browser, plan.file.ffmpeg === true);
  if (!options) {
    capturedFor(runId).omitted.push({ name: "video.mp4", reason: "not recorded: ffmpeg was not found on the runner" });
    return;
  }
  try {
    await withTimeout(Promise.resolve(browser.startRecordingScreen(options)), "startRecordingScreen", START_TIMEOUT_MS);
    recording = { runId };
  } catch (error) {
    recorderBroken = reasonOf(error);
    console.log(`[peeps] screen recording is not available in this worker: ${recorderBroken}`);
    capturedFor(runId).omitted.push({ name: "video.mp4", reason: recorderBroken });
  }
}
function extendTimeout(test) {
  try {
    if (typeof test?.timeout !== "function") return;
    const current = Number(test.timeout());
    if (!Number.isFinite(current) || current <= 0) return;
    test.timeout(Math.max(current, VIDEO_HOOK_BUDGET_MS));
  } catch {
  }
}
async function stopVideo(plan, runId, browser, failed) {
  if (recording?.runId !== runId) return;
  recording = null;
  const artifacts = process.env.PEEPS_ARTIFACTS_DIR;
  const out = capturedFor(runId);
  let base64;
  try {
    base64 = String(await withTimeout(Promise.resolve(browser.stopRecordingScreen()), "stopRecordingScreen", STOP_TIMEOUT_MS));
  } catch (error) {
    out.omitted.push({ name: "video.mp4", reason: reasonOf(error) });
    return;
  }
  if (!artifacts) return;
  try {
    const dir = import_node_path2.default.join(artifacts, "upload");
    (0, import_node_fs2.mkdirSync)(dir, { recursive: true });
    const file = import_node_path2.default.join(dir, evidenceFileName(runId, "video.mp4"));
    (0, import_node_fs2.writeFileSync)(file, Buffer.from(base64, "base64"));
    const size = (0, import_node_fs2.statSync)(file).size;
    if (size === 0) {
      (0, import_node_fs2.unlinkSync)(file);
      out.omitted.push({ name: "video.mp4", reason: "the recording was empty" });
      return;
    }
    const tooBig = size > MAX_VIDEO_BYTES;
    if (!tooBig) {
      out.files.push(file);
      out.attachments.push({ name: "video.mp4", path: `data/${import_node_path2.default.basename(file)}`, size });
    }
    if (failed) await cutFrames(plan, runId, file, dir, out);
    if (tooBig) {
      (0, import_node_fs2.unlinkSync)(file);
      out.omitted.push({ name: "video.mp4", reason: `larger than ${MAX_VIDEO_BYTES} bytes` });
    }
  } catch (error) {
    out.omitted.push({ name: "video.mp4", reason: reasonOf(error) });
  }
}
async function cutFrames(plan, runId, video, dir, out) {
  if (plan.file.ffmpeg !== true) {
    out.omitted.push({ name: "video frames", reason: "not extracted: ffmpeg was not found on the runner" });
    return;
  }
  try {
    for (const positionMs of videoFrameOffsets(await videoTools.durationMs(video))) {
      const name = `video-frame-${String(positionMs).padStart(7, "0")}.jpg`;
      const file = import_node_path2.default.join(dir, evidenceFileName(runId, name));
      try {
        await videoTools.frame(video, positionMs, file);
        const size = (0, import_node_fs2.statSync)(file).size;
        if (size === 0 || size > MAX_ATTACHMENT_BYTES) {
          (0, import_node_fs2.unlinkSync)(file);
          continue;
        }
        out.files.push(file);
        out.attachments.push({ name, path: `data/${import_node_path2.default.basename(file)}`, size });
      } catch {
      }
    }
  } catch (error) {
    out.omitted.push({ name: "video frames", reason: reasonOf(error) });
  }
}
function titlesOf(test) {
  return test && typeof test.titlePath === "function" ? test.titlePath() : null;
}
async function peepsAfterTest(_test, context, result) {
  try {
    if (!result) return;
    const failed = !result.passed && Boolean(result.error);
    const plan = loadPlan();
    const titles = titlesOf(context?.test);
    const browser = workerBrowser();
    if (!plan || !titles || !browser) return;
    const entry = plan.entryFor(context?.test?.file, titles);
    if (!entry) return;
    const recorded = recording?.runId === entry.runId;
    if (recorded) extendTimeout(context?.test);
    if (failed) await captureEvidence(entry.runId, browser, { keepVideo: true });
    if (recorded) await stopVideo(plan, entry.runId, browser, failed);
  } catch (error) {
    console.log(`[peeps] afterTest evidence not captured: ${String(error)}`);
  }
}
function beforeEntry(context, hook) {
  const plan = loadPlan();
  const test = hook ? context?.currentTest : context?.test ?? context?.currentTest;
  const titles = titlesOf(test);
  const browser = workerBrowser();
  if (!plan || !titles || !browser) return null;
  const entry = plan.entryFor(test?.file, titles);
  return entry ? { plan, entry, browser } : null;
}
async function peepsBeforeTest(_test, context) {
  try {
    const found = beforeEntry(context, false);
    if (found) await startVideo(found.plan, found.entry.runId, found.browser);
  } catch (error) {
    console.log(`[peeps] beforeTest recording not started: ${String(error)}`);
  }
}
async function peepsBeforeHook(_hook, context) {
  try {
    if (!/^"before each" hook/.test(context?.test?.title ?? "")) return;
    const found = beforeEntry(context, true);
    if (found) await startVideo(found.plan, found.entry.runId, found.browser);
  } catch (error) {
    console.log(`[peeps] beforeHook recording not started: ${String(error)}`);
  }
}
async function peepsAfterHook(_hook, context, result) {
  try {
    if (!result?.error || !/^"before each" hook/.test(context?.test?.title ?? "")) return;
    const plan = loadPlan();
    const titles = titlesOf(context?.currentTest);
    const browser = workerBrowser();
    if (!plan || !titles || !browser) return;
    const entry = plan.entryFor(context?.currentTest?.file, titles);
    if (!entry) return;
    await captureEvidence(entry.runId, browser, { keepVideo: true });
    if (recording?.runId === entry.runId) await stopVideo(plan, entry.runId, browser, true);
  } catch (error) {
    console.log(`[peeps] afterHook evidence not captured: ${String(error)}`);
  }
}
var mochaHooks = {
  beforeEach() {
    const plan = loadPlan();
    if (!plan || !plan.file.onlyPlanned || plan.file.resultsDir) return;
    const test = this.currentTest;
    const titles = titlesOf(test);
    if (!titles) return;
    if (!plan.entryFor(test?.file, titles) && !plan.runsUnreported(test?.file, titles)) this.skip();
  }
};
function trimMiddle(text, head = 2e3, tail = 1e4) {
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)}
\u2026 (trimmed) \u2026
${text.slice(-tail)}`;
}
function failureEvidence(error, phase, evidence) {
  const fields = {};
  if (error) {
    const message = error.message ?? "";
    fields.failure = {
      phase,
      exceptionType: error.name || error.type || null,
      message: message.slice(0, 4e3),
      traceback: trimMiddle(error.stack ?? message)
    };
  }
  if (evidence?.attachments.length) fields.attachments = evidence.attachments;
  if (evidence?.omitted.length) fields.attachmentsOmitted = evidence.omitted;
  if (evidence?.context) fields.properties = [{ name: "context", value: evidence.context }];
  return fields;
}
var BEFORE_HOOK = /^"before (all|each)" hook/;
var PeepsAppiumReporter = class {
  plan;
  /** The describe titles enclosing what runs now, outermost first. */
  suites = [];
  queues = /* @__PURE__ */ new Map();
  started = /* @__PURE__ */ new Set();
  ended = /* @__PURE__ */ new Set();
  attemptStart = /* @__PURE__ */ new Map();
  /** Runs another worker reports, or an earlier attempt closed: nothing is sent for them. */
  suppressed = /* @__PURE__ */ new Set();
  worker = workerId();
  /**
   * Whether WebdriverIO can still retry this worker's spec file
   * (`specFileRetries`): it does whenever the file fails with retries left,
   * so a failure here is a retried attempt, and the retry, keeping this
   * worker's cid, continues the run.
   */
  retriable = false;
  delivery = null;
  file;
  constructor(_options) {
    this.plan = loadPlan();
    if (!this.plan) {
      console.log("[peeps] PEEPS_PLAN_FILE is not set; nothing is reported");
      return;
    }
    this.retriable = this.plan.nextAttempt(this.worker) <= specFileRetries;
  }
  /** WebdriverIO waits for this before the worker exits (`reporterSyncTimeout`). */
  get isSynchronised() {
    return this.delivery?.idle ?? true;
  }
  emit(event, payload = {}) {
    if (!this.plan) return;
    switch (event) {
      case "runner:start":
        console.log(
          this.plan.file.resultsDir ? "[peeps] recording results for the agent session" : `[peeps] reporting ${this.plan.entries.size} planned run(s) to ${this.plan.file.peepsUrl}`
        );
        return;
      case "suite:start":
        this.suites.push(payload.title ?? "");
        if (payload.file) this.file = payload.file;
        return;
      case "suite:end":
        this.suites.pop();
        return;
      case "test:start":
        this.onTestStart(payload);
        return;
      case "test:pass":
        this.onTestEnd(payload, "passed");
        return;
      case "test:fail":
        this.onTestEnd(payload, "failed");
        return;
      case "test:pending":
        this.onTestEnd(payload, "skipped");
        return;
      case "test:retry":
        this.onTestRetry(payload);
        return;
      case "hook:end":
        if (payload.error && BEFORE_HOOK.test(payload.title ?? "")) this.onSetupFailure(payload);
        return;
      case "runner:end":
        for (const runId of this.queues.keys()) this.flush(runId);
        return;
      default:
        return;
    }
  }
  entryOf(payload) {
    return this.plan.entryFor(payload.file ?? this.file, [...this.suites, payload.title ?? ""]);
  }
  /** Open an attempt of `entry`'s run; false when this worker does not report it. */
  begin(entry, testName) {
    if (this.suppressed.has(entry.runId)) return false;
    const now = Date.now();
    if (!this.started.has(entry.runId)) {
      const claim = this.plan.claim(entry.runId, this.worker);
      if (claim.state === "other" || claim.state === "ended") {
        this.suppressed.add(entry.runId);
        console.log(
          claim.state === "other" ? `[peeps] ${entry.titlePath}: reported by worker ${claim.owner}; this attempt (worker ${this.worker}) is not sent` : `[peeps] ${entry.titlePath}: closed by an earlier attempt of worker ${this.worker}; this one is not sent`
        );
        return false;
      }
      this.started.add(entry.runId);
      if (claim.state === "new") this.enqueue(entry.runId, { type: "run_start", timestamp: now });
    }
    this.enqueue(entry.runId, { type: "test_start", timestamp: now, testName });
    this.attemptStart.set(entry.runId, now);
    return true;
  }
  onTestStart(payload) {
    const entry = this.entryOf(payload);
    if (entry && !this.ended.has(entry.runId)) this.begin(entry, payload.title ?? "");
  }
  onTestEnd(payload, status) {
    const entry = this.entryOf(payload);
    if (!entry) {
      console.log(
        `[peeps] not planned, not reported: ${[...this.suites, payload.title ?? ""].join(TITLE_PATH_SEPARATOR)} (${status})`
      );
      return;
    }
    if (this.ended.has(entry.runId) || this.suppressed.has(entry.runId)) return;
    if (!this.attemptStart.has(entry.runId) && !this.begin(entry, payload.title ?? "")) return;
    const error = payload.error ?? payload.errors?.[0];
    const event = {
      type: "test_end",
      timestamp: Date.now(),
      testName: payload.title ?? "",
      status,
      duration: this.durationOf(entry.runId, payload)
    };
    if (status === "failed") {
      if (error?.message) event.error = error.message.slice(0, 4e3);
      if (error?.stack) event.errorStack = error.stack.slice(0, 8e3);
      Object.assign(event, failureEvidence(error, "call", captured.get(entry.runId)));
    } else if (status === "passed") {
      const evidence = captured.get(entry.runId);
      if (evidence?.attachments.length) event.attachments = evidence.attachments;
      if (evidence?.omitted.length) event.attachmentsOmitted = evidence.omitted;
    }
    this.close(entry, event);
  }
  /** A failed attempt mocha retries: a failed `test_end`, without evidence. */
  onTestRetry(payload) {
    const entry = this.entryOf(payload);
    if (!entry || this.ended.has(entry.runId) || this.suppressed.has(entry.runId)) return;
    const error = payload.error ?? payload.errors?.[0];
    this.enqueue(entry.runId, {
      type: "test_end",
      timestamp: Date.now(),
      testName: payload.title ?? "",
      status: "failed",
      duration: this.durationOf(entry.runId, payload),
      error: (error?.message ?? "failed; retried").slice(0, 4e3),
      ...error?.stack ? { errorStack: error.stack.slice(0, 8e3) } : {}
    });
    this.attemptStart.delete(entry.runId);
    discardCaptured(entry.runId);
  }
  /**
   * A failed `before`/`beforeEach` hook: mocha runs none of the tests below
   * it and reports none of them. Each planned test there that has not ended
   * fails at setup, with the hook's error, as a pytest fixture error does.
   */
  onSetupFailure(payload) {
    const file = payload.file ?? this.file;
    const rel = file ? repoRelative(this.plan.file.workspace, file) : null;
    if (rel === null) return;
    const owner = payload.parent === "" ? 0 : this.suites.lastIndexOf(payload.parent ?? "") + 1;
    const scope = owner > 0 || payload.parent === "" ? this.suites.slice(0, owner) : this.suites;
    const prefix = scope.length ? scope.join(TITLE_PATH_SEPARATOR) + TITLE_PATH_SEPARATOR : "";
    const error = payload.error ?? payload.errors?.[0];
    for (const entry of this.plan.entries.values()) {
      if (entry.path !== rel || !entry.titlePath.startsWith(prefix) || this.ended.has(entry.runId)) continue;
      const testName = entry.titlePath.split(TITLE_PATH_SEPARATOR).pop() ?? "";
      if (!this.attemptStart.has(entry.runId) && !this.begin(entry, testName)) continue;
      const message = `${payload.title ?? "a before hook"} failed: ${error?.message ?? ""}`;
      this.close(entry, {
        type: "test_end",
        timestamp: Date.now(),
        testName,
        status: "failed",
        duration: 0,
        error: message.slice(0, 4e3),
        ...error?.stack ? { errorStack: error.stack.slice(0, 8e3) } : {},
        ...failureEvidence(error, "setup", captured.get(entry.runId))
      });
    }
  }
  durationOf(runId, payload) {
    if (typeof payload.duration === "number" && Number.isFinite(payload.duration)) {
      return Math.max(0, Math.round(payload.duration));
    }
    const start = this.attemptStart.get(runId);
    return start === void 0 ? 0 : Date.now() - start;
  }
  close(entry, event) {
    this.ended.add(entry.runId);
    this.attemptStart.delete(entry.runId);
    if (event.status === "failed" && this.retriable) {
      const { attachments: _a, attachmentsOmitted: _o, properties: _p, ...attempt } = event;
      this.enqueue(entry.runId, attempt);
      discardCaptured(entry.runId);
    } else {
      this.enqueue(entry.runId, event);
      this.enqueue(entry.runId, { type: "run_end", timestamp: Date.now() });
      this.plan.markEnded(entry.runId);
    }
    this.flush(entry.runId);
  }
  enqueue(runId, event) {
    const queue = this.queues.get(runId) ?? [];
    queue.push(event);
    this.queues.set(runId, queue);
  }
  flush(runId) {
    const events = this.queues.get(runId) ?? [];
    if (events.length === 0) return;
    this.queues.set(runId, []);
    const entry = this.plan.file.runs.find((run2) => run2.runId === runId);
    if (!entry) return;
    const resultsDir = this.plan.file.resultsDir;
    if (resultsDir) {
      const line = { runId, path: entry.path, titlePath: entry.titlePath, events };
      try {
        (0, import_node_fs2.mkdirSync)(resultsDir, { recursive: true });
        (0, import_node_fs2.appendFileSync)(import_node_path2.default.join(resultsDir, `events-${process.pid}.jsonl`), `${JSON.stringify(line)}
`);
      } catch (error) {
        console.log(`[peeps] results for ${entry.titlePath} not written: ${String(error)}`);
      }
      return;
    }
    const { peepsUrl, undeliveredDir } = this.plan.file;
    this.delivery ??= new EventDelivery(peepsUrl, undeliveredDir);
    void this.delivery.send({ runId: entry.runId, credential: entry.credential, events });
  }
};
function hooksOf(value) {
  if (typeof value === "function") return [value];
  return Array.isArray(value) ? value.filter((h) => typeof h === "function") : [];
}
function isJunit(reporter) {
  const name = Array.isArray(reporter) ? reporter[0] : reporter;
  return name === "junit" || name === "@wdio/junit-reporter";
}
function withPeeps(base, options = {}) {
  if (!base || typeof base !== "object") throw new Error("the WebdriverIO config must export a `config` object");
  specFileRetries = Math.max(0, Math.floor(Number(base.specFileRetries) || 0));
  const reporters = Array.isArray(base.reporters) ? [...base.reporters] : [];
  reporters.push(PeepsAppiumReporter);
  if (options.junitDir && !reporters.some(isJunit)) {
    reporters.push([
      "junit",
      { outputDir: options.junitDir, outputFileFormat: (o) => `junit-${o.cid}.xml` }
    ]);
  }
  const config = {
    ...base,
    reporters,
    beforeHook: [...hooksOf(base.beforeHook), peepsBeforeHook],
    beforeTest: [...hooksOf(base.beforeTest), peepsBeforeTest],
    afterTest: [...hooksOf(base.afterTest), peepsAfterTest],
    afterHook: [...hooksOf(base.afterHook), peepsAfterHook],
    // Room for the last test's events to reach Peeps before the worker exits.
    reporterSyncTimeout: Math.max(Number(base.reporterSyncTimeout) || 5e3, 6e4)
  };
  if (options.specs) {
    config.specs = options.specs;
    config.exclude = [];
    if (Array.isArray(base.capabilities)) {
      const caps = base.capabilities;
      const perCapability = options.capabilitySpecs?.length === caps.length ? options.capabilitySpecs : null;
      const narrowed = [];
      caps.forEach((cap, index) => {
        if (!cap || typeof cap !== "object") return void narrowed.push(cap);
        const { "wdio:specs": _s, "wdio:exclude": _e, ...rest } = cap;
        if (!perCapability) return void narrowed.push(rest);
        if (perCapability[index].length > 0) narrowed.push({ ...rest, "wdio:specs": perCapability[index] });
      });
      config.capabilities = narrowed;
    }
  }
  if (options.grep !== void 0 || options.onlyPlanned) {
    const mochaOpts = base.mochaOpts && typeof base.mochaOpts === "object" ? base.mochaOpts : {};
    const next = { ...mochaOpts };
    if (options.grep !== void 0) Object.assign(next, { grep: options.grep, invert: false });
    if (options.onlyPlanned) {
      const theirs = Array.isArray(mochaOpts.require) ? mochaOpts.require : typeof mochaOpts.require === "string" ? [mochaOpts.require] : [];
      next.require = [...theirs, __filename];
    }
    config.mochaOpts = next;
  }
  return config;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DATA_EXTENSIONS,
  MAX_ATTACHMENT_BYTES,
  MAX_VIDEO_BYTES,
  PeepsAppiumReporter,
  TITLE_PATH_SEPARATOR,
  captureEvidence,
  evidenceFileName,
  failureEvidence,
  identityKey,
  localRunId,
  mochaHooks,
  pageSourceExtension,
  peepsAfterHook,
  peepsAfterTest,
  peepsBeforeHook,
  peepsBeforeTest,
  recordingOptions,
  repoRelative,
  resetForTests,
  setVideoToolsForTests,
  videoFrameOffsets,
  withPeeps
});
