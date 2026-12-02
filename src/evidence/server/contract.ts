/**
 * The isolation-contract tests (PQA-3201 A11; a plan decision, BUILD-PLAN §4 A11): every test
 * in a spec file whose own code calls the project's total-reset route. Own code is the
 * file's test bodies and file-local helpers, outside any `.extend(` fixture. The total-reset
 * route is the first request the project's auto fixture makes. On the bench that is
 * `bench-tests/fresh-state.spec.ts` and its ten tests; `fixtures.ts` holds only the fixture,
 * so it yields none. A project with a reset and no contract file has no contracts: its
 * decision can't rely on isolation. Pure: sources come in as text.
 */
import path from "node:path/posix";
import ts from "typescript";
import type { InventoryIdentity } from "./bound-types";

export interface SpecSource {
  /** Repository-relative, as the inventory names it. */
  file: string;
  text: string;
}

const REQUEST_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"]);

const parse = ({ file, text }: SpecSource) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** Module-level string constants: a route written once and named. */
function strings(source: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer && ts.isStringLiteralLike(d.initializer)) out.set(d.name.text, d.initializer.text);
  }
  return out;
}

const isExtend = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "extend";

/** A request target as a path: a full URL's pathname, without its query; null when it isn't one. */
function pathOf(target: string): string | null {
  const bare = target.replace(/[?#].*$/, "");
  if (bare.startsWith("/")) return bare;
  try {
    return new URL(bare).pathname;
  } catch {
    return null;
  }
}

/**
 * Every request call in source order: its verb, its path (null when Peeps can't read it: a
 * computed URL), and whether it sits inside a `.extend(` fixture. A template keeps its literal
 * tail (`${BASE}/api/x` is `/api/x`); `fetch(url, { method })` is a request of that method.
 */
function requests(source: ts.SourceFile): Array<{ verb: string; path: string | null; inFixture: boolean }> {
  const consts = strings(source);
  const out: Array<{ verb: string; path: string | null; inFixture: boolean }> = [];
  const target = (first: ts.Expression | undefined): string | null => {
    if (!first) return null;
    if (ts.isStringLiteralLike(first)) return pathOf(first.text);
    if (ts.isIdentifier(first)) {
      const text = consts.get(first.text);
      return text === undefined ? null : pathOf(text);
    }
    if (ts.isTemplateExpression(first)) {
      const tail = first.templateSpans[first.templateSpans.length - 1]!.literal.text;
      return first.templateSpans.every((span, i) => i === first.templateSpans.length - 1 || span.literal.text === "") && first.head.text === "" && tail.startsWith("/") ? pathOf(tail) : null;
    }
    return null;
  };
  const methodOf = (options: ts.Expression | undefined): string => {
    if (!options || !ts.isObjectLiteralExpression(options)) return "get";
    for (const p of options.properties) if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "method") return ts.isStringLiteralLike(p.initializer) ? p.initializer.text.toLowerCase() : "unknown";
    return "get";
  };
  const visit = (node: ts.Node, inFixture: boolean) => {
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && REQUEST_VERBS.has(node.expression.name.text)) {
        const verb = node.expression.name.text;
        out.push({ verb: verb === "fetch" ? methodOf(node.arguments[1]) : verb, path: target(node.arguments[0]), inFixture });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "fetch") out.push({ verb: methodOf(node.arguments[1]), path: target(node.arguments[0]), inFixture });
    }
    const inner = inFixture || isExtend(node);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, false);
  return out;
}

/** The project's total-reset route: the first POST made inside its fixture extension, or null. */
export function totalResetPath(fixtures: SpecSource): string | null {
  return requests(parse(fixtures)).find((r) => r.inFixture && r.verb === "post")?.path ?? null;
}

/**
 * Whether the fixture extension, after it hands the test over (`use(`), closes the browser
 * contexts and disposes the request contexts a test left open (FINAL §3.3 point 3): both a
 * `.close(` and a `.dispose(` call after the `use(` call. Anything else proves no teardown.
 */
