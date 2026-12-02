/**
 * Whether Next itself serves the app (BUILD-PLAN §10, 2026-12-02 12:25, all_routes precision,
 * point v): `next start` or `next dev`, or the standalone server Next generates
 * (`.next/standalone/server.js`), reached directly or through package scripts, after nothing but
 * `next build`. A custom server, a wrapper, any shell construct this doesn't read, middleware or
 * a proxy: not proven, so false. Pure.
 */
import type { AdmissionFlag } from "./server/bound-types";

export interface ClosedWorldInput {
  /** The app's start command (the action's `app-start`); null when none is known. */
  start: string | null;
  /** The app's package.json scripts; null when unread. */
  scripts: Readonly<Record<string, string>> | null;
  /** The build's admission flags: middleware or a proxy runs before every route. */
  admission: readonly AdmissionFlag[];
}

const MAX_DEPTH = 4;
/** Anything a shell does beyond one command, or splices in: unread, so not proven. */
const SHELL = /[|&;<>()$`\\'"*?[\]{}~!#]/;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=[^\s]*$/;
const STANDALONE = /^(?:\.\/)?(?:[\w@.-]+\/)*\.next\/standalone\/server\.js$/;

type Kind = "server" | "build" | null;

/** What one command is: Next serving, Next building, or neither (null). */
function kindOf(command: string, scripts: ClosedWorldInput["scripts"], depth: number): Kind {
  if (depth > MAX_DEPTH) return null;
  const parts = command.trim().split("&&").map((part) => part.trim());
  if (parts.some((part) => part === "" || SHELL.test(part))) return null;
  const kinds = parts.map((part) => simpleKind(part.split(/\s+/), scripts, depth));
  // Builds, then one server: the last part serves, every other builds.
  if (kinds.slice(0, -1).some((kind) => kind !== "build")) return null;
  return kinds[kinds.length - 1]!;
}

function simpleKind(words: string[], scripts: ClosedWorldInput["scripts"], depth: number): Kind {
  let rest = words;
  while (rest.length > 0 && ENV_ASSIGNMENT.test(rest[0]!)) rest = rest.slice(1);
  const [head, ...args] = rest;
  if (head === undefined) return null;
  // `npx next …`, `npx --no-install next …`.
  if (head === "npx") {
    const at = args.findIndex((word) => !word.startsWith("-"));
    return at < 0 ? null : simpleKind(args.slice(at), scripts, depth);
  }
  if (head === "next") return args[0] === "start" || args[0] === "dev" ? "server" : args[0] === "build" ? "build" : null;
  if (head === "node") return args.length >= 1 && STANDALONE.test(args[0]!) && !args[0]!.split("/").includes("..") ? "server" : null;
  // A package script: `npm start`, `npm run x`, `pnpm x`, `yarn x`, `bun run x`.
  let name: string | undefined;
  if (head === "npm") name = args[0] === "start" ? "start" : args[0] === "run" || args[0] === "run-script" ? args[1] : undefined;
  else if (head === "pnpm" || head === "yarn" || head === "bun") name = args[0] === "run" ? args[1] : head === "bun" ? undefined : args[0];
  if (name === undefined || scripts === null) return null;
  const script = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
  return typeof script === "string" ? kindOf(script, scripts, depth + 1) : null;
}

export function closedWorld(input: ClosedWorldInput): boolean {
  if (input.start === null || input.admission.includes("middleware") || input.admission.includes("proxy")) return false;
  return kindOf(input.start, input.scripts, 0) === "server";
}
