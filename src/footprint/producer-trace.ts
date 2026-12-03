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
  /** An array the trace built (`A.concat(B)`): its elements, already read. */
  | { kind: "list"; items: PValue[] }
  /** A store, by the identity that makes it (`file#name`): a module's `new Map()`, or a function's opaque result (review A6-2). */
  | { kind: "store"; maker: string; key: "root" | "holder" | "element" }
  /** `madeBy`: the function whose result it is, a store's identity if it is read like one. */
  | { kind: "unknown"; parent?: boolean; madeBy?: string };

interface Ctx {
  file: string;
  /** Names bound in this call: parameters to arguments, locals to their initialisers. */
  names: Map<string, Binding>;
  parent: Ctx | null;
  /** The function being evaluated: an unbound parameter of it reads its callers. */
  fn: ts.FunctionLikeDeclaration | null;
  depth: number;
}

type Binding = { expr: ts.Expression; ctx: Ctx } | { values: PValue[] } | { exprs: ts.Expression[]; ctx: Ctx };

/**
 * A proven origin: `${origin}` (a URL's or request's `.origin`), or a scheme and host however
 * built (`${proto}://${host}`, `${url.protocol}//${host}`, `https://h`), its host one value or a
 * literal with an optional port: never `${host}${prefix}`, which can carry a path (review Fable B6). A leading value without `://` is not one: it can
 * carry a path prefix (`${process.env.PUBLIC_BASE}/a`, review sol 8).
 */
export const PROVEN_ORIGIN = /^(?:\$\{origin\}|(?:\$\{x\}:?|[a-zA-Z][\w+.-]*:)\/\/(?:\$\{x\}|[^/$]+)(?::(?:\d+|\$\{x\}))?)(?=\/|$)/;

