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
 * method on a store is a write. Code Peeps can't follow touches every store (`store:*`): a
 * module it can't read or parse, a local or workspace import it can't resolve (a side-effect
 * import included), an export it can't find, a computed `import()`/`require()`, a recursion
 * past its budget. A package call is not followed: its effect is known only for Next's caches,
 * `fs`, the database and HTTP clients and task queues named below; any other package is
 * treated as touching no store, beyond the store values handed to it.
 */
import ts from "typescript";
import { parseSource } from "../../reach/parse";
import type { RouteBuild, RouteState, StoreAccess, TestEffects } from "./bound-types";
import { constAssertion, IMMUTABLE, immutableEvidence, madeClass, sharedBindings } from "./guard-rules";

export interface SourceTree {
  /** A repository-relative file's text, or null when it isn't there. */
  read(file: string): string | null;
  /**
   * Every code file of the repository, when known: a first-use registration is proven fresh
   * only when every creator of its key agrees on the seed, wherever it is. Absent, none is.
   */
  files?(): readonly string[];
  /** A specifier as the app resolves it from `from`: a repository file, or null for a package. */
  resolve(from: string, spec: string): string | null;
  /**
   * Whether an unresolved specifier names the repository's own code (a workspace package, say)
   * rather than a package: unresolved, it touches every store. By default a relative or
   * absolute path, or an alias (`@/`, `~/`, `#`).
   */
  local?(spec: string): boolean;
}

const LOCAL_SPEC = /^(?:\.|\/|[~@#]\/|#)/;
/** A file the walk reads as code; anything else an app imports (JSON, CSS, an image) is data, which does nothing. */
const CODE_FILE = /\.[cm]?[jt]sx?$/;

export interface StoreReachRoute {
  route: string;
  /** The route's own files: its `page`/`route` module and the layouts around it. */
  entries: string[];
  /** Prerendered or ISR: it reads Next's cache. */
  prerendered?: boolean;
  /** Its code can't be read (no source of the app's own, an `.mdx` page): it may touch any store. */
  unbounded?: boolean;
}

/** A route's stores: the half of its `RouteState` this fills; the guards are A10's (`state-guards.ts`). */
export type RouteStores = { route: string } & Pick<RouteState, "stores">;

export const ACCESS = { reader: "reader", writer: "writer", handle: "handle", registers: "registers" } as const satisfies Record<string, StoreAccess>;

export const ALL_PROCESS = "store:process:*";
export const ALL_STORES = "store:*";
const CACHE = "store:cache";
const DB = "store:db";
const FS = "store:fs";
const TASKS = "store:tasks";
const EXTERNAL = "store:external";

/** Writer over handle over registers over reader: one access per route and store. */
const RANK: Record<StoreAccess, number> = { reader: 0, registers: 1, handle: 2, writer: 3 };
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
/** Package clients whose calls reach a store: databases and key-value stores, HTTP clients, queues. */
const CLIENT_SPECS: Array<[RegExp, string]> = [
  [/^(?:@prisma\/client|drizzle-orm(?:\/.*)?|pg|postgres|mysql2(?:\/promise)?|mongodb|mongoose|kysely|knex|@supabase\/supabase-js|better-sqlite3|ioredis|redis|@upstash\/redis|@vercel\/kv|@vercel\/postgres|@neondatabase\/serverless|@planetscale\/database|@libsql\/client)$/, "store:db"],
  [/^(?:axios|got|ky|undici|node-fetch|superagent)$/, "store:external"],
  [/^(?:bullmq|bull|bee-queue|inngest|@upstash\/qstash|amqplib|kafkajs)$/, "store:tasks"],
];
/** A client being made, not used: `new PrismaClient()`, `Redis.fromEnv()`, `drizzle(pool)`, `createClient()`. */
const makesClient = (store: string, chain: string[]): boolean => {
  // An HTTP client's call is a request (`axios(config)`, `got.post`), unless it makes an instance.
  if (store === "store:external") return chain[chain.length - 1] === "create" || (chain.length === 1 && /^[A-Z]/.test(chain[0]!));
  const parts = chain.filter((part) => part !== "default");
  return parts.length <= 1 || (/^[A-Z]/.test(parts[0]!) && parts.slice(1).every((part) => /^(?:from[A-Z]\w*|create\w*|connect)$/.test(part)));
};
/** Methods on a client that hand back a client. */
const CLIENT_SELF = new Set(["connect", "$connect", "$extends", "duplicate", "withOptions"]);
const READ_VERBS = new Set(["get", "head", "options"]);
/** Past this many function walks a program's answer is unbounded: a recursion it can't finish. */
const MAX_WALKS = 50_000;
const TASK_CALLS = new Set(["trigger", "batchTrigger", "triggerAndWait", "batchTriggerAndWait"]);
const NEXT_CACHE_WRITERS = new Set(["revalidatePath", "revalidateTag", "updateTag", "refresh", "unstable_cache", "cacheTag", "unstable_cacheTag", "cacheLife", "unstable_cacheLife", "unstable_expirePath", "unstable_expireTag"]);
/** Methods that change the object they're called on. */
const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"]);
/** Methods that read and hand back part of the object: what they return is still the store's. */
const PART_READS = new Set(["find", "findLast", "at", "get", "filter", "slice", "values", "entries", "flat", "concat"]);
/** Methods that read and return something new, or nothing. */
const PLAIN_READS = new Set([
  "map", "forEach", "some", "every", "includes", "indexOf", "lastIndexOf", "findIndex", "findLastIndex", "has", "keys", "join", "toString", "reduce", "reduceRight", "flatMap", "toSorted", "toReversed", "toSpliced", "with",
  // A string's, a number's or a date's: none changes anything.
  "startsWith", "endsWith", "trim", "trimStart", "trimEnd", "toUpperCase", "toLowerCase", "toLocaleUpperCase", "toLocaleLowerCase", "split", "replace", "replaceAll", "padStart", "padEnd", "charAt", "charCodeAt", "codePointAt", "substring", "substr", "localeCompare", "match", "matchAll", "search", "normalize", "repeat",
  "toFixed", "toPrecision", "toExponential", "toLocaleString", "toISOString", "toJSON", "valueOf", "getTime", "toDateString", "toTimeString", "toLocaleDateString", "toLocaleTimeString", "toUTCString",
]);
/** The path segment of a value put into a fresh literal: changing the literal changes nothing it holds. */
const IN_LITERAL = "∈";
/** Array methods whose callback runs on each element before they return. */
const ARRAY_CALLBACKS = new Set(["map", "forEach", "filter", "find", "findIndex", "findLast", "findLastIndex", "some", "every", "reduce", "reduceRight", "flatMap"]);
/** Globals that change their first argument. */
const GLOBAL_WRITERS = new Set(["Object.assign", "Object.defineProperty", "Object.defineProperties", "Object.setPrototypeOf", "Reflect.set", "Reflect.deleteProperty", "Reflect.defineProperty"]);
/** Package calls that only serialise what they're given. */
const SERIALISERS = new Set(["next/server:NextResponse.json", "next/server:NextResponse.redirect", "next/navigation:redirect", "next/navigation:notFound"]);

type Seed = Map<string, "container" | "primitive">;

/**
 * A value a function holds: part of a store, part of one of its own parameters, or a module
 * namespace it loaded at run time (`import()`, `require()`), the repository's or a package's.
 */
type Val =
  /**
   * `fresh`: from a first-use registration whose seed is proven fresh (BUILD-PLAN §10,
   * membership vs value); `late`: taken after an await, or where it may run later. Writing
   * or handing out a late fresh one is a late take; reading it is not.
   */
  | { kind: "store"; store: string; seed: Seed | null; path: string[]; fresh?: true; late?: true }
  | { kind: "param"; index: number; path: string[] }
  | { kind: "module"; file: string; path: string[] }
  | { kind: "pkg"; spec: string; path: string[] }
  /**
   * A module-level binding (A10): changing it, or what it holds, is shared state. `mutable`: its
   * shape can hold state; `leaves`: literals all the way down, readonly at every level (`as const`).
   */
  | { kind: "binding"; file: string; name: string; mutable: boolean; path: string[]; leaves: boolean };

/** What the state guards (A10) need from a call, beside its stores. */
export interface GuardFacts {
  /**
   * It takes a store, itself or through a call, whose take is late if it comes after an await:
   * a mutable take, or a registration not proven fresh. A proven-fresh registration only read
   * is a membership write and a value read (BUILD-PLAN §10), and no take.
   */
  acquires: boolean;
  /** It takes a store after an `await`, or where it may run later (a callback). */
  late: boolean;
  /** It schedules work nobody awaits. */
  background: boolean;
  /** It touches module-level shared state (`guard-rules.ts`). */
  shared: boolean;
  /**
   * A proven-fresh registration it makes may come after an await: no late take, but its key can
   * enter the registry after the next test's reset, so A11's drained bit can't excuse it.
   */
  lateRegister: boolean;
  /** It makes a proven-fresh registration, itself or through a call: late in a caller after an await. */
  registersFresh: boolean;
  /**
   * It calls the registry's proven total reset (every slot it iterates dropped), itself or
   * through a call: action-only, never uploaded (Fable B4). A `store:process:*` write from
   * anything else (a direct `globalThis` write, a registry function Peeps couldn't read) drops nothing.
   */
  totalReset: boolean;
  /**
   * The first place each was set, `file:line code (reason)`, and what made the route `store:*`
   * (Fable 11): for the logs, never uploaded.
   */
  why: GuardWhy;
}

export interface GuardWhy {
  /** Why a reset it calls isn't a total one (S4b review): action-only, for the logs. */
  reset?: string;
  store?: string;
  acquires?: string;
  late?: string;
  background?: string;
  shared?: string;
}

const noGuards = (): GuardFacts => ({ acquires: false, late: false, background: false, shared: false, lateRegister: false, registersFresh: false, totalReset: false, why: {} });
const orGuards = (into: GuardFacts, from: GuardFacts) => {
  for (const flag of ["acquires", "late", "background", "shared"] as const) {
    if (from[flag] && !into.why[flag] && from.why[flag]) into.why[flag] = from.why[flag];
    into[flag] ||= from[flag];
  }
  if (!into.why.store && from.why.store) into.why.store = from.why.store;
  into.lateRegister ||= from.lateRegister;
  into.registersFresh ||= from.registersFresh;
  into.totalReset ||= from.totalReset;
  if (!into.why.reset && from.why.reset) into.why.reset = from.why.reset;
};

export interface Summary {
  /** What calling it does to stores, before anything it hands back. */
  effects: Map<string, StoreAccess>;
  writesParams: Set<number>;
  /** Parameters it passes to code Peeps can't read. */
  escapesParams: Set<number>;
  returns: Val[];
  guards: GuardFacts;
  /** Parameters it calls, each with the argument lists it calls them with: a callback it's handed runs with these. */
  paramCalls: Map<number, Val[][][]>;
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
  /** `import "./x"`: run for its top-level code. */
  sideEffects: string[];
  /** Top-level `const` bindings: each holds its initialiser for good. */
  consts: Set<string>;
  /** Top-level `const` strings: a key or a seed reads them, never a `let` that can change. */
  strings: Map<string, string>;
  /**
   * The registry's functions, when this module is the registry: those that take a store named
   * by one of their parameters (its index), those that drop one such store, and total resets.
   * Of the takes, `fresh` only fill the slot when it is absent and do nothing else (a
   * registration through one can be proven fresh); `replaces` may overwrite a live value (a writer).
   */
  registry: { slots: string; acquire: Map<string, number>; fresh: Set<string>; replaces: Set<string>; read: Map<string, number>; partial: Map<string, number>; reset: Set<string>; unknown: Set<string>; prefixes: Set<string | null>; resetPrefix: Map<string, string>; notTotal: Map<string, string> } | null;
  useCache: boolean;
  /** `"use server"` at the top: every export is a server action. */
  useServer: boolean;
  /** `"use client"` at the top: its callbacks run in the browser. */
  useClient: boolean;
  /** Top-level bindings that are shared state. */
  shared: Set<string>;
}

type Callee =
  | { kind: "fn"; module: Module; name: string }
  | { kind: "local"; vals: Val[] }
  | { kind: "package"; spec: string; chain: string[] }
  | { kind: "global"; chain: string[] }
  | { kind: "method"; receiver: Val[]; name: string }
  | { kind: "unknown" };

const emptySummary = (): Summary => ({ effects: new Map(), writesParams: new Set(), escapesParams: new Set(), returns: [], paramCalls: new Map(), guards: noGuards() });
/** Code Peeps can't follow: every store, and every guard tripped. */
const allGuards = (why?: string): GuardFacts => ({ acquires: true, late: true, background: true, shared: true, lateRegister: true, registersFresh: true, totalReset: false, why: why ? { store: why, acquires: why, late: why, background: why, shared: why } : {} });
const unboundedSummary = (why: string): Summary => ({ ...emptySummary(), effects: new Map([[ALL_STORES, "writer" as StoreAccess]]), guards: allGuards(why) });
/** A value's paths stop growing here: a deeper part reads as this one, which is never narrower. */
const MAX_PATH = 8;
/** Each value once: the lists a walk carries would otherwise double on every pass and call. */
function uniq(vals: readonly Val[]): Val[] {
  const seen = new Map<string, Val>();
  for (const val of vals) {
    const capped = val.path.length > MAX_PATH ? { ...val, path: val.path.slice(0, MAX_PATH) } : val;
    const key = JSON.stringify(capped, (k, v) => (k === "seed" ? undefined : v));
    if (!seen.has(key)) seen.set(key, capped);
  }
  return [...seen.values()];
}

function bindingNamesOf(name: ts.BindingName, out: string[] = []): string[] {
  if (ts.isIdentifier(name)) out.push(name.text);
  else for (const element of name.elements) if (ts.isBindingElement(element)) bindingNamesOf(element.name, out);
  return out;
}

/** Fold what a dependency does into a summary. */
const mergeSummary = (into: Summary, from: Summary): void => {
  for (const [store, access] of from.effects) add(into.effects, store, access);
  orGuards(into.guards, from.guards);
};
/** Raw-SQL methods on a db client: a read only when their SQL is provably read-only (`readOnlySql`). */
const SQL_METHODS = new Set(["query", "query-template", "$queryRaw", "$queryRawUnsafe", "unsafe", "raw"]);
/** Functions a read-only SELECT may call, and the keywords that read like calls. */
const READ_FUNCTIONS = new Set(["count", "sum", "min", "max", "avg", "coalesce", "lower", "upper", "length", "abs", "round", "greatest", "least", "cast", "nullif", "in", "exists", "any", "all", "not", "and", "or", "on", "from", "join", "where", "select", "as", "using", "values", "over", "filter"]);

/**
 * Whether raw SQL is provably read-only: one SELECT (a trailing `;` at most), no comment, no
 * `INTO`, no row lock, and no function Peeps can't classify (`nextval`, `pg_advisory_lock`, a
 * user function). Anything else may write (a `TRUNCATE`, a CTE that deletes).
 */
export function readOnlySql(sql: string): boolean {
  if (/--|\/\*/.test(sql)) return false;
  // String literals' contents aren't SQL.
  const bare = sql.replace(/'(?:[^']|'')*'/g, "''").trim().replace(/;\s*$/, "").toLowerCase();
  if (!/^select\b/.test(bare) || bare.includes(";")) return false;
  if (/\binto\b|\bfor\s+(?:update|share|no\s+key\s+update|key\s+share)\b|\block\b/.test(bare)) return false;
  for (const call of bare.matchAll(/([a-z_][a-z0-9_.]*)\s*\(/g)) if (!READ_FUNCTIONS.has(call[1]!)) return false;
  return true;
}

/** The SQL text a call's argument or tagged template gives, its substitutions as parameters; null when Peeps can't read it. */
function sqlOf(node: ts.Node | undefined): string | null {
  if (!node) return null;
  const text = unwrap(node as ts.Expression);
  if (ts.isStringLiteralLike(text)) return text.text;
  if (ts.isTemplateExpression(text)) return text.head.text + text.templateSpans.map((span, i) => `$${i + 1}${span.literal.text}`).join("");
  return null;
}

const storeOfClient = (spec: string): string | null => CLIENT_SPECS.find(([pattern]) => pattern.test(spec))?.[1] ?? null;
const BROWSER_HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);
/** React hooks whose function argument runs while the server renders. */
const RENDER_HOOKS = new Set(["useMemo", "useState", "useReducer", "useSyncExternalStore", "use"]);
const SCHEDULERS = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "process.nextTick", "requestIdleCallback"]);
/** Array methods that call their callback before they return. */
const SYNC_CALLBACKS = new Set(["map", "forEach", "filter", "find", "findIndex", "findLast", "findLastIndex", "some", "every", "reduce", "reduceRight", "flatMap", "sort", "toSorted"]);