export function teardownProven(fixtures: SpecSource): boolean {
  let proven = false;
  const inFixture = (node: ts.Node): void => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      let used = false;
      let closes = false;
      let disposes = false;
      const walk = (inner: ts.Node): void => {
        if (ts.isCallExpression(inner)) {
          const callee = inner.expression;
          if (ts.isIdentifier(callee) && callee.text === "use") used = true;
          else if (used && ts.isPropertyAccessExpression(callee) && callee.name.text === "close") closes = true;
          else if (used && ts.isPropertyAccessExpression(callee) && callee.name.text === "dispose") disposes = true;
        }
        ts.forEachChild(inner, walk);
      };
      walk(node);
      if (closes && disposes) proven = true;
      return;
    }
    ts.forEachChild(node, inFixture);
  };
  const visit = (node: ts.Node): void => {
    if (isExtend(node)) node.arguments.forEach(inFixture);
    else ts.forEachChild(node, visit);
  };
  visit(parse(fixtures));
  return proven;
}

/**
 * The spec files whose own code POSTs to the reset route, sorted. A POST (or a request of a
 * method Peeps can't read) whose path Peeps can't read may be that call: the file counts
 * (more contracts only keep edges).
 */
export function contractFiles(specs: readonly SpecSource[], resetPath: string | null): string[] {
  if (resetPath === null) return [];
  return specs
    .filter((spec) => requests(parse(spec)).some((r) => !r.inFixture && (r.verb === "post" || r.verb === "unknown") && (r.path === null || r.path === resetPath)))
    .map((spec) => spec.file)
    .sort();
}

/** Every test the inventory lists in a contract file. */
export function contractTests(inventory: readonly InventoryIdentity[], files: readonly string[]): InventoryIdentity[] {
  const contract = new Set(files);
  return inventory.filter((identity) => contract.has(identity.path));
}

/** The relative module a spec imports `test` from: its own fixtures, where the auto fixture lives. A package's `test` has none. */
export function fixtureModuleOf(spec: SpecSource): string | null {
  for (const statement of parse(spec).statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (!from.startsWith(".") || !bindings || !ts.isNamedImports(bindings)) continue;
    if (bindings.elements.some((element) => (element.propertyName?.text ?? element.name.text) === "test")) return from;
  }
  return null;
}

const FIXTURE_EXTENSIONS = ["", ".ts", ".js", ".mts", ".mjs", ".cts", ".cjs", "/index.ts", "/index.js"];

/**
 * The project's total-reset route, from its specs (repository-relative): the first request
 * of the auto fixture in each module the specs take `test` from. Specs whose fixtures
 * disagree, or none with a fixture: null, so no decision relies on a reset.
 */
export function projectResetPath(specs: readonly string[], read: (file: string) => string | null): string | null {
  return projectFixtureFacts(specs, read).resetPath;
}

/**
 * The project's fixture facts from its specs: the total-reset route (as `projectResetPath`),
 * and whether every fixture module the specs take `test` from proves its teardown. None found
 * proves nothing.
 */
export function projectFixtureFacts(specs: readonly string[], read: (file: string) => string | null): { resetPath: string | null; teardownProven: boolean } {
  const found = new Set<string | null>();
  const seen = new Set<string>();
  let teardown = true;
  for (const spec of specs) {
    const text = read(spec);
    const module = text === null ? null : fixtureModuleOf({ file: spec, text });
    if (module === null) continue;
    const base = path.normalize(path.join(path.dirname(spec), module));
    for (const candidate of FIXTURE_EXTENSIONS.map((ext) => base + ext)) {
      if (seen.has(candidate)) break;
      const source = read(candidate);
      if (source === null) continue;
      seen.add(candidate);
      found.add(totalResetPath({ file: candidate, text: source }));
      if (!teardownProven({ file: candidate, text: source })) teardown = false;
      break;
    }
  }
  found.delete(null);
  const resetPath = found.size === 1 ? [...found][0]! : null;
  return { resetPath, teardownProven: resetPath !== null && seen.size > 0 && teardown };
}
