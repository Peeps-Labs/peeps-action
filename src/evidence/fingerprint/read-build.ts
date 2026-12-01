/** Reading a `.next` directory for `rules.ts`: the file half of a build fingerprint. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { requestsIn } from "../../reach/adapters/fetch";
import { envNamesIn } from "../harness";
import { routeClosures, type RouteRequests } from "../server/route-closure";
import { routeStatesFor } from "../server/state-guards";
import type { SourceTree } from "../server/store-reach";
import type { RouteState } from "../server/bound-types";
import type { RouteClosures } from "../server/bound-types";
import { fingerprintBuild, type BuildInput, type Fingerprint } from "./rules";

/** Never read: caches, traces of the build itself, and copies of the app. */
const SKIP_DIRS = new Set(["cache", "standalone", "trace", "trace-build", "diagnostics", "types", "turbopack", "node_modules"]);

function walk(dir: string, prefix: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!(prefix === "" && SKIP_DIRS.has(entry.name))) walk(path.join(dir, entry.name), rel, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

/** Every file of the build in `nextDir` and a reader for them, as `rules.ts` and `route-closure.ts` take them. */
function buildInput(nextDir: string, sourcePrefix: string): BuildInput {
  const files: string[] = [];
  walk(nextDir, "", files);
  return {
    files,
    sourcePrefix,
    read: (file) => {
      try {
        return readFileSync(path.join(nextDir, ...file.split("/")), "utf8");
      } catch {
        return null;
      }
    },
  };
}

/** The fingerprint of the build in `nextDir`, its sources repo-relative under `sourcePrefix`. */
export function fingerprintNextDir(nextDir: string, sourcePrefix: string): Fingerprint {
  return fingerprintBuild(buildInput(nextDir, sourcePrefix));
}

/**
 * Each route's closure in the build in `nextDir` (PQA-3201 A2): its manifests, traces and
 * client reference manifests, over the fingerprint already taken of it.
 */
export function routeClosuresOfNextDir(nextDir: string, sourcePrefix: string, fingerprint: Fingerprint, requests?: ReadonlyMap<string, RouteRequests>): RouteClosures {
  return routeClosures({ ...buildInput(nextDir, sourcePrefix), fingerprint, requests });
}

/** The build's route evidence (PQA-3201 A2): each route's closure, and the environment names its server code references. */
export interface RouteEvidence {
  closures: RouteClosures;
  /** Names the closures' workspace sources reference as `process.env.<NAME>`, sorted. */
  envNames: string[];
  /** Closure sources that read `process.env[x]`: logged, they name nothing. */
  dynamicEnv: string[];
  ms: number;
  /** Each route's stores and guards (A9, A10); null when route mode is refused, so none is read. */
  states?: Array<{ route: string } & RouteState> | null;
  statesMs?: number;
}

/**
 * The closures of the build in `nextDir`, with each closure source's own requests read from
 * the repository at `repoRoot` for its consumer edges, and its environment names for the
 * harness. A source that can't be read has no requests: its route's closure still holds it.
 */
export function routeEvidenceOfNextDir(nextDir: string, sourcePrefix: string, fingerprint: Fingerprint, repoRoot: string, tree?: SourceTree): RouteEvidence {
  const started = Date.now();
  const input = buildInput(nextDir, sourcePrefix);
  const first = routeClosures({ ...input, fingerprint });
  const sources = new Set(first.routes.flatMap((r) => r.closure.filter((id) => id.startsWith("file:")).map((id) => id.slice("file:".length))));
  const requests = new Map<string, RouteRequests>();
  const names = new Set<string>();
  const dynamicEnv: string[] = [];
  for (const source of [...sources].sort()) {
    if (!/\.(?:[cm]?[jt]sx?)$/.test(source) || source.startsWith("[")) continue;
    let text: string;
    try {
      text = readFileSync(path.join(repoRoot, ...source.split("/")), "utf8");
    } catch {
      continue;
    }
    try {
      requests.set(source, requestsIn(source, text));
    } catch {
      // A source the parser can't take could request anything: opaque.
      requests.set(source, { paths: [], opaque: true });
    }
    const env = envNamesIn(text);
    for (const name of env.names) names.add(name);
    if (env.dynamic) dynamicEnv.push(source);
  }
  const closures = routeClosures({ ...input, fingerprint, requests });
  const ms = Date.now() - started;
  if (!tree) return { closures, envNames: [...names].sort(), dynamicEnv, ms };
  const statesStarted = Date.now();
  const states = routeStatesFor(closures, tree);
  return { closures, envNames: [...names].sort(), dynamicEnv, ms, states, statesMs: Date.now() - statesStarted };
}