/** Array methods that hand back what their callback returns: an async one makes promises. */
const ASYNC_ARRAY_METHODS = new Set(["map", "flatMap", "filter", "find", "findLast", "some", "every"]);
const isAsync = (fn: ts.Node | null): boolean => !!fn && ts.canHaveModifiers(fn) && (ts.getModifiers(fn) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);

/** Packages whose calls are known to finish before they return. */
const SYNC_PACKAGE = /^(?:next(?:\/|$)|react(?:-dom)?(?:\/|$)|server-only$|client-only$|(?:node:)?(?:path|url|util|crypto|buffer|os|querystring|assert)$)/;

/** How many times a name appears in this code. */
function uses(node: ts.Node, name: string): number {
  let count = 0;
  const visit = (child: ts.Node) => {
    if (ts.isIdentifier(child) && child.text === name) count++;
    ts.forEachChild(child, visit);
  };
  visit(node);
  return count;
}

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

/** The nodes from `root` down to `target`'s parent (parsed sources carry no parent pointers). */
function ancestorsOf(root: ts.Node, target: ts.Node): ts.Node[] {
  const path: ts.Node[] = [];
  let at: ts.Node | undefined = root;
  while (at && at !== target) {
    path.push(at);
    let next: ts.Node | undefined;
    ts.forEachChild(at, (child) => {
      if (!next && child.pos <= target.pos && target.end <= child.end) next = child;
    });
    at = next;
  }
  return at === target ? path : [];
}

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

/** A module-level declaration whose value can hold state: a literal, a `new`, a class, an IIFE, a store. */
function mutableShape(decl: ts.Node): boolean {
  if (ts.isClassDeclaration(decl)) return true;
  if (!ts.isVariableDeclaration(decl) || !decl.initializer || immutableEvidence(decl)) return false;
  const init = unwrap(decl.initializer);
  return ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init) || (ts.isNewExpression(init) && !IMMUTABLE.has(madeClass(init))) || (ts.isCallExpression(init) && (ts.isArrowFunction(unwrap(init.expression)) || ts.isFunctionExpression(unwrap(init.expression))));
}

/** A declaration whose value is literals all the way down: `["a", "b"] as const`, `{ max: 3 }`. */
function literalLeaves(decl: ts.Node): boolean {
  if (!ts.isVariableDeclaration(decl) || !decl.initializer) return false;
  const leaf = (node: ts.Expression): boolean => {
    const value = unwrap(node);
    if (ts.isArrayLiteralExpression(value)) return value.elements.every((e) => !ts.isSpreadElement(e) && leaf(e));
    if (ts.isObjectLiteralExpression(value)) return value.properties.every((p) => ts.isPropertyAssignment(p) && leaf(p.initializer));
    return ts.isLiteralExpression(value) || ts.isNoSubstitutionTemplateLiteral(value) || ts.isPrefixUnaryExpression(value) || value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword;
  };
  return leaf(decl.initializer);
}

/**
 * Whether `path` into a module literal lands on a primitive it holds (`LISTS[].id`, an array's
 * `length`): nothing changes a primitive through a reference. Every part a `[]` may name must be
 * one. Put into a fresh literal, it is still that primitive, whatever the path reads of the literal.
 */
function primitiveAt(decl: ts.Node | undefined, full: readonly string[]): boolean {
  if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return false;
  const path = full.includes(IN_LITERAL) ? full.slice(0, full.indexOf(IN_LITERAL)) : full;
  if (path.length === 0) return false;
  const at = (node: ts.Expression, i: number): boolean => {
    const value = unwrap(node);
    if (i === path.length) return ts.isLiteralExpression(value) || ts.isNoSubstitutionTemplateLiteral(value) || ts.isPrefixUnaryExpression(value) || value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword;
    const segment = path[i]!;
    let parts: ts.Expression[] = [];
    if (ts.isArrayLiteralExpression(value)) {
      if (segment === "length") return i === path.length - 1;
      if (value.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e))) return false;
      parts = segment === "[]" ? [...value.elements] : /^\d+$/.test(segment) && value.elements[Number(segment)] ? [value.elements[Number(segment)]!] : [];
    } else if (ts.isObjectLiteralExpression(value)) {
      const fields = value.properties.filter(ts.isPropertyAssignment);
      if (fields.length !== value.properties.length) return false;
      parts = fields.filter((p) => segment === "[]" || ((ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === segment)).map((p) => p.initializer);
    }
    return parts.length > 0 && parts.every((part) => at(part, i + 1));
  };
  return at(decl.initializer, 0);
}

/** Can whoever holds this value change the store through it? */
function mutable(val: Extract<Val, { kind: "store" }>): boolean {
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

/**
 * The names declared inside the top-level statement that holds `node` (parameters, locals, a
 * catch's, a nested function's), not the module binding it declares: each may shadow a module
 * constant where `node` stands, so a key or a seed reads none of them as one. A sibling scope's
 * counts too, which only refuses more.
 */
export function shadowsAt(source: ts.SourceFile, node: ts.Node): Set<string> {
  const names = new Set<string>();
  const statement = source.statements.find((s) => s.pos <= node.pos && node.end <= s.end);
  if (!statement) return names;
  const own = new Set<ts.Node>(ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement]);
  const visit = (n: ts.Node) => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && !own.has(n)) bindingNamesOf(n.name).forEach((name) => names.add(name));
    if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) && n.name && !own.has(n)) names.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  visit(statement);
  return names;
}

/** A key a registry call names: a string literal, or a module string constant nothing shadows there. */
const keyOf = (arg: ts.Expression | undefined, strings: ReadonlyMap<string, string>, shadowed: ReadonlySet<string>): string | undefined => {
  const value = arg && unwrap(arg);
  if (value && ts.isStringLiteralLike(value)) return value.text;
  return value && ts.isIdentifier(value) && !shadowed.has(value.text) ? strings.get(value.text) : undefined;
};

/**
 * A registration's seed, canonical, when it is proven deterministic, side-effect-free and fresh
 * (BUILD-PLAN §10): a function whose body is an object literal of literals all the way down
 * (primitives, `null`, `undefined`, a module string constant nothing `shadowed` hides, nested
 * array and object literals). Null for anything else: a call, a `new`, a spread, a computed
 * name, a closure.
 */
export function freshSeed(create: ts.Expression | undefined, strings: ReadonlyMap<string, string>, shadowed: ReadonlySet<string> = new Set()): string | null {
  if (!create) return null;
  const fn = unwrap(create);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return null;
  let body: ts.Expression | undefined;
  if (ts.isBlock(fn.body)) {
    if (fn.body.statements.length !== 1 || !ts.isReturnStatement(fn.body.statements[0]!)) return null;
    body = fn.body.statements[0]!.expression;
  } else body = fn.body;
  const literal = (node: ts.Expression): unknown => {
    const value = unwrap(node);
    if (ts.isStringLiteralLike(value)) return { s: value.text };
    if (ts.isNumericLiteral(value)) return { n: value.text };
    if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(value.operand)) return { n: `-${value.operand.text}` };
    if (value.kind === ts.SyntaxKind.NullKeyword) return { k: "null" };
    if (value.kind === ts.SyntaxKind.TrueKeyword) return { k: "true" };
    if (value.kind === ts.SyntaxKind.FalseKeyword) return { k: "false" };
    if (ts.isIdentifier(value) && value.text === "undefined") return { k: "undefined" };
    if (ts.isIdentifier(value) && strings.has(value.text) && !shadowed.has(value.text)) return { s: strings.get(value.text) };
    if (ts.isArrayLiteralExpression(value)) {
      const items = value.elements.map((e) => (ts.isSpreadElement(e) || ts.isOmittedExpression(e) ? undefined : literal(e)));
      return items.every((i) => i !== undefined) ? { a: items } : undefined;
    }
    if (ts.isObjectLiteralExpression(value)) {
      const fields: Array<[string, unknown]> = [];
      for (const property of value.properties) {
        if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return undefined;
        const field = literal(property.initializer);
        if (field === undefined) return undefined;
        fields.push([property.name.text, field]);
      }
      return { o: fields.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) };
    }
    return undefined;
  };
  if (!body || !ts.isObjectLiteralExpression(unwrap(body))) return null;
  const canonical = literal(body);
  return canonical === undefined ? null : JSON.stringify(canonical);
}

/** The app's code as a program: modules parsed on first use, function summaries memoised. */
export class StoreProgram {
  private modules = new Map<string, Module | null>();
  /** Each walk's own result, and the keys it re-entered while they ran: their effects are its too. */
  private summaries = new Map<string, { own: Summary; deps: Set<string> }>();
  private running = new Set<string>();
  /** The keys being walked, outermost first, each with the keys above it re-entered: a frame that met one isn't complete. */
  private stack: Array<{ key: string; deps: Set<string> }> = [];
  private walks = 0;

  private maxWalks: number;
  /** The caller's deadline, checked before each walk: past it, every store (review sol 8). */
  private late: () => boolean;

