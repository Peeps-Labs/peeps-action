// PQA-3201 PR 3: loaded into every app process the action starts (`NODE_OPTIONS=--require`).
// NODE_V8_COVERAGE writes nothing when a signal ends the process, so coverage is taken
// while it lives: on SIGTERM, and on any exit that still runs JavaScript. Each process
// registers first, so one that never took its coverage reads partial. Inert unless the
// action set both variables to the same directory. Dependency-free, never throws.
//
// PQA-3201 A1: it also logs every physical HTTP request the process takes (one line per
// `request` event, its status and end from the response's `finish`/`close`), and writes the
// log beside the `taken-` marker once, at exit, tmp then rename, so a log is whole or absent:
// SIGKILL leaves none, even after a SIGTERM that started a graceful shutdown. Requests that
// arrive as `checkContinue`, `checkExpectation`, `connect` or `upgrade` are lines too, once
// each; a server that overrides `emit` itself, or one in a worker thread, isn't seen, nor is a
// request Node answers itself with no event: an `Expect` no listener handles (417) or a parse
// failure (`clientError`). Playwright sends neither. These are documented limits. The action's readiness requests carry this invocation's nonce (the
// `probe` file beside the markers) only when it asks for them to be marked.
// `request-log.ts` reads the log; REQUEST_LOG_CAP there is the same.
"use strict";
const PROBE_HEADER = "x-peeps-probe";
const REQUEST_LOG_CAP = 50000;
const dir = process.env.PEEPS_SERVER_COVERAGE;
// PQA-3201 A11: a targeted run sets no NODE_V8_COVERAGE, so the preload logs requests only:
// no coverage is taken, and no `taken-` marker is written.
const requestsOnly = dir !== undefined && process.env.NODE_V8_COVERAGE === undefined;
// The main thread only: a worker shares the pid, and its take must not vouch for the main
// thread's. V8 writes a worker's own coverage when it ends.
if (dir && (process.env.NODE_V8_COVERAGE === dir || requestsOnly) && require("node:worker_threads").isMainThread) {
  const fs = require("node:fs");
  const path = require("node:path");
  const v8 = require("node:v8");
  const mark = (kind) => {
    try {
      fs.writeFileSync(path.join(dir, `${kind}-${process.pid}.json`), JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch {
      // No marker: this process reads partial, which is safe.
    }
  };
  let taken = false;
  const take = () => {
    if (taken || requestsOnly) return;
    taken = true;
    try {
      // An app that stopped coverage itself makes a take write nothing, silently: only a
      // take that wrote a file is one.
      const files = () => fs.readdirSync(dir).filter((name) => name.startsWith(`coverage-${process.pid}-`)).length;
      const before = files();
      v8.takeCoverage();
      // Once taken, the exit would write every loaded script again (~140 MB on a Next app).
      v8.stopCoverage();
      if (files() > before) mark("taken");
    } catch {
      // Not taken: partial.
    }
  };
  // Every HTTP server is a net.Server (http, https, http2): one wrap sees them all.
  const lines = [];
  const uncounted = new Set();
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
    // Absolute form (`GET http://host/p`): its path.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
      try {
        p = new URL(p).pathname;
      } catch {
        p = "";
      }
    }
    const query = p.indexOf("?");
    let bare = query === -1 ? p : p.slice(0, query);
    // `next/image` of an own-host path is a request to that route: keep its url (BUILD-PLAN §10).
    if (bare === "/_next/image" && query !== -1) {
      try {
        const url = new URLSearchParams(p.slice(query + 1)).get("url");
        if (url && url.startsWith("/") && !url.startsWith("//")) bare = `${bare}?url=${url}`;
      } catch {
        // No url to keep.
      }
    }
    return bare.slice(0, 2048);
  };
  const host = (value) => (typeof value === "string" ? value.slice(0, 256) : null);
  // One line per physical request. `res` is the response for a `request`; for an `upgrade`
  // (a WebSocket) or a `connect` it is the socket, and the line ends when the socket closes,
  // with no status. A request a listener re-emits (`checkContinue` → `request`) is one line.
  const onRequest = (req, res, upgrade) => {
    if (!req || req[LOGGED]) return;
    req[LOGGED] = true;
    // HTTP/2's compatibility requests share streams on one session: not one request per line.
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
      endMs: null,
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
    // When the app's handler ended its response, even after the client gave up (A12 replay):
    // one wrapper per response, on the response alone. A handler that never ends it leaves none.
    if (!upgrade && typeof res.end === "function") {
      const realEnd = res.end;
      res.end = function (...args) {
        if (line.handlerEndMs === undefined) line.handlerEndMs = Date.now();
        return realEnd.apply(this, args);
      };
    }
  };
  const net = require("node:net");
  const emit = net.Server.prototype.emit;
  net.Server.prototype.emit = function (event, ...args) {
    try {
      if (event === "request" || event === "checkContinue" || event === "checkExpectation") onRequest(args[0], args[1], false);
      else if (event === "upgrade" || event === "connect") onRequest(args[0], args[1], true);
      // An HTTP/2 server's sessions and streams, however the app reads them.
      else if (event === "session" || event === "stream") uncounted.add("http2");
    } catch {
      // A request the log may have missed: the log is refused, as one over its cap is.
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
      // No log: this process's requests read lost, which is safe.
    }
  };
  mark("pid");
  process.prependListener("SIGTERM", () => {
    take();
    // No log yet: the app's own shutdown may still take requests, and only the exit's log is whole.
    // A listener replaces Node's default exit on SIGTERM: an app without its own handler
    // ends now, as it would have; one with a handler gets its chance first.
    if (process.listenerCount("SIGTERM") === 1) process.exit(143);
    setTimeout(() => process.exit(143), 5_000).unref();
  });
  process.on("exit", () => {
    take();
    flush();
  });
}
