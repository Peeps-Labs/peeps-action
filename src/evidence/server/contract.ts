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
import { surfaceMeetsPath } from "../../reach/match";

export interface SpecSource {
  /** Repository-relative, as the inventory names it. */
  file: string;
  text: string;
}

const REQUEST_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"]);

const parse = ({ file, text }: SpecSource) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/**
 * Module-level string constants: a route written once and named. Only a `const`, and only a
 * name nothing else in the file declares (a parameter, an inner variable, a function): a
 * shadowed name could be anything there (A12 review: sol 4).
 */
function strings(source: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  const top = new Set<ts.Node>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const constant = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    for (const d of statement.declarationList.declarations) {
      top.add(d);
      if (constant && ts.isIdentifier(d.name) && d.initializer && ts.isStringLiteralLike(d.initializer)) out.set(d.name.text, d.initializer.text);
    }
  }
  const declared = (name: ts.BindingName | undefined, into: Set<string>): void => {
    if (!name) return;
    if (ts.isIdentifier(name)) into.add(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) declared(element.name, into);
  };
  const shadowed = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && !top.has(node)) declared(node.name, shadowed);
    else if (ts.isParameter(node) || ts.isBindingElement(node)) declared(node.name, shadowed);
    else if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name) shadowed.add(node.name.text);
    else if (ts.isCatchClause(node) && node.variableDeclaration) declared(node.variableDeclaration.name, shadowed);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const name of shadowed) out.delete(name);
  return out;
}

const isExtend = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "extend";

/** Where a glob's literal text and its unknown parts (`*`, any characters, `/` included) alternate. */
const ANY = "\u0000";

/** A target's path part: the query and fragment dropped, a full URL's origin removed. */
function pathPart(target: string): string {
  const cut = target.search(/[?#]/);
  const bare = cut >= 0 ? target.slice(0, cut) : target;
  // An origin, its scheme or host unknown too (`${proto}://${host}`): up to the first `/` after `://`.
  const origin = /^[^/]*:\/\/[^/]*/.exec(bare);
  return origin ? bare.slice(origin[0].length) || "/" : bare;
}

/**
 * Every request call in source order: its verb, its address as a glob (literal text, module
 * const strings resolved, any other part unknown), and whether it sits inside a `.extend(`
 * fixture. `fetch(url, { method })` is a request of that method; one Peeps can't read is
 * `unknown`.
 */
function requests(source: ts.SourceFile): Array<{ verb: string; address: string; inFixture: boolean }> {
  const consts = strings(source);
  const out: Array<{ verb: string; address: string; inFixture: boolean }> = [];
  const target = (first: ts.Expression | undefined): string => {
    if (!first) return ANY;
    if (ts.isStringLiteralLike(first)) return first.text;
    if (ts.isIdentifier(first)) return consts.get(first.text) ?? ANY;
    if (ts.isTemplateExpression(first))
      return first.head.text + first.templateSpans.map((span) => (ts.isIdentifier(span.expression) && consts.has(span.expression.text) ? consts.get(span.expression.text)! : ANY) + span.literal.text).join("");
    return ANY;
  };
  // No options: a GET. Options Peeps can't read whole (a variable, a spread, a shorthand or computed key): any method (A12 review: sol 4).
  const methodOf = (options: ts.Expression | undefined): string => {
    if (!options) return "get";
    if (!ts.isObjectLiteralExpression(options)) return "unknown";
    for (const p of options.properties) {
      if (ts.isSpreadAssignment(p) || ts.isShorthandPropertyAssignment(p) || (p.name !== undefined && ts.isComputedPropertyName(p.name))) {
        if (!ts.isShorthandPropertyAssignment(p) || p.name.text === "method") return "unknown";
        continue;
      }
      const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null;
      if (name !== "method") continue;
      return ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer) ? p.initializer.text.toLowerCase() : "unknown";
    }
    return "get";
  };
  const visit = (node: ts.Node, inFixture: boolean) => {
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && REQUEST_VERBS.has(node.expression.name.text)) {
        const verb = node.expression.name.text;
        out.push({ verb: verb === "fetch" ? methodOf(node.arguments[1]) : verb, address: target(node.arguments[0]), inFixture });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "fetch") out.push({ verb: methodOf(node.arguments[1]), address: target(node.arguments[0]), inFixture });
      // `request[verb](…)`: a request whose method Peeps can't read (Fable N3).
      else if (ts.isElementAccessExpression(node.expression) && !ts.isStringLiteralLike(node.expression.argumentExpression)) out.push({ verb: "unknown", address: target(node.arguments[0]), inFixture });
      else if (ts.isElementAccessExpression(node.expression) && ts.isStringLiteralLike(node.expression.argumentExpression) && REQUEST_VERBS.has(node.expression.argumentExpression.text)) {
        const verb = node.expression.argumentExpression.text;
        out.push({ verb: verb === "fetch" ? methodOf(node.arguments[1]) : verb, address: target(node.arguments[0]), inFixture });
      }
    }
    const inner = inFixture || isExtend(node);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, false);
  return out;
}