  constructor(
    private tree: SourceTree,
    options: { maxWalks?: number; late?: () => boolean } = {},
  ) {
    this.maxWalks = options.maxWalks ?? MAX_WALKS;
    this.late = options.late ?? (() => false);
  }

  /** Each registry's creators, by key: their seeds, or null when one isn't provable. */
  private creators = new Map<string, Map<string, Set<string | null>> | null>();

  /**
   * Whether every creator of `key` through any of the registry's acquire functions, anywhere in
   * the repository and by any import path, registers the same proven-fresh `seed`. A use Peeps
   * can't read as a call with a literal key (a computed key, the function handed on, a
   * namespace over it, a default export of it, a run-time load of a module that hands it out)
   * proves no key.
   */
  seedsAgree(registry: Module, key: string, seed: string): boolean {
    if (!this.creators.has(registry.file)) this.creators.set(registry.file, this.findCreators(registry));
    const seeds = this.creators.get(registry.file)?.get(key);
    return seeds !== undefined && seeds.size === 1 && seeds.has(seed);
  }

  private findCreators(registry: Module): Map<string, Set<string | null>> | null {
    const files = this.tree.files?.();
    const slots = registry.registry;
    if (!files || !slots || slots.acquire.size === 0) return null;
    // The acquire function an export of `file` is, through re-exports and aliases.
    const acquired = (file: string, name: string): string | null => {
      const hit = this.exportOf(file, name);
      return hit && hit.module.file === registry.file && slots.acquire.has(hit.name) ? hit.name : null;
    };
    // A module that hands out an acquire function under some name, or may.
    const exposes = (file: string): boolean => {
      if (file === registry.file) return true;
      const { names, unbounded } = this.allExports(file);
      return unbounded || names.some((name) => acquired(file, name) !== null);
    };
    // `export * as ns from` a module that hands out an acquire function: its creators go by
    // `ns.<name>` anywhere, out of sight of the scan, so no key is proven (Fable N14).
    for (const file of files) {
      if (!CODE_FILE.test(file)) continue;
      const text = this.tree.read(file);
      if (text === null || !/export\s*\*\s*as\s/.test(text)) continue;
      const module = this.module(file);
      if (!module) return null;
      for (const statement of module.source.statements) {
        if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamespaceExport(statement.exportClause)) continue;
        const spec = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
        const target = spec === null ? null : this.tree.resolve(file, spec);
        if (spec === null || (target ? CODE_FILE.test(target) && exposes(target) : this.local(spec))) return null;
      }
    }
    // The names an acquire function goes by: its own, and each a module re-exports it as.
    const names = new Set(slots.acquire.keys());
    const scanned = new Set<string>();
    const byKey = new Map<string, Set<string | null>>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const file of files) {
        if (scanned.has(file) || !CODE_FILE.test(file)) continue;
        const text = this.tree.read(file);
        if (text === null || (file !== registry.file && ![...names].some((name) => text.includes(name)))) continue;
        scanned.add(file);
        const module = this.module(file);
        if (!module) return null;
        // Each local that is an acquire function, with the function.
        const locals = new Map<string, string>();
        if (file === registry.file) for (const name of slots.acquire.keys()) locals.set(name, name);
        for (const [local, binding] of module.imports) {
          if (!binding.target) {
            if (this.local(binding.spec) && names.has(binding.imported)) return null;
            continue;
          }
          if (!CODE_FILE.test(binding.target)) continue;
          if (binding.imported === "*") {
            if (exposes(binding.target)) return null;
            continue;
          }
          const fn = acquired(binding.target, binding.imported);
          if (fn) locals.set(local, fn);
        }
        for (const exported of module.exports.keys()) {
          if (acquired(file, exported) === null || names.has(exported)) continue;
          if (exported === "default") return null;
          names.add(exported);
          grew = true;
        }
        let unreadable = false;
        // The parser keeps no parent links: carry each node's own.
        const visit = (node: ts.Node, parent: ts.Node | undefined): void => {
          if (unreadable) return;
          // A run-time load of a module that hands out an acquire function: its calls are out of sight.
          if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
            const arg = node.arguments[0] && unwrap(node.arguments[0]);
            const target = arg && ts.isStringLiteralLike(arg) ? this.tree.resolve(file, arg.text) : null;
            if (!arg || !ts.isStringLiteralLike(arg) || (target ? CODE_FILE.test(target) && exposes(target) : this.local(arg.text))) {
              unreadable = true;
              return;
            }
          }
          if (ts.isIdentifier(node) && locals.has(node.text) && parent) {
            const declares = ((ts.isFunctionDeclaration(parent) || ts.isImportSpecifier(parent)) && parent.name === node) || ts.isExportSpecifier(parent);
            if (declares) return;
            if (!(ts.isCallExpression(parent) && parent.expression === node)) {
              unreadable = true;
              return;
            }
            const fn = locals.get(node.text)!;
            const shadowed = shadowsAt(module.source, parent);
            const key = keyOf(parent.arguments[slots.acquire.get(fn)!], module.strings, shadowed);
            if (key === undefined) {
              unreadable = true;
              return;
            }
            const create = parent.arguments.find((a) => ts.isArrowFunction(unwrap(a)) || ts.isFunctionExpression(unwrap(a)));
            const seeds = byKey.get(key) ?? new Set();
            // A take that may overwrite, or do more than fill an absent slot, proves no seed.
            seeds.add(slots.fresh.has(fn) ? freshSeed(create, module.strings, shadowed) : null);
            byKey.set(key, seeds);
          }
          ts.forEachChild(node, (child) => visit(child, node));
        };
        visit(module.source, undefined);
        if (unreadable) return null;
      }
    }
    return byKey;
  }

  /** An unresolved specifier names the repository's own code. */
  local(spec: string): boolean {
    return this.tree.local ? this.tree.local(spec) || LOCAL_SPEC.test(spec) : LOCAL_SPEC.test(spec);
  }

  resolve(from: string, spec: string): string | null {
    return this.tree.resolve(from, spec);
  }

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
    const module: Module = { file, source, imports: new Map(), decls: new Map(), exports: new Map(), stars: [], sideEffects: [], consts: new Set(), strings: new Map(), registry: null, useCache: false, useServer: false, useClient: false, shared: new Set() };
    const exported = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    for (const statement of source.statements) {
      if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === "use cache") module.useCache = true;
      if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === "use server") module.useServer = true;
      if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === "use client") module.useClient = true;
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        const spec = (statement.moduleSpecifier as ts.StringLiteral).text;
        if (!clause) {
          module.sideEffects.push(spec);
          continue;
        }
        if (clause.isTypeOnly) continue;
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
      } else if (ts.isEnumDeclaration(statement)) {
        // Data: its members are constants.
        module.decls.set(statement.name.text, statement);
        if (exported(statement)) module.exports.set(statement.name.text, { local: statement.name.text });
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          // `export const { a, b } = make()`: each name holds part of what the initialiser gives.
          if (!ts.isIdentifier(declaration.name)) {
            for (const name of bindingNamesOf(declaration.name)) {
              module.decls.set(name, declaration);
              if (exported(statement)) module.exports.set(name, { local: name });
            }
            continue;
          }
          const name = declaration.name.text;
          module.decls.set(name, declaration);
          if (exported(statement)) module.exports.set(name, { local: name });
          const constant = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
          if (constant) module.consts.add(name);
          const init = declaration.initializer && unwrap(declaration.initializer);
          if (constant && init && ts.isStringLiteralLike(init)) module.strings.set(name, init.text);
          if (init && ts.isIdentifier(init) && init.text === "globalThis") module.registry = { slots: name, acquire: new Map(), fresh: new Set(), replaces: new Set(), read: new Map(), partial: new Map(), reset: new Set(), unknown: new Set(), prefixes: new Set(), resetPrefix: new Map(), notTotal: new Map() };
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
   * The registry, by its shape: a module-level binding of `globalThis`, its slots keyed by a
   * function's parameter (`Symbol.for(PREFIX + name)`) or by iterating it. A function that
   * fills a slot keyed by a parameter and hands it back takes the store that parameter names:
   * only when absent (`??=`, or `if (!s[k]) s[k] = …; return s[k]`), and with no other call
   * than `create()` and no other write, its registration can be proven fresh; filled any other
   * way (`s[k] = create(); return s[k]`) it replaces a live value, a writer. One that deletes or
   * overwrites such a slot writes that store; one that deletes every slot it iterates
   * (`Object.getOwnPropertySymbols(slots)`) is a total reset. Any other slot write writes
   * every process store, and is no reset.
   */
  private findRegistry(module: Module): void {
    const registry = module.registry!;
    const slotKey = (node: ts.Expression): ts.Expression | null => {
      const target = unwrap(node);
      return ts.isElementAccessExpression(target) && ts.isIdentifier(unwrap(target.expression)) && (unwrap(target.expression) as ts.Identifier).text === registry.slots ? target.argumentExpression : null;
    };
    const iterates = (node: ts.Node): boolean =>
      ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["getOwnPropertySymbols", "getOwnPropertyNames", "keys", "ownKeys"].includes(node.expression.name.text) && node.arguments.some((a) => ts.isIdentifier(unwrap(a)) && (unwrap(a) as ts.Identifier).text === registry.slots);
    for (const [name, decl] of module.decls) {
      const fn = this.functionNode(decl);
      if (!fn) continue;
      // Each name in the function, with the parameter it derives from.
      const from = new Map<string, number>();
      fn.parameters.forEach((p, i) => ts.isIdentifier(p.name) && from.set(p.name.text, i));
      const derived = (node: ts.Node): number | null => {
        let hit: number | null = null;
        const visit = (n: ts.Node) => {
          if (hit === null && ts.isIdentifier(n) && from.has(n.text)) hit = from.get(n.text)!;
          if (hit === null) ts.forEachChild(n, visit);
        };
        visit(node);
        return hit;
      };
      const iterated = new Set<string>();
      let filled: number | null = null;
      let returned = false;
      // A slot read keyed by a parameter: returned, or tested with `in`.
      let peeked: number | null = null;
      // Slot accesses the forms above account for, against every access the function makes.
      let accounted = 0;
      let touches = 0;
      let dropped: number | null = null;
      let total = false;
      let unknown = false;
      // A fill other than when the slot is absent, and anything beyond the fill and `create()`.
      let overwrites = false;
      let effects = false;
      // Assignments under `if (!s[k])` or `if (!(k in s))`: each with the slot its test names.
      const absent = new Map<ts.Node, string>();
      const text = (node: ts.Node) => node.getText(module.source).replace(/\s+/g, "");
      // A total reset's drop: unconditional in its loop but for the registry's own prefix filter, and what that prefix is (S4b review).
      let dropFilter: string | null = "";
      let dropConditional: string | null = null;
      const write = (key: ts.Expression, fill: boolean, node?: ts.BinaryExpression) => {
        const index = derived(key);
        const k = unwrap(key);
        accounted++;
        if (fill && index !== null) registry.prefixes.add(this.keyPrefix(module, fn, key));
        if (!fill && index === null && ts.isIdentifier(k) && iterated.has(k.text)) {
          const how = this.dropCondition(module, fn, k);
          if (how.conditional) dropConditional ??= how.conditional;
          else if (dropFilter === "" && how.prefix !== "") dropFilter = how.prefix;
          else if (how.prefix !== "" && how.prefix !== dropFilter) dropConditional ??= "drops under two different filters";
        }
        if (index !== null) {
          if (fill) filled = index;
          else dropped = index;
          const op = node?.operatorToken.kind;
          if (fill && op !== ts.SyntaxKind.QuestionQuestionEqualsToken && op !== ts.SyntaxKind.BarBarEqualsToken && !(op === ts.SyntaxKind.EqualsToken && absent.get(node!) === text(key))) overwrites = true;
        } else if (ts.isIdentifier(k) && iterated.has(k.text)) total = true;
        else unknown = true;
      };
      // The slot an `if` tests for absence, its key's text: `!s[k]`, `!(k in s)`.
      const absentTest = (condition: ts.Expression): string | null => {
        const test = unwrap(condition);
        if (!ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken) return null;
        const operand = unwrap(test.operand);
        const key = slotKey(operand);
        if (key) return text(key);
        if (ts.isBinaryExpression(operand) && operand.operatorToken.kind === ts.SyntaxKind.InKeyword && ts.isIdentifier(unwrap(operand.right)) && (unwrap(operand.right) as ts.Identifier).text === registry.slots) return text(operand.left);
        return null;
      };
      const params = new Set(fn.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : [])));
      const visit = (node: ts.Node) => {
        if (ts.isIfStatement(node)) {
          const tested = absentTest(node.expression);
          const mark = (n: ts.Node) => {
            if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) absent.set(n, tested!);
            ts.forEachChild(n, mark);
          };
          if (tested !== null) mark(node.thenStatement);
        }
        // Anything but `create()` and `Symbol.for(…)`: an effect the take doesn't account for.
        if (ts.isCallExpression(node)) {
          const callee = unwrap(node.expression);
          const own = ts.isIdentifier(callee) && params.has(callee.text);
          const symbol = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "Symbol" && callee.name.text === "for";
          if (!own && !symbol) effects = true;
        }
        if (ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isDeleteExpression(node) || (node !== fn && isFunctionLike(node))) effects = true;
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) effects = true;
        if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && !slotKey(node.left)) effects = true;
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
          const index = derived(node.initializer);
          if (index !== null) from.set(node.name.text, index);
        }
        if (ts.isForOfStatement(node) && iterates(unwrap(node.expression)) && ts.isVariableDeclarationList(node.initializer)) {
          for (const d of node.initializer.declarations) if (ts.isIdentifier(d.name)) iterated.add(d.name.text);
        }
        if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
          const key = slotKey(node.left);
          if (key) write(key, true, node);
        }
        if (ts.isDeleteExpression(node)) {
          const key = slotKey(node.expression);
          if (key) write(key, false);
        }
        if (ts.isReturnStatement(node) && node.expression) {
          const visitReturn = (n: ts.Node) => {
            const key = ts.isExpression(n) ? slotKey(n) : null;
            if (key) {
              returned = true;
              const index = derived(key);
              if (index !== null) {
                peeked = index;
                accounted++;
              }
            }
            ts.forEachChild(n, visitReturn);
          };
          visitReturn(node.expression);
        }
        // `key in slots`
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && ts.isIdentifier(unwrap(node.right)) && (unwrap(node.right) as ts.Identifier).text === registry.slots) {
          const index = derived(node.left);
          if (index !== null) {
            peeked = index;
            accounted++;
          }
        }
        if (ts.isIdentifier(node) && node.text === registry.slots) touches++;
        ts.forEachChild(node, visit);
      };
      visit(fn);
      // A slot read keyed by a parameter and nothing else: it reads the store that parameter names.
      if (filled === null && dropped === null && !total && !unknown && peeked !== null && accounted >= touches) {
        registry.read.set(name, peeked);
        continue;
      }
      // Any slot access the forms here don't account for (a count, an iteration that isn't a reset): every process store.
      if (filled === null && dropped === null && !total && !unknown && touches > accounted) {
        registry.unknown.add(name);
        continue;
      }
      if (filled !== null && returned) {
        registry.acquire.set(name, filled);
        if (overwrites || dropped !== null || total || unknown) registry.replaces.add(name);
        else if (!effects) registry.fresh.add(name);
        if (total || unknown) registry.unknown.add(name);
      } else if (total && dropped === null && filled === null && !unknown) {
        registry.reset.add(name);
        if (dropConditional) registry.notTotal.set(name, `${name} drops its slots only on a condition (${dropConditional})`);
        else registry.resetPrefix.set(name, dropFilter ?? "");
      }
      else if (dropped !== null && !unknown && !total) registry.partial.set(name, dropped);
      else if (filled !== null || dropped !== null || total || unknown) registry.unknown.add(name);
    }
  }

  /**
   * The literal prefix a registry key is made with (`Symbol.for(PREFIX + name)`, `Symbol.for(name)`
   * is ""), through a local the key is held in; null when Peeps can't read it.
   */
  private keyPrefix(module: Module, fn: ts.Node, key: ts.Expression): string | null {
    let expr = unwrap(key);
    if (ts.isIdentifier(expr)) {
      let init: ts.Expression | undefined;
      const find = (n: ts.Node) => {
        if (!init && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === (expr as ts.Identifier).text) init = n.initializer;
        if (!init) ts.forEachChild(n, find);
      };
      find(fn);
      if (!init) return null;
      expr = unwrap(init);
    }
    if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression) || expr.expression.getText(module.source) !== "Symbol.for" || expr.arguments.length !== 1) return null;
    const arg = unwrap(expr.arguments[0]!);
    if (ts.isIdentifier(arg)) return module.strings.get(arg.text) ?? "";
    if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = unwrap(arg.left);
      if (ts.isStringLiteralLike(left)) return left.text;
      if (ts.isIdentifier(left)) return module.strings.get(left.text) ?? null;
    }
    if (ts.isTemplateExpression(arg) && arg.templateSpans.length > 0) return arg.head.text;
    return null;
  }

  /**
   * Whether a total reset's `delete slots[key]` runs for every key it iterates (S4b review): a
   * statement of the loop's own body, under no `if`, `?:`, `&&` or inner loop, after nothing that
   * leaves the loop or the function but the registry's own prefix filter
   * (`if (!name?.startsWith(PREFIX)) continue;`), whose prefix it reports.
   */
  private dropCondition(module: Module, fn: ts.Node, key: ts.Identifier): { prefix: string; conditional: string | null } {
    const first = (n: ts.Node) => n.getText(module.source).split("\n")[0]!.slice(0, 60);
    const path = ancestorsOf(fn, key);
    const del = [...path].reverse().find((n) => ts.isDeleteExpression(n));
    if (!del) return { prefix: "", conditional: "a drop Peeps can't place" };
    const up = path.slice(0, path.indexOf(del)).reverse();
    let statement: ts.Node = del;
    let loop: ts.ForOfStatement | null = null;
    for (const [i, at] of up.entries()) {
      if (ts.isForOfStatement(at)) {
        loop = at;
        break;
      }
      if (ts.isExpressionStatement(at) || ts.isParenthesizedExpression(at)) {
        statement = at;
        continue;
      }
      if (ts.isBlock(at) && up[i + 1] && ts.isForOfStatement(up[i + 1]!)) continue;
      return { prefix: "", conditional: first(at) };
    }
    if (!loop) return { prefix: "", conditional: "outside its loop" };
    const body = ts.isBlock(loop.statement) ? [...loop.statement.statements] : [loop.statement];
    let prefix = "";
    for (const before of body) {
      if (before === statement) break;
      let leaves = false;
      const visit = (n: ts.Node) => {
        if (ts.isContinueStatement(n) || ts.isBreakStatement(n) || ts.isReturnStatement(n) || ts.isThrowStatement(n)) leaves = true;
        if (!isFunctionLike(n)) ts.forEachChild(n, visit);
      };
      visit(before);
      if (!leaves) continue;
      const filter = this.prefixFilter(module, before);
      if (filter === null) return { prefix: "", conditional: first(before) };
      prefix = filter;
    }
    // Anything that leaves the function before the loop: it may not run at all.
    let early: string | null = null;
    const visitFn = (n: ts.Node) => {
      if (early !== null) return;
      if (n !== fn && isFunctionLike(n)) return;
      if (n.getStart(module.source) < loop!.getStart(module.source) && (ts.isReturnStatement(n) || ts.isThrowStatement(n))) early = first(n);
      ts.forEachChild(n, visitFn);
    };
    visitFn(fn);
    return early ? { prefix: "", conditional: early } : { prefix, conditional: null };
  }

  /** `if (!X?.startsWith(PREFIX)) continue;`: the registry's own prefix filter, and its prefix. */
  private prefixFilter(module: Module, statement: ts.Statement): string | null {
    if (!ts.isIfStatement(statement) || statement.elseStatement) return null;
    const then = ts.isBlock(statement.thenStatement) && statement.thenStatement.statements.length === 1 ? statement.thenStatement.statements[0]! : statement.thenStatement;
    if (!ts.isContinueStatement(then) || then.label) return null;
    const test = unwrap(statement.expression);
    if (!ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken) return null;
    const call = unwrap(test.operand);
    if (!ts.isCallExpression(call) || call.arguments.length !== 1) return null;
    const callee = call.expression;
    if (!(ts.isPropertyAccessExpression(callee) && callee.name.text === "startsWith")) return null;
    const arg = unwrap(call.arguments[0]!);
    if (ts.isStringLiteralLike(arg)) return arg.text;
    if (ts.isIdentifier(arg)) return module.strings.get(arg.text) ?? null;
    return null;
  }

  /** Every registry key prefix the program's code makes slots with; null in it when one can't be read, or the code isn't all known. */
  registryPrefixes(): Set<string | null> {
    if (this.prefixCache) return this.prefixCache;
    const out = new Set<string | null>();
    const files = this.tree.files?.();
    if (!files) out.add(null);
    for (const file of files ?? []) {
      if (!CODE_FILE.test(file) || /(?:^|\/)node_modules\//.test(file)) continue;
      if (!(this.tree.read(file) ?? "").includes("globalThis")) continue;
      const module = this.module(file);
      for (const prefix of module?.registry?.prefixes ?? []) out.add(prefix);
    }
    this.prefixCache = out;
    return out;
  }
  private prefixCache: Set<string | null> | null = null;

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

  /** A name a module re-exports from a package (`export { readFile } from "fs/promises"`), followed through local re-exports. */
  packageExport(file: string, name: string, seen = new Set<string>()): { spec: string; imported: string } | null {
    const key = `${file}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const module = this.module(file);
    if (!module) return null;
    const entry = module.exports.get(name);
    if (entry && "local" in entry) {
      const imported = module.imports.get(entry.local);
      if (!imported) return null;
      if (imported.target) return this.packageExport(imported.target, imported.imported, seen);
      return this.local(imported.spec) ? null : { spec: imported.spec, imported: imported.imported };
    }
    if (entry) {
      const target = this.tree.resolve(file, entry.spec);
      if (target) return this.packageExport(target, entry.imported, seen);
      return this.local(entry.spec) ? null : { spec: entry.spec, imported: entry.imported };
    }
    for (const spec of module.stars) {
      const target = this.tree.resolve(file, spec);
      const hit = target ? this.packageExport(target, name, seen) : null;
      if (hit) return hit;
    }
    return null;
  }

  /**
   * Every name a module exports, through `export *`; `unbounded` when a star's module can't
   * be read, or is a package's: its names are unknown.
   */
  allExports(file: string, seen = new Set<string>()): { names: string[]; unbounded: boolean } {
    if (seen.has(file)) return { names: [], unbounded: false };
    seen.add(file);
    const module = this.module(file);
    if (!module) return { names: [], unbounded: true };
    const names = new Set(module.exports.keys());
    let unbounded = false;
    for (const spec of module.stars) {
      const target = this.tree.resolve(file, spec);
      if (!target) {
        unbounded = true;
        continue;
      }
      const inner = this.allExports(target, seen);
      unbounded ||= inner.unbounded;
      for (const name of inner.names) if (name !== "default") names.add(name);
    }
    return { names: [...names], unbounded };
  }

  /**
   * One memoised walk, once per key. A key re-entered while it runs reads as nothing that
   * turn, and every frame above it records that it depends on the key. A read adds the
   * effects of every key it depends on, transitively, once they are known: so a recursion's
   * effects reach each function in it, whichever route asked first. Parameter flows through
   * a recursive call are not followed. Past MAX_WALKS (a safety net): every store.
   */
  private memo(key: string, walk: () => Summary): Summary {
    if (this.summaries.has(key)) return this.closed(key);
    if (this.running.has(key)) {
      const at = this.stack.findIndex((frame) => frame.key === key);
      for (let i = at + 1; i < this.stack.length; i++) this.stack[i]!.deps.add(key);
      return emptySummary();
    }
    if (this.late()) return unboundedSummary("the route states' deadline passed");
    if (++this.walks > this.maxWalks) return unboundedSummary(`past the walk budget of ${this.maxWalks} at ${key.replace(/\0/g, " ")}`);
    this.running.add(key);
    const frame = { key, deps: new Set<string>() };
    this.stack.push(frame);
    let own: Summary;
    try {
      own = walk();
    } finally {
      this.stack.pop();
      this.running.delete(key);
    }
    frame.deps.delete(key);
    this.summaries.set(key, { own, deps: frame.deps });
    return this.closed(key);
  }

  /** A key's summary with what it depends on folded in; kept once every dependency is known. */
  private closed(key: string): Summary {
    const entry = this.summaries.get(key)!;
    if (entry.deps.size === 0) return entry.own;
    const merged: Summary = { ...entry.own, effects: new Map(entry.own.effects), guards: { ...entry.own.guards } };
    const seen = new Set([key]);
    const queue = [...entry.deps];
    let open = false;
    while (queue.length > 0) {
      const dep = queue.pop()!;
      if (seen.has(dep)) continue;
      seen.add(dep);
      const found = this.summaries.get(dep);
      // Still running: an ancestor of this walk, which holds its own effects.
      if (!found) {
        open = true;
        continue;
      }
      mergeSummary(merged, found.own);
      queue.push(...found.deps);
    }
    if (!open) this.summaries.set(key, { own: merged, deps: new Set() });
    return merged;
  }

  /** What calling `name` in `module` does. */
  summary(module: Module, name: string): Summary {
    return this.memo(`${module.file}\0${name}`, () => {
      const decl = module.decls.get(name);
      return decl ? new FunctionWalk(this, module).run(decl) : unboundedSummary(`${module.file}: no declaration of ${name}`);
    });
  }

  /**
   * A registry function's body beside its own slot accesses (S4b review, Fable B4): what its
   * shortcut doesn't account for, an audit write or a module counter. Its writes to the
   * registry's slots aren't module state here: the shortcut already says what they are.
   */
  bodySummary(module: Module, name: string): Summary {
    return this.memo(`${module.file}\0${name}\0body`, () => {
      const decl = module.decls.get(name);
      return decl ? new FunctionWalk(this, module, true).run(decl) : unboundedSummary(`${module.file}: no declaration of ${name}`);
    });
  }

  /**
   * What loading a module does: its top-level code, and that of every module it imports or
   * runs for its side effects. One it can't read, or a local import it can't resolve: every
   * store and every guard.
   */
  load(file: string, into: Sink, seen = new Set<string>()): void {
    if (seen.has(file) || !CODE_FILE.test(file)) return;
    seen.add(file);
    const module = this.module(file);
    if (!module) {
      unboundedInto(into, `${file} can't be read`);
      return;
    }
    const own = this.memo(`${file}\0<load>`, () => new FunctionWalk(this, module).runModule());
    for (const [store, access] of own.effects) add(into.effects, store, access);
    orGuards(into.guards, own.guards);
    // ESM runs every module a barrel re-exports, `export *` or `export { x } from`.
    const reexported = [...module.exports.values()].flatMap((entry) => ("spec" in entry ? [entry.spec] : []));
    const specs = [...[...module.imports.values()].map((b) => b.spec), ...module.sideEffects, ...module.stars, ...reexported];
    for (const spec of new Set(specs)) {
      const target = this.tree.resolve(file, spec);
      if (target) this.load(target, into, seen);
      else if (this.local(spec)) unboundedInto(into, `${file} imports ${spec}, which doesn't resolve`);
    }
  }
}

