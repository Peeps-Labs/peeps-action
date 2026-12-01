/**
 * What each test can observe (PQA-3201 A5, FINAL §3.2): `observable(t)`, read from the
 * syntax of its spec and of the app, never from a recording. Pure over the tracked files.
 *
 * **Seeds.** The addresses a test opens, as literal or const-resolved values: `goto`,
 * `request.<verb>`, `fetch`; its fixtures' (an auto fixture's reset), its hooks' and the
 * helpers it calls with literal arguments; one per value of a parameterised case. A browser
 * seed opens a document; a raw seed (`request.*`, `fetch`) reads its answer as text, so it
 * activates nothing, and it follows redirects unless `maxRedirects: 0`.
 *
 * **Closure.** From each page a document opens, every edge to a fixed point: every
 * `<Link>`, `<a>` and `<form>` target, `redirect()`, `permanentRedirect()`,
 * `NextResponse.redirect`, `router.*` and every request the page's modules make (mount-time
 * fetches included), over the page's whole import closure and its layouts. Release one
 * closes interaction edges to the full reachable closure, so a prefetched page's own links
 * and mount fetches are in too.
 *
 * **All routes.** A test whose bound can't be read is all-routes, named: `script` for an
 * `evaluate` the scanner can't positively recognise as read-only, and `addInitScript`,
 * `route`, `exposeFunction`; `response` for an address taken from a response; `address`
 * for one it can't read, in the test or in app code the test reaches. An interpolated
 * segment folds to `*+` only on the app side, where A3's fold applies; on the test side an
 * unread value is an unknown dependency, so the test is all-routes (BUILD-PLAN §10).
 */
import path from "node:path/posix";
import ts from "typescript";
import { addressOf, fetchedPath } from "../reach/adapters/fetch";
import { nextEntry } from "../reach/adapters/next";
import { surfaceMeetsFetched } from "../reach/match";
import { Resolver } from "../reach/text-graph";
import type { AllRoutesCause, TestBound } from "../evidence/server/bound-types";

export interface TestBoundInput {
  /** Tracked files, repo-relative. */
  files: string[];
  read: (file: string) => string;
  /** The suite's spec files, repo-relative. */
  specs: string[];
  /** Where Next apps sit: "" at the repository's root, `apps/web` in a monorepo. */
  appRoots: string[];
}

export interface TestBoundResult {
  file: string;
  /** The `test(` call's line, 1-based, as Playwright's list locates the test. */
  line: number;
  /** As written: a template title keeps its `${…}`. */
  title: string;
  bound: TestBound;
}

const ENTRY = /^(?:page|route)\.[cm]?[jt]sx?$/;
const LAYOUT = /^(?:layout|template)\.[cm]?[jt]sx?$/;
const IMPORT = /(?:\bimport\s+(?:[^'"`;]*?\sfrom\s*)?|\bexport\s+[^'"`;]*?\sfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(["'])([^"']+)\1/g;
const CAUSE_ORDER: AllRoutesCause[] = ["script", "response", "address"];
const SCRIPTS = new Set(["addInitScript", "route", "routeFromHAR", "routeWebSocket", "exposeFunction", "exposeBinding"]);
const EVALUATES = new Set(["evaluate", "evaluateHandle", "evaluateAll", "$eval", "$$eval", "waitForFunction"]);
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"]);
const HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"]);
const MAX_VALUES = 64;

// ---------------------------------------------------------------------------
// The app: routes, each with its edges
// ---------------------------------------------------------------------------

interface RouteEdges {
  pattern: string;
  /** Where a document on this page can go: links, forms, router calls, requests. */
  nav: string[];
  /** Where answering a request to it sends the client. */
  redirects: string[];
  /** It has an edge whose address can't be read. */
  unresolved: boolean;
}

function parse(file: string, text: string): ts.SourceFile | null {
  try {
    return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  } catch {
    return null;
  }
}

/** A module's string constants, for addresses written through them. */
function moduleConsts(source: ts.SourceFile): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    const list = ts.isVariableStatement(statement) ? statement.declarationList : null;
    if (!list || !(list.flags & ts.NodeFlags.Const)) continue;
    for (const d of list.declarations) if (ts.isIdentifier(d.name) && d.initializer) out.set(d.name.text, d.initializer);
  }
  return out;
}