/** The literal path an address names, or null when any part of it is unknown. */
const literalPath = (address: string): string | null => (address.includes(ANY) ? null : pathPart(address));

/** Whether an address could be this path: its unknown parts match any characters, `/` included. */
function couldBe(address: string, path: string): boolean {
  const pattern = pathPart(address).split(ANY).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*");
  return new RegExp(`^${pattern}$`).test(path);
}

/** The project's total-reset route: the first POST made inside its fixture extension, or null. */
export function totalResetPath(fixtures: SpecSource): string | null {
  const reset = requests(parse(fixtures)).find((r) => r.inFixture && r.verb === "post");
  return reset ? literalPath(reset.address) : null;
}

/**
 * Whether the fixture extension, after it hands the test over (`use(`), closes every browser
 * context and disposes every request context a test left open (FINAL §3.3 point 3; Fable B3):
 * a `.close()` on each element of an enumeration of contexts (`browser.contexts()`,
 * `_allContexts()`), and a `.dispose()` on each element of an enumeration of request contexts
 * (`request._contexts`), by `map`/`forEach` or `for … of`. Closing a fixture argument (`context`,
 * `page`, `request`) closes only what Playwright closes anyway: it proves nothing.
 */
export function teardownProven(fixtures: SpecSource): boolean {
  let proven = false;
  const inFixture = (node: ts.Node): void => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      // Locals' initialisers, to read what an enumeration names (`const open = …_allContexts`).
      const inits = new Map<string, ts.Expression>();
      const collect = (inner: ts.Node): void => {
        if (ts.isVariableDeclaration(inner) && ts.isIdentifier(inner.name) && inner.initializer) inits.set(inner.name.text, inner.initializer);
        ts.forEachChild(inner, collect);
      };
      collect(node);
      const names = (expression: ts.Node, seen = new Set<string>()): string => {
        let text = expression.getText();
        const visitIds = (inner: ts.Node): void => {
          if (ts.isIdentifier(inner) && inits.has(inner.text) && !seen.has(inner.text)) {
            seen.add(inner.text);
            text += ` ${names(inits.get(inner.text)!, seen)}`;
          }
          ts.forEachChild(inner, visitIds);
        };
        visitIds(expression);
        return text;
      };
      const enumerates = (receiver: ts.Node, what: RegExp) => what.test(names(receiver));
      // A call `m(x)` closing or disposing its own parameter, applied over `receiver` (map/forEach), or a for-of body.
      const overEach = (fn: ts.Node, method: string): boolean => {
        if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters.length === 0 || !ts.isIdentifier(fn.parameters[0]!.name)) return false;
        const param = fn.parameters[0]!.name.text;
        let found = false;
        const walk = (inner: ts.Node): void => {
          if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && inner.expression.name.text === method && ts.isIdentifier(inner.expression.expression) && inner.expression.expression.text === param) found = true;
          ts.forEachChild(inner, walk);
        };
        walk(fn);
        return found;
      };
      let used = false;
      let closes = false;
      let disposes = false;
      const CONTEXTS = /contexts\(\)|_allContexts/;
      const REQUESTS = /_contexts\b/;
      const walk = (inner: ts.Node): void => {
        if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === "use") used = true;
        else if (used && ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && ["map", "forEach"].includes(inner.expression.name.text) && inner.arguments[0]) {
          const receiver = inner.expression.expression;
          if (overEach(inner.arguments[0], "close") && enumerates(receiver, CONTEXTS)) closes = true;
          if (overEach(inner.arguments[0], "dispose") && enumerates(receiver, REQUESTS)) disposes = true;
        } else if (used && ts.isForOfStatement(inner) && ts.isVariableDeclarationList(inner.initializer) && ts.isIdentifier(inner.initializer.declarations[0]!.name)) {
          const loopVar = inner.initializer.declarations[0]!.name.text;
          let callsClose = false;
          let callsDispose = false;
          const scan = (n: ts.Node): void => {
            if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === loopVar) {
              if (n.expression.name.text === "close") callsClose = true;
              if (n.expression.name.text === "dispose") callsDispose = true;
            }
            ts.forEachChild(n, scan);
          };
          scan(inner.statement);
          if (callsClose && enumerates(inner.expression, CONTEXTS)) closes = true;
          if (callsDispose && enumerates(inner.expression, REQUESTS)) disposes = true;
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
  visit(parseWithParents(fixtures));
  return proven;
}