const add = (effects: Map<string, StoreAccess>, store: string, access: StoreAccess) => {
  const had = effects.get(store);
  effects.set(store, had === undefined ? access : joinAccess(had, access));
};

/** Code Peeps can't follow, reached: every store, every guard. */
const unboundedInto = (into: Sink, why: string) => {
  add(into.effects, ALL_STORES, ACCESS.writer);
  orGuards(into.guards, allGuards(why));
};

/** One function's body, read in order, with what each local holds. */
class FunctionWalk {
  private effects = new Map<string, StoreAccess>();
  private writesParams = new Set<number>();
  private escapesParams = new Set<number>();
  private returns: Val[] = [];
  private paramCalls = new Map<number, Val[][][]>();
  private scopes: Array<Map<string, Val[]>> = [];
  /** Const locals' initialisers, for reading a constant `fetch` options object. */
  private constInits = new Map<string, ts.Expression>();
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
  /** The innermost function body being walked. */
  private body: ts.Node | null = null;
  /** The settle parameters (resolve, reject) of the promise executors being walked, and whether each promise is awaited. */
  private resolvers: Array<{ names: Set<string>; awaited: boolean }> = [];
  /** Walking a client module's call arguments: a function there runs in the browser. */
  private browserArgs = false;
  /** The statement or call being read: where a why points. */
  private at: ts.Node | null = null;