/** An app-side address as text, a module constant's value inlined and anything else `${x}`; null with nothing to read. */
function appAddress(node: ts.Expression | undefined, consts: Map<string, ts.Expression>, depth = 0): string | null {
  if (!node || depth > 4) return null;
  if (ts.isIdentifier(node)) return consts.has(node.text) ? appAddress(consts.get(node.text), consts, depth + 1) : null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return appAddress(node.expression, consts, depth);
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => (appAddress(span.expression, consts, depth + 1) ?? "${x}") + span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return (appAddress(node.left, consts, depth + 1) ?? "${x}") + (appAddress(node.right, consts, depth + 1) ?? "${x}");
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL") return appAddress(node.arguments?.[0], consts, depth + 1);
  return addressOf(node);
}

/** An app-side address as a fetched path (A3's fold: an interpolated segment is `*+`), or null. */
function appPath(node: ts.Expression | undefined, consts: Map<string, ts.Expression>): string | null {
  const address = appAddress(node, consts);
  if (address === null) return null;
  // An origin before the path, however many values make it up (`${origin}${BASE}/x` with BASE inlined).
  return fetchedPath(address.replace(/^(?:\$\{x\})+(?=\/)/, ""))?.path ?? null;
}

export function appEdges(file: string, text: string): { nav: string[]; redirects: string[]; unresolved: boolean } {
  const source = parse(file, text);
  if (!source) return { nav: [], redirects: [], unresolved: true };
  const consts = moduleConsts(source);
  const nav: string[] = [];
  const redirects: string[] = [];
  let unresolved = false;
  const add = (into: string[], node: ts.Expression | undefined) => {
    // `?step=2` or `#top`: the same page, whatever follows.
    const raw = appAddress(node, consts);
    if (raw !== null && /^[?#]/.test(raw)) return;
    const p = appPath(node, consts);
    if (p === null) unresolved = true;
    else into.push(p);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const element = node.parent.parent;
      const tag = ts.isJsxOpeningElement(element) || ts.isJsxSelfClosingElement(element) ? element.tagName.getText(source) : "";
      const attr = node.name.text;
      if (((tag === "Link" || tag === "a") && attr === "href") || (tag === "form" && attr === "action")) {
        const value = node.initializer;
        if (value && ts.isStringLiteral(value)) add(nav, value);
        else if (value && ts.isJsxExpression(value)) add(nav, value.expression);
        else unresolved = true;
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const object = ts.isPropertyAccessExpression(callee) ? callee.expression.getText(source) : "";
      if (ts.isIdentifier(callee) && (name === "redirect" || name === "permanentRedirect")) add(redirects, node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && (name === "redirect" || name === "rewrite") && object === "NextResponse") add(redirects, node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && /router$/i.test(object) && (name === "push" || name === "replace" || name === "prefetch")) add(nav, node.arguments[0]);
      else if ((ts.isIdentifier(callee) && name === "fetch") || (ts.isPropertyAccessExpression(callee) && ["globalThis", "window", "axios"].includes(object) && (name === "fetch" || VERBS.has(name)))) {
        // A request this page's code makes: from the server, or once mounted.
        const p = appPath(node.arguments[0], consts);
        if (p === null) unresolved = true;
        else if (p.startsWith("/")) nav.push(p);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { nav, redirects, unresolved };
}

export function appGraph(input: TestBoundInput): RouteEdges[] {
  const files = new Set(input.files);
  const resolver = new Resolver(files, input.read);
  const text = (file: string): string | null => {
    try {
      return input.read(file);
    } catch {
      return null;
    }
  };
  const edgesOf = new Map<string, ReturnType<typeof appEdges>>();
  const moduleEdges = (file: string) => {
    let edges = edgesOf.get(file);
    if (!edges) {
      const t = text(file);
      edges = t === null ? { nav: [], redirects: [], unresolved: true } : appEdges(file, t);
      edgesOf.set(file, edges);
    }
    return edges;
  };
  const closureOf = (entry: string): string[] => {
    const seen = new Set<string>();
    const stack = [entry];
    // The layouts above a page render with it.
    let dir = path.dirname(entry);
    for (;;) {
      for (const f of input.files) if (path.dirname(f) === dir && LAYOUT.test(path.basename(f))) stack.push(f);
      if (dir === "." || !input.appRoots.some((root) => dir.startsWith(root === "" ? "" : root))) break;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    while (stack.length > 0) {
      const file = stack.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const t = text(file);
      if (t === null) continue;
      for (const m of t.matchAll(IMPORT)) {
        const target = resolver.resolve(file, m[2]!);
        if (target && /\.[cm]?[jt]sx?$/.test(target)) stack.push(target);
      }
    }
    return [...seen];
  };
  const routes: RouteEdges[] = [];
  for (const file of input.files) {
    if (!ENTRY.test(path.basename(file))) continue;
    const pattern = nextEntry(file, input.appRoots);
    if (pattern === null) continue;
    const nav = new Set<string>();
    const redirects = new Set<string>();
    let unresolved = false;
    const entryEdges = moduleEdges(file);
    for (const r of entryEdges.redirects) redirects.add(r);
    for (const module of closureOf(file)) {
      const e = moduleEdges(module);
      for (const n of e.nav) nav.add(n);
      // A redirect anywhere in the closure is where a request to this route can be sent.
      for (const r of e.redirects) redirects.add(r);
      unresolved ||= e.unresolved;
    }
    routes.push({ pattern, nav: [...nav], redirects: [...redirects], unresolved });
  }
  return routes;
}

// ---------------------------------------------------------------------------
// The tests: seeds per test call
// ---------------------------------------------------------------------------

type Binding = { kind: "expr"; expr: ts.Expression; env: Env } | { kind: "each"; exprs: ts.Expression[]; env: Env } | { kind: "response" } | { kind: "fn"; fn: ts.FunctionLikeDeclaration; env: Env };

interface Env {
  names: Map<string, Binding>;
  parent: Env | null;
}

const lookup = (env: Env | null, name: string): Binding | undefined => {
  for (let e = env; e; e = e.parent) {
    const b = e.names.get(name);
    if (b) return b;
  }
  return undefined;
};

interface Seed {
  path: string;
  browser: boolean;
  follow: boolean;
}

interface Collected {
  seeds: Seed[];
  causes: Set<AllRoutesCause>;
}

/** The values an expression can take: strings, or object literals for `c.id`; null when unknown. */
type Value = { kind: "string"; text: string } | { kind: "object"; expr: ts.ObjectLiteralExpression; env: Env };

function valuesOf(node: ts.Expression, env: Env, depth = 0): { values: Value[] | null; response: boolean } {
  const none = { values: null, response: false };
  if (depth > 8) return none;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return valuesOf(node.expression, env, depth + 1);
  if (ts.isStringLiteralLike(node)) return { values: [{ kind: "string", text: node.text }], response: false };
  if (ts.isNumericLiteral(node)) return { values: [{ kind: "string", text: node.text }], response: false };
  if (ts.isObjectLiteralExpression(node)) return { values: [{ kind: "object", expr: node, env }], response: false };
  if (ts.isTemplateExpression(node)) {
    let acc = [node.head.text];
    let response = false;
    for (const span of node.templateSpans) {
      const v = valuesOf(span.expression, env, depth + 1);
      response ||= v.response;
      const texts = v.values?.filter((x) => x.kind === "string").map((x) => (x as { text: string }).text) ?? ["${x}"];
      acc = acc.flatMap((a) => texts.map((t) => a + t + span.literal.text)).slice(0, MAX_VALUES);
    }
    return { values: acc.map((text) => ({ kind: "string", text })), response };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = valuesOf(node.left, env, depth + 1);
    const r = valuesOf(node.right, env, depth + 1);
    const lt = l.values?.filter((x) => x.kind === "string").map((x) => (x as { text: string }).text) ?? ["${x}"];
    const rt = r.values?.filter((x) => x.kind === "string").map((x) => (x as { text: string }).text) ?? ["${x}"];
    return { values: lt.flatMap((a) => rt.map((b) => ({ kind: "string" as const, text: a + b }))).slice(0, MAX_VALUES), response: l.response || r.response };
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.[0]) return valuesOf(node.arguments[0], env, depth + 1);
  if (ts.isIdentifier(node)) {
    const b = lookup(env, node.text);
    if (!b) return none;
    if (b.kind === "response") return { values: null, response: true };
    if (b.kind === "expr") return valuesOf(b.expr, b.env, depth + 1);
    if (b.kind === "each") {
      const all: Value[] = [];
      let response = false;
      for (const e of b.exprs) {
        const v = valuesOf(e, b.env, depth + 1);
        response ||= v.response;
        if (!v.values) return { values: null, response };
        all.push(...v.values);
      }
      return { values: all.slice(0, MAX_VALUES), response };
    }
    return none;
  }
  if (ts.isPropertyAccessExpression(node)) {
    const of = valuesOf(node.expression, env, depth + 1);
    if (of.response) return { values: null, response: true };
    if (!of.values) return none;
    const out: Value[] = [];
    for (const v of of.values) {
      if (v.kind !== "object") return none;
      const prop = v.expr.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === node.name.text) as ts.PropertyAssignment | undefined;
      if (!prop) return none;
      const inner = valuesOf(prop.initializer, v.env, depth + 1);
      if (!inner.values) return inner;
      out.push(...inner.values);
    }
    return { values: out, response: false };
  }
  // An address read from a response: `(await res.json()).link`.
  if (node.getText().includes(".json()")) return { values: null, response: true };
  return none;
}

/** The path an address names, or why it can't be read. */
function seedPath(text: string): string | null {
  const noQuery = text.split(/[?#]/)[0]!;
  const fetched = fetchedPath(noQuery);
  if (!fetched) return null;
  // A value the test can't read, past a base: an unknown dependency on the v3 route path.
  if (fetched.path.includes("*+")) return null;
  return fetched.path;
}

const ALLOWED_GLOBALS = new Set(["document", "Array", "Node", "Math", "JSON", "Number", "String", "Boolean", "getComputedStyle", "undefined", "NaN", "Infinity", "console"]);
const ALLOWED_MEMBERS = new Set([
  "querySelector", "querySelectorAll", "getElementById", "getElementsByTagName", "getElementsByClassName", "from", "isArray",
  "map", "filter", "some", "every", "find", "findIndex", "forEach", "reduce", "includes", "indexOf", "join", "split", "slice", "trim", "toLowerCase", "toUpperCase", "startsWith", "endsWith",
  "length", "children", "childNodes", "outerHTML", "innerHTML", "textContent", "innerText", "getAttribute", "hasAttribute", "compareDocumentPosition",
  "DOCUMENT_POSITION_FOLLOWING", "DOCUMENT_POSITION_PRECEDING", "DOCUMENT_POSITION_CONTAINS", "DOCUMENT_POSITION_CONTAINED_BY",
  "parentElement", "nextElementSibling", "previousElementSibling", "firstElementChild", "lastElementChild", "tagName", "nodeName", "className", "classList", "contains",
  "closest", "matches", "dataset", "value", "checked", "disabled", "id", "name", "getBoundingClientRect", "width", "height", "top", "left", "bottom", "right",
  "keys", "values", "entries", "stringify", "parse", "max", "min", "round", "floor", "ceil", "abs", "log", "body", "documentElement", "head", "title",
]);
const ASSIGNING = new Set([ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken]);

/**
 * Positive recognition (FINAL §3.2): a callback is read-only when every operation and
 * receiver in it, nested callbacks included, is a recognised DOM read. Anything else, such
 * as `new Image().src = …`, could send a request no denylist names.
 */
function readOnlyCallback(fn: ts.Node): boolean {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  const locals = new Set<string>();
  const declare = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) locals.add(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) declare(element.name);
  };
  let ok = true;
  const visit = (node: ts.Node): void => {
    if (!ok) return;
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) declare(node.name);
    if (ts.isNewExpression(node)) ok = false;
    else if (ts.isBinaryExpression(node) && ASSIGNING.has(node.operatorToken.kind) && !(ts.isIdentifier(node.left) && locals.has(node.left.text))) ok = false;
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) && !(ts.isIdentifier(node.operand) && locals.has(node.operand.text))) ok = false;
    else if (ts.isDeleteExpression(node) || ts.isTaggedTemplateExpression(node)) ok = false;
    else if (ts.isPropertyAccessExpression(node) && !ALLOWED_MEMBERS.has(node.name.text)) ok = false;
    else if (ts.isIdentifier(node) && !isNameOnly(node) && !locals.has(node.text) && !ALLOWED_GLOBALS.has(node.text)) ok = false;
    ts.forEachChild(node, visit);
  };
  // Parameters first, so a body's use of them reads as local.
  for (const p of (fn as ts.FunctionLikeDeclaration).parameters) declare(p.name);
  visit((fn as ts.FunctionLikeDeclaration).body!);
  return ok;
}

/** An identifier that names, rather than reads: a property name, a declaration, a parameter. */
function isNameOnly(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node)
  );
}

