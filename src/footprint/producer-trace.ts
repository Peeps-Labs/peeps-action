/**
 * Producer traces (PQA-3201 A6, FINAL §3.2): what an address a test follows can be, proven
 * from the app code that produced it. Pure over the tracked files.
 *
 * A small evaluator over the app's syntax. A value is a set of possibilities: strings (with
 * `${x}` where a part is computed), object and array literals, and `unknown`. It follows:
 * - module constants and imports, function calls (each `return` with the arguments bound),
 *   and a parameter's every call site in the app when nothing binds it;
 * - `??`, `||`, `?:` as the union of both sides; spreads; `await`;
 * - `NextResponse.json(x)` and `Response.json(x)` as the body `x`;
 * - **a two-hop store**: a value read back from a store (`box.get(k)`, an element of what it
 *   holds) has each field every writer in the same module put there (`.push({…})`,
 *   `.set(k, {…})`): writer → store → reader.
 *
 * Three trace shapes then bound tests (A6): a **response literal** (a handler returns a
 * template in a named field: `deviceUrl` → `/lab/device/*+`), the **two-hop store** above
 * (the mail link), and an **array field over a module constant** (the manifest's `CHALLENGES`,
 * 34 ids, each inlined). A part the evaluator can't read keeps the trace honest: it is
 * `${x}`, which the caller folds to `*+` within one path family or refuses.
 */
import path from "node:path/posix";
import ts from "typescript";
import { Resolver } from "../reach/text-graph";

export type PValue =
  | { kind: "str"; text: string }
  | { kind: "obj"; node: ts.ObjectLiteralExpression; ctx: Ctx }
  | { kind: "arr"; node: ts.ArrayLiteralExpression; ctx: Ctx }
  | { kind: "store"; module: string; key: "element" | "holder" }
  | { kind: "unknown"; parent?: boolean };

interface Ctx {
  file: string;
  /** Names bound in this call: parameters to arguments, locals to their initialisers. */
  names: Map<string, { expr: ts.Expression; ctx: Ctx } | { values: PValue[] }>;
  parent: Ctx | null;
  /** The function being evaluated: an unbound parameter of it reads its callers. */
  fn: ts.FunctionLikeDeclaration | null;
  depth: number;
}

const MAX = 64;
const HOST_HEADERS = /^(?:x-forwarded-host|x-forwarded-proto|forwarded|host)$/i;
const MAX_DEPTH = 8;
const UNKNOWN: PValue = { kind: "unknown" };
/** A field read from something the trace can't read: unprovable, never a computed leaf. */
const UNKNOWN_PARENT: PValue = { kind: "unknown", parent: true } as PValue;

export interface ProducerInput {
  files: string[];
  read: (file: string) => string;
}

export class Producers {
  private sources = new Map<string, ts.SourceFile | null>();
  private resolver: Resolver;
  private files: Set<string>;
  /** Every module a trace went through: a producer of what the test follows. */
  touched = new Set<string>();
  /** A trace read a forwarded or host header: its origin is the producing request's, not proven own. */
  hostRead = false;

  constructor(private input: ProducerInput) {
    this.files = new Set(input.files);
    this.resolver = new Resolver(this.files, input.read);
  }

  source(file: string): ts.SourceFile | null {
    if (!this.sources.has(file)) {
      let parsed: ts.SourceFile | null = null;
      try {
        const text = this.input.read(file);
        parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      } catch {
        parsed = null;
      }
      this.sources.set(file, parsed);
    }
    return this.sources.get(file)!;
  }

  /** The bodies a route handler can answer `verb` with, in `file`. */
  handlerBodies(file: string, verb: string): PValue[] {
    const source = this.source(file);
    if (!source) return [UNKNOWN];
    const fn = this.exported(file, verb.toUpperCase());
    if (!fn) return [UNKNOWN];
    this.touched.add(file);
    const ctx: Ctx = { file, names: new Map(), parent: null, fn, depth: 0 };
    return this.returns(fn, ctx).flatMap((v) => this.bodyOf(v));
  }

