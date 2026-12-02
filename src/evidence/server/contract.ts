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

/** Every request call's literal path, in source order, each with whether it sits inside a `.extend(` fixture. */
function requests(source: ts.SourceFile): Array<{ path: string; inFixture: boolean }> {
  const consts = strings(source);
  const out: Array<{ path: string; inFixture: boolean }> = [];
  const visit = (node: ts.Node, inFixture: boolean) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && REQUEST_VERBS.has(node.expression.name.text)) {
      const first = node.arguments[0];
      const path = first && (ts.isStringLiteralLike(first) ? first.text : ts.isIdentifier(first) ? consts.get(first.text) : undefined);
      if (path !== undefined) out.push({ path, inFixture });
    }
    const inner = inFixture || isExtend(node);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, false);
  return out;
}

/** The project's total-reset route: the first request made inside its fixture extension, or null. */
export function totalResetPath(fixtures: SpecSource): string | null {
  return requests(parse(fixtures)).find((r) => r.inFixture)?.path ?? null;
}

/** The spec files whose own code calls the reset route, sorted. */
export function contractFiles(specs: readonly SpecSource[], resetPath: string | null): string[] {
  if (resetPath === null) return [];
  return specs
    .filter((spec) => requests(parse(spec)).some((r) => !r.inFixture && r.path === resetPath))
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
  const found = new Set<string | null>();
  const seen = new Set<string>();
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
      break;
    }
  }
  found.delete(null);
  return found.size === 1 ? [...found][0]! : null;
}
