/** Reading a `.next` directory for `rules.ts`: the file half of a build fingerprint. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { routeClosures, type RouteRequests } from "../server/route-closure";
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
export function buildInputOf(nextDir: string, sourcePrefix: string): BuildInput {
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
  return fingerprintBuild(buildInputOf(nextDir, sourcePrefix));
}

/**
 * Each route's closure in the build in `nextDir` (PQA-3201 A2): its manifests, traces and
 * client reference manifests, over the fingerprint already taken of it.
 */
export function routeClosuresOfNextDir(nextDir: string, sourcePrefix: string, fingerprint: Fingerprint, requests?: ReadonlyMap<string, RouteRequests>): RouteClosures {
  return routeClosures({ ...buildInputOf(nextDir, sourcePrefix), fingerprint, requests });
}