const MAX = 64;
const MAX_ACTIVE = 200;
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
    // Declarations first, so a return reads locals declared after it in another branch too.
    declareLocals(fn.body, ctx);
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) && node !== fn) return;
      if (ts.isReturnStatement(node) && node.expression) out.push(...this.evaluate(node.expression, ctx));
      ts.forEachChild(node, visit);
    };
    visit(fn.body);
    return cap(out);
  }

  /** What a function call returns, its parameters bound to the arguments. */
  private call(fn: ts.FunctionLikeDeclaration, file: string, args: readonly ts.Expression[], caller: Ctx): PValue[] {
    const name = functionName(fn);
    const made = this.callInner(fn, file, args, caller);
    if (!name || fn.getSourceFile().fileName !== file) return made;
    const own = `${file}#${name}`;
    // An opaque result of a named function: a store by that identity, if it is read like one. A wrapper
    // over a keyed registry (`inbox() { return processState("fake-inbox", …) }`) is the identity when
    // no other call of the registry can name the same key.
    return made.map((v) => (v.kind !== "unknown" || v.parent ? v : !v.madeBy || this.keyedBy(fn, v.madeBy) ? { kind: "unknown", madeBy: own } : v));
  }

  /** `fn` only returns `registry("<key>", …)`, and no other call of the registry passes that key or a computed one. */
  private keyedBy(fn: ts.FunctionLikeDeclaration, registry: string): boolean {
    const [file, name] = registry.split("#") as [string, string];
    const decl = this.declared(file, name);
    if (!decl?.fn || !fn.body) return false;
    const returned = ts.isBlock(fn.body) ? (fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]!) ? fn.body.statements[0].expression : undefined) : fn.body;
    const call = returned ? unwrapExpr(returned) : undefined;
    if (!call || !ts.isCallExpression(call) || !call.arguments[0] || !ts.isStringLiteralLike(call.arguments[0])) return false;
    const key = call.arguments[0].text;
    const sites = this.callSites(decl.fn, file, name);
    if (sites === null) return false;
    return sites.every((site) => site === call || (site.arguments[0] !== undefined && ts.isStringLiteralLike(site.arguments[0]) && site.arguments[0].text !== key));
  }

  private callInner(fn: ts.FunctionLikeDeclaration, file: string, args: readonly ts.Expression[], caller: Ctx): PValue[] {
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
      } else if (v.kind === "store") out.push(...this.storeField(v.maker, name));
      else out.push(UNKNOWN);
    }
    return cap(out);
  }

  /** Every element of each possibility that is an array. */
  elements(values: PValue[]): PValue[] {
    const out: PValue[] = [];
    for (const v of values) {
      if (v.kind === "arr") {
        // An array spreading itself (`rows = [...rows]`): its elements are a fixed point the trace doesn't compute.
        if (this.inElements.has(v.node)) {
          out.push(UNKNOWN);
          continue;
        }
        this.inElements.add(v.node);
        try {
          for (const e of v.node.elements) {
            if (ts.isSpreadElement(e)) out.push(...this.elements(this.evaluate(e.expression, v.ctx)));
            else out.push(...this.evaluate(e, v.ctx));
          }
        } finally {
          this.inElements.delete(v.node);
        }
      } else if (v.kind === "list") out.push(...v.items);
      else if (v.kind === "store") out.push({ kind: "store", maker: v.maker, key: "element" });
      else out.push(UNKNOWN);
    }
    return cap(out);
  }

  /**
   * The two-hop store: a field as every writer of the store put it. Writers are found from
   * the store's identity, along every alias, argument and return it flows through, across
   * modules; a writer whose value the trace can't read, or a use it can't classify (the store
   * handed to code it can't read, spliced, reassigned), makes the field unknown (review A6-2).
   */
  private storeField(maker: string, name: string): PValue[] {
    const writers = this.writersOf(maker);
    if (writers === null) return [UNKNOWN_PARENT];
    const objects = writers.flatMap((w) => (w.kind === "arr" ? this.elements([w]) : [w]));
    if (objects.some((v) => v.kind === "unknown")) return [UNKNOWN_PARENT];
    return cap(this.field(objects.filter((v) => v.kind === "obj"), name));
  }

  private writers = new Map<string, PValue[] | null>();

  /** Every value written into a store, or null when a use can't be classified. */
  writersOf(maker: string): PValue[] | null {
    if (this.writers.has(maker)) return this.writers.get(maker)!;
    this.writers.set(maker, []);
    const [file, name] = maker.split("#") as [string, string];
    const out: PValue[] = [];
    let unknown = false;
    const seen = new Set<ts.Node>();
    const flows = new Set<ts.FunctionLikeDeclaration>();
    // Each place the store is: a use of it, classified.
    const use = (node: ts.Expression, depth: number, alias = false): void => {
      if (unknown || seen.has(node)) return;
      seen.add(node);
      if (depth > MAX_DEPTH * 2) {
        unknown = true;
        return;
      }
      const parent = node.parent;
      const where = node.getSourceFile().fileName;
      if (ts.isParenthesizedExpression(parent) || ts.isAwaitExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) return use(parent, depth, alias);
      // `box.get(k) ?? []`: the value is the store or a fresh one.
      if (ts.isBinaryExpression(parent) && (parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)) return use(parent, depth, alias);
      if (ts.isConditionalExpression(parent) && parent.condition !== node) return use(parent, depth, alias);
      // Tested, compared, negated, interpolated, rendered: read.
      if (ts.isJsxExpression(parent) || ts.isJsxSpreadAttribute(parent) || (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) || (ts.isConditionalExpression(parent) && parent.condition === node) || ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isPrefixUnaryExpression(parent) || ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent) || (ts.isBinaryExpression(parent) && !isAssignment(parent))) return;
      if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
        for (const ref of references(scopeOfDeclaration(parent), parent.name.text, parent.name)) use(ref, depth + 1, alias);
        return;
      }
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        const method = parent.name.text;
        const call = parent.parent;
        if (ts.isCallExpression(call) && call.expression === parent) {
          // Callbacks read its elements: each parameter is an element, and a write through one is a write into the store (review Fable B7).
          if (STORE_READS.has(method) || COPIES.has(method)) for (const arg of call.arguments) if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) for (const p of arg.parameters) aliases(p.name, arg.body, depth);
          if (method === "get" || ELEMENT_RESULTS.has(method)) return use(call, depth + 1, alias);
          // A copy of its elements (`(box.get(k) ?? []).filter(…)`): what is pushed into it may be written back.
          if (COPIES.has(method)) return use(call, depth + 1, alias);
          // In a collection that only holds the store's elements, an insert adds no value of its own.
          if (alias && (method === "set" || method === "push" || method === "unshift")) return;
          if (method === "set" || method === "push" || method === "unshift") {
            for (const arg of method === "set" ? call.arguments.slice(1) : call.arguments) {
              const values = ts.isSpreadElement(arg) ? this.elements(this.evaluate(arg.expression, this.contextIn(where, arg))) : this.evaluate(arg, this.contextIn(where, arg));
              for (const v of values) {
                // Its own holder written back (`box.set(k, kept)`) adds nothing: what was pushed into it is seen there.
                if (v.kind === "store") continue;
                if (v.kind === "unknown") unknown = true;
                else out.push(v);
              }
            }
            return;
          }
          if (STORE_READS.has(method)) return;
          unknown = true;
          return;
        }
        // `.length`, `.size`: reads. A write to one of its fields, however deep (`c.meta.x = …`): unclassified.
        if (writtenThrough(parent)) unknown = true;
        return;
      }
      if (ts.isElementAccessExpression(parent) && parent.expression === node) {
        if (writtenThrough(parent)) unknown = true;
        // An element read by index is an element: follow it (`m.get(k)[0].id = …`).
        else return use(parent, depth + 1, alias);
        return;
      }
      // `for (const [k, v] of box)`: each loop variable is an element (review Fable B7).
      if (ts.isForOfStatement(parent) && parent.expression === node) {
        const decl = ts.isVariableDeclarationList(parent.initializer) ? parent.initializer.declarations[0] : undefined;
        if (decl) aliases(decl.name, parent.statement, depth);
        else unknown = true;
        return;
      }
      // Into a response body or another literal: read there (a limit: a module that mutates what it receives in a literal isn't seen).
      // Spread into an array (`[...box.values()]`): a copy of its elements, followed as the store (review Fable re-check B7).
      if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) return use(parent.parent, depth + 1, alias);
      if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || ts.isArrayLiteralExpression(parent)) return;
      if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
        const callee = parent.expression;
        // `Array.from(box.values())`, `Object.values(store)`, `Object.entries(store)`: copies of its elements, followed as the store.
        if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && ((callee.expression.text === "Array" && callee.name.text === "from") || (callee.expression.text === "Object" && (callee.name.text === "values" || callee.name.text === "entries"))) && parent.arguments[0] === node) return use(parent, depth + 1, alias);
        if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && (PURE_RECEIVERS.has(callee.expression.text) || (callee.expression.text === "Object" && OBJECT_READS.has(callee.name.text)))) return;
        // Handed to a method that only reads or copies its arguments (`A.concat(B)`): read there.
        if (ts.isPropertyAccessExpression(callee) && (COPIES.has(callee.name.text) || STORE_READS.has(callee.name.text))) return;
        // Written back into the same store (`box.set(k, kept)`): its contents are what is pushed into it, seen there.
        if (ts.isPropertyAccessExpression(callee) && ["set", "push", "unshift"].includes(callee.name.text)) {
          const into = this.evaluate(callee.expression, this.contextIn(where, parent));
          if (into.length > 0 && into.every((v) => (v.kind === "store" && v.maker === maker) || (v.kind === "unknown" && v.madeBy === maker))) return;
          // Into another collection declared here (`m.get(k).push(c)`): it holds the store's elements, so its uses are the store's too.
          const holder = rootIdentifier(callee.expression);
          const declaration = holder ? declarationOf(holder) : null;
          if (holder && declaration) {
            for (const ref of references(scopeOfDeclaration(declaration), holder.text, declaration.name)) use(ref, depth + 1, true);
            return;
          }
        }
        const fn = ts.isIdentifier(callee) ? this.functionAt(where, callee.text) : null;
        if (!fn) {
          unknown = true;
          return;
        }
        const param = fn.fn.parameters[parent.arguments.indexOf(node)];
        if (!param || !ts.isIdentifier(param.name) || !fn.fn.body) {
          unknown = true;
          return;
        }
        for (const ref of references(fn.fn.body, param.name.text)) use(ref, depth + 1, alias);
        return;
      }
      // Returned: wherever its function is called, the store is.
      if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === node)) {
        const fn = ts.isReturnStatement(parent) ? enclosingFunction(parent) : parent;
        // Returned by a read's callback (`reduce((best, m) => … ? m : best)`): the read's result.
        const reader = fn?.parent;
        if (fn && reader && ts.isCallExpression(reader) && reader.arguments.includes(fn as ts.Expression) && ts.isPropertyAccessExpression(reader.expression) && (STORE_READS.has(reader.expression.name.text) || COPIES.has(reader.expression.name.text))) return use(reader, depth + 1, alias);
        const fnName = fn ? functionName(fn) : null;
        if (!fn || !fnName) {
          unknown = true;
          return;
        }
        if (flows.has(fn)) return;
        flows.add(fn);
        const sites = this.callSites(fn, fn.getSourceFile().fileName, fnName);
        if (sites === null) unknown = true;
        else for (const site of sites) use(site, depth + 1, alias);
        return;
      }
      if (ts.isExpressionStatement(parent)) return;
      unknown = true;
    };
    // Names bound to an element of the store, in `scope`: each reference is a use.
    function aliases(name: ts.BindingName, scope: ts.Node, depth: number): void {
      if (ts.isIdentifier(name)) for (const ref of references(scope, name.text, name)) use(ref, depth + 1);
      else for (const el of name.elements) if (!ts.isOmittedExpression(el)) aliases(el.name, scope, depth);
    }
    const decl = this.declared(file, name);
    if (decl?.fn) {
      // A function's opaque result: every call of it.
      const sites = this.callSites(decl.fn, file, name);
      if (sites === null) unknown = true;
      else for (const site of sites) use(site, 0);
    } else {
      // A module's store: every reference to it, here and in its importers.
      const refs = this.referencesAcross(file, name);
      if (refs === null) unknown = true;
      else for (const ref of refs) use(ref, 0);
    }
    const result = unknown ? null : cap(out);
    this.writers.set(maker, result);
    return result;
  }

  /** A function declared at the top of `file` (or imported there) under a local name. */
  private functionAt(file: string, local: string): { fn: ts.FunctionLikeDeclaration; file: string } | null {
    const decl = this.declared(file, local);
    if (decl?.fn) return { fn: decl.fn, file };
    const from = this.imported(file, local);
    if (!from) return null;
    const target = this.declared(from.file, from.name);
    return target?.fn ? { fn: target.fn, file: from.file } : null;
  }

  /** Every call of a function across the app; null when one of its references isn't a direct call (review A6-1). */
  callSites(fn: ts.FunctionLikeDeclaration, file: string, name: string): ts.CallExpression[] | null {
    const refs = this.referencesAcross(file, name, fn);
    if (refs === null) return null;
    const out: ts.CallExpression[] = [];
    for (const ref of refs) {
      const parent = ref.parent;
      if (ts.isCallExpression(parent) && parent.expression === ref) out.push(parent);
      else return null;
    }
    return out;
  }

  /**
   * Every reference to a top-level name of `file`, in it and in every module that imports it
   * directly; null when another module can reach it in a way the trace doesn't read: a barrel,
   * a namespace import, `require`.
   */
  private referencesAcross(file: string, name: string, fn?: ts.FunctionLikeDeclaration): ts.Identifier[] | null {
    const key = `${file}#${name}`;
    if (this.refCache.has(key)) return this.refCache.get(key)!;
    const found = this.referencesAcrossUncached(file, name, fn);
    this.refCache.set(key, found);
    return found;
  }

  private refCache = new Map<string, ts.Identifier[] | null>();

  private referencesAcrossUncached(file: string, name: string, fn?: ts.FunctionLikeDeclaration): ts.Identifier[] | null {
    const out: ts.Identifier[] = [];
    const isDefault = !!fn && ts.isFunctionDeclaration(fn) && !!ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    for (const other of this.files) {
      // A test file runs in the test's process: what it does to a module's value never reaches the app's.
      if (!/\.[cm]?[jt]sx?$/.test(other) || other.includes("node_modules/") || TEST_FILE.test(other)) continue;
      const source = this.source(other);
      if (!source || !source.text.includes(name)) continue;
      if (other === file) {
        out.push(...references(source, name));
        continue;
      }
      const locals: string[] = [];
      for (const statement of source.statements) {
        const spec = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
        if (!spec) continue;
        const target = this.resolver.resolve(other, spec);
        if (ts.isExportDeclaration(statement)) {
          // A barrel re-exporting it: its importers are out of the trace's reach.
          if (target === file && (!statement.exportClause || (ts.isNamedExports(statement.exportClause) && statement.exportClause.elements.some((el) => (el.propertyName ?? el.name).text === name)))) return null;
          continue;
        }
        const clause = (statement as ts.ImportDeclaration).importClause;
        const bindings = clause?.namedBindings;
        if (target === file) {
          if (bindings && ts.isNamespaceImport(bindings) && source.text.includes(name)) return null;
          if (isDefault && clause?.name) locals.push(clause.name.text);
          if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) if ((el.propertyName ?? el.name).text === name) locals.push(el.name.text);
        } else if (bindings && ts.isNamedImports(bindings) && bindings.elements.some((el) => (el.propertyName ?? el.name).text === name) && target && !this.declared(target, name)) {
          // The same name from a module that doesn't declare it: through a barrel, perhaps this one.
          return null;
        }
      }
      if (new RegExp(`require\\s*\\(|import\\s*\\(`).test(source.text) && source.text.includes(name) && [...source.text.matchAll(/(?:require|import)\s*\(\s*["']([^"']+)["']/g)].some((m) => this.resolver.resolve(other, m[1]!) === file)) return null;
      for (const local of locals) out.push(...references(source, local));
    }
    return out;
  }

  /** A parameter nothing bound: the union of what every call in the app passes it; unknown unless every reference is a direct call (review A6-1). */
  private callers(fn: ts.FunctionLikeDeclaration, file: string, index: number, depth: number): PValue[] {
    const name = functionName(fn);
    if (!name || depth >= MAX_DEPTH) return [UNKNOWN];
    const sites = this.callSites(fn, file, name);
    if (sites === null || sites.length === 0) return [UNKNOWN];
    const out: PValue[] = [];
    for (const call of sites) {
      const other = call.getSourceFile().fileName;
      // The caller is evidence for the value: a producer of what the test follows (review sol 9).
      this.touched.add(other);
      const arg = call.arguments[index];
      if (arg && ts.isSpreadElement(arg)) return [UNKNOWN];
      const enclosing = enclosingFunction(call);
      const ctx: Ctx = { file: other, names: new Map(), parent: null, fn: enclosing, depth: depth + 1 };
      declareLocals(enclosing?.body ?? call.getSourceFile(), ctx);
      const param = fn.parameters[index];
      out.push(...(arg ? this.evaluate(arg, ctx) : param?.initializer ? this.evaluate(param.initializer, { file, names: new Map(), parent: null, fn, depth: depth + 1 }) : [UNKNOWN]));
    }
    return cap(out);
  }

  /** The possibilities of an expression. */
  evaluate(node: ts.Expression, ctx: Ctx): PValue[] {
    if (ctx.depth > MAX_DEPTH + 4 || this.active > MAX_ACTIVE) return [UNKNOWN];
    this.active += 1;
    try {
      return this.evaluateInner(node, ctx);
    } finally {
      this.active -= 1;
    }
  }

  /** Evaluations in progress: a store's writers or a caller read in a fresh context can loop back; past the bound, unknown. */
  private active = 0;

  private evaluateInner(node: ts.Expression, ctx: Ctx): PValue[] {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isSatisfiesExpression(node)) return this.evaluate(node.expression, ctx);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return [{ kind: "str", text: node.text }];
    // No value: nothing for a test to follow.
    if (node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined")) return [];
    if (ts.isTemplateExpression(node)) {
      let acc = [node.head.text];
      for (const span of node.templateSpans) {
        const parts = this.evaluate(span.expression, ctx).map((v) => (v.kind === "str" ? v.text : "${x}"));
        acc = acc.flatMap((a) => [...new Set(parts)].map((p) => a + p + span.literal.text));
        // Past the cap the value is unknown, never its first 64 (review A6-3).
        if (acc.length > MAX) return [UNKNOWN];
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
        return cap(l.flatMap((a) => r.map((b) => ({ kind: "str" as const, text: a + b }))));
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
      // `req.headers["host"]`: the producing request's host (review A6-4).
      if (ts.isStringLiteralLike(node.argumentExpression) && HOST_HEADERS.test(node.argumentExpression.text)) {
        this.hostRead = true;
        return [UNKNOWN];
      }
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
      if (method === "get" && node.arguments[0] && this.evaluate(node.arguments[0], ctx).some((v) => v.kind === "str" && HOST_HEADERS.test(v.text))) {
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
      if (["filter", "slice", "sort", "reverse", "toSorted"].includes(method)) return this.evaluate(object, ctx);
      // `A.concat(B, c)`: A's elements and every argument's (review A6-3).
      if (method === "concat") {
        const parts = [...this.elements(this.evaluate(object, ctx)), ...node.arguments.flatMap((a) => {
          const v = this.evaluate(a, ctx);
          return v.every((x) => x.kind === "arr" || x.kind === "list" || x.kind === "store") ? this.elements(v) : v;
        })];
        return parts.some((v) => v.kind === "unknown") || parts.length > MAX ? [UNKNOWN] : [{ kind: "list", items: parts }];
      }
      // A store read back: `box.get(k)` holds whatever its writers put there. Only a store by its identity, never any unknown (review A6-2).
      if (method === "get") {
        const values = this.evaluate(object, ctx);
        const makers = new Set(values.map((v) => (v.kind === "store" ? v.maker : v.kind === "unknown" && v.madeBy ? v.madeBy : "")));
        if (values.length > 0 && !makers.has("") && makers.size === 1) return [{ kind: "store", maker: [...makers][0]!, key: "holder" }];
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
      if (callee.text === "String") return node.arguments[0] ? this.evaluate(node.arguments[0], ctx) : [UNKNOWN];
      // Encoding keeps a value one segment: one that can hold `/` is another path (review A6-3).
      if (callee.text === "encodeURIComponent") {
        const values = node.arguments[0] ? this.evaluate(node.arguments[0], ctx) : [UNKNOWN];
        return values.some((v) => v.kind !== "str" || /[/?#]/.test(v.text)) ? [UNKNOWN] : values;
      }
    }
    return [UNKNOWN];
  }

  private lookup(name: string, ctx: Ctx): Binding | undefined {
    for (let c: Ctx | null = ctx; c; c = c.parent) {
      const b = c.names.get(name);
      if (b) return b;
    }
    return undefined;
  }

  private name(name: string, ctx: Ctx): PValue[] {
    const b = this.lookup(name, ctx);
    if (b) return "values" in b ? b.values : "exprs" in b ? this.unionOf(b) : this.evaluate(b.expr, b.ctx);
    // An unbound parameter of the function being read: what its callers pass.
    const index = ctx.fn?.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name) ?? -1;
    // A callback's element: `LIST.map((a) => …)` reads `a` as each element of LIST.
    const call = ctx.fn?.parent;
    if (ctx.fn && index === 0 && call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && ["map", "forEach", "flatMap", "filter", "find", "some", "every"].includes(call.expression.name.text)) {
      return this.elements(this.evaluate(call.expression.expression, this.contextIn(ctx.file, call)));
    }
    if (ctx.fn && index >= 0) return this.callers(ctx.fn, ctx.file, index, ctx.depth);
    const decl = this.declared(ctx.file, name);
    if (decl?.init) return this.moduleValue(ctx.file, name, decl.init, ctx.depth);
    const from = this.imported(ctx.file, name);
    if (from) {
      this.touched.add(from.file);
      const target = this.declared(from.file, from.name);
      if (target?.init) return this.moduleValue(from.file, from.name, target.init, ctx.depth);
    }
    return [UNKNOWN];
  }

  /** A module's top-level value: a store when it is a collection something writes into, else its initialiser (review A6-2). */
  private moduleValue(file: string, name: string, init: ts.Expression, depth: number): PValue[] {
    const e = unwrapExpr(init);
    const collection = ts.isArrayLiteralExpression(e) || (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && ["Map", "Set", "WeakMap", "Array"].includes(e.expression.text));
    const ctx: Ctx = { file, names: new Map(), parent: null, fn: null, depth: depth + 1 };
    if (!collection) return this.evaluate(init, ctx);
    const maker = `${file}#${name}`;
    const writers = this.writersOf(maker);
    if (writers !== null && writers.length === 0) return ts.isArrayLiteralExpression(e) ? this.evaluate(init, ctx) : [];
    this.touched.add(file);
    return [{ kind: "store", maker, key: "root" }];
  }

  private unions = new WeakMap<object, PValue[]>();
  private inElements = new Set<ts.Node>();
  private inUnion = new WeakSet<object>();

  /**
   * A name's every value, once. A value it is built from itself (`rows = rows.filter(…)`) is
   * read as unknown, never as nothing: a fixed point the trace doesn't compute.
   */
  private unionOf(b: { exprs: ts.Expression[]; ctx: Ctx }): PValue[] {
    const done = this.unions.get(b);
    if (done) return done;
    if (this.inUnion.has(b)) return [UNKNOWN];
    this.inUnion.add(b);
    const values = cap(b.exprs.flatMap((e) => this.evaluate(e, b.ctx)));
    this.inUnion.delete(b);
    this.unions.set(b, values);
    return values;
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

/**
 * A body's locals: each name as every value it can hold, its declarations (a shadowed name's
 * included) and later `name = …` unioned; a compound update, `++` or a write into one of its
 * fields makes it unknown (review A6-3, A5-3 on the producer side). Wider, never narrower.
 */
function declareLocals(body: ts.Node, ctx: Ctx): void {
  const values = new Map<string, ts.Expression[]>();
  const unknown = new Set<string>();
  const assignedOnly = new Set<string>();
  const add = (name: string, e: ts.Expression) => {
    let list = values.get(name);
    if (!list) values.set(name, (list = []));
    list.push(e);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) add(node.name.text, node.initializer);
    if (ts.isBinaryExpression(node) && isAssignment(node)) {
      if (ts.isIdentifier(node.left)) {
        if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          add(node.left.text, node.right);
          assignedOnly.add(node.left.text);
        } else unknown.add(node.left.text);
      } else {
        const root = rootName(node.left);
        if (root) unknown.add(root);
      }
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
      const root = rootName(node.operand);
      if (root) unknown.add(root);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  for (const name of new Set([...values.keys(), ...unknown])) {
    const bound = ctx.names.has(name);
    // A parameter reassigned in the body: what the caller passed, or another value. Unknown.
    if (unknown.has(name) || (bound && assignedOnly.has(name))) ctx.names.set(name, { values: [UNKNOWN] });
    else if (bound) continue;
    else {
      const exprs = values.get(name)!;
      ctx.names.set(name, exprs.length === 1 ? { expr: exprs[0]!, ctx } : { exprs, ctx });
    }
  }
}

function rootName(node: ts.Expression): string | null {
  let e = node;
  while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  return ts.isIdentifier(e) ? e.text : null;
}

const isAssignment = (node: ts.BinaryExpression) => node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

const unwrapExpr = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) ? unwrapExpr(n.expression) : n);

const TEST_FILE = /(?:^|\/)[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Methods that return a copy of a store's elements. */
const COPIES = new Set(["filter", "slice", "toSorted", "toReversed", "concat", "sort", "reverse"]);

/** Methods that read a store, or remove from it: none adds a value. */
const STORE_READS = new Set(["concat", "sort", "toSorted", "reverse", "toReversed", "findLastIndex", "lastIndexOf", "get", "has", "find", "findLast", "findIndex", "filter", "at", "slice", "values", "entries", "keys", "forEach", "map", "flatMap", "some", "every", "includes", "indexOf", "reduce", "delete", "clear", "toString", "join"]);
/** Receivers whose methods read what they're handed and keep nothing. */
const PURE_RECEIVERS = new Set(["JSON", "NextResponse", "Response", "console", "Array", "String", "Number", "Math"]);
/** `Object`'s readers; `Object.assign` writes (review Fable B7). */
const OBJECT_READS = new Set(["keys", "values", "entries", "fromEntries", "freeze", "isFrozen"]);
/** Reads whose result is an element of the store (or an iterator over them). */
const ELEMENT_RESULTS = new Set(["find", "findLast", "at", "pop", "shift", "values", "entries", "reduce"]);

/** An access chain written to at its top: `a.b = …`, `a.b.c = …`, `a[0].id++`. */
function writtenThrough(access: ts.Node): boolean {
  let top = access;
  while ((ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent)) && top.parent.expression === top) top = top.parent;
  const p = top.parent;
  if (ts.isBinaryExpression(p) && p.left === top && isAssignment(p)) return true;
  if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)) return true;
  return ts.isDeleteExpression(p);
}

function rootIdentifier(node: ts.Expression): ts.Identifier | null {
  let e = node;
  for (;;) {
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression;
    else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "get") e = e.expression.expression;
    else break;
  }
  return ts.isIdentifier(e) ? e : null;
}

