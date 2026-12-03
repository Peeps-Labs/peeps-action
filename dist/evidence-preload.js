"use strict";

// src/evidence/server/preload.cjs
var PROBE_HEADER = "x-peeps-probe";
var REQUEST_LOG_CAP = 5e4;
var dir = process.env.PEEPS_SERVER_COVERAGE;
var requestsOnly = dir !== void 0 && process.env.NODE_V8_COVERAGE === void 0;
if (dir && (process.env.NODE_V8_COVERAGE === dir || requestsOnly) && require("node:worker_threads").isMainThread) {
  const fs = require("node:fs");
  const path = require("node:path");
  const v8 = require("node:v8");
  const mark = (kind) => {
    try {
      fs.writeFileSync(path.join(dir, `${kind}-${process.pid}.json`), JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch {
    }
  };
  let taken = false;
  const take = () => {
    if (taken || requestsOnly) return;
    taken = true;
    try {
      const files = () => fs.readdirSync(dir).filter((name) => name.startsWith(`coverage-${process.pid}-`)).length;
      const before = files();
      v8.takeCoverage();
      v8.stopCoverage();
      if (files() > before) mark("taken");
    } catch {
    }
  };
  const lines = [];
  const uncounted = /* @__PURE__ */ new Set();
  let inFlight = 0;
  let overflow = false;
  let seq = 0;
  const LOGGED = Symbol("peeps.logged");
  const nonce = (() => {
    try {
      return fs.readFileSync(path.join(dir, "probe"), "utf8").trim() || null;
    } catch {
      return null;
    }
  })();
  const pathOf = (target) => {
    let p = target;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
      try {
        p = new URL(p).pathname;
      } catch {
        p = "";
      }
    }
    const query = p.indexOf("?");
    let bare = query === -1 ? p : p.slice(0, query);
    if (bare === "/_next/image" && query !== -1) {
      try {
        const url = new URLSearchParams(p.slice(query + 1)).get("url");
        if (url && url.startsWith("/") && !url.startsWith("//")) bare = `${bare}?url=${url}`;
      } catch {
      }
    }
    return bare.slice(0, 2048);
  };
  const host = (value) => typeof value === "string" ? value.slice(0, 256) : null;
  const onRequest = (req, res, upgrade) => {
    if (!req || req[LOGGED]) return;
    req[LOGGED] = true;
    if (req.httpVersionMajor !== 1 || !res || typeof res.once !== "function") {
      uncounted.add(`http${req.httpVersionMajor}`);
      return;
    }
    if (lines.length >= REQUEST_LOG_CAP) {
      overflow = true;
      return;
    }
    const line = {
      seq: seq++,
      method: typeof req.method === "string" ? req.method.slice(0, 16) : "",
      path: pathOf(typeof req.url === "string" ? req.url : ""),
      forwarded: host(req.headers["x-forwarded-host"]),
      probe: nonce !== null && req.headers[PROBE_HEADER] === nonce,
      startMs: Date.now(),
      status: null,
      endMs: null
    };
    lines.push(line);
    inFlight++;
    let done = false;
    const end = (finished) => {
      if (done) return;
      done = true;
      inFlight--;
      line.endMs = Date.now();
      if (finished) line.status = res.statusCode;
    };
    if (!upgrade) res.once("finish", () => end(true));
    res.once("close", () => end(false));
    if (!upgrade && typeof res.end === "function") {
      const realEnd = res.end;
      res.end = function(...args) {
        if (line.handlerEndMs === void 0) line.handlerEndMs = Date.now();
        return realEnd.apply(this, args);
      };
    }
  };
  const net = require("node:net");
  const emit = net.Server.prototype.emit;
  net.Server.prototype.emit = function(event, ...args) {
    try {
      if (event === "request" || event === "checkContinue" || event === "checkExpectation") onRequest(args[0], args[1], false);
      else if (event === "upgrade" || event === "connect") onRequest(args[0], args[1], true);
      else if (event === "session" || event === "stream") uncounted.add("http2");
    } catch {
      overflow = true;
    }
    return emit.call(this, event, ...args);
  };
  const flush = () => {
    try {
      const file = path.join(dir, `log-${process.pid}.json`);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ complete: true, overflow, uncounted: [...uncounted], inFlight, lines }));
      fs.renameSync(tmp, file);
    } catch {
    }
  };
  mark("pid");
  process.prependListener("SIGTERM", () => {
    take();
    if (process.listenerCount("SIGTERM") === 1) process.exit(143);
    setTimeout(() => process.exit(143), 5e3).unref();
  });
  process.on("exit", () => {
    take();
    flush();
  });
}
