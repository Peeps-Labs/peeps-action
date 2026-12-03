/**
 * The scanner's process: `node dist/reach.js <input.json>`, answering on stdout: a reach,
 * what a suite's specs may do, or a Next build's plaintext fingerprint (keyed by the
 * action's own process, so the project key is never in this input). See `process.ts`.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { enrichNextDir } from "../evidence/enrich";
import { testBoundsWithRoutes } from "../footprint/test-bound";
import { fingerprintNextDir } from "../evidence/fingerprint/read-build";
import { fromWire, type WireFingerprint } from "../evidence/fingerprint/wire";
import { toWire } from "../evidence/fingerprint/wire";
import { readTestSources } from "../footprint/test-trace";
import { contractsAnswer } from "../evidence/server/contract";
import { specDirectEffects } from "../evidence/server/direct-effects";
import { workspaceLocal } from "../evidence/enrich";
import { Resolver } from "./text-graph";
import { scan } from "./scan";
import type { FileChange } from "./types";

type Input =
  | { kind?: "reach"; root: string; files: string[]; changes: FileChange[]; specFiles: string[]; base: string; deadlineMs: number }
  | { kind: "testSources"; root: string; specs: string[]; globalSetups: string[]; deadlineMs: number }
  | { kind: "fingerprint"; root: string; nextDir: string; sourcePrefix: string }
  /** PQA-3201 A4: what each test can observe (A5, A6), and every route, for attribution. */
  | { kind: "testBounds"; root: string; specs: string[]; appRoots: string[]; files?: string[]; globalSetups?: string[]; config?: string; hooksUnread?: boolean; ownHosts?: string[] }
  | {
      /** PQA-3201 A2: the v3 enrichment, in its own process after the fingerprint (`evidence/enrich.ts`). */
      kind: "enrich";
      root: string;
      nextDir: string;
      sourcePrefix: string;
      repoRoot: string;
      /** The fingerprint already taken, as the action wrote it. */
      fingerprintFile: string;
      suite?: { config: string | null; specs: string[]; globalSetups: string[] };
      /** The app's own hosts (`host[:port]`): a literal request to one is this app's (review Fable final, non-blocking 5). */
      ownHosts?: string[];
    }
  /** A11/A12: the reset route, the fixture's teardown, the contract files; `direct` adds each spec's direct store effects (A12). */
  | { kind: "resetRoute"; root: string; specs: string[]; direct?: boolean; files?: string[]; deadlineMs?: number };

const SKIPPED = new Set(["node_modules", ".git", ".next", ".nuxt", ".turbo", ".cache", "dist", "build", "out", "coverage"]);

function listFiles(root: string, tick: () => void, dir = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    tick();
    const relative = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) out.push(...listFiles(root, tick, relative));
    } else if (entry.isFile()) out.push(relative);
  }
  return out;
}

const input = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Input;
const read = (file: string) => readFileSync(path.join(input.root, file), "utf8");

if (input.kind === "fingerprint") {
  process.stdout.write(JSON.stringify(toWire(fingerprintNextDir(input.nextDir, input.sourcePrefix))));
} else if (input.kind === "enrich") {
  const fingerprint = fromWire(JSON.parse(readFileSync(input.fingerprintFile, "utf8")) as WireFingerprint);
  const repoRoot = input.repoRoot;
  process.stdout.write(JSON.stringify(enrichNextDir(input.nextDir, input.sourcePrefix, fingerprint, repoRoot, input.suite, () => listFiles(repoRoot, () => {}), input.ownHosts)));
} else if (input.kind === "testBounds") {
  // The tracked tree only: an untracked file the run left behind is no part of what was tested.
  const files = input.files ?? listFiles(input.root, () => {});
  process.stdout.write(JSON.stringify(testBoundsWithRoutes({ files, read, specs: input.specs, appRoots: input.appRoots, globalSetups: input.globalSetups, config: input.config, hooksUnread: input.hooksUnread, ownHosts: input.ownHosts })));
} else if (input.kind === "resetRoute") {
  const readOrNull = (file: string) => {
    try {
      return read(file);
    } catch {
      return null;
    }
  };
  // The reset route, the fixture's teardown and the contract files: the recording's contract runs (A12).
  const answer = contractsAnswer(input.specs, readOrNull);
  // Each spec's direct store effects, over the tree as the app's own resolver reads it; past the deadline, none (v2).
  let direct: Record<string, { writes: string[]; reads: string[] }> | null = null;
  if (input.direct) {
    try {
      const started = Date.now();
      const deadline = input.deadlineMs ?? 8_000;
      const files = input.files ?? listFiles(input.root, () => {
        if (Date.now() - started > deadline) throw new Error("Out of time");
      });
      const resolver = new Resolver(new Set(files), read);
      const tree = { read: readOrNull, resolve: (from: string, spec: string) => resolver.resolve(from, spec), files: () => files, local: workspaceLocal(files, read) };
      direct = Object.fromEntries(specDirectEffects(input.specs, tree));
      if (Date.now() - started > deadline) direct = null;
    } catch {
      direct = null;
    }
  }
  process.stdout.write(JSON.stringify(input.direct ? { ...answer, direct } : answer));
} else if (input.kind === "testSources") {
  const started = Date.now();
  const tick = () => {
    if (Date.now() - started > input.deadlineMs) throw new Error("Out of time");
  };
  process.stdout.write(JSON.stringify(readTestSources(input.specs, input.globalSetups, listFiles(input.root, tick), read, tick)));
} else {
  process.stdout.write(JSON.stringify(scan({ files: input.files, read, changes: input.changes, specFiles: input.specFiles, base: input.base, deadlineMs: input.deadlineMs })));
}