  constructor(
    private program: StoreProgram,
    private module: Module,
    /** Walking a registry function's body for its shortcut: its own slot writes are accounted for there (`bodySummary`). */
    private ownSlots = false,
  ) {}

  run(decl: ts.Node): Summary {
    const fn = this.program.functionNode(decl);
    if (fn) this.walkFunction(fn, true);
    else if (ts.isVariableDeclaration(decl) && decl.initializer) this.returns = uniq(this.evaluate(decl.initializer));
    else if (ts.isExportAssignment(decl)) this.returns = uniq(this.evaluate(decl.expression));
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
    return { effects: this.effects, writesParams: this.writesParams, escapesParams: this.escapesParams, returns: uniq(this.returns), paramCalls: this.paramCalls, guards: this.guards };
  }

  private sink(): Sink {
    return { effects: this.effects, guards: this.guards };
  }

  /** A function's body. `bound`: what a callback's parameters hold, when the caller knows. */
  private walkFunction(fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration, top: boolean, bound: Val[][] = []): void {
    // A callback may run after the caller's awaits, or long after: its takes count as late,
    // unless it runs before the call it's passed to returns. Its own awaits stay inside it.
    const outer = this.awaited;
    const outerBody = this.body;
    this.body = fn.body ?? null;
    if (!top && !this.syncFns.has(fn)) this.awaited = true;
    const scope = new Map<string, Val[]>();
    fn.parameters.forEach((parameter, index) => this.bind(parameter.name, top ? [{ kind: "param", index, path: [] }] : (bound[index] ?? []), scope));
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
      if (top) this.returns = uniq([...this.returns, ...vals]);
    }
    this.scopes.pop();
    this.awaited = outer;
    this.body = outerBody;
  }

  /** `f();`, `void f();`, `p.then(…);`, `Promise.all([…]);`: a promise left running. */
  private detached(statement: ts.ExpressionStatement): boolean {
    let expression = unwrap(statement.expression);
    if (ts.isVoidExpression(expression)) expression = unwrap(expression.expression);
    return this.promiseCall(expression);
  }

  /**
   * A call that starts work and hands back its promise: `.then`/`.catch`/`.finally`, the
   * `Promise` combinators, `fetch`, an async function of the repository (a namespace's member
   * or a module object's method included), or a package call outside the few known to be
   * synchronous. Not awaited, returned or kept, its work outlives the response.
   */
  private promiseCall(expression: ts.Expression): boolean {
    if (!ts.isCallExpression(expression)) return false;
    const callee = unwrap(expression.expression);
    // `(async () => { … })()`: an async function called where it stands.
    if ((ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) && isAsync(callee)) return true;
    // `items.map(async (x) => …)`: an array of promises.
    if (ts.isPropertyAccessExpression(callee) && ASYNC_ARRAY_METHODS.has(callee.name.text) && expression.arguments.some((arg) => isAsync(unwrap(arg)))) return true;
    const chain: string[] = [];
    let root: ts.Expression = callee;
    while (ts.isPropertyAccessExpression(root)) {
      chain.unshift(root.name.text);
      root = unwrap(root.expression);
    }
    const last = chain[chain.length - 1];
    if (last && ["then", "catch", "finally"].includes(last)) return true;
    if (!ts.isIdentifier(root) || this.lookup(root.text) || this.inner.has(root.text)) return false;
    const name = root.text;
    const ownName = this.module.decls.has(name) || this.module.imports.has(name);
    if (!ownName && name === "Promise" && chain.length === 1 && ["all", "allSettled", "race", "any"].includes(chain[0]!)) return true;
    if (!ownName && (name === "fetch" || (name === "globalThis" && chain.join(".") === "fetch"))) return true;
    const binding = this.module.imports.get(name);
    if (binding && !binding.target) return !this.program.local(binding.spec) && !SYNC_PACKAGE.test(binding.spec);
    // The repository's function, or a member of a namespace or a module object.
    let hit: { module: Module; name: string } | null = null;
    let member = chain;
    if (this.module.decls.has(name)) hit = { module: this.module, name };
    else if (binding?.target) {
      if (binding.imported === "*") {
        hit = chain[0] ? this.program.exportOf(binding.target, chain[0]) : null;
        member = chain.slice(1);
      } else hit = this.program.exportOf(binding.target, binding.imported);
    }
    if (!hit) return false;
    const decl = hit.module.decls.get(hit.name);
    if (!decl) return false;
    if (member.length === 0) return isAsync(this.program.functionNode(decl));
    if (member.length === 1 && ts.isVariableDeclaration(decl) && decl.initializer && ts.isObjectLiteralExpression(unwrap(decl.initializer))) {
      const property = (unwrap(decl.initializer) as ts.ObjectLiteralExpression).properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === member[0]);
      if (!property) return false;
      if (ts.isMethodDeclaration(property)) return isAsync(property);
      if (ts.isPropertyAssignment(property)) return isAsync(unwrap(property.initializer));
    }
    return false;
  }

  /**
   * Browser-only code (an event handler, an effect) can still call a server action, which
   * runs on the server as a request to this route: each action it names is reached, as a
   * request of its own.
   */
  private serverActions(node: ts.Node): void {
    const visit = (child: ts.Node) => {
      if (ts.isIdentifier(child) && !this.lookup(child.text) && !this.inner.has(child.text)) {
        const callee = this.callee(child);
        if (callee.kind === "fn") {
          const decl = callee.module.decls.get(callee.name);
          const fn = decl ? this.program.functionNode(decl) : null;
          const directive = fn?.body && ts.isBlock(fn.body) && fn.body.statements[0] && ts.isExpressionStatement(fn.body.statements[0]) && ts.isStringLiteral(fn.body.statements[0].expression) && fn.body.statements[0].expression.text === "use server";
          if (callee.module.useServer || directive) {
            const outer = this.awaited;
            this.awaited = false;
            this.apply(callee, [], []);
            this.awaited = outer;
          }
        }
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
  }

  /** A module-level binding read or written: shared state if it is one. */
  private touch(module: Module, name: string): void {
    if (module.shared.has(name)) this.trip("shared", `module state ${name} in ${module.file}`);
  }

  private bind(name: ts.BindingName, vals: Val[], scope: Map<string, Val[]>): void {
    if (ts.isIdentifier(name)) {
      scope.set(name.text, uniq([...(scope.get(name.text) ?? []), ...vals]));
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
    if (ts.isStatement(node) && !ts.isBlock(node)) this.at = node;
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        const init = declaration.initializer && unwrap(declaration.initializer);
        if (init && ts.isIdentifier(declaration.name) && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) this.inner.add(declaration.name.text);
        if (init && ts.isIdentifier(declaration.name) && (node.declarationList.flags & ts.NodeFlags.Const) !== 0) this.constInits.set(declaration.name.text, init);
        // A promise kept in a local nobody awaits, returns or hands on: left running.
        if (init && ts.isIdentifier(declaration.name) && this.promiseCall(init) && this.body && uses(this.body, declaration.name.text) <= 1) this.trip("background", `a promise kept in ${declaration.name.text} and never awaited`);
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
      if (top) this.returns = uniq([...this.returns, ...vals]);
      return;
    }
    if (ts.isExpressionStatement(node) && this.detached(node)) this.trip("background", "work started and not awaited");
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
      // A fresh literal that holds the value is what changes; and below a binding's top, an `as const` literal or a primitive it holds can't change.
      if (val.path[val.path.length - 1] === IN_LITERAL) continue;
      if (this.unchangeable(val)) continue;
      if (val.kind === "store") {
        add(this.effects, val.store, ACCESS.writer);
        this.takes(val);
      } else if (val.kind === "param") this.writesParams.add(val.index);
      // Module state outlives the reset, wherever the write is made from.
      else if (val.kind === "binding") {
        if (this.ownSlots && val.file === this.module.file && val.name === this.module.registry?.slots) continue;
        this.trip("shared", `writes module state ${val.name} in ${val.file}`);
      }
    }
  }

  /**
   * A fresh registration's handle written or handed out: that is a take after all, late if it
   * was taken late, and one a caller after an await takes late.
   */
  private takes(val: Extract<Val, { kind: "store" }>): void {
    if (!val.fresh) return;
    this.guards.acquires = true;
    this.guards.why.acquires ??= `${this.here()} (writes or hands out ${val.store})`;
    if (val.late) this.trip("late", `writes or hands out ${val.store}, registered after an await`);
  }

  /** Where the walk is: `file:line code`, the code on one line and short. */
  /**
   * Why the call being walked might not run on every path that answers success, or null when it
   * does (S4b review): it sits under no `if`, `?:`, `&&`/`||`/`??`, loop, `try` or callback in its
   * function, and nothing before it returns or throws. A route handler (`GET`, `POST`, …) may answer
   * an error first (`{ status: 404 }`, a throw): that path isn't a success.
   */
  private conditionalHere(): string | null {
    const call = this.at;
    if (!call) return "a call Peeps can't place";
    const source = this.module.source;
    const first = (n: ts.Node) => n.getText(source).split("\n")[0]!.slice(0, 60);
    const path = ancestorsOf(source, call);
    const fnIndex = path.map((n) => isFunctionLike(n)).lastIndexOf(true);
    if (fnIndex < 0) return "a call outside a function";
    const fn = path[fnIndex]!;
    const inside = path.slice(fnIndex + 1);
    for (const [i, at] of inside.entries()) {
      const parent = i === 0 ? fn : inside[i - 1]!;
      if (ts.isBlock(at)) {
        if (parent === fn) continue;
        return `on a condition: ${first(parent)}`;
      }
      if (ts.isBinaryExpression(at) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(at.operatorToken.kind)) return `on a condition: ${first(at)}`;
      if (ts.isIfStatement(at) || ts.isConditionalExpression(at) || ts.isIterationStatement(at, false) || ts.isTryStatement(at) || ts.isCatchClause(at) || ts.isSwitchStatement(at) || ts.isCaseClause(at) || ts.isDefaultClause(at)) return `on a condition: ${first(at)}`;
      if ((ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) || ts.isCallExpression(at)) && at.questionDotToken) return `on a condition: ${first(at)}`;
    }
    if (ts.isCallExpression(call) && call.questionDotToken) return `on a condition: ${first(call)}`;
    const name = (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name ? fn.name.getText(source) : fnIndex > 0 && ts.isVariableDeclaration(path[fnIndex - 1]!) ? (path[fnIndex - 1] as ts.VariableDeclaration).name.getText(source) : undefined;
    const handler = name !== undefined && ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(name);
    const errorAnswer = (n: ts.ReturnStatement | ts.ThrowStatement) => {
      if (ts.isThrowStatement(n)) return true;
      let error = false;
      const visit = (m: ts.Node) => {
        if (ts.isPropertyAssignment(m) && m.name.getText(source) === "status" && ts.isNumericLiteral(unwrap(m.initializer)) && Number((unwrap(m.initializer) as ts.NumericLiteral).text) >= 400) error = true;
        if (!error) ts.forEachChild(m, visit);
      };
      if (n.expression) visit(n.expression);
      return error;
    };
    let early: string | null = null;
    const visit = (n: ts.Node) => {
      if (early !== null) return;
      if (n !== fn && isFunctionLike(n)) return;
      const holds = n.pos <= call.pos && call.end <= n.end;
      if ((ts.isReturnStatement(n) || ts.isThrowStatement(n)) && !holds && n.getStart(source) < call.getStart(source) && !(handler && errorAnswer(n))) early = `a path that answers before it: ${first(n)}`;
      ts.forEachChild(n, visit);
    };
    visit(fn);
    return early;
  }

  /** Why a reset with this prefix leaves some registry store alive, or null when it covers every one the program makes (S4b review). */
  private uncovered(prefix: string): string | null {
    const prefixes = this.program.registryPrefixes();
    if (prefixes.has(null)) return "a registry key Peeps can't read, so the reset can't be shown to reach it";
    for (const other of prefixes) if (!other!.startsWith(prefix)) return `it clears "${prefix}" and leaves the "${other}" stores`;
    return null;
  }

  private here(): string {
    const node = this.at;
    if (!node) return this.module.file;
    const source = this.module.source;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const code = node.getText(source).replace(/\s+/g, " ").trim();
    return `${this.module.file}:${line} ${code.length > 80 ? `${code.slice(0, 77)}...` : code}`;
  }

  /** A guard tripped here, its first why kept. */
  private trip(flag: "late" | "background" | "shared", reason: string): void {
    this.guards[flag] = true;
    this.guards.why[flag] ??= `${this.here()} (${reason})`;
  }

  /** Code Peeps can't follow: it may touch any store, and do anything a guard looks for. */
  private unbounded(reason: string): void {
    unboundedInto(this.sink(), `${this.here()} (${reason})`);
  }

  /** A value passed where Peeps can't follow it. */
  private escape(vals: Val[]): void {
    for (const val of vals) {
      if (val.kind === "store") {
        if (mutable(val)) {
          add(this.effects, val.store, ACCESS.handle);
          this.takes(val);
        }
      } else if (val.kind === "param") this.escapesParams.add(val.index);
      // Module state handed to code Peeps can't read may be changed there.
      else if (val.kind === "binding" && val.mutable && !this.unchangeable(val)) this.trip("shared", `hands module state ${val.name} in ${val.file} to code Peeps can't read`);
    }
  }

  /** Part of a module literal nothing can change: all of an `as const` one, or a primitive it holds. An unfrozen container in it changes at every level. */
  private unchangeable(val: Val): boolean {
    return val.kind === "binding" && val.path.length > 0 && (val.leaves || primitiveAt(this.program.module(val.file)?.decls.get(val.name), val.path));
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
    return uniq(this.evaluateAll(node));
  }

  private evaluateAll(node: ts.Expression | ts.Node): Val[] {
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
    // A namespace import's member is that export (Fable 3); a computed one may be any (Fable 6).
    if (ts.isPropertyAccessExpression(expression) && this.namespaceOf(expression.expression)) return this.valueOf(this.callee(expression));
    if (ts.isElementAccessExpression(expression) && this.namespaceOf(expression.expression)) {
      this.evaluate(expression.argumentExpression);
      this.unbounded("a computed member of a module: any of its exports");
      return [];
    }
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
    // sql`…` on a database client: a query.
    if (ts.isTaggedTemplateExpression(expression)) {
      const tag = this.callee(expression.tag);
      this.evaluate(expression.template);
      const sql = sqlOf(expression.template);
      if (tag.kind === "package" && storeOfClient(tag.spec)) this.clientAccess(storeOfClient(tag.spec)!, "query-template", sql);
      else if (tag.kind === "method") for (const v of tag.receiver) if (v.kind === "store" && !v.store.startsWith("store:process:")) this.clientAccess(v.store, "query-template", sql);
      return [];
    }
    if (ts.isNewExpression(expression)) {
      const callee = this.callee(expression.expression);
      const promise = callee.kind === "global" && callee.chain.join(".") === "Promise";
      // A promise's executor runs at once; a timer in it is waited for when the promise is.
      const confined = promise && this.settled.has(expression);
      if (promise) for (const arg of expression.arguments ?? []) this.syncFns.add(unwrap(arg));
      const executor = promise ? expression.arguments?.[0] && unwrap(expression.arguments[0]) : undefined;
      const settlers = executor && (ts.isArrowFunction(executor) || ts.isFunctionExpression(executor)) ? new Set(executor.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : []))) : null;
      const resolve = settlers && settlers.size > 0;
      if (resolve) this.resolvers.push({ names: settlers!, awaited: confined });
      if (confined) this.confined++;
      const args = (expression.arguments ?? []).map((arg) => this.evaluate(arg));
      if (confined) this.confined--;
      if (resolve) this.resolvers.pop();
      return this.apply(callee, args, expression.arguments ?? []);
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
              scope.set(name, uniq([...scope.get(name)!, ...right]));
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
      if (this.browserArgs) this.serverActions(expression);
      else this.walkFunction(expression, false);
      return [];
    }
    if (ts.isObjectLiteralExpression(expression)) {
      const vals: Val[] = [];
      for (const property of expression.properties) {
        if (ts.isPropertyAssignment(property)) {
          if (ts.isComputedPropertyName(property.name)) this.evaluate(property.name.expression);
          vals.push(...this.evaluate(property.initializer));
        } else if (ts.isShorthandPropertyAssignment(property)) vals.push(...this.identifier(property.name.text));
        else if (ts.isSpreadAssignment(property)) vals.push(...this.evaluate(property.expression).map((v) => ({ ...v, path: [...v.path, "[]"] })));
        else if (ts.isMethodDeclaration(property) || ts.isGetAccessor(property) || ts.isSetAccessor(property)) this.visit(property);
      }
      return vals.map((v) => ({ ...v, path: [...v.path, IN_LITERAL] }));
    }
    if (ts.isArrayLiteralExpression(expression)) return expression.elements.flatMap((element) => this.evaluate(element)).map((v) => ({ ...v, path: [...v.path, IN_LITERAL] }));
    // `[...x]`, `{ ...x }`: x's elements and fields, not x.
    if (ts.isSpreadElement(expression)) return this.evaluate(expression.expression).map((v) => ({ ...v, path: [...v.path, "[]"] }));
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
      if (ts.isJsxAttribute(attribute) && ts.isIdentifier(attribute.name) && /^on[A-Z]/.test(attribute.name.text)) {
        if (attribute.initializer) this.serverActions(attribute.initializer);
        continue;
      }
      const vals = ts.isJsxAttribute(attribute) ? (attribute.initializer && ts.isJsxExpression(attribute.initializer) && attribute.initializer.expression ? this.evaluate(attribute.initializer.expression) : []) : this.evaluate(attribute.expression);
      if (component) this.escape(vals);
    }
    if (component) this.apply(this.callee(tag as ts.Expression), [], []);
  }

  private identifier(name: string): Val[] {
    const local = this.lookup(name);
    if (local) return local;
    if (this.inner.has(name)) return [];
    return this.valueOf(this.callee(ts.factory.createIdentifier(name)));
  }

  /** A namespace import of the repository's own code, by its local name; null for anything else. */
  private namespaceOf(node: ts.Expression): string | null {
    const base = unwrap(node);
    if (!ts.isIdentifier(base) || this.lookup(base.text) || this.inner.has(base.text) || this.module.decls.has(base.text)) return null;
    const binding = this.module.imports.get(base.text);
    return binding?.imported === "*" && binding.target && CODE_FILE.test(binding.target) ? binding.target : null;
  }

  /** What a name that isn't a local holds, used other than by calling it. */
  private valueOf(callee: Callee): Val[] {
    if (callee.kind === "fn" && DB_FILE.test(callee.module.file)) return [{ kind: "store", store: DB, seed: null, path: [] }];
    if (callee.kind === "fn") {
      const decl = callee.module.decls.get(callee.name);
      // A module-level value (a store it holds, a client): what its initialiser gives.
      if (decl && !this.program.functionNode(decl) && !ts.isClassDeclaration(decl)) return this.bindingUse(callee);
      // A module function handed on, not called here: it may run at any time, with anything.
      const outer = this.awaited;
      this.awaited = true;
      this.apply(callee, [], []);
      this.awaited = outer;
    } else if (callee.kind === "package") this.packageUse(callee, false);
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
      // `(ns as any)[name]()`: any export of the module (Fable 6).
      if (ts.isElementAccessExpression(root) && this.namespaceOf(root.expression)) {
        this.evaluate(root.argumentExpression);
        this.unbounded("calls a computed member of a module: any of its exports");
        return { kind: "unknown" };
      }
      if (chain.length > 0 && ts.isPropertyAccessExpression(target)) return { kind: "method", receiver: this.evaluate(target.expression), name: chain[chain.length - 1]! };
      this.evaluate(target);
      return { kind: "unknown" };
    }
    const name = root.text;
    const local = this.lookup(name);
    if (local) return chain.length > 0 ? { kind: "method", receiver: this.evaluate((target as ts.PropertyAccessExpression).expression), name: chain[chain.length - 1]! } : { kind: "local", vals: local };
    if (this.inner.has(name)) return { kind: "unknown" };
    // `globalThis.fetch(…)` is `fetch(…)`.
    if (name === "globalThis" && chain.length > 0 && !this.module.decls.has(name) && !this.module.imports.has(name)) return { kind: "global", chain };
    if (this.module.decls.has(name)) {
      this.touch(this.module, name);
      if (chain.length === 0) return { kind: "fn", module: this.module, name };
      return { kind: "method", receiver: this.bindingUse({ module: this.module, name }), name: chain[chain.length - 1]! };
    }
    const binding = this.module.imports.get(name);
    if (binding) {
      if (!binding.target) {
        if (!this.program.local(binding.spec)) return { kind: "package", spec: binding.spec, chain: [binding.imported, ...chain] };
        // The repository's own code, unresolved: anything.
        this.unbounded(`${binding.spec} doesn't resolve`);
        return { kind: "unknown" };
      }
      // JSON, CSS, an image: data.
      if (!CODE_FILE.test(binding.target)) return { kind: "unknown" };
      if (binding.imported === "*") {
        if (chain.length === 0) return { kind: "unknown" };
        const hit = this.program.exportOf(binding.target, chain[0]!);
        if (!hit) return this.packageReexport(binding.target, chain[0]!, chain.slice(1));
        this.touch(hit.module, hit.name);
        if (chain.length === 1) return { kind: "fn", module: hit.module, name: hit.name };
        return { kind: "method", receiver: this.bindingUse(hit), name: chain[chain.length - 1]! };
      }
      const hit = this.program.exportOf(binding.target, binding.imported);
      if (!hit) return this.packageReexport(binding.target, binding.imported, chain);
      this.touch(hit.module, hit.name);
      if (chain.length === 0) return { kind: "fn", module: hit.module, name: hit.name };
      // A member of a module binding (an object of handlers, a db client): its whole definition runs.
      return { kind: "method", receiver: this.bindingUse(hit), name: chain[chain.length - 1]! };
    }
    return { kind: "global", chain: [name, ...chain] };
  }

  /** A name the repository re-exports from a package is that package's; one Peeps can't find at all may do anything. */
  private packageReexport(file: string, name: string, rest: string[]): Callee {
    const found = this.program.packageExport(file, name);
    return found ? { kind: "package", spec: found.spec, chain: [found.imported, ...rest] } : this.missingExport();
  }

  /** An export Peeps can't find in the repository's code: whatever it is, it may do anything. */
  private missingExport(): Callee {
    this.unbounded("an export Peeps can't find");
    return { kind: "unknown" };
  }

  /** A module binding used through a member: what its definition does, and whether it's the database client. */
  private bindingUse(hit: { module: Module; name: string }): Val[] {
    if (DB_FILE.test(hit.module.file)) return [{ kind: "store", store: DB, seed: null, path: [] }];
    const summary = this.program.summary(hit.module, hit.name);
    for (const [store, access] of summary.effects) add(this.effects, store, access);
    this.applyGuards(summary.guards);
    this.program.load(hit.module.file, this.sink());
    const decl = hit.module.decls.get(hit.name);
    const held: Val[] = summary.returns.filter((v) => v.kind === "store");
    // Literals all the way down are data below the top only when readonly at every level: `Readonly…` and `Object.freeze` are shallow.
    if (decl && !this.program.functionNode(decl)) held.push({ kind: "binding", file: hit.module.file, name: hit.name, mutable: mutableShape(decl), path: [], leaves: ts.isVariableDeclaration(decl) && literalLeaves(decl) && constAssertion(decl) });
    return held;
  }

  /** A callee's guard facts, at this point in the caller's order. */
  private applyGuards(callee: GuardFacts): void {
    const late = callee.late || (callee.acquires && this.awaited);
    const why = !callee.late && late ? { ...callee.why, late: `${this.here()} (a call after an await takes a store${callee.why.acquires ? `: ${callee.why.acquires}` : ""})` } : callee.why;
    orGuards(this.guards, { ...callee, late, why, lateRegister: callee.lateRegister || (callee.registersFresh && this.awaited) });
  }

  private call(node: ts.CallExpression): Val[] {
    const outer = this.at;
    this.at = node;
    try {
      return this.callAt(node);
    } finally {
      this.at = outer;
    }
  }

  private callAt(node: ts.CallExpression): Val[] {
    const head = unwrap(node.expression);
    const isRequire = ts.isIdentifier(head) && head.text === "require" && !this.lookup("require") && !this.module.decls.has("require") && !this.module.imports.has("require");
    if (head.kind === ts.SyntaxKind.ImportKeyword || isRequire) return this.loadAtRunTime(node);
    const callee = this.callee(node.expression);
    // In a client module, a function handed to a call (a mutation's onError, a handler) runs in the
    // browser; a render hook's runs while the server renders.
    if (this.module.useClient && !(callee.kind === "package" && callee.spec === "react" && RENDER_HOOKS.has(callee.chain[callee.chain.length - 1]!))) {
      const outer = this.browserArgs;
      this.browserArgs = true;
      const args = node.arguments.map((arg) => this.evaluate(arg));
      this.browserArgs = outer;
      return this.apply(callee, args, node.arguments);
    }
    // An effect hook's callback runs in the browser, after the server has rendered.
    if (callee.kind === "package" && callee.spec === "react" && BROWSER_HOOKS.has(callee.chain[callee.chain.length - 1]!)) {
      for (const arg of node.arguments) this.serverActions(arg);
      return [];
    }
    // `forEach(async (x) => …)`: forEach drops each promise.
    if (callee.kind === "method" && callee.name === "forEach" && node.arguments.some((arg) => isAsync(unwrap(arg)))) this.trip("background", "forEach drops each async callback's promise");
    const syncCallee =
      (callee.kind === "method" && SYNC_CALLBACKS.has(callee.name)) ||
      (callee.kind === "fn" && callee.module.registry?.acquire.has(callee.name) === true) ||
      (callee.kind === "package" && callee.spec === "react" && RENDER_HOOKS.has(callee.chain[callee.chain.length - 1]!));
    if (syncCallee) for (const arg of node.arguments) this.syncFns.add(unwrap(arg));
    const args = node.arguments.map((arg) => this.evaluate(arg));
    // An array callback over a store's elements: its parameter holds them (`reduce`: its second).
    if (callee.kind === "method" && ARRAY_CALLBACKS.has(callee.name) && callee.receiver.some((v) => v.kind === "store" || v.kind === "param")) {
      const elements = callee.receiver.filter((v) => v.kind === "store" || v.kind === "param").map((v) => ({ ...v, path: [...v.path, "[]"] }));
      const fn = node.arguments[0] && unwrap(node.arguments[0]);
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) this.walkFunction(fn, false, callee.name.startsWith("reduce") ? [[], elements] : [elements]);
    }
    return this.apply(callee, args, node.arguments);
  }

  /** `import("x")`, `require("x")`: a literal one is a namespace to follow, a computed one anything. */
  private loadAtRunTime(node: ts.CallExpression): Val[] {
    for (const arg of node.arguments.slice(1)) this.evaluate(arg);
    const first = node.arguments[0] && unwrap(node.arguments[0]);
    if (!first || !ts.isStringLiteralLike(first)) {
      if (first) this.evaluate(first);
      this.unbounded("loads a module Peeps can't name");
      return [];
    }
    const target = this.program.resolve(this.module.file, first.text);
    if (target) {
      this.program.load(target, this.sink());
      return [{ kind: "module", file: target, path: [] }];
    }
    if (this.program.local(first.text)) {
      this.unbounded(`loads ${first.text}, which doesn't resolve`);
      return [];
    }
    return [{ kind: "pkg", spec: first.text, path: [] }];
  }

  private apply(callee: Callee, args: Val[][], nodes: readonly ts.Expression[]): Val[] {
    switch (callee.kind) {
      case "fn":
        return this.callFunction(callee.module, callee.name, args, nodes);
      case "package":
        return this.packageCall(callee, args, nodes);
      case "global":
        return this.globalCall(callee.chain, args, nodes);
      case "method":
        return this.method(callee.receiver, callee.name, args, nodes);
      case "local":
        // Calling one of its own parameters: the caller's callback runs with these arguments.
        for (const val of callee.vals) {
          if (val.kind !== "param" || val.path.length > 0) continue;
          const calls = this.paramCalls.get(val.index) ?? [];
          // A few argument lists say what the callback gets; more add nothing new, only time.
          if (calls.length < 4) calls.push(args.map(uniq));
          this.paramCalls.set(val.index, calls);
        }
        for (const vals of args) this.escape(vals);
        return [];
      case "unknown":
        for (const vals of args) this.escape(vals);
        return [];
    }
  }

  private callFunction(module: Module, name: string, args: Val[][], nodes: readonly ts.Expression[]): Val[] {
    this.program.load(module.file, this.sink());
    const registry = module.registry;
    const shadowed = nodes[0] ? shadowsAt(this.module.source, nodes[0]) : new Set<string>();
    // The store a registry call names, from the argument at its parameter's place.
    const named = (index: number): string => {
      const literal = keyOf(nodes[index], this.module.strings, shadowed);
      return literal === undefined ? ALL_PROCESS : `store:process:${literal}`;
    };
    // Every registry shortcut carries what its function's body does beside its slot access (an audit write, a call): S4b review, Fable B4.
    // Its own slot writes are what the shortcut accounts for, so the body is read without them (`bodySummary`).
    const bodyEffects = () => {
      const body = this.program.bodySummary(module, name);
      for (const [other, access] of body.effects) add(this.effects, other, access);
      this.applyGuards(body.guards);
    };
    if (registry?.acquire.has(name)) {
      const store = named(registry.acquire.get(name)!);
      // One that may overwrite a live value writes it.
      add(this.effects, store, registry.replaces.has(name) ? ACCESS.writer : ACCESS.registers);
      if (registry.unknown.has(name)) add(this.effects, ALL_PROCESS, ACCESS.writer);
      bodyEffects();
      const create = nodes.find((n) => ts.isArrowFunction(unwrap(n)) || ts.isFunctionExpression(unwrap(n)));
      const val = { kind: "store" as const, store, seed: seedOf(create, this.module), path: [] };
      // A proven-fresh registration is a membership write and a value read: it takes nothing
      // until its handle is written or handed out (BUILD-PLAN §10, membership vs value).
      const seed = store === ALL_PROCESS || !registry.fresh.has(name) ? null : freshSeed(create, this.module.strings, shadowed);
      if (seed !== null && this.program.seedsAgree(module, store.slice("store:process:".length), seed)) {
        this.guards.registersFresh = true;
        if (this.awaited) this.guards.lateRegister = true;
        return [{ ...val, fresh: true, ...(this.awaited ? { late: true as const } : {}) }];
      }
      this.guards.acquires = true;
      this.guards.why.acquires ??= `${this.here()} (takes ${store})`;
      if (this.awaited) this.trip("late", `takes ${store} after an await`);
      return [val];
    }
    if (registry?.read.has(name)) {
      const store = named(registry.read.get(name)!);
      add(this.effects, store, ACCESS.reader);
      bodyEffects();
      return [{ kind: "store", store, seed: null, path: [] }];
    }
    if (registry?.partial.has(name)) {
      add(this.effects, named(registry.partial.get(name)!), ACCESS.writer);
      bodyEffects();
      return [];
    }
    if (registry?.reset.has(name) || registry?.unknown.has(name)) {
      add(this.effects, ALL_PROCESS, ACCESS.writer);
      bodyEffects();
      // Only the proven total reset drops every slot (Fable B4), and only when it runs on every
      // path that answers success and its prefix covers every registry prefix the program makes (S4b review).
      if (registry.reset.has(name)) {
        const why = registry.notTotal.get(name) ?? this.conditionalHere() ?? this.uncovered(registry.resetPrefix.get(name) ?? "");
        if (why === null) this.guards.totalReset = true;
        else this.guards.why.reset ??= `${this.here()} (${why})`;
      }
      return [];
    }
    const summary = this.program.summary(module, name);
    for (const [store, access] of summary.effects) add(this.effects, store, access);
    // A total reset a callee makes counts here only when this call runs on every success path (S4b review).
    const wasTotal = this.guards.totalReset;
    this.applyGuards(summary.guards);
    if (summary.guards.totalReset && !wasTotal) {
      const why = this.conditionalHere();
      if (why !== null) {
        this.guards.totalReset = false;
        this.guards.why.reset ??= `${this.here()} (${why})`;
      }
    }
    const argsOf = (vals: Val[]): Val[] =>
      vals.flatMap((val) => (val.kind === "param" ? (args[val.index] ?? []).map((arg) => ({ ...arg, path: [...arg.path, ...val.path] })) : [val]));
    for (const index of summary.writesParams) this.write(args[index] ?? []);
    for (const index of summary.escapesParams) this.escape(args[index] ?? []);
    // A callback this caller handed over runs with what the callee calls it with.
    for (const [index, calls] of summary.paramCalls) {
      const fn = nodes[index] && unwrap(nodes[index]!);
      if (!fn) continue;
      if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) for (const call of calls) this.walkFunction(fn, false, call.map(argsOf));
      else for (const call of calls) this.apply(this.callee(fn), call.map(argsOf), []);
    }
    // A fresh registration a callee hands back is taken here: late when this is.
    return uniq(argsOf(summary.returns).map((val) => (val.kind === "store" && val.fresh && this.awaited ? { ...val, late: true as const } : val)));
  }

  /**
   * The module a `next/dynamic` or `lazy` loader imports, rendered: each component it exports is
   * applied as it renders, later than the caller. A named loader is read through its const
   * binding (`const load = () => import("./x")`). A loader Peeps can't read, or one with no
   * `import()` it can name, loads anything.
   */
  private renderLoaded(loader: ts.Expression | undefined): void {
    const specs: string[] = [];
    let unread = false;
    const find = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0] && unwrap(node.arguments[0]);
        if (arg && ts.isStringLiteralLike(arg)) specs.push(arg.text);
        else unread = true;
      }
      ts.forEachChild(node, find);
    };
    let source = loader && unwrap(loader);
    if (source && ts.isIdentifier(source)) {
      const name = source.text;
      const decl = this.module.decls.get(name);
      const init = this.constInits.get(name) ?? (!this.lookup(name) && this.module.consts.has(name) && decl && ts.isVariableDeclaration(decl) && decl.initializer ? unwrap(decl.initializer) : undefined);
      source = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : undefined;
    }
    if (source) find(source);
    if (unread || specs.length === 0) {
      this.unbounded("loads a component Peeps can't name");
      return;
    }
    for (const spec of specs) {
      const target = this.program.resolve(this.module.file, spec);
      if (!target) {
        if (this.program.local(spec)) this.unbounded(`loads ${spec}, which doesn't resolve`);
        continue;
      }
      const { names, unbounded } = this.program.allExports(target);
      if (unbounded) this.unbounded(`${target}: an export * hides its components`);
      const outer = this.awaited;
      this.awaited = true;
      for (const name of names) {
        const hit = this.program.exportOf(target, name);
        if (hit && this.program.functionNode(hit.module.decls.get(hit.name)!)) this.apply({ kind: "fn", module: hit.module, name: hit.name }, [], []);
      }
      this.awaited = outer;
    }
  }

  /** A package binding used other than by a call to it: the db client or fs handed on. */
  private packageUse(callee: { spec: string; chain: string[] }, called: boolean): void {
    if (DB_SPEC.test(callee.spec)) add(this.effects, DB, ACCESS.writer);
    else if (FS_SPEC.test(callee.spec) && !called) add(this.effects, FS, ACCESS.writer);
  }

  private packageCall(callee: { spec: string; chain: string[] }, args: Val[][], nodes: readonly ts.Expression[] = []): Val[] {
    const method = callee.chain[callee.chain.length - 1]!;
    // A component loaded on demand renders: the module it imports is walked (Fable 2).
    if ((callee.spec === "next/dynamic" && method === "default") || (callee.spec === "react" && method === "lazy")) this.renderLoaded(nodes[0]);
    if ((callee.spec === "next/server" && /^(?:unstable_)?after$/.test(method)) || method === "waitUntil") this.trip("background", `${method} runs after the response`);
    const client = storeOfClient(callee.spec);
    if (client) {
      // Making a client hands it back; using one hands back a result or a query builder.
      const made = makesClient(client, callee.chain);
      if (made) return [{ kind: "store", store: client, seed: null, path: [] }];
      this.clientAccess(client, method, sqlOf(nodes[0]));
      return [];
    }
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

  /**
   * One call on a client: a read where the method says so, else a write. Raw SQL (`query`, a
   * tagged `sql` template, `$queryRaw`) is a read only when its SQL is a literal Peeps proves
   * read-only; SQL it can't read may write.
   */
  private clientAccess(store: string, method: string, sql: string | null = null): void {
    if (store === DB && SQL_METHODS.has(method)) add(this.effects, DB, sql !== null && readOnlySql(sql) ? ACCESS.reader : ACCESS.writer);
    else if (store === DB) add(this.effects, DB, DB_READS.has(method) || /^(?:get|mget|hget|hgetall|exists|ttl|scan|keys|find|findOne|aggregate)$/.test(method) ? ACCESS.reader : ACCESS.writer);
    else if (store === EXTERNAL) add(this.effects, EXTERNAL, READ_VERBS.has(method) ? ACCESS.reader : ACCESS.writer);
    else if (store === FS) add(this.effects, FS, FS_READS.has(method) ? ACCESS.reader : ACCESS.writer);
    else add(this.effects, store, ACCESS.writer);
  }

  /**
   * A timer that is no background work: in a promise's executor, its callback only settles
   * that promise (Fleet's `setTimeout(r, ms)`, a timeout's `() => reject(…)`), or, when the
   * promise is awaited, settles it at all, so the response waits for it.
   */
  private settles(callback: ts.Expression | undefined): boolean {
    const top = this.resolvers[this.resolvers.length - 1];
    if (!top || !callback) return false;
    const fn = unwrap(callback);
    if (ts.isIdentifier(fn)) return top.names.has(fn.text);
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
    const calls = (node: ts.Node): boolean => {
      const e = ts.isExpressionStatement(node) ? unwrap(node.expression) : ts.isExpression(node) ? unwrap(node) : null;
      return !!e && ts.isCallExpression(e) && ts.isIdentifier(unwrap(e.expression)) && top.names.has((unwrap(e.expression) as ts.Identifier).text);
    };
    const onlySettles = ts.isBlock(fn.body) ? fn.body.statements.length > 0 && fn.body.statements.every(calls) : calls(fn.body);
    if (onlySettles) return true;
    return top.awaited && [...top.names].some((name) => uses(fn.body, name) > 0);
  }

  private globalCall(chain: string[], args: Val[][], nodes: readonly ts.Expression[]): Val[] {
    const name = chain.join(".");
    if (name === "fetch") this.outbound(nodes);
    if (name === "waitUntil" || name === "setInterval" || (SCHEDULERS.has(name) && !this.settles(nodes[0]))) this.trip("background", `${name} outlives the response`);
    if (GLOBAL_WRITERS.has(name)) this.write(args[0] ?? []);
    return [];
  }

  /** An outbound request: own-host paths are the route's consumer edges (A2), not a store. */
  private outbound(nodes: readonly ts.Expression[]): void {
    const url = nodes[0] && unwrap(nodes[0]);
    const text = url && (ts.isStringLiteralLike(url) ? url.text : ts.isTemplateExpression(url) ? url.head.text : null);
    const own = text !== null && text !== undefined && text.startsWith("/");
    let init = nodes[1] && unwrap(nodes[1]);
    // A constant options object, local or module-level.
    if (init && ts.isIdentifier(init)) {
      const decl = this.module.decls.get(init.text);
      const held = this.constInits.get(init.text) ?? (decl && ts.isVariableDeclaration(decl) && decl.initializer ? unwrap(decl.initializer) : undefined);
      if (held && ts.isObjectLiteralExpression(held)) init = held;
    }
    let method: string | null = "GET";
    if (init && !ts.isObjectLiteralExpression(init)) {
      // Options Peeps can't read may cache, and may write.
      add(this.effects, CACHE, ACCESS.writer);
    }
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

  private method(receiver: Val[], name: string, args: Val[][], nodes: readonly ts.Expression[] = []): Val[] {
    if (name === "waitUntil") this.trip("background", "waitUntil runs after the response");
    const out: Val[] = [];
    // A run-time namespace's member: the repository's export, or a package's.
    for (const val of receiver) {
      if (val.kind === "module") {
        const hit = val.path.length === 0 ? this.program.exportOf(val.file, name) : null;
        if (hit) out.push(...this.callFunction(hit.module, hit.name, args, nodes));
        else this.unbounded(`${name} isn't an export of ${val.file}`);
      } else if (val.kind === "pkg") out.push(...this.packageCall({ spec: val.spec, chain: [...val.path, name] }, args));
    }
    // A module binding with no changeable shape (`const schema = z.object(…)`): an unknown method on it is no write.
    receiver = receiver.filter((v) => v.kind === "store" || v.kind === "param" || (v.kind === "binding" && (v.mutable || MUTATORS.has(name))));
    const clients = receiver.filter((v): v is Extract<Val, { kind: "store" }> => v.kind === "store" && !v.store.startsWith("store:process:"));
    if (clients.length > 0) {
      if (CLIENT_SELF.has(name)) return [...out, ...clients.map((c) => ({ ...c, path: [] }))];
      for (const client of clients) this.clientAccess(client.store, name, sqlOf(nodes[0]));
      return out;
    }
    if (receiver.length === 0 && out.length > 0) return out;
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

/** The handlers Next runs from an entry, through `export *`; `unbounded` when a star hides them. */
const entryNames = (program: StoreProgram, file: string): { names: string[]; unbounded: boolean } => {
  const { names, unbounded } = program.allExports(file);
  if (ROUTE_FILE.test(file)) return { names: names.filter((name) => HTTP_VERBS.has(name)), unbounded };
  if (PAGE_FILE.test(file)) return { names: names.filter((name) => name === "default" || name === "generateMetadata" || name === "generateViewport"), unbounded };
  return { names, unbounded };
};

/** What one route reaches: its stores and the guard facts on its paths. An entry Peeps can't read may do anything. */
export function reachRoute(program: StoreProgram, route: StoreReachRoute): { stores: RouteStores["stores"]; guards: GuardFacts; unreadable: boolean } {
  const into: Sink = { effects: new Map(), guards: noGuards() };
  if (route.unbounded) unboundedInto(into, `${route.route}: no source of the app's own Peeps can read`);
  for (const file of route.entries) {
    if (!program.module(file)) {
      unboundedInto(into, `${file} can't be read`);
      continue;
    }
    program.load(file, into);
    const entry = entryNames(program, file);
    if (entry.unbounded) unboundedInto(into, `${file}: an export * hides its handlers`);
    for (const name of entry.names) {
      const hit = program.exportOf(file, name);
      if (!hit) {
        unboundedInto(into, `${file}: Peeps can't find its export ${name}`);
        continue;
      }
      // What the handler returns goes to Next, which serialises or renders it: no handle leaves.
      const summary = program.summary(hit.module, hit.name);
      for (const [store, access] of summary.effects) add(into.effects, store, access);
      orGuards(into.guards, summary.guards);
    }
  }
  if (route.prerendered) add(into.effects, CACHE, ACCESS.reader);
  const stores = [...into.effects].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, access]) => ({ id, access }));
  // Anything Peeps couldn't follow trips every guard too.
  return { stores, guards: into.guards, unreadable: into.effects.has(ALL_STORES) };
}