/** The `const`/`let` an identifier names, in a block enclosing it. */
function declarationOf(id: ts.Identifier): ts.VariableDeclaration | null {
  for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
    const statements = ts.isBlock(n) || ts.isSourceFile(n) ? n.statements : null;
    if (!statements) continue;
    for (const st of statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === id.text) return d;
  }
  return null;
}

/** The block, function or file a declaration's name is scoped to. */
function scopeOfDeclaration(d: ts.VariableDeclaration): ts.Node {
  for (let n: ts.Node | undefined = d.parent; n; n = n.parent) if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isFunctionLike(n)) return n;
  return d.getSourceFile();
}

/** Every identifier in `within` that reads `name`: not a declaration, a property name or an import or export specifier. */
function references(within: ts.Node, name: string, except?: ts.Node): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && node !== except) {
      const p = node.parent;
      const declares =
        (ts.isVariableDeclaration(p) && p.name === node) || (ts.isFunctionDeclaration(p) && p.name === node) || (ts.isParameter(p) && p.name === node) ||
        (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node) || ts.isImportSpecifier(p) || ts.isImportClause(p) ||
        ts.isExportSpecifier(p) || ts.isNamespaceImport(p) || (ts.isBindingElement(p) && p.propertyName === node);
      if (!declares) out.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(within);
  return out;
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