const parseWithParents = ({ file, text }: SpecSource) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** Whether an address could reach a total-reset target: a literal path, or a route pattern (`:id`, `*`, `**`). */
function couldReach(address: string, target: string): boolean {
  if (!/[:*[]/.test(target)) return couldBe(address, target);
  // A route pattern: a literal address is matched against it; one with an unknown part could be anything it holds.
  const literal = literalPath(address);
  return literal === null || surfaceMeetsPath(target, literal);
}

/** A path's first directory: the tree a spec and its helpers share. */
const topOf = (file: string): string => (file.includes("/") ? file.slice(0, file.indexOf("/")) : "");

/** A spec's relative imports, each a repository-relative module path candidate list. */
function relativeImports(source: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const statement of source.statements) {
    const spec = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
    if (spec && spec.startsWith(".") && !(ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly)) out.push(spec);
  }
  return out;
}

/**
 * The spec files whose own code, or a helper module they import, POSTs to a total-reset route,
 * sorted. A POST, or a request whose method Peeps can't read, counts when its address could be
 * one of the reset targets (the fixture's reset path, or any route proven a total reset): its
 * unknown parts (a substitution, a URL Peeps can't read) match anything, so `${X}` alone still
 * could; one with a literal part a reset path can't hold (`/api/lab/devices/${id}/release`) is an
 * ordinary request. Relative imports within the specs' own tree are followed to a fixed point
 * (a fixture's `.extend` is still not the spec's own code; a module outside the tree is the
 * app's, not a test helper); with `read`, a helper Peeps can't read may hold a reset, so its
 * spec counts (Fable N1, N4).
 */