/** Stores and their access for every route, in the order given; each route's stores sorted by id. */
export function storeReach(routes: readonly StoreReachRoute[], tree: SourceTree, options: { maxWalks?: number } = {}): RouteStores[] {
  const program = new StoreProgram(tree, options);
  return routes.map((route) => ({ route: route.route, stores: reachRoute(program, route).stores }));
}

/**
 * The call table: what calling one function does, its returned value counted as handed
 * out. `writesParams` are the arguments it changes, whatever store they hold.
 */
export function callStores(tree: SourceTree, file: string, name: string): { stores: RouteStores["stores"]; writesParams: number[] } {
  const program = new StoreProgram(tree);
  const hit = program.exportOf(file, name);
  if (!hit) return { stores: [{ id: ALL_STORES, access: ACCESS.writer }], writesParams: [] };
  const summary = program.summary(hit.module, hit.name);
  const effects = new Map(summary.effects);
  for (const val of summary.returns) if (val.kind === "store" && mutable(val)) add(effects, val.store, ACCESS.handle);
  return {
    stores: [...effects].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, access]) => ({ id, access })),
    writesParams: [...summary.writesParams].sort((a, b) => a - b),
  };
}

/**
 * A test's effects from the routes it reaches, its fixtures', hooks' and teardown's included
 * (A5 says which), and the stores its own code touches directly (a fixture writing a file).
 * Writer and handle are writes; a registration only read is a read (its membership write is
 * the route record's `registers`). Every store it touches is also a read: a write
 * can depend on what was there (Dispatch Board advances the counter it read). A route not in
 * the table is unbounded.
 */
