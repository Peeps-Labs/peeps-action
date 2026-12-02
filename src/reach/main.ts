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
import { contractFiles, projectFixtureFacts } from "../evidence/server/contract";
import { scan } from "./scan";
import type { FileChange } from "./types";

type Input =
  | { kind?: "reach"; root: string; files: string[]; changes: FileChange[]; specFiles: string[]; base: string; deadlineMs: number }
  | { kind: "testSources"; root: string; specs: string[]; globalSetups: string[]; deadlineMs: number }
  | { kind: "fingerprint"; root: string; nextDir: string; sourcePrefix: string }
  /** PQA-3201 A4: what each test can observe (A5, A6), and every route, for attribution. */
  | { kind: "testBounds"; root: string; specs: string[]; appRoots: string[]; files?: string[]; globalSetups?: string[]; config?: string; hooksUnread?: boolean }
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
    }
  | { kind: "resetRoute"; root: string; specs: string[] };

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
  process.stdout.write(JSON.stringify(enrichNextDir(input.nextDir, input.sourcePrefix, fingerprint, repoRoot, input.suite, () => listFiles(repoRoot, () => {}))));
} else if (input.kind === "testBounds") {
  // The tracked tree only: an untracked file the run left behind is no part of what was tested.
  const files = input.files ?? listFiles(input.root, () => {});
  process.stdout.write(JSON.stringify(testBoundsWithRoutes({ files, read, specs: input.specs, appRoots: input.appRoots, globalSetups: input.globalSetups, config: input.config, hooksUnread: input.hooksUnread })));
} else if (input.kind === "resetRoute") {
  const readOrNull = (file: string) => {
    try {
      return read(file);
    } catch {
      return null;
    }
  };
  const facts = projectFixtureFacts(input.specs, readOrNull);
  // The spec files whose own code calls the reset: the recording's contract runs (A12).
  const sources = input.specs.flatMap((file) => {
    const text = readOrNull(file);
    return text === null ? [] : [{ file, text }];
  });
  process.stdout.write(JSON.stringify({ ...facts, contracts: sources.length === input.specs.length ? contractFiles(sources, facts.resetPath) : null }));
} else if (input.kind === "testSources") {
  const started = Date.now();
  const tick = () => {
    if (Date.now() - started > input.deadlineMs) throw new Error("Out of time");
  };
  process.stdout.write(JSON.stringify(readTestSources(input.specs, input.globalSetups, listFiles(input.root, tick), read, tick)));
} else {
  process.stdout.write(JSON.stringify(scan({ files: input.files, read, changes: input.changes, specFiles: input.specFiles, base: input.base, deadlineMs: input.deadlineMs })));
}