export function contractFiles(specs: readonly SpecSource[], reset: string | null | readonly string[], read?: (file: string) => string | null): string[] {
  const targets = reset === null ? [] : typeof reset === "string" ? [reset] : [...reset];
  if (targets.length === 0) return [];
  const reaches = (source: ts.SourceFile) => requests(source).some((r) => !r.inFixture && (r.verb === "post" || r.verb === "unknown") && targets.some((target) => couldReach(r.address, target)));
  // Each helper module, by its file: whether it, or anything it imports, reaches a reset; null while being read.
  const helpers = new Map<string, boolean | null>();
  const helperReaches = (from: string, spec: string, root: string): boolean => {
    if (!read) return false;
    const base = path.normalize(path.join(path.dirname(from), spec));
    // A helper lives in the specs' own tree; a module outside it (`../lib/…`) is the app's code, not a test helper.
    if (topOf(base) !== root) return false;
    for (const candidate of FIXTURE_EXTENSIONS.map((ext) => base + ext)) {
      const known = helpers.get(candidate);
      if (known !== undefined) return known === true;
      const text = read(candidate);
      if (text === null) continue;
      helpers.set(candidate, null);
      const source = parse({ file: candidate, text });
      const found = reaches(source) || relativeImports(source).some((next) => helperReaches(candidate, next, root));
      helpers.set(candidate, found);
      return found;
    }
    // A relative module Peeps can't read may hold the reset call.
    return true;
  };
  return specs
    .filter((spec) => {
      const source = parse(spec);
      return reaches(source) || relativeImports(source).some((next) => helperReaches(spec.file, next, topOf(spec.file)));
    })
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
 * and whether every spec takes `test` from a readable fixture module that proves its teardown.
 * One that doesn't (a package's `test`, a module Peeps can't read) runs no teardown of ours, so
 * none is proven; none found proves nothing.
 */
export function projectFixtureFacts(specs: readonly string[], read: (file: string) => string | null): { resetPath: string | null; teardownProven: boolean } {
  const { resetPath, teardownProven } = fixtureFactsRead(specs, read);
  return { resetPath, teardownProven };
}

/** `projectFixtureFacts`, and whether every spec and every fixture module a spec names was read. */
function fixtureFactsRead(specs: readonly string[], read: (file: string) => string | null): { resetPath: string | null; teardownProven: boolean; complete: boolean } {
  const found = new Set<string | null>();
  const seen = new Set<string>();
  let teardown = true;
  let complete = true;
  for (const spec of specs) {
    const text = read(spec);
    if (text === null) complete = false;
    const module = text === null ? null : fixtureModuleOf({ file: spec, text });
    // A spec whose `test` isn't a readable fixture module's runs no teardown of ours (Fable B1).
    if (module === null) {
      teardown = false;
      continue;
    }
    const base = path.normalize(path.join(path.dirname(spec), module));
    let resolved = false;
    for (const candidate of FIXTURE_EXTENSIONS.map((ext) => base + ext)) {
      if (seen.has(candidate)) {
        resolved = true;
        break;
      }
      const source = read(candidate);
      if (source === null) continue;
      resolved = true;
      seen.add(candidate);
      found.add(totalResetPath({ file: candidate, text: source }));
      if (!teardownProven({ file: candidate, text: source })) teardown = false;
      break;
    }
    if (!resolved) {
      complete = false;
      teardown = false;
    }
  }
  found.delete(null);
  const resetPath = found.size === 1 ? [...found][0]! : null;
  return { resetPath, teardownProven: resetPath !== null && seen.size > 0 && teardown, complete };
}

/**
 * The scanner's answer for a recording (A12): the fixture facts, and the contract files only
 * when the reset route is resolved and every spec and fixture module a spec names was read.
 * Anything less is `contracts: null`, so the recording writes no contracts part (version 2),
 * never an empty list read as "none" (A12 review: Opus 8, sol 8).
 */
export function contractsAnswer(specs: readonly string[], read: (file: string) => string | null): { resetPath: string | null; teardownProven: boolean; contracts: string[] | null } {
  const facts = fixtureFactsRead(specs, read);
  const sources = specs.flatMap((file) => {
    const text = read(file);
    return text === null ? [] : [{ file, text }];
  });
  const whole = facts.complete && facts.resetPath !== null && sources.length === specs.length;
  return { resetPath: facts.resetPath, teardownProven: facts.teardownProven, contracts: whole ? contractFiles(sources, facts.resetPath) : null };
}