export function testEffects(routes: readonly RouteStores[], reached: readonly string[], direct: TestEffects = { writes: [], reads: [] }): TestEffects {
  const table = new Map(routes.map((r) => [r.route, r.stores]));
  const writes = new Set<string>(direct.writes);
  const reads = new Set<string>([...direct.reads, ...direct.writes]);
  for (const id of reached) {
    const stores = table.get(id);
    if (!stores) {
      writes.add(ALL_STORES);
      reads.add(ALL_STORES);
      continue;
    }
    // A registration only read writes membership, not the value: it is a read here, and the
    // route record keeps `registers` for Peeps to tell membership apart (BUILD-PLAN §10).
    for (const { id: store, access } of stores) {
      reads.add(store);
      if (access !== ACCESS.reader && access !== ACCESS.registers) writes.add(store);
    }
  }
  return { writes: [...writes].sort(), reads: [...reads].sort() };
}

/** The app's own code a route runs: any file under `app/` or `pages/`, whatever its name (`robots.ts`, `pages/api/x.ts`). */
const ENTRY_DIR = /(?:^|\/)(?:app|pages)\//;
/**
 * The real source a Turbopack module stands for: a route's generated entry
 * (`app/favicon.ico--route-entry.js`), a client component's server proxy
 * (`editor.tsx/__nextjs-internal-proxy.mjs`), an image's metadata object
 * (`app/favicon.ico.mjs (structured image object)`). `[turbopack]/…` is its runtime.
 */
