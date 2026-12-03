/**
 * Whether Next itself serves the app (BUILD-PLAN §10, 2026-12-02 12:25, all_routes precision,
 * point v): `next start` or `next dev`, or the standalone server Next generates
 * (`.next/standalone/server.js`), reached directly or through package scripts, after nothing but
 * `next build`. A custom server, a wrapper, any shell construct this doesn't read, middleware or
 * a proxy: not proven, so false. So is a preload (`NODE_OPTIONS=--require …`, in the command or
 * in the job's environment the app inherits), another package run through `npx`, or an npm
 * `pre`/`post` lifecycle script beside the start script (review Fable final, non-blocking 1). Pure.
 */
import type { AdmissionFlag } from "./server/bound-types";

export interface ClosedWorldInput {
  /** The app's start command (the action's `app-start`); null when none is known. */
  start: string | null;
  /** The package.json scripts of the directory the command runs in; null when unread. */
  scripts: Readonly<Record<string, string>> | null;
  /** The build's admission flags: middleware or a proxy runs before every route. */
  admission: readonly AdmissionFlag[];
  /** The job's environment, which the app inherits: a Node preload (`NODE_OPTIONS`, `NODE_PATH`, `LD_PRELOAD`) there wraps the start. Absent: none known. */
  env?: Readonly<Record<string, string | undefined>> | null;
}

const MAX_DEPTH = 4;
/** Anything a shell does beyond one command, or splices in: unread, so not proven. A newline is a `;`. */
const SHELL = /[|&;<>()$`\\'"*?[\]{}~!#\n\r]/;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=[^\s]*$/;
/** An assignment that changes what Node runs: its options or module path, or any value carrying a preload flag. */
const NODE_ASSIGNMENT = /^(?:NODE_OPTIONS|NODE_PATH|LD_PRELOAD)=|--(?:require|import|loader|conditions)\b/;
/** A `NODE_OPTIONS` word that loads code before the app's own, or changes what its imports resolve to. */
const PRELOAD = /^(?:-r|-C|--require|--import|--loader|--experimental-loader|--conditions)(?:=|$)/;
/** `npx` flags that pick no other package and run no other command. */
const NPX_PASSIVE = new Set(["--no-install", "--yes", "-y", "--no", "--quiet", "-q", "--prefer-offline", "--prefer-online"]);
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
  while (rest.length > 0 && ENV_ASSIGNMENT.test(rest[0]!)) {
    if (NODE_ASSIGNMENT.test(rest[0]!)) return null;
    rest = rest.slice(1);
  }
  const [head, ...args] = rest;
  if (head === undefined) return null;
  // `npx next …`, `npx --no-install next …`; a flag that names another package or command (`--package`, `-p`, `-c`) runs its code.
  if (head === "npx") {
    const at = args.findIndex((word) => !word.startsWith("-"));
    if (at < 0 || args.slice(0, at).some((flag) => !NPX_PASSIVE.has(flag))) return null;
    return simpleKind(args.slice(at), scripts, depth);
  }
  if (head === "next") return args[0] === "start" || args[0] === "dev" ? "server" : args[0] === "build" ? "build" : null;
  if (head === "node") return args.length >= 1 && STANDALONE.test(args[0]!) && !args[0]!.split("/").includes("..") ? "server" : null;
  // A package script: `npm start`, `npm run x`, `pnpm x`, `yarn x`, `bun run x`. Any flag (`--workspace`, `-w`, `--prefix`,
  // `--filter`, `--cwd`, `-C`) may pick another package's scripts than the ones read here, so none is admitted.
  if (["npm", "pnpm", "yarn", "bun"].includes(head) && args.some((word) => word.startsWith("-"))) return null;
  let name: string | undefined;
  if (head === "npm") name = args[0] === "start" ? "start" : args[0] === "run" || args[0] === "run-script" ? args[1] : undefined;
  else if (head === "pnpm" || head === "yarn" || head === "bun") name = args[0] === "run" ? args[1] : head === "bun" || args[0] === "workspace" ? undefined : args[0];
  if (name === undefined || scripts === null) return null;
  // npm runs `pre<name>` and `post<name>` around the script, code this doesn't read.
  if (Object.hasOwn(scripts, `pre${name}`) || Object.hasOwn(scripts, `post${name}`)) return null;
  const script = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
  return typeof script === "string" ? kindOf(script, scripts, depth + 1) : null;
}

/** A preload in the job's environment: `NODE_OPTIONS` loading a module first, or a `NODE_PATH` that changes what `require` finds. */
function preloaded(env: ClosedWorldInput["env"]): boolean {
  if (!env) return false;
  if ((env.NODE_PATH ?? "") !== "" || (env.LD_PRELOAD ?? "") !== "") return true;
  return (env.NODE_OPTIONS ?? "").split(/\s+/).some((word) => PRELOAD.test(word));
}

export function closedWorld(input: ClosedWorldInput): boolean {
  if (input.start === null || input.admission.includes("middleware") || input.admission.includes("proxy")) return false;
  if (preloaded(input.env)) return false;
  return kindOf(input.start, input.scripts, 0) === "server";
}