/** What a function body does: its seeds and causes, helpers followed with their arguments bound. */
function collect(body: ts.Node, env: Env, into: Collected, depth = 0): void {
  const local: Env = { names: new Map(), parent: env };
  const bindDeclaration = (d: ts.VariableDeclaration) => {
    if (!d.initializer) return;
    const fromResponse = d.initializer.getText().includes(".json()");
    if (ts.isIdentifier(d.name)) local.names.set(d.name.text, fromResponse ? { kind: "response" } : { kind: "expr", expr: d.initializer, env: local });
    else if (fromResponse) for (const e of d.name.elements) if (!ts.isOmittedExpression(e) && ts.isIdentifier(e.name)) local.names.set(e.name.text, { kind: "response" });
  };
  const address = (node: ts.Expression | undefined): string[] | AllRoutesCause => {
    if (!node) return "address";
    const v = valuesOf(node, local);
    if (v.response) return "response";
    if (!v.values) return "address";
    const paths: string[] = [];
    for (const value of v.values) {
      if (value.kind !== "string") return "address";
      const p = seedPath(value.text);
      if (p === null) return "address";
      paths.push(p);
    }
    return paths;
  };
  const seed = (node: ts.Expression | undefined, browser: boolean, follow: boolean) => {
    const got = address(node);
    if (typeof got === "string") into.causes.add(got);
    else for (const p of got) into.seeds.push({ path: p, browser, follow });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) bindDeclaration(node);
    if (ts.isFunctionDeclaration(node) && node.name) local.names.set(node.name.text, { kind: "fn", fn: node, env: local });
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      const object = ts.isPropertyAccessExpression(callee) ? callee.expression.getText() : "";
      if (ts.isPropertyAccessExpression(callee) && name === "goto") seed(node.arguments[0], true, true);
      else if (ts.isPropertyAccessExpression(callee) && VERBS.has(name) && /(?:^|\.)request$|Request$|^api|Context$/i.test(object)) {
        const options = node.arguments[1];
        const stop = !!options && ts.isObjectLiteralExpression(options) && options.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === "maxRedirects" && p.initializer.getText() === "0");
        seed(node.arguments[0], false, !stop);
      } else if (ts.isIdentifier(callee) && name === "fetch") seed(node.arguments[0], false, true);
      else if (ts.isPropertyAccessExpression(callee) && SCRIPTS.has(name)) into.causes.add("script");
      else if (ts.isPropertyAccessExpression(callee) && EVALUATES.has(name)) {
        const callback = node.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a) || ts.isStringLiteralLike(a));
        if (!callback || !readOnlyCallback(callback)) into.causes.add("script");
        // Its callback runs in the browser: nothing in it is a seed.
        for (const a of node.arguments) if (a !== callback) visit(a);
        return;
      } else if (ts.isIdentifier(callee) && depth < 4) {
        const helper = lookup(local, name);
        if (helper?.kind === "fn" && helper.fn.body) {
          const bound: Env = { names: new Map(), parent: helper.env };
          helper.fn.parameters.forEach((p, i) => {
            const arg = node.arguments[i];
            if (ts.isIdentifier(p.name) && arg) bound.names.set(p.name.text, { kind: "expr", expr: arg, env: local });
          });
          collect(helper.fn.body, bound, into, depth + 1);
        } else if (helper?.kind === "expr" && (ts.isArrowFunction(helper.expr) || ts.isFunctionExpression(helper.expr))) {
          const fn = helper.expr;
          const bound: Env = { names: new Map(), parent: helper.env };
          fn.parameters.forEach((p, i) => {
            const arg = node.arguments[i];
            if (ts.isIdentifier(p.name) && arg) bound.names.set(p.name.text, { kind: "expr", expr: arg, env: local });
          });
          collect(fn.body, bound, into, depth + 1);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
}

interface Scope {
  env: Env;
  hooks: Collected;
  parent: Scope | null;
}

const emptyCollected = (): Collected => ({ seeds: [], causes: new Set() });

function merge(into: Collected, from: Collected) {
  into.seeds.push(...from.seeds);
  for (const c of from.causes) into.causes.add(c);
}

/** A test call's title and body, or null: `test(…)`, `test.only(…)` and the like, never `test.describe`. */
function testCall(node: ts.CallExpression, testNames: Set<string>): { title: ts.Expression; fn: ts.FunctionLikeDeclaration } | null {
  const callee = node.expression;
  const root = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : null;
  if (!root || !testNames.has(root)) return null;
  if (ts.isPropertyAccessExpression(callee) && !["only", "skip", "fixme", "slow", "fail"].includes(callee.name.text)) return null;
  const [title] = node.arguments;
  const fn = [...node.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as ts.FunctionLikeDeclaration | undefined;
  if (!title || !fn || !(ts.isStringLiteralLike(title) || ts.isTemplateExpression(title))) return null;
  return { title, fn };
}

/** The seeds of every fixture a spec's `test` comes from: the functions in its `.extend({…})`. */
function fixtureSeeds(spec: string, source: ts.SourceFile, resolver: Resolver, read: (f: string) => string, seen = new Set<string>()): Collected {
  const out = emptyCollected();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const target = resolver.resolve(spec, statement.moduleSpecifier.text);
    if (!target || seen.has(target)) continue;
    seen.add(target);
    let text: string;
    try {
      text = read(target);
    } catch {
      continue;
    }
    const module = parse(target, text);
    if (!module) continue;
    const env: Env = { names: new Map(), parent: null };
    for (const [name, expr] of moduleConsts(module)) env.names.set(name, { kind: "expr", expr, env });
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "extend") {
        for (const arg of node.arguments) collect(arg, env, out);
      }
      ts.forEachChild(node, visit);
    };
    visit(module);
    merge(out, fixtureSeeds(target, module, resolver, read, seen));
  }
  return out;
}