function realSource(file: string): string {
  return file
    .replace(/ \([^)]*\)$/, "")
    .replace(/--route-entry\.[cm]?js$/, "")
    .replace(/\/__nextjs-internal-proxy\.[cm]?js$/, "")
    .replace(/(\.(?:ico|png|jpe?g|gif|svg|webp|avif|txt|xml))\.[cm]?js$/, "$1");
}

/** A page Peeps can't parse (`@next/mdx`). */
const UNREAD_PAGE = /\.mdx?$/;

/**
 * A built route's entries for the store reach (A2's `RouteBuild`): every code file of the
 * app's own under `app/` or `pages/` its build closure holds (Next's template copy for it and
 * packages left out), and whether it is prerendered. A route whose own sources are all data (an
 * image) touches nothing. One with no source of the app's own, code but no entry Peeps knows
 * (a helper alone), or a page Peeps can't parse, is unbounded.
 */
export function routeEntries(build: Pick<RouteBuild, "id" | "closure" | "flags">): StoreReachRoute {
  const own = build.closure
    .filter((id) => id.startsWith("file:") && !id.includes("#"))
    .map((id) => realSource(id.slice("file:".length)))
    .filter((file) => !/(?:^|\/)node_modules\//.test(file) && !file.startsWith("["));
  const entries = [...new Set(own.filter((file) => ENTRY_DIR.test(file) && CODE_FILE.test(file)))].sort();
  const unbounded = own.length === 0 || (entries.length === 0 && own.some((file) => CODE_FILE.test(file))) || own.some((file) => ENTRY_DIR.test(file) && UNREAD_PAGE.test(file));
  return { route: build.id, entries, prerendered: build.flags.includes("prerendered"), ...(unbounded ? { unbounded: true } : {}) };
}
