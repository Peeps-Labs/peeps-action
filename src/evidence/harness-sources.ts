/**
 * Where the harness's inputs live in the repository (PQA-3201 A2, BUILD-PLAN §2.1
 * components 1 and 2): the fixture modules (those a spec reaches that call `base.extend`),
 * global setup and teardown, and the environment names the config graph references
 * statically. Pure over the tracked files: the scanner's process runs it, as it runs
 * `readTestSources`.
 *
 * The config graph is the config, the fixture modules, global setup and teardown, and every
 * workspace module they import. A spec's own code is the test, not its harness: its names are
 * not bound, and it is walked only to find the fixtures it imports.
 */
import { Resolver } from "../reach/text-graph";
import { envNamesIn, exportedConstantList } from "./harness-env";

export interface HarnessSourcesInput {
  /** Tracked files, repo-relative. */
  files: string[];
  read: (file: string) => string;
  /** The Playwright config, repo-relative. */
  config: string | null;
  specs: string[];
  /** Global setup and teardown modules, repo-relative. */
  globalSetups: string[];
}

export interface HarnessSources {
  /** Fixture, global setup and teardown modules, sorted: their bytes are component 2. */
  fixtures: string[];
  /** Environment names the config graph references statically, sorted. */
  envNames: string[];
  /** Config graph modules that read `process.env[x]`: logged, they name nothing. */
  dynamic: string[];
  /** The config or a module of its graph couldn't be read. */
  unreadable: boolean;
}

const IMPORT = /(?:\bimport\s+(?:[^'"`;]*?\sfrom\s*)?|\bexport\s+[^'"`;]*?\sfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(["'])([^"']+)\1/g;
const EXTENDS = /\.extend\s*(?:<[^>]*>\s*)?\(/;

export function harnessSources(input: HarnessSourcesInput): HarnessSources {
  const files = new Set(input.files);
  const resolver = new Resolver(files, input.read);
  let unreadable = false;
  const texts = new Map<string, string | null>();
  const text = (file: string): string | null => {
    if (!texts.has(file)) {
      try {
        texts.set(file, input.read(file));
      } catch {
        texts.set(file, null);
      }
    }
    return texts.get(file)!;
  };
  const imports = (file: string, source: string): string[] =>
    [...source.matchAll(IMPORT)].map((m) => resolver.resolve(file, m[2]!)).filter((f): f is string => f !== null && files.has(f));

  // Fixture modules: what a spec reaches through its imports that calls `.extend(`.
  const fixtures = new Set<string>();
  const seen = new Set<string>();
  const walkSpec = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = text(file);
    if (source === null) return;
    if (!input.specs.includes(file) && EXTENDS.test(source)) fixtures.add(file);
    for (const next of imports(file, source)) walkSpec(next);
  };
  // A spec or config the listing lacks (a path outside the repository, an untracked file) binds nothing it can name: unreadable (review Fable A2 #6).
  for (const file of [...input.specs, ...(input.config === null ? [] : [input.config]), ...input.globalSetups]) if (!files.has(file)) unreadable = true;
  for (const spec of input.specs) walkSpec(spec);
  for (const setup of input.globalSetups) fixtures.add(setup);

  // The config graph.
  const names = new Set<string>();
  const dynamic = new Set<string>();
  const graph = new Set<string>();
  const walk = (file: string) => {
    if (graph.has(file)) return;
    graph.add(file);
    const source = text(file);
    if (source === null) {
      unreadable = true;
      return;
    }
    const found = envNamesIn(source, file, (specifier, name) => {
      const target = resolver.resolve(file, specifier);
      const targetText = target !== null && files.has(target) ? text(target) : null;
      return targetText === null || name === "default" || name === "*" ? null : exportedConstantList(targetText, name, target!);
    });
    for (const name of found.names) names.add(name);
    if (found.dynamic) dynamic.add(file);
    for (const next of imports(file, source)) walk(next);
  };
  if (input.config !== null) walk(input.config);
  for (const file of fixtures) walk(file);
  return { fixtures: [...fixtures].sort(), envNames: [...names].sort(), dynamic: [...dynamic].sort(), unreadable };
}