  /** A response's body: what `NextResponse.json(x)` was given. */
  private bodyOf(v: PValue): PValue[] {
    return [v];
  }

  /** A top-level declaration's function or initialiser, exported or not, by name. */
  private declared(file: string, name: string): { fn?: ts.FunctionLikeDeclaration; init?: ts.Expression } | null {
    const source = this.source(file);
    if (!source) return null;
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return { fn: statement };
      if (ts.isVariableStatement(statement)) {
        for (const d of statement.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || d.name.text !== name || !d.initializer) continue;
          if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) return { fn: d.initializer };
          return { init: d.initializer };
        }
      }
    }
    return null;
  }

  private exported(file: string, name: string): ts.FunctionLikeDeclaration | null {
    return this.declared(file, name)?.fn ?? null;
  }

  /** Where an imported name comes from: the module and its exported name. */
  private imported(file: string, name: string): { file: string; name: string } | null {
    const source = this.source(file);
    if (!source) return null;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const el of bindings.elements) {
        if (el.name.text !== name) continue;
        const target = this.resolver.resolve(file, statement.moduleSpecifier.text);
        return target ? { file: target, name: (el.propertyName ?? el.name).text } : null;
      }
    }
    return null;
  }

  private returns(fn: ts.FunctionLikeDeclaration, ctx: Ctx): PValue[] {
    if (!fn.body) return [UNKNOWN];
    if (!ts.isBlock(fn.body)) return this.evaluate(fn.body, ctx);
    const out: PValue[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) && node !== fn) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) ctx.names.set(node.name.text, { expr: node.initializer, ctx });
      if (ts.isReturnStatement(node) && node.expression) out.push(...this.evaluate(node.expression, ctx));
      ts.forEachChild(node, visit);
    };
    // Declarations first, so a return reads locals declared after it in another branch too.
    const declare = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) && node !== fn) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) ctx.names.set(node.name.text, { expr: node.initializer, ctx });
      ts.forEachChild(node, declare);
    };
    declare(fn.body);
    visit(fn.body);
    return cap(out);
  }

  /** What a function call returns, its parameters bound to the arguments. */
  private call(fn: ts.FunctionLikeDeclaration, file: string, args: readonly ts.Expression[], caller: Ctx): PValue[] {
    if (caller.depth >= MAX_DEPTH) return [UNKNOWN];
    this.touched.add(file);
    const ctx: Ctx = { file, names: new Map(), parent: null, fn, depth: caller.depth + 1 };
    fn.parameters.forEach((p, i) => {
      const arg = args[i];
      if (ts.isIdentifier(p.name)) {
        if (arg) ctx.names.set(p.name.text, { expr: arg, ctx: caller });
        else if (p.initializer) ctx.names.set(p.name.text, { expr: p.initializer, ctx });
      } else if (ts.isObjectBindingPattern(p.name) && arg) {
        for (const el of p.name.elements) {
          if (!ts.isIdentifier(el.name)) continue;
          const field = (el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text);
          ctx.names.set(el.name.text, { values: this.field(this.evaluate(arg, caller), field) });
        }
      }
    });
    return this.returns(fn, ctx);
  }

  /** A field of each possibility: an object's property (spreads included), an array element. */
  field(values: PValue[], name: string): PValue[] {
    const out: PValue[] = [];
    for (const v of values) {
      if (v.kind === "obj") {
        let found = false;
        for (const p of v.node.properties) {
          if (ts.isPropertyAssignment(p) && propertyName(p.name) === name) {
            out.push(...this.evaluate(p.initializer, v.ctx));
            found = true;
          } else if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) {
            out.push(...this.evaluate(p.name, v.ctx));
            found = true;
          } else if (ts.isSpreadAssignment(p)) {
            const spread = this.evaluate(p.expression, v.ctx);
            // A spread the trace can't read could hold any field: it can't vouch for this one.
            if (spread.some((x) => x.kind === "unknown")) return [UNKNOWN_PARENT];
            const inner = this.field(spread, name);
            if (inner.length > 0) {
              out.push(...inner);
              found = true;
            }
          }
        }
        // A body without the field gives the test nothing to follow there.
        void found;
      } else if (v.kind === "store") out.push(...this.storeField(v.module, name));
      else out.push(UNKNOWN);
    }
    return cap(out);
  }

  /** Every element of each possibility that is an array. */
  elements(values: PValue[]): PValue[] {
    const out: PValue[] = [];
    for (const v of values) {
      if (v.kind === "arr") {
        for (const e of v.node.elements) {
          if (ts.isSpreadElement(e)) out.push(...this.elements(this.evaluate(e.expression, v.ctx)));
          else out.push(...this.evaluate(e, v.ctx));
        }
      } else if (v.kind === "store") out.push({ kind: "store", module: v.module, key: "element" });
      else out.push(UNKNOWN);
    }
    return cap(out);
  }

  /** The two-hop store: a field as every writer in the store's module put it. */
  private storeField(module: string, name: string): PValue[] {
    const source = this.source(module);
    if (!source) return [UNKNOWN];
    this.touched.add(module);
    const out: PValue[] = [];
    const visit = (node: ts.Node, fn: ts.FunctionLikeDeclaration | null): void => {
      const here = ts.isFunctionLike(node) && (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) ? (node as ts.FunctionLikeDeclaration) : fn;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["push", "unshift", "set"].includes(node.expression.name.text)) {
        for (const arg of node.arguments) {
          if (!ts.isObjectLiteralExpression(arg)) continue;
          const ctx: Ctx = { file: module, names: new Map(), parent: null, fn: here, depth: 1 };
          out.push(...this.field([{ kind: "obj", node: arg, ctx }], name));
        }
      }
      ts.forEachChild(node, (child) => visit(child, here));
    };
    visit(source, null);
    return out.length > 0 ? cap(out) : [UNKNOWN];
  }

  /** A parameter nothing bound: the union of what every caller in the app passes it. */
  private callers(fn: ts.FunctionLikeDeclaration, file: string, index: number, depth: number): PValue[] {
    const name = functionName(fn);
    if (!name || depth >= MAX_DEPTH) return [UNKNOWN];
    const out: PValue[] = [];
    for (const other of this.files) {
      if (!/\.[cm]?[jt]sx?$/.test(other) || other.includes("node_modules/")) continue;
      const source = this.source(other);
      if (!source || !source.text.includes(name)) continue;
      const local = other === file ? name : this.localNameOf(other, file, name);
      if (!local) continue;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === local) {
          const arg = node.arguments[index];
          const enclosing = enclosingFunction(node);
          const ctx: Ctx = { file: other, names: new Map(), parent: null, fn: enclosing, depth: depth + 1 };
          if (enclosing?.body) declareLocals(enclosing.body, ctx);
          else declareLocals(source, ctx);
          const param = fn.parameters[index];
          out.push(...(arg ? this.evaluate(arg, ctx) : param?.initializer ? this.evaluate(param.initializer, { file, names: new Map(), parent: null, fn, depth: depth + 1 }) : [UNKNOWN]));
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    return out.length > 0 ? cap(out) : [UNKNOWN];
  }

  /** The name `other` imports `name` from `file` under, or null. */
  private localNameOf(other: string, file: string, name: string): string | null {
    const source = this.source(other);
    if (!source) return null;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (this.resolver.resolve(other, statement.moduleSpecifier.text) !== file) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) if ((el.propertyName ?? el.name).text === name) return el.name.text;
    }
    return null;
  }

  /** The possibilities of an expression. */
  evaluate(node: ts.Expression, ctx: Ctx): PValue[] {
    if (ctx.depth > MAX_DEPTH + 4) return [UNKNOWN];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isSatisfiesExpression(node)) return this.evaluate(node.expression, ctx);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return [{ kind: "str", text: node.text }];
    // No value: nothing for a test to follow.
    if (node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined")) return [];
    if (ts.isTemplateExpression(node)) {
      let acc = [node.head.text];
      for (const span of node.templateSpans) {
        const parts = this.evaluate(span.expression, ctx).map((v) => (v.kind === "str" ? v.text : "${x}"));
        acc = acc.flatMap((a) => [...new Set(parts)].map((p) => a + p + span.literal.text)).slice(0, MAX);
      }
      return acc.map((text) => ({ kind: "str", text }));
    }
    if (ts.isObjectLiteralExpression(node)) return [{ kind: "obj", node, ctx }];
    if (ts.isArrayLiteralExpression(node)) return [{ kind: "arr", node, ctx }];
    if (ts.isConditionalExpression(node)) return cap([...this.evaluate(node.whenTrue, ctx), ...this.evaluate(node.whenFalse, ctx)]);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return cap([...this.evaluate(node.left, ctx), ...this.evaluate(node.right, ctx)]);
      if (op === ts.SyntaxKind.PlusToken) {
        const l = this.evaluate(node.left, ctx).map((v) => (v.kind === "str" ? v.text : "${x}"));
        const r = this.evaluate(node.right, ctx).map((v) => (v.kind === "str" ? v.text : "${x}"));
        return l.flatMap((a) => r.map((b) => ({ kind: "str" as const, text: a + b }))).slice(0, MAX);
      }
      return [UNKNOWN];
    }
    if (ts.isIdentifier(node)) return this.name(node.text, ctx);
    // A URL's or request's origin: proven an origin, and derived from the request's Host (review A6-4, sol 8).
    if (ts.isPropertyAccessExpression(node) && (node.name.text === "origin" || node.name.text === "host" || node.name.text === "hostname")) {
      this.hostRead = true;
      return node.name.text === "origin" ? [{ kind: "str", text: "${origin}" }] : [UNKNOWN];
    }
    if (ts.isPropertyAccessExpression(node)) return this.field(this.evaluate(node.expression, ctx), node.name.text);
    if (ts.isElementAccessExpression(node)) {
      const of = this.evaluate(node.expression, ctx);
      if (ts.isNumericLiteral(node.argumentExpression)) return this.elements(of);
      if (ts.isStringLiteralLike(node.argumentExpression)) return this.field(of, node.argumentExpression.text);
      return [UNKNOWN];
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.[0]) return this.evaluate(node.arguments[0], ctx);
    if (ts.isCallExpression(node)) return this.callExpr(node, ctx);
    return [UNKNOWN];
  }

  private callExpr(node: ts.CallExpression, ctx: Ctx): PValue[] {
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      const object = callee.expression;
      // A JSON response's body.
      if (method === "json" && ts.isIdentifier(object) && (object.text === "NextResponse" || object.text === "Response")) return node.arguments[0] ? this.evaluate(node.arguments[0], ctx) : [UNKNOWN];
      // `req.headers.get("x-forwarded-host")`: the origin is whatever the producing request said.
      if (method === "get" && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && HOST_HEADERS.test(node.arguments[0].text)) {
        this.hostRead = true;
        return [UNKNOWN];
      }
      if (method === "toLowerCase" || method === "toUpperCase" || method === "trim" || method === "toString") return this.evaluate(object, ctx).map((v) => (v.kind === "str" ? v : UNKNOWN));
      // An element of an array: find, filter, at, sort, slice keep elements; filter and friends keep the array.
      if (["find", "findLast", "at", "pop", "shift"].includes(method)) return this.elements(this.evaluate(object, ctx));
      // A reduce that picks one element (`(best, m) => … ? m : best`): any element, or its seed.
      if (method === "reduce" && node.arguments.length === 2 && picks(node.arguments[0]!)) {
        const seed = node.arguments[1]!;
        return cap([...this.elements(this.evaluate(object, ctx)), ...this.evaluate(seed, ctx)]);
      }
      if (["filter", "slice", "sort", "reverse", "concat", "toSorted"].includes(method)) return this.evaluate(object, ctx);
      // A store read back: `box.get(k)` holds whatever the module's writers put there.
      if (method === "get" && ts.isIdentifier(object)) {
        const values = this.evaluate(object, ctx);
        if (values.some((v) => v.kind === "unknown")) return [{ kind: "store", module: ctx.file, key: "holder" }];
      }
      return [UNKNOWN];
    }
    if (ts.isIdentifier(callee)) {
      const local = this.lookup(callee.text, ctx);
      if (local && "expr" in local && (ts.isArrowFunction(local.expr) || ts.isFunctionExpression(local.expr))) return this.call(local.expr, local.ctx.file, node.arguments, ctx);
      const decl = this.declared(ctx.file, callee.text);
      if (decl?.fn) return this.call(decl.fn, ctx.file, node.arguments, ctx);
      const from = this.imported(ctx.file, callee.text);
      if (from) {
        const target = this.declared(from.file, from.name);
        if (target?.fn) return this.call(target.fn, from.file, node.arguments, ctx);
      }
      if (callee.text === "encodeURIComponent" || callee.text === "String") return node.arguments[0] ? this.evaluate(node.arguments[0], ctx) : [UNKNOWN];
    }
    return [UNKNOWN];
  }

  private lookup(name: string, ctx: Ctx): { expr: ts.Expression; ctx: Ctx } | { values: PValue[] } | undefined {
    for (let c: Ctx | null = ctx; c; c = c.parent) {
      const b = c.names.get(name);
      if (b) return b;
    }
    return undefined;
  }

  private name(name: string, ctx: Ctx): PValue[] {
    const b = this.lookup(name, ctx);
    if (b) return "values" in b ? b.values : this.evaluate(b.expr, b.ctx);
    // An unbound parameter of the function being read: what its callers pass.
    const index = ctx.fn?.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name) ?? -1;
    // A callback's element: `LIST.map((a) => …)` reads `a` as each element of LIST.
    const call = ctx.fn?.parent;
    if (ctx.fn && index === 0 && call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && ["map", "forEach", "flatMap", "filter", "find", "some", "every"].includes(call.expression.name.text)) {
      return this.elements(this.evaluate(call.expression.expression, this.contextIn(ctx.file, call)));
    }
    if (ctx.fn && index >= 0) return this.callers(ctx.fn, ctx.file, index, ctx.depth);
    const decl = this.declared(ctx.file, name);
    if (decl?.init) return this.evaluate(decl.init, { file: ctx.file, names: new Map(), parent: null, fn: null, depth: ctx.depth + 1 });
    const from = this.imported(ctx.file, name);
    if (from) {
      this.touched.add(from.file);
      const target = this.declared(from.file, from.name);
      if (target?.init) return this.evaluate(target.init, { file: from.file, names: new Map(), parent: null, fn: null, depth: ctx.depth + 1 });
    }
    return [UNKNOWN];
  }

  /** A fresh context in `file`, for evaluating an expression found there. */
  contextIn(file: string, at: ts.Node): Ctx {
    const fn = enclosingFunction(at);
    const ctx: Ctx = { file, names: new Map(), parent: null, fn, depth: 0 };
    if (fn?.body) declareLocals(fn.body, ctx);
    return ctx;
  }

  get dirname() {
    return path.dirname;
  }
}

function cap(values: PValue[]): PValue[] {
  return values.length > MAX ? [UNKNOWN] : values;
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

function functionName(fn: ts.FunctionLikeDeclaration): string | null {
  if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
  const parent = fn.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return null;
}

function enclosingFunction(node: ts.Node): ts.FunctionLikeDeclaration | null {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)) return n;
  }
  return null;
}

function declareLocals(body: ts.Node, ctx: Ctx): void {
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !ctx.names.has(node.name.text)) ctx.names.set(node.name.text, { expr: node.initializer, ctx });
    ts.forEachChild(node, visit);
  };
  visit(body);
}

/** A reduce callback that only ever returns one of its own parameters: it picks, never builds. */
function picks(callback: ts.Expression): boolean {
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return false;
  const params = new Set(callback.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : "")));
  const returned = (e: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(e)) return returned(e.expression);
    if (ts.isConditionalExpression(e)) return returned(e.whenTrue) && returned(e.whenFalse);
    return ts.isIdentifier(e) && params.has(e.text);
  };
  if (!ts.isBlock(callback.body)) return returned(callback.body);
  let ok = true;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) ok &&= !!node.expression && returned(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(callback.body, visit);
  return ok;
}
