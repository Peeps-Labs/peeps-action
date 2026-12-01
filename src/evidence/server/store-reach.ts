/**
 * Which stores each route reaches, and how (PQA-3201 A9; FINAL §3.1 "Stores" and
 * "Reader/handle classification"). Every route, because the fingerprint is written before
 * any change is known. Pure: the source comes through `SourceTree`.
 *
 * The classification is over the calls a route can make and what they do, never over
 * imports: a module import is not a call (Fleet imports `lib/variant.ts`, whose `numParam`
 * never calls `getOverride`), and a pure predicate imported by a writer leaves the writer
 * a writer. Each function gets a summary: the stores it acquires, writes or hands out, the
 * parameters it mutates or lets escape, and what it returns. A call applies the callee's
 * summary to its own arguments.
 *
 * Store ids: `store:process:<name>` for a process-memory store (`store:process:*` when its
 * name can't be read, or for a total reset), `store:cache` for Next's caches, `store:db`,
 * `store:fs`, `store:tasks`, `store:external` for an outbound request.
 *
 * Unknown means retained: a handle passed to code Peeps can't read is a handle, an unknown
 * method on a store is a write.
 */
import ts from "typescript";
import { parseSource } from "../../reach/parse";
import type { GuardFlags, RouteState, StoreAccess, TestEffects } from "./bound-types";
import { sharedBindings } from "./guard-rules";

export interface SourceTree {
  /** A repository-relative file's text, or null when it isn't there. */
  read(file: string): string | null;
  /** A specifier as the app resolves it from `from`: a repository file, or null for a package. */
  resolve(from: string, spec: string): string | null;
}

export interface StoreReachRoute {
  route: string;
  /** The route's own files: its `page`/`route` module and the layouts around it. */
  entries: string[];
  /** Prerendered or ISR: it reads Next's cache. */
  prerendered?: boolean;
}

/** A route's half of `RouteState` that this fills; the guards are A10's (`state-guards.ts`). */
export type RouteStores = Pick<RouteState, "route" | "stores">;

export const ACCESS = { reader: "reader_only", writer: "writer", handle: "handle", registers: "registers_on_first_use" } as const satisfies Record<string, StoreAccess>;

export const ALL_PROCESS = "store:process:*";
export const ALL_STORES = "store:*";
const CACHE = "store:cache";
const DB = "store:db";
const FS = "store:fs";
const TASKS = "store:tasks";
const EXTERNAL = "store:external";

/** Writer over handle over registers over reader: one access per route and store. */
const RANK: Record<StoreAccess, number> = { reader_only: 0, registers_on_first_use: 1, handle: 2, writer: 3 };
export const joinAccess = (a: StoreAccess, b: StoreAccess): StoreAccess => (RANK[a] >= RANK[b] ? a : b);

const HTTP_VERBS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const PAGE_FILE = /(?:^|\/)(?:page|layout|template|default|not-found|error|global-error|loading)\.[cm]?[jt]sx?$/;
const ROUTE_FILE = /(?:^|\/)route\.[cm]?[jt]sx?$/;
const DB_FILE = /(?:^|\/)server\/db(?:\/index)?\.[cm]?[jt]sx?$/;
const DB_SPEC = /^[~@]\/server\/db$/;
const FS_SPEC = /^(?:node:)?fs(?:\/promises)?$/;
const FS_READS = new Set(["readFile", "readFileSync", "readdir", "readdirSync", "stat", "statSync", "lstat", "lstatSync", "existsSync", "access", "accessSync", "createReadStream", "realpath", "realpathSync", "opendir", "opendirSync"]);
const DB_READS = new Set(["select", "selectDistinct", "selectDistinctOn", "findFirst", "findMany", "findUnique", "count", "$count"]);
const TASK_SPEC = /^@trigger\.dev\/sdk(?:\/|$)/;
const TASK_CALLS = new Set(["trigger", "batchTrigger", "triggerAndWait", "batchTriggerAndWait"]);
const NEXT_CACHE_WRITERS = new Set(["revalidatePath", "revalidateTag", "updateTag", "refresh", "unstable_cache", "cacheTag", "unstable_cacheTag", "cacheLife", "unstable_cacheLife", "unstable_expirePath", "unstable_expireTag"]);
/** Methods that change the object they're called on. */
const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"]);
/** Methods that read and hand back part of the object: what they return is still the store's. */
const PART_READS = new Set(["find", "findLast", "at", "get", "filter", "slice", "values", "entries", "flat", "concat"]);
/** Methods that read and return something new, or nothing. */
const PLAIN_READS = new Set(["map", "forEach", "some", "every", "includes", "indexOf", "lastIndexOf", "findIndex", "findLastIndex", "has", "keys", "join", "toString", "reduce", "reduceRight", "flatMap", "toSorted", "toReversed", "toSpliced", "with", "startsWith", "endsWith", "trim", "toISOString", "toJSON", "valueOf"]);
/** Globals that change their first argument. */
const GLOBAL_WRITERS = new Set(["Object.assign", "Object.defineProperty", "Object.defineProperties", "Object.setPrototypeOf", "Reflect.set", "Reflect.deleteProperty", "Reflect.defineProperty"]);
/** Package calls that only serialise what they're given. */
const SERIALISERS = new Set(["next/server:NextResponse.json", "next/server:NextResponse.redirect", "next/navigation:redirect", "next/navigation:notFound"]);

type Seed = Map<string, "container" | "primitive">;

/** A value a function holds: part of a store, or part of one of its own parameters. */
type Val = { kind: "store"; store: string; seed: Seed | null; path: string[] } | { kind: "param"; index: number; path: string[] };

