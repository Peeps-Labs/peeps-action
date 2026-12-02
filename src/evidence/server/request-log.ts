/**
 * The app's request log for one invocation (PQA-3201 A1): every physical HTTP request its
 * processes took, read from the `log-<pid>.json` file the preload writes beside its `taken-`
 * marker when the process ends. Pure: `lifecycle.ts` reads the files.
 *
 * Nothing here changes a footprint or an upload: the log is counted and logged, and the v3
 * evidence (A4) is what later relies on it. It is trusted only whole:
 * - no registered process at all (the app ran without the preload), a registered process
 *   that left no log (SIGKILL ends it before any JavaScript runs), a log
 *   that doesn't parse, a log that may have missed a request (its logging failed), and a log
 *   over its cap are `request_log_lost`;
 * - a process that took requests over a transport the preload can't count line by line
 *   (HTTP/2) is `transport_uncounted`.
 */

/**
 * Lines one process keeps. A request past it is counted, not kept, and the log is refused:
 * a short log would undercount what the app served. The preload holds the same number.
 * Every `/_next/static` asset is a line too: A4 measures the bench's and Peeps' ambient and
 * per-file runs against it before relying on the log (review opus #15).
 */
export const REQUEST_LOG_CAP = 50_000;

/** One physical request, as the app's process saw it. */
export interface RequestLine {
  /** The process that took it. */
  pid: number;
  /** Its order among every request that process took, probes included: requests in one millisecond stay ordered. */
  seq: number;
  /** `GET`, `POST`, `CONNECT`, …: a reset is a POST. */
  method: string;
  /** The request target's path, without its query: the query can carry secrets, and routes don't read it. */
  path: string;
  /** The `x-forwarded-host` the request carried, or null for none. */
  forwarded: string | null;
  /** Its response's status once sent; null when the connection closed first, or it was still in flight. */
  status: number | null;
  /** Epoch ms when the process took it. */
  startMs: number;
  /** Epoch ms when its response finished or its connection closed; null while in flight. */
  endMs: number | null;
  /** Epoch ms when the app's handler ended its response (`res.end`), even after the connection closed; absent when it never did. */
  handlerEndMs?: number;
}

export type RequestLogState = "ok" | "request_log_lost" | "transport_uncounted";

export interface RequestLog {
  state: RequestLogState;
  /** Every non-probe request, ordered by start. Empty unless `ok`. */
  lines: RequestLine[];
  /** The action's own readiness requests, marked and left out of `lines`. */
  probes: number;
  /** Requests still in flight when the processes wrote their logs. */
  inFlight: number;
  /** A process took more requests than it keeps. */
  overflow: boolean;
}

interface RawLine {
  seq: number;
  method: string;
  path: string;
  forwarded: string | null;
  probe: boolean;
  startMs: number;
  status: number | null;
  endMs: number | null;
  handlerEndMs?: number;
}

interface RawLog {
  complete: true;
  overflow: boolean;
  /** Logging a request failed: the log may have missed it. */
  missed?: boolean;
  uncounted: string[];
  inFlight: number;
  lines: RawLine[];
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumOrNull = (v: unknown) => v === null || isNum(v);

function rawLine(v: unknown): v is RawLine {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (
    isNum(l.seq) &&
    typeof l.method === "string" &&
    typeof l.path === "string" &&
    (l.forwarded === null || typeof l.forwarded === "string") &&
    typeof l.probe === "boolean" &&
    isNum(l.startMs) &&
    isNumOrNull(l.status) &&
    isNumOrNull(l.endMs) &&
    (l.handlerEndMs === undefined || isNum(l.handlerEndMs))
  );
}

function rawLog(v: unknown): v is RawLog {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (
    l.complete === true &&
    typeof l.overflow === "boolean" &&
    (l.missed === undefined || typeof l.missed === "boolean") &&
    Array.isArray(l.uncounted) &&
    l.uncounted.every((u) => typeof u === "string") &&
    isNum(l.inFlight) &&
    Array.isArray(l.lines) &&
    l.lines.every(rawLine)
  );
}

/**
 * The invocation's log from each registered process's parsed file (absent when it left none).
 * A file from a process that never registered is ignored: it ran without the preload's
 * marker, which the footprint already names.
 */
export function requestLog(started: readonly number[], logs: ReadonlyMap<number, unknown>): RequestLog {
  const lost: RequestLog = { state: "request_log_lost", lines: [], probes: 0, inFlight: 0, overflow: false };
  const lines: RequestLine[] = [];
  let probes = 0;
  let inFlight = 0;
  let overflow = false;
  let uncounted = false;
  // No registered process: the app ran without the preload (a start script that replaced
  // NODE_OPTIONS, say), so nothing says what it served (review B5).
  let missing = started.length === 0;
  for (const pid of started) {
    const log = logs.get(pid);
    if (!rawLog(log)) {
      missing = true;
      continue;
    }
    overflow ||= log.overflow;
    missing ||= log.missed === true;
    uncounted ||= log.uncounted.length > 0;
    inFlight += log.inFlight;
    for (const { probe, ...line } of log.lines) {
      if (probe) probes++;
      else lines.push({ pid, ...line });
    }
  }
  // What the app took over a transport it can't count is the most useful thing to say: it has a fix.
  if (uncounted) return { ...lost, state: "transport_uncounted", overflow };
  if (missing || overflow) return { ...lost, overflow };
  // Across processes, one millisecond doesn't say which came first: A11 reads such ties as unproven.
  lines.sort((a, b) => a.startMs - b.startMs || a.pid - b.pid || a.seq - b.seq);
  return { state: "ok", lines, probes, inFlight, overflow };
}
