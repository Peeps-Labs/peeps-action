/**
 * What Peeps asks for, checked before anything is done with it. The shapes are
 * `edge/wire.ts`'s; a field that is missing, of another type or not known is
 * refused by name. Paths are checked where they are used (`tools.ts`).
 */
import { ToolError } from "../tools";
import type { Occurrence } from "./edge/edge-break";
import type { TextPattern } from "./edge/exchange";
import type { CampaignRunCall, CampaignSignInsCall, RecordedAt, WireApp, WireBreak } from "./edge/wire";

/** A run is given no longer than this, whatever Peeps asks. */
export const MAX_RUN_MS = 14 * 60_000;
const MAX_LIST = 1000;
const MAX_TEXT = 10_000;
const MAX_OVERLAY = 512 * 1024;

type Fields = Record<string, unknown>;

const bad = (name: string, what: string) => new ToolError(`argument "${name}" must be ${what}`);

/** An object with these keys and no others. */
function object(value: unknown, name: string, required: string[], optional: string[] = []): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw bad(name, "an object");
  const unknown = Object.keys(value).find((key) => !required.includes(key) && !optional.includes(key));
  if (unknown !== undefined) throw new ToolError(`argument "${name}" has a field this action does not know: ${unknown.slice(0, 60)}`);
  const missing = required.find((key) => !(key in value));
  if (missing !== undefined) throw new ToolError(`argument "${name}" has no "${missing}"`);
  return value as Fields;
}

function text(value: unknown, name: string, max = MAX_TEXT): string {
  if (typeof value !== "string" || value === "" || value.length > max) throw bad(name, `a text of 1 to ${max} characters`);
  return value;
}

function whole(value: unknown, name: string, min: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw bad(name, `a whole number, ${min} or more`);
  return value;
}

function list<T>(value: unknown, name: string, item: (value: unknown, name: string) => T, max = MAX_LIST): T[] {
  if (!Array.isArray(value) || value.length > max) throw bad(name, `a list of at most ${max}`);
  return value.map((entry, i) => item(entry, `${name}[${i}]`));
}

function matching(value: unknown, name: string, pattern: RegExp, what: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw bad(name, what);
  return value;
}

/** Names a folder here, so nothing in it may lead anywhere else. */
const runId = (value: unknown, name: string) =>
  matching(value, name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "a short name of letters, digits, - and _");
/** Names a file here, and an argument of the repository's script. */
const role = (value: unknown, name: string) =>
  matching(value, name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "a role's id of letters, digits, - and _");

/** The source of a regular expression that compiles. */
function regExp(value: unknown, name: string, flags = ""): string {
  const source = text(value, name);
  try {
    new RegExp(source, flags);
    return source;
  } catch (error) {
    throw new ToolError(`argument "${name}" is not a valid regular expression: ${String(error).slice(0, 200)}`);
  }
}

function origin(value: unknown, name: string): string {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.origin !== value) throw bad(name, "an http or https origin, like https://staging.example.com");
  return url.origin;
}

function wireApp(value: unknown): WireApp {
  const app = object(value, "app", ["origin", "allowedHosts", "shared", "notWrites", "answerWithinMs"]);
  return {
    origin: origin(app.origin, "app.origin"),
    allowedHosts: list(app.allowedHosts, "app.allowedHosts", (host, name) =>
      matching(host, name, /^([A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?$/, "a host, or host:port").toLowerCase(),
    ),
    shared:
      app.shared === null
        ? null
        : { neverDo: list(object(app.shared, "app.shared", ["neverDo"]).neverDo, "app.shared.neverDo", text) },
    notWrites: list(app.notWrites, "app.notWrites", (source, name) => regExp(source, name)),
    answerWithinMs: whole(app.answerWithinMs, "app.answerWithinMs", 1),
  };
}

function occurrence(value: unknown, name: string): Occurrence {
  const o = object(value, name, ["key", "after"]);
  return { key: text(o.key, `${name}.key`), after: whole(o.after, `${name}.after`, 0) };
}

function recordedAt(value: unknown, name: string): RecordedAt {
  const r = object(value, name, ["runId", "index"]);
  return { runId: runId(r.runId, `${name}.runId`), index: whole(r.index, `${name}.index`, 0) };
}

function textPattern(value: unknown, name: string): TextPattern {
  const t = object(value, name, ["source", "flags", "label"], ["regex"]);
  if (t.regex !== undefined && t.regex !== true) throw bad(`${name}.regex`, "true, or left out");
  const flags = matching(t.flags, `${name}.flags`, /^[dimsuvy]*$/, "a regular expression's flags, without g");
  return {
    source: regExp(t.source, `${name}.source`, flags),
    flags,
    label: text(t.label, `${name}.label`),
    ...(t.regex === true && { regex: true as const }),
  };
}

function wireBreak(value: unknown): WireBreak | null {
  if (value === null) return null;
  const kind = (value as { kind?: unknown } | undefined)?.kind;
  const requests = (edge: Fields) => list(edge.requests, "edge.requests", occurrence);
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
        from: edge.from === null ? null : occurrence(edge.from, "edge.from"),
      };
    }
    case "let_in": {
      const edge = object(value, "edge", ["kind", "refused", "allowed"], ["hold"]);
      return {
        kind,
        refused: edge.refused === null ? null : role(edge.refused, "edge.refused"),
        allowed: role(edge.allowed, "edge.allowed"),
        ...(edge.hold !== undefined && { hold: list(edge.hold, "edge.hold", text) }),
      };
    }
    default:
      throw bad("edge.kind", "a break this action knows");
  }
}

/** An address for one upload. It is a credential, so no error says it. */
function uploadAddress(value: unknown): string {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== "https:") throw bad("token", "an https address");
  return url.href;
}

export function campaignRunCall(args: Record<string, unknown>): CampaignRunCall {
  const call = object(args, "campaign_run", ["runId", "files", "app", "edge", "overlay", "timeoutMs"], ["token"]);
  const files = list(call.files, "files", text, 200);
  if (files.length === 0) throw bad("files", "at least one spec");
  let overlay: CampaignRunCall["overlay"] = null;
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
    timeoutMs: Math.min(whole(call.timeoutMs, "timeoutMs", 1), MAX_RUN_MS),
    ...(call.token !== undefined && { token: uploadAddress(call.token) }),
  };
}

export function campaignSignInsCall(args: Record<string, unknown>): CampaignSignInsCall {
  const call = object(args, "campaign_sign_ins", ["app", "roles"]);
  const roles = list(call.roles, "roles", role, 50);
  if (roles.length === 0 || new Set(roles).size < roles.length) throw bad("roles", "at least one role, each named once");
  return { app: { origin: origin(object(call.app, "app", ["origin"]).origin, "app.origin") }, roles };
}