/** What the state guards (A10) need from a call, beside its stores. */
export interface GuardFacts {
  /** It takes a store, itself or through a call. */
  acquires: boolean;
  /** It takes a store after an `await`, or where it may run later (a callback). */
  late: boolean;
  /** It schedules work nobody awaits. */
  background: boolean;
  /** It touches module-level shared state (`guard-rules.ts`). */
  shared: boolean;
}

const noGuards = (): GuardFacts => ({ acquires: false, late: false, background: false, shared: false });
const orGuards = (into: GuardFacts, from: GuardFacts) => {
  into.acquires ||= from.acquires;
  into.late ||= from.late;
  into.background ||= from.background;
  into.shared ||= from.shared;
};

export interface Summary {
  /** What calling it does to stores, before anything it hands back. */
  effects: Map<string, StoreAccess>;
  writesParams: Set<number>;
  /** Parameters it passes to code Peeps can't read. */
  escapesParams: Set<number>;
  returns: Val[];
  guards: GuardFacts;
}

/** Where a walk collects what it reaches. */
interface Sink {
  effects: Map<string, StoreAccess>;
  guards: GuardFacts;
}

interface Binding {
  spec: string;
  imported: string;
  target: string | null;
}

interface Module {
  file: string;
  source: ts.SourceFile;
  imports: Map<string, Binding>;
  decls: Map<string, ts.Node>;
  /** Export name → the local it holds, or the module it re-exports from. */
  exports: Map<string, { local: string } | { spec: string; imported: string }>;
  stars: string[];
  strings: Map<string, string>;
  /** The registry's acquire and reset functions, when this module is the registry. */
  registry: { slots: string; acquire: Set<string>; reset: Set<string> } | null;
  useCache: boolean;
  /** Top-level bindings that are shared state. */
  shared: Set<string>;
}

type Callee =
  | { kind: "fn"; module: Module; name: string }
  | { kind: "package"; spec: string; chain: string[] }
  | { kind: "global"; chain: string[] }
  | { kind: "method"; receiver: Val[]; name: string }
  | { kind: "unknown" };

const EMPTY: Summary = { effects: new Map(), writesParams: new Set(), escapesParams: new Set(), returns: [], guards: noGuards() };
const BROWSER_HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);
const SCHEDULERS = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "process.nextTick", "requestIdleCallback"]);
/** Array methods that call their callback before they return. */
const SYNC_CALLBACKS = new Set(["map", "forEach", "filter", "find", "findIndex", "findLast", "findLastIndex", "some", "every", "reduce", "reduceRight", "flatMap", "sort", "toSorted"]);

const isAsync = (fn: ts.Node | null): boolean => !!fn && ts.canHaveModifiers(fn) && (ts.getModifiers(fn) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);

/** An `await` in this code, not counting the functions it declares. */
function containsAwait(node: ts.Node): boolean {
  let found = false;
  const visit = (child: ts.Node) => {
    if (found || isFunctionLike(child)) return;
    if (ts.isAwaitExpression(child) || (ts.isForOfStatement(child) && child.awaitModifier)) found = true;
    else ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current) || ts.isTypeAssertionExpression(current)) current = current.expression;
  return current;
};

const isFunctionLike = (node: ts.Node): node is ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);

const ASSIGNMENTS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);
export const isAssignment = (kind: ts.SyntaxKind): boolean => ASSIGNMENTS.has(kind);

/** Can whoever holds this value change the store through it? */
function mutable(val: Val & { kind: "store" }): boolean {
  const { path, seed } = val;
  if (path.length === 0) return true;
  if (path[path.length - 1] === "length") return false;
  const first = seed?.get(path[0]!);
  if (first === "primitive") return false;
  return true;
}

/** The shape of a store's seed, from `create`'s object literal: which fields hold containers. */
function seedOf(create: ts.Expression | undefined, module: Module): Seed | null {
  if (!create) return null;
  const fn = unwrap(create);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return null;
  let body: ts.Expression | undefined;
  if (ts.isBlock(fn.body)) {
    const last = fn.body.statements.find(ts.isReturnStatement);
    body = last?.expression;
  } else body = fn.body;
  if (!body) return null;
  const literal = unwrap(body);
  if (!ts.isObjectLiteralExpression(literal)) return null;
  const seed: Seed = new Map();
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return null;
    const value = unwrap(property.initializer);
    if (ts.isArrayLiteralExpression(value) || ts.isObjectLiteralExpression(value) || ts.isNewExpression(value)) seed.set(property.name.text, "container");
    else if (ts.isLiteralExpression(value) || ts.isNoSubstitutionTemplateLiteral(value) || value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword || (ts.isIdentifier(value) && (module.strings.has(value.text) || value.text === "undefined"))) seed.set(property.name.text, "primitive");
  }
  return seed;
}

/** The app's code as a program: modules parsed on first use, function summaries memoised. */
export class StoreProgram {
  private modules = new Map<string, Module | null>();
  private summaries = new Map<string, Summary>();
  private running = new Set<string>();

  constructor(private tree: SourceTree) {}

  module(file: string): Module | null {
    if (this.modules.has(file)) return this.modules.get(file)!;
    const text = this.tree.read(file);
    let module: Module | null = null;
    if (text !== null) {
      try {
        module = this.index(file, parseSource(file, text));
      } catch {
        module = null;
      }
    }
    this.modules.set(file, module);
    return module;
  }