export function testBounds(input: TestBoundInput): TestBoundResult[] {
  const routes = appGraph(input);
  const files = new Set(input.files);
  const resolver = new Resolver(files, input.read);
  const results: TestBoundResult[] = [];

  const matching = (p: string) => routes.filter((r) => surfaceMeetsFetched(r.pattern, p));
  const boundOf = (collected: Collected): TestBound => {
    const cause = CAUSE_ORDER.find((c) => collected.causes.has(c));
    if (cause) return { state: "all_routes", cause };
    const bound = new Set<string>();
    const opened = new Set<RouteEdges>();
    const requested = new Set<RouteEdges>();
    const documents: RouteEdges[] = [];
    let unresolved = false;
    const request = (p: string, follow: boolean): RouteEdges[] => {
      const hit = matching(p);
      if (hit.length === 0) bound.add(p);
      const out: RouteEdges[] = [];
      for (const r of hit) {
        bound.add(r.pattern);
        out.push(r);
        if (follow && !requested.has(r)) {
          requested.add(r);
          for (const target of r.redirects) out.push(...request(target, true));
        }
      }
      return out;
    };
    for (const s of collected.seeds) {
      const reached = request(s.path, s.follow);
      if (s.browser) documents.push(...reached);
    }
    // A document's every edge, to a fixed point.
    while (documents.length > 0) {
      const r = documents.pop()!;
      if (opened.has(r)) continue;
      opened.add(r);
      unresolved ||= r.unresolved;
      for (const target of [...r.nav, ...r.redirects]) documents.push(...request(target, true));
    }
    if (unresolved) return { state: "all_routes", cause: "address" };
    return { state: "verified", routes: [...bound].sort() };
  };

  for (const spec of input.specs) {
    let text: string;
    try {
      text = input.read(spec);
    } catch {
      continue;
    }
    const source = parse(spec, text);
    if (!source) continue;
    const fixtures = fixtureSeeds(spec, source, resolver, input.read);
    // `test` is whatever the spec imports under that name.
    const testNames = new Set(["test"]);
    for (const statement of source.statements) {
      const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) if ((el.propertyName ?? el.name).text === "test") testNames.add(el.name.text);
      }
    }
    const fileScope: Scope = { env: { names: new Map(), parent: null }, hooks: emptyCollected(), parent: null };
    const hooksOf = (scope: Scope | null): Collected => {
      const all = emptyCollected();
      for (let s = scope; s; s = s.parent) merge(all, s.hooks);
      return all;
    };
    const isHook = (statement: ts.Node) =>
      ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) && ts.isPropertyAccessExpression(statement.expression.expression) && HOOKS.has(statement.expression.expression.name.text);
    // Hooks apply to every test in their scope, wherever they sit in it: read them first.
    function block(node: ts.Node, scope: Scope): void {
      const statements = ts.isSourceFile(node) || ts.isBlock(node) ? [...node.statements] : null;
      if (!statements) return walk(node, scope);
      for (const statement of statements) if (isHook(statement)) walk(statement, scope);
      for (const statement of statements) if (!isHook(statement)) walk(statement, scope);
    }
    const walk = (node: ts.Node, scope: Scope): void => {
      if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer) scope.env.names.set(d.name.text, { kind: "expr", expr: d.initializer, env: scope.env });
        }
      }
      if (ts.isFunctionDeclaration(node) && node.name) scope.env.names.set(node.name.text, { kind: "fn", fn: node, env: scope.env });
      // A parameterised case: one test per element of a const list.
      if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
        const d = node.initializer.declarations[0];
        const list = valuesListOf(node.expression, scope.env);
        const inner: Scope = { env: { names: new Map(), parent: scope.env }, hooks: emptyCollected(), parent: scope };
        // A loop over something not a const list: its values are unknown.
        if (d && ts.isIdentifier(d.name) && list) inner.env.names.set(d.name.text, { kind: "each", exprs: list.exprs, env: list.env });
        block(node.statement, inner);
        return;
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        // `CASES.forEach((c) => test(…))`
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === "forEach") {
          const fn = node.arguments[0];
          const list = valuesListOf(callee.expression, scope.env);
          if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && list) {
            const inner: Scope = { env: { names: new Map(), parent: scope.env }, hooks: emptyCollected(), parent: scope };
            const p = fn.parameters[0];
            if (p && ts.isIdentifier(p.name)) inner.env.names.set(p.name.text, { kind: "each", exprs: list.exprs, env: list.env });
            block(fn.body, inner);
            return;
          }
        }
        const isDescribe = ts.isPropertyAccessExpression(callee) && callee.name.text === "describe" || (ts.isPropertyAccessExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === "describe");
        if (isDescribe) {
          const fn = [...node.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as ts.FunctionLikeDeclaration | undefined;
          if (fn?.body) {
            const inner: Scope = { env: { names: new Map(), parent: scope.env }, hooks: emptyCollected(), parent: scope };
            block(fn.body, inner);
            return;
          }
        }
        if (ts.isPropertyAccessExpression(callee) && HOOKS.has(callee.name.text) && ts.isIdentifier(callee.expression) && testNames.has(callee.expression.text)) {
          const fn = [...node.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as ts.FunctionLikeDeclaration | undefined;
          if (fn?.body) collect(fn.body, scope.env, scope.hooks);
          return;
        }
        const call = testCall(node, testNames);
        if (call && call.fn.body) {
          const collected = emptyCollected();
          merge(collected, fixtures);
          merge(collected, hooksOf(scope));
          collect(call.fn.body, scope.env, collected);
          const title = ts.isStringLiteralLike(call.title) ? call.title.text : call.title.getText(source).slice(1, -1);
          results.push({ file: spec, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, title, bound: boundOf(collected) });
          return;
        }
      }
      ts.forEachChild(node, (child) => walk(child, scope));
    };
    block(source, fileScope);
  }
  return results;
}

/** The elements of a const array literal, wherever the name was bound. */
function valuesListOf(node: ts.Expression, env: Env): { exprs: ts.Expression[]; env: Env } | null {
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(ts.isSpreadElement) ? null : { exprs: [...node.elements], env };
  if (ts.isIdentifier(node)) {
    const b = lookup(env, node.text);
    if (b?.kind === "expr") return valuesListOf(b.expr, b.env);
  }
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return valuesListOf(node.expression, env);
  return null;
}