  private index(file: string, source: ts.SourceFile): Module {
    const module: Module = { file, source, imports: new Map(), decls: new Map(), exports: new Map(), stars: [], strings: new Map(), registry: null, useCache: false, shared: new Set() };
    const exported = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    for (const statement of source.statements) {
      if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === "use cache") module.useCache = true;
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (!clause || clause.isTypeOnly) continue;
        const spec = (statement.moduleSpecifier as ts.StringLiteral).text;
        const target = this.tree.resolve(file, spec);
        if (clause.name) module.imports.set(clause.name.text, { spec, imported: "default", target });
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) module.imports.set(bindings.name.text, { spec, imported: "*", target });
        else if (bindings) for (const element of bindings.elements) if (!element.isTypeOnly) module.imports.set(element.name.text, { spec, imported: element.propertyName?.text ?? element.name.text, target });
      } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
        if (ts.isFunctionDeclaration(statement) && !statement.body) continue;
        const name = statement.name?.text ?? "default";
        module.decls.set(name, statement);
        if (isDefault(statement)) module.exports.set("default", { local: name });
        else if (exported(statement)) module.exports.set(name, { local: name });
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const name = declaration.name.text;
          module.decls.set(name, declaration);
          if (exported(statement)) module.exports.set(name, { local: name });
          const init = declaration.initializer && unwrap(declaration.initializer);
          if (init && ts.isStringLiteralLike(init)) module.strings.set(name, init.text);
          if (init && ts.isIdentifier(init) && init.text === "globalThis") module.registry = { slots: name, acquire: new Set(), reset: new Set() };
        }
      } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        const expression = unwrap(statement.expression);
        if (ts.isIdentifier(expression)) module.exports.set("default", { local: expression.text });
        else {
          module.decls.set("default", statement);
          module.exports.set("default", { local: "default" });
        }
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        const spec = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
        const clause = statement.exportClause;
        if (!clause) {
          if (spec) module.stars.push(spec);
        } else if (ts.isNamedExports(clause)) {
          for (const element of clause.elements) {
            const local = element.propertyName?.text ?? element.name.text;
            module.exports.set(element.name.text, spec ? { spec, imported: local } : { local });
          }
        }
      }
    }
    if (module.registry) this.findRegistry(module);
    module.shared = sharedBindings(source, module.registry?.slots ?? null);
    return module;
  }

  /**
   * The registry, by its shape: a module-level binding of `globalThis`; a function that
   * fills a slot of it with `??=` acquires a store, one that deletes or overwrites slots
   * resets them all.
   */
  private findRegistry(module: Module): void {
    const registry = module.registry!;
    const onSlots = (node: ts.Expression): boolean => {
      const target = unwrap(node);
      return ts.isElementAccessExpression(target) && ts.isIdentifier(unwrap(target.expression)) && (unwrap(target.expression) as ts.Identifier).text === registry.slots;
    };
    for (const [name, decl] of module.decls) {
      const fn = this.functionNode(decl);
      if (!fn) continue;
      let acquires = false;
      let resets = false;
      const visit = (node: ts.Node) => {
        if (ts.isBinaryExpression(node) && onSlots(node.left)) {
          if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken) acquires = true;
          else if (isAssignment(node.operatorToken.kind)) resets = true;
        }
        if (ts.isDeleteExpression(node) && onSlots(node.expression)) resets = true;
        ts.forEachChild(node, visit);
      };
      visit(fn);
      if (acquires) registry.acquire.add(name);
      else if (resets) registry.reset.add(name);
    }
  }

  functionNode(decl: ts.Node): ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | null {
    if (ts.isFunctionDeclaration(decl) && decl.body) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
      const init = unwrap(decl.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
    }
    if (ts.isExportAssignment(decl)) {
      const init = unwrap(decl.expression);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
    }
    return null;
  }

  /** The module and local an export of `file` holds, through re-exports. */
  exportOf(file: string, name: string, seen = new Set<string>()): { module: Module; name: string } | null {
    const key = `${file}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const module = this.module(file);
    if (!module) return null;
    const entry = module.exports.get(name);
    if (entry && "local" in entry) {
      const imported = module.imports.get(entry.local);
      if (imported) return imported.target ? this.exportOf(imported.target, imported.imported, seen) : null;
      return module.decls.has(entry.local) ? { module, name: entry.local } : null;
    }
    if (entry) {
      const target = this.tree.resolve(file, entry.spec);
      return target ? this.exportOf(target, entry.imported, seen) : null;
    }
    for (const spec of module.stars) {
      const target = this.tree.resolve(file, spec);
      const hit = target ? this.exportOf(target, name, seen) : null;
      if (hit) return hit;
    }
    return null;
  }

  /** What calling `name` in `module` does. A cycle reads as nothing on its second turn. */
  summary(module: Module, name: string): Summary {
    const key = `${module.file}\0${name}`;
    const known = this.summaries.get(key);
    if (known) return known;
    if (this.running.has(key)) return EMPTY;
    this.running.add(key);
    const decl = module.decls.get(name);
    const result = decl ? new FunctionWalk(this, module).run(decl) : EMPTY;
    this.running.delete(key);
    this.summaries.set(key, result);
    return result;
  }

  /** What loading a module does: its top-level code, and that of every module it imports. */
  load(file: string, into: Sink, seen = new Set<string>()): void {
    if (seen.has(file)) return;
    seen.add(file);
    const module = this.module(file);
    if (!module) return;
    const key = `${file}\0<load>`;
    let own = this.summaries.get(key);
    if (!own) {
      if (this.running.has(key)) return;
      this.running.add(key);
      own = new FunctionWalk(this, module).runModule();
      this.running.delete(key);
      this.summaries.set(key, own);
    }
    for (const [store, access] of own.effects) add(into.effects, store, access);
    orGuards(into.guards, own.guards);
    for (const binding of module.imports.values()) if (binding.target) this.load(binding.target, into, seen);
  }
}

const add = (effects: Map<string, StoreAccess>, store: string, access: StoreAccess) => {
  const had = effects.get(store);
  effects.set(store, had === undefined ? access : joinAccess(had, access));
};

/** One function's body, read in order, with what each local holds. */
class FunctionWalk {
  private effects = new Map<string, StoreAccess>();
  private writesParams = new Set<number>();
  private escapesParams = new Set<number>();
  private returns: Val[] = [];
  private scopes: Array<Map<string, Val[]>> = [];
  /** Functions declared inside the body: walked where they stand. */
  private inner = new Set<string>();
  private guards = noGuards();
  /** An `await` has run on the way here. */
  private awaited = false;
  /** Inside the executor of a promise that is awaited or returned: its timer is waited for. */
  private confined = 0;
  /** Function expressions that run before the call they're passed to returns. */
  private syncFns = new Set<ts.Node>();
  /** Expressions whose promise is awaited or returned. */
  private settled = new Set<ts.Node>();

  constructor(
    private program: StoreProgram,
    private module: Module,
  ) {}

  run(decl: ts.Node): Summary {
    const fn = this.program.functionNode(decl);
    if (fn) this.walkFunction(fn, true);
    else if (ts.isVariableDeclaration(decl) && decl.initializer) this.returns.push(...this.evaluate(decl.initializer));
    else if (ts.isExportAssignment(decl)) this.returns.push(...this.evaluate(decl.expression));
    else if (ts.isClassDeclaration(decl)) {
      this.scopes.push(new Map());
      ts.forEachChild(decl, (child) => this.visit(child));
      this.scopes.pop();
    }
    return this.done();
  }

  runModule(): Summary {
    this.scopes.push(new Map());
    if (this.module.useCache) add(this.effects, CACHE, ACCESS.writer);
    for (const statement of this.module.source.statements) {
      if (ts.isImportDeclaration(statement) || ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isExportDeclaration(statement)) continue;
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const init = declaration.initializer && unwrap(declaration.initializer);
          if (init && !ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) this.evaluate(init);
        }
        continue;
      }
      this.visit(statement);
    }
    this.scopes.pop();
    return this.done();
  }

  private done(): Summary {
    return { effects: this.effects, writesParams: this.writesParams, escapesParams: this.escapesParams, returns: this.returns, guards: this.guards };
  }

  private sink(): Sink {
    return { effects: this.effects, guards: this.guards };
  }

  private walkFunction(fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration, top: boolean): void {
    // A callback may run after the caller's awaits, or long after: its takes count as late,
    // unless it runs before the call it's passed to returns. Its own awaits stay inside it.
    const outer = this.awaited;
    if (!top && !this.syncFns.has(fn)) this.awaited = true;
    const scope = new Map<string, Val[]>();
    fn.parameters.forEach((parameter, index) => this.bind(parameter.name, top ? [{ kind: "param", index, path: [] }] : [], scope));
    this.scopes.push(scope);
    const body = fn.body;
    if (body && ts.isBlock(body)) {
      const first = body.statements[0];
      if (first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use cache") add(this.effects, CACHE, ACCESS.writer);
      // Twice: a local assigned below its first use, as in a loop, holds its value on the second pass.
      const start = this.awaited;
      for (let pass = 0; pass < 2; pass++) {
        this.awaited = start;
        for (const statement of body.statements) this.visit(statement, top);
      }
    } else if (body) {
      this.settled.add(unwrap(body));
      const vals = this.evaluate(body);
      if (top) this.returns.push(...vals);
    }
    this.scopes.pop();
    this.awaited = outer;
  }

  /** `f();`, `void f();`, `p.then(…);`: a promise left running. */
  private detached(statement: ts.ExpressionStatement): boolean {
    let expression = unwrap(statement.expression);
    if (ts.isVoidExpression(expression)) expression = unwrap(expression.expression);
    if (!ts.isCallExpression(expression)) return false;
    const callee = unwrap(expression.expression);
    if (ts.isPropertyAccessExpression(callee) && ["then", "catch", "finally"].includes(callee.name.text)) return true;
    if (!ts.isIdentifier(callee) || this.lookup(callee.text) || this.inner.has(callee.text)) return false;
    if (callee.text === "fetch" && !this.module.decls.has("fetch") && !this.module.imports.has("fetch")) return true;
    const target = this.callee(callee);
    if (target.kind !== "fn") return false;
    const decl = target.module.decls.get(target.name);
    return !!decl && isAsync(this.program.functionNode(decl));
  }

  /** A module-level binding read or written: shared state if it is one. */
  private touch(module: Module, name: string): void {
    if (module.shared.has(name)) this.guards.shared = true;
  }

  private bind(name: ts.BindingName, vals: Val[], scope: Map<string, Val[]>): void {
    if (ts.isIdentifier(name)) {
      scope.set(name.text, [...(scope.get(name.text) ?? []), ...vals]);
      return;
    }
    for (const element of name.elements) {
      if (!ts.isBindingElement(element)) continue;
      if (ts.isObjectBindingPattern(name)) {
        const key = element.propertyName && (ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName)) ? element.propertyName.text : ts.isIdentifier(element.name) ? element.name.text : "[]";
        this.bind(element.name, element.dotDotDotToken ? vals : vals.map((v) => ({ ...v, path: [...v.path, key] })), scope);
      } else this.bind(element.name, vals.map((v) => ({ ...v, path: [...v.path, "[]"] })), scope);
      if (element.initializer) this.evaluate(element.initializer);
    }
  }

  private lookup(name: string): Val[] | null {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const hit = this.scopes[i]!.get(name);
      if (hit) return hit;
    }
    return null;
  }

  private visit(node: ts.Node, top = false): void {
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        const init = declaration.initializer && unwrap(declaration.initializer);
        if (init && ts.isIdentifier(declaration.name) && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) this.inner.add(declaration.name.text);
        this.bind(declaration.name, declaration.initializer ? this.evaluate(declaration.initializer) : [], this.scopes[this.scopes.length - 1]!);
      }
      return;
    }
    if (ts.isFunctionDeclaration(node)) {
      if (node.name) this.inner.add(node.name.text);
      this.walkFunction(node, false);
      return;
    }
    if (ts.isReturnStatement(node)) {
      if (node.expression) this.settled.add(unwrap(node.expression));
      const vals = node.expression ? this.evaluate(node.expression) : [];
      if (top) this.returns.push(...vals);
      return;
    }
    if (ts.isExpressionStatement(node) && this.detached(node)) this.guards.background = true;
    if (ts.isExpression(node)) {
      this.evaluate(node);
      return;
    }
    // A loop that awaits runs its body again after the await.
    if ((ts.isIterationStatement(node, false) || ts.isForOfStatement(node)) && containsAwait(node)) this.awaited = true;
    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const vals = this.evaluate(node.expression).map((v) => ({ ...v, path: [...v.path, "[]"] }));
      const initializer = node.initializer;
      if (ts.isVariableDeclarationList(initializer)) for (const declaration of initializer.declarations) this.bind(declaration.name, ts.isForOfStatement(node) ? vals : [], this.scopes[this.scopes.length - 1]!);
      else this.evaluate(initializer);
      this.visit(node.statement, top);
      return;
    }
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isClassDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
      if (isFunctionLike(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
        if (node.body) {
          this.scopes.push(new Map());
          for (const statement of node.body.statements) this.visit(statement);
          this.scopes.pop();
        }
        return;
      }
    }
    ts.forEachChild(node, (child) => this.visit(child, top));
  }

  /** A store change through a value: a write to the store, or a mutated parameter. */
  private write(vals: Val[]): void {
    for (const val of vals) {
      if (val.kind === "store") add(this.effects, val.store, ACCESS.writer);
      else this.writesParams.add(val.index);
    }
  }

  /** A value passed where Peeps can't follow it. */
  private escape(vals: Val[]): void {
    for (const val of vals) {
      if (val.kind === "store") {
        if (mutable(val)) add(this.effects, val.store, ACCESS.handle);
      } else this.escapesParams.add(val.index);
    }
  }

  private lvalue(node: ts.Expression): void {
    const target = unwrap(node);
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      if (ts.isElementAccessExpression(target)) this.evaluate(target.argumentExpression);
      const base = unwrap(target.expression);
      if (ts.isIdentifier(base) && base.text === "globalThis") add(this.effects, ALL_PROCESS, ACCESS.writer);
      this.write(this.evaluate(target.expression));
    } else if (ts.isIdentifier(target)) {
      // Rebinding a local changes no store; a module-level binding is shared state.
      if (!this.lookup(target.text) && !this.inner.has(target.text)) this.touch(this.module, target.text);
    } else this.evaluate(target);
  }

  evaluate(node: ts.Expression | ts.Node): Val[] {
    if (!ts.isExpression(node) && !ts.isJsxAttributes(node)) {
      this.visit(node);
      return [];
    }
    const expression = node as ts.Expression;
    if (ts.isAwaitExpression(expression)) {
      // What it awaits runs first; everything after runs once the promise settles.
      this.settled.add(unwrap(expression.expression));
      const vals = this.evaluate(expression.expression);
      this.awaited = true;
      return vals;
    }
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isNonNullExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isTypeAssertionExpression(expression)) {
      return this.evaluate(expression.expression);
    }
    if (ts.isIdentifier(expression)) return this.identifier(expression.text);
    if (ts.isPropertyAccessExpression(expression)) {
      const vals = this.evaluate(expression.expression);
      return vals.map((v) => ({ ...v, path: [...v.path, expression.name.text] }));
    }
    if (ts.isElementAccessExpression(expression)) {
      const vals = this.evaluate(expression.expression);
      const key = unwrap(expression.argumentExpression);
      const segment = ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : "[]";
      this.evaluate(expression.argumentExpression);
      return vals.map((v) => ({ ...v, path: [...v.path, segment] }));
    }
    if (ts.isCallExpression(expression)) return this.call(expression);
    if (ts.isNewExpression(expression)) {
      const callee = this.callee(expression.expression);
      const promise = callee.kind === "global" && callee.chain.join(".") === "Promise";
      // A promise's executor runs at once; a timer in it is waited for when the promise is.
      const confined = promise && this.settled.has(expression);
      if (promise) for (const arg of expression.arguments ?? []) this.syncFns.add(unwrap(arg));
      if (confined) this.confined++;
      const args = (expression.arguments ?? []).map((arg) => this.evaluate(arg));
      if (confined) this.confined--;
      this.apply(callee, args, expression.arguments ?? []);
      return [];
    }
    if (ts.isBinaryExpression(expression)) {
      const kind = expression.operatorToken.kind;
      if (isAssignment(kind)) {
        const right = this.evaluate(expression.right);
        this.lvalue(expression.left);
        if (kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(unwrap(expression.left))) {
          const name = (unwrap(expression.left) as ts.Identifier).text;
          for (let i = this.scopes.length - 1; i >= 0; i--) {
            const scope = this.scopes[i]!;
            if (scope.has(name)) {
              scope.set(name, [...scope.get(name)!, ...right]);
              break;
            }
          }
        }
        return right;
      }
      const left = this.evaluate(expression.left);
      const right = this.evaluate(expression.right);
      if (kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.CommaToken) return [...left, ...right];
      return [];
    }
    if (ts.isPrefixUnaryExpression(expression) || ts.isPostfixUnaryExpression(expression)) {
      const op = expression.operator;
      if (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken) this.lvalue(expression.operand);
      else this.evaluate(expression.operand);
      return [];
    }
    if (ts.isDeleteExpression(expression)) {
      this.lvalue(expression.expression);
      return [];
    }
    if (ts.isConditionalExpression(expression)) {
      this.evaluate(expression.condition);
      return [...this.evaluate(expression.whenTrue), ...this.evaluate(expression.whenFalse)];
    }
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) {
      this.walkFunction(expression, false);
      return [];
    }
    if (ts.isObjectLiteralExpression(expression)) {
      const vals: Val[] = [];
      for (const property of expression.properties) {
        if (ts.isPropertyAssignment(property)) {
          if (ts.isComputedPropertyName(property.name)) this.evaluate(property.name.expression);
          vals.push(...this.evaluate(property.initializer));
        } else if (ts.isShorthandPropertyAssignment(property)) vals.push(...this.identifier(property.name.text));
        else if (ts.isSpreadAssignment(property)) vals.push(...this.evaluate(property.expression));
        else if (ts.isMethodDeclaration(property) || ts.isGetAccessor(property) || ts.isSetAccessor(property)) this.visit(property);
      }
      return vals;
    }
    if (ts.isArrayLiteralExpression(expression)) return expression.elements.flatMap((element) => this.evaluate(element));
    if (ts.isSpreadElement(expression)) return this.evaluate(expression.expression);
    if (ts.isJsxElement(expression) || ts.isJsxSelfClosingElement(expression)) {
      const opening = ts.isJsxElement(expression) ? expression.openingElement : expression;
      this.jsx(opening.tagName, opening.attributes);
      if (ts.isJsxElement(expression)) for (const child of expression.children) this.evaluate(child);
      return [];
    }
    if (ts.isJsxFragment(expression)) {
      for (const child of expression.children) this.evaluate(child);
      return [];
    }
    if (ts.isJsxExpression(expression)) {
      if (expression.expression) this.evaluate(expression.expression);
      return [];
    }
    ts.forEachChild(expression, (child) => void this.evaluate(child));
    return [];
  }

  /** A component tag is a call: a server component it renders runs in the same request. */
  private jsx(tag: ts.JsxTagNameExpression, attributes: ts.JsxAttributes): void {
    const component = ts.isIdentifier(tag) ? /^[A-Z]/.test(tag.text) : ts.isPropertyAccessExpression(tag);
    for (const attribute of attributes.properties) {
      // An event handler runs in the browser.
      if (ts.isJsxAttribute(attribute) && ts.isIdentifier(attribute.name) && /^on[A-Z]/.test(attribute.name.text)) continue;
      const vals = ts.isJsxAttribute(attribute) ? (attribute.initializer && ts.isJsxExpression(attribute.initializer) && attribute.initializer.expression ? this.evaluate(attribute.initializer.expression) : []) : this.evaluate(attribute.expression);
      if (component) this.escape(vals);
    }
    if (component) this.apply(this.callee(tag as ts.Expression), [], []);
  }

  private identifier(name: string): Val[] {
    const local = this.lookup(name);
    if (local) return local;
    if (this.inner.has(name)) return [];
    // A module function used as a value: a callback, a wrapped handler. It may run with anything.
    const callee = this.callee(ts.factory.createIdentifier(name));
    if (callee.kind === "fn" && DB_FILE.test(callee.module.file)) return [{ kind: "store", store: DB, seed: null, path: [] }];
    if (callee.kind === "fn") {
      // Handed on, not called here: it may run at any time.
      const outer = this.awaited;
      this.awaited = true;
      this.apply(callee, [], []);
      this.awaited = outer;
    }
    else if (callee.kind === "package") this.packageUse(callee, false);
    return [];
  }

  private callee(node: ts.Expression): Callee {
    const target = unwrap(node);
    const chain: string[] = [];
    let root: ts.Expression = target;
    while (ts.isPropertyAccessExpression(root)) {
      chain.unshift(root.name.text);
      root = unwrap(root.expression);
    }
    if (!ts.isIdentifier(root)) {
      if (chain.length > 0 && ts.isPropertyAccessExpression(target)) return { kind: "method", receiver: this.evaluate(target.expression), name: chain[chain.length - 1]! };
      this.evaluate(target);
      return { kind: "unknown" };
    }
    const name = root.text;
    const local = this.lookup(name);
    if (local) return chain.length > 0 ? { kind: "method", receiver: this.evaluate((target as ts.PropertyAccessExpression).expression), name: chain[chain.length - 1]! } : { kind: "unknown" };
    if (this.inner.has(name)) return { kind: "unknown" };
    if (this.module.decls.has(name)) {
      this.touch(this.module, name);
      if (chain.length === 0) return { kind: "fn", module: this.module, name };
      return { kind: "method", receiver: this.bindingUse({ module: this.module, name }), name: chain[chain.length - 1]! };
    }
    const binding = this.module.imports.get(name);
    if (binding) {
      if (!binding.target) return { kind: "package", spec: binding.spec, chain: [binding.imported, ...chain] };
      if (binding.imported === "*") {
        if (chain.length === 0) return { kind: "unknown" };
        const hit = this.program.exportOf(binding.target, chain[0]!);
        if (!hit) return { kind: "unknown" };
        this.touch(hit.module, hit.name);
        if (chain.length === 1) return { kind: "fn", module: hit.module, name: hit.name };
        return { kind: "method", receiver: this.bindingUse(hit), name: chain[chain.length - 1]! };
      }
      const hit = this.program.exportOf(binding.target, binding.imported);
      if (!hit) return { kind: "unknown" };
      this.touch(hit.module, hit.name);
      if (chain.length === 0) return { kind: "fn", module: hit.module, name: hit.name };
      // A member of a module binding (an object of handlers, a db client): its whole definition runs.
      return { kind: "method", receiver: this.bindingUse(hit), name: chain[chain.length - 1]! };
    }
    return { kind: "global", chain: [name, ...chain] };
  }

  /** A module binding used through a member: what its definition does, and whether it's the database client. */
  private bindingUse(hit: { module: Module; name: string }): Val[] {
    if (DB_FILE.test(hit.module.file)) return [{ kind: "store", store: DB, seed: null, path: [] }];
    const summary = this.program.summary(hit.module, hit.name);
    for (const [store, access] of summary.effects) add(this.effects, store, access);
    this.applyGuards(summary.guards);
    this.program.load(hit.module.file, this.sink());
    return summary.returns.filter((v) => v.kind === "store");
  }

  /** A callee's guard facts, at this point in the caller's order. */
  private applyGuards(callee: GuardFacts): void {
    orGuards(this.guards, { ...callee, late: callee.late || (callee.acquires && this.awaited) });
  }

  private call(node: ts.CallExpression): Val[] {
    const callee = this.callee(node.expression);
    // An effect hook's callback runs in the browser, after the server has rendered.
    if (callee.kind === "package" && callee.spec === "react" && BROWSER_HOOKS.has(callee.chain[callee.chain.length - 1]!)) return [];
    const syncCallee = (callee.kind === "method" && SYNC_CALLBACKS.has(callee.name)) || (callee.kind === "fn" && callee.module.registry?.acquire.has(callee.name) === true);
    if (syncCallee) for (const arg of node.arguments) this.syncFns.add(unwrap(arg));
    const args = node.arguments.map((arg) => this.evaluate(arg));
    return this.apply(callee, args, node.arguments);
  }

  private apply(callee: Callee, args: Val[][], nodes: readonly ts.Expression[]): Val[] {
    switch (callee.kind) {
      case "fn":
        return this.callFunction(callee.module, callee.name, args, nodes);
      case "package":
        return this.packageCall(callee, args);
      case "global":
        return this.globalCall(callee.chain, args, nodes);
      case "method":
        return this.method(callee.receiver, callee.name, args);
      case "unknown":
        for (const vals of args) this.escape(vals);
        return [];
    }
  }

  private callFunction(module: Module, name: string, args: Val[][], nodes: readonly ts.Expression[]): Val[] {
    this.program.load(module.file, this.sink());
    const registry = module.registry;
    if (registry?.acquire.has(name)) {
      const first = nodes[0] && unwrap(nodes[0]);
      const literal = first && ts.isStringLiteralLike(first) ? first.text : first && ts.isIdentifier(first) ? this.module.strings.get(first.text) : undefined;
      const store = literal === undefined ? ALL_PROCESS : `store:process:${literal}`;
      add(this.effects, store, ACCESS.registers);
      this.guards.acquires = true;
      if (this.awaited) this.guards.late = true;
      return [{ kind: "store", store, seed: seedOf(nodes[1], this.module), path: [] }];
    }
    if (registry?.reset.has(name)) {
      add(this.effects, ALL_PROCESS, ACCESS.writer);
      return [];
    }
    const summary = this.program.summary(module, name);
    for (const [store, access] of summary.effects) add(this.effects, store, access);
    this.applyGuards(summary.guards);
    for (const index of summary.writesParams) this.write(args[index] ?? []);
    for (const index of summary.escapesParams) this.escape(args[index] ?? []);
    const out: Val[] = [];
    for (const val of summary.returns) {
      if (val.kind === "store") out.push(val);
      else for (const arg of args[val.index] ?? []) out.push({ ...arg, path: [...arg.path, ...val.path] });
    }
    return out;
  }

  /** A package binding used other than by a call to it: the db client or fs handed on. */
  private packageUse(callee: { spec: string; chain: string[] }, called: boolean): void {
    if (DB_SPEC.test(callee.spec)) add(this.effects, DB, ACCESS.writer);
    else if (FS_SPEC.test(callee.spec) && !called) add(this.effects, FS, ACCESS.writer);
  }

  private packageCall(callee: { spec: string; chain: string[] }, args: Val[][]): Val[] {
    const method = callee.chain[callee.chain.length - 1]!;
    if ((callee.spec === "next/server" && method === "after") || method === "waitUntil") this.guards.background = true;
    if (callee.spec === "next/cache") {
      if (NEXT_CACHE_WRITERS.has(method)) add(this.effects, CACHE, ACCESS.writer);
      return [];
    }
    if (FS_SPEC.test(callee.spec)) {
      add(this.effects, FS, FS_READS.has(method) ? ACCESS.reader : ACCESS.writer);
      return [];
    }
    if (DB_SPEC.test(callee.spec)) {
      add(this.effects, DB, DB_READS.has(method) ? ACCESS.reader : ACCESS.writer);
      return [];
    }
    if (TASK_SPEC.test(callee.spec) && TASK_CALLS.has(method)) {
      add(this.effects, TASKS, ACCESS.writer);
      return [];
    }
    if (!SERIALISERS.has(`${callee.spec}:${callee.chain.join(".")}`)) for (const vals of args) this.escape(vals);
    return [];
  }

  private globalCall(chain: string[], args: Val[][], nodes: readonly ts.Expression[]): Val[] {
    const name = chain.join(".");
    if (name === "fetch") this.outbound(nodes);
    if (name === "waitUntil" || name === "setInterval" || (SCHEDULERS.has(name) && this.confined === 0)) this.guards.background = true;
    if (GLOBAL_WRITERS.has(name)) this.write(args[0] ?? []);
    return [];
  }

  /** An outbound request: own-host paths are the route's consumer edges (A2), not a store. */
  private outbound(nodes: readonly ts.Expression[]): void {
    const url = nodes[0] && unwrap(nodes[0]);
    const text = url && (ts.isStringLiteralLike(url) ? url.text : ts.isTemplateExpression(url) ? url.head.text : null);
    const own = text !== null && text !== undefined && text.startsWith("/");
    const init = nodes[1] && unwrap(nodes[1]);
    let method: string | null = "GET";
    if (init && ts.isObjectLiteralExpression(init)) {
      for (const property of init.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
        const value = unwrap(property.initializer);
        if (property.name.text === "method") method = ts.isStringLiteralLike(value) ? value.text.toUpperCase() : null;
        if (property.name.text === "next" && ts.isObjectLiteralExpression(value)) add(this.effects, CACHE, ACCESS.writer);
        if (property.name.text === "cache" && ts.isStringLiteralLike(value) && value.text === "force-cache") add(this.effects, CACHE, ACCESS.writer);
      }
    } else if (init) method = null;
    if (own) return;
    add(this.effects, EXTERNAL, method === "GET" || method === "HEAD" ? ACCESS.reader : ACCESS.writer);
  }

  private method(receiver: Val[], name: string, args: Val[][]): Val[] {
    if (name === "waitUntil") this.guards.background = true;
    const stores = receiver.filter((v) => v.kind === "store" && v.store === DB);
    if (stores.length > 0) {
      add(this.effects, DB, DB_READS.has(name) ? ACCESS.reader : ACCESS.writer);
      return [];
    }
    if (TASK_CALLS.has(name)) add(this.effects, TASKS, ACCESS.writer);
    if (receiver.length === 0) {
      for (const vals of args) this.escape(vals);
      return [];
    }
    if (MUTATORS.has(name)) {
      this.write(receiver);
      return [];
    }
    if (PART_READS.has(name)) return receiver.map((v) => ({ ...v, path: [...v.path, "[]"] }));
    if (PLAIN_READS.has(name)) return [];
    // A method Peeps doesn't know on something a store holds: it may change it.
    this.write(receiver);
    return [];
  }
}

const entryNames = (file: string, module: Module): string[] => {
  const names = [...module.exports.keys()];
  if (ROUTE_FILE.test(file)) return names.filter((name) => HTTP_VERBS.has(name));
  if (PAGE_FILE.test(file)) return names.filter((name) => name === "default" || name === "generateMetadata" || name === "generateViewport");
  return names;
};

/** What one route reaches: its stores and the guard facts on its paths. An entry Peeps can't read may do anything. */
export function reachRoute(program: StoreProgram, route: StoreReachRoute): { stores: RouteStores["stores"]; guards: GuardFacts; unreadable: boolean } {
  const into: Sink = { effects: new Map(), guards: noGuards() };
  let unreadable = false;
  for (const file of route.entries) {
    const module = program.module(file);
    if (!module) {
      unreadable = true;
      add(into.effects, ALL_STORES, ACCESS.writer);
      continue;
    }
    program.load(file, into);
    for (const name of entryNames(file, module)) {
      const hit = program.exportOf(file, name);
      if (!hit) continue;
      // What the handler returns goes to Next, which serialises or renders it: no handle leaves.
      const summary = program.summary(hit.module, hit.name);
      for (const [store, access] of summary.effects) add(into.effects, store, access);
      orGuards(into.guards, summary.guards);
    }
  }
  if (route.prerendered) add(into.effects, CACHE, ACCESS.reader);
  const stores = [...into.effects].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([store, access]) => ({ store, access }));
  return { stores, guards: into.guards, unreadable };
}

/** Stores and their access for every route, in the order given; each route's stores sorted by id. */
export function storeReach(routes: readonly StoreReachRoute[], tree: SourceTree): RouteStores[] {
  const program = new StoreProgram(tree);
  return routes.map((route) => ({ route: route.route, stores: reachRoute(program, route).stores }));
}

/**
 * The call table: what calling one function does, its returned value counted as handed
 * out. `writesParams` are the arguments it changes, whatever store they hold.
 */
export function callStores(tree: SourceTree, file: string, name: string): { stores: RouteStores["stores"]; writesParams: number[] } {
  const program = new StoreProgram(tree);
  const hit = program.exportOf(file, name);
  if (!hit) return { stores: [{ store: ALL_STORES, access: ACCESS.writer }], writesParams: [] };
  const summary = program.summary(hit.module, hit.name);
  const effects = new Map(summary.effects);
  for (const val of summary.returns) if (val.kind === "store" && mutable(val)) add(effects, val.store, ACCESS.handle);
  return {
    stores: [...effects].sort(([a], [b]) => (a < b ? -1 : 1)).map(([store, access]) => ({ store, access })),
    writesParams: [...summary.writesParams].sort((a, b) => a - b),
  };
}

/**
 * A test's effects from the routes it reaches, its fixtures', hooks' and teardown's included
 * (A5 says which). Writer, handle and registration are writes; a route not in the table is
 * unbounded.
 */
export function testEffects(routes: readonly RouteStores[], reached: readonly string[]): TestEffects {
  const table = new Map(routes.map((r) => [r.route, r.stores]));
  const writes = new Set<string>();
  const reads = new Set<string>();
  for (const id of reached) {
    const stores = table.get(id);
    if (!stores) {
      writes.add(ALL_STORES);
      continue;
    }
    for (const { store, access } of stores) (access === ACCESS.reader ? reads : writes).add(store);
  }
  for (const store of writes) reads.delete(store);
  return { writes: [...writes].sort(), reads: [...reads].sort() };
}
