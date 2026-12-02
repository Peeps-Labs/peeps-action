/**
 * A request the application's own code makes. A fetch of a route ties the caller to it,
 * which imports don't show, and a request whose address can't be read could be to
 * anything, so reaching one is a doubt. What a browser runs is in the trace instead.
 */
import ts from "typescript";
import type { ConventionFactory, Node } from "../convention";
import type { FileFacts, Sym } from "../graph";
import { surfaceMeetsFetched } from "../match";
import { staticChain } from "../syntax";

const CALLABLE = new Set(["fetch", "$fetch", "ofetch", "got", "ky", "axios", "superagent"]);
const CLIENT = new Set(["axios", "ky", "got", "ofetch", "superagent", "$fetch"]);
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "request"]);
const GLOBALS = new Set(["globalThis", "global", "window", "self"]);
const MENTIONS_REQUEST = /\b(?:fetch|ofetch|got|ky|axios|superagent)\b|\.(?:get|post|put|patch|delete|head|options|request)\(/;
/** Navigation (S4b review, Fable B1): a link, a form, the router, a redirect, a revalidation, each sends the browser (or Next) to a route. */
const MENTIONS_NAVIGATION = /\b(?:href|action|redirect|permanentRedirect|revalidatePath|push|replace|prefetch)\b/;
/** Calls that navigate to their first argument: `redirect` and `permanentRedirect` (next/navigation), `revalidatePath` (next/cache). */
const NAVIGATING_CALLS = new Set(["redirect", "permanentRedirect", "revalidatePath"]);
/** `NextResponse.redirect(url)`, `Response.redirect(url)`. */
const REDIRECTING_RESPONSES = new Set(["NextResponse", "Response"]);
/** The router's navigations: `router.push/replace/prefetch(url)` on a `useRouter()` binding. */
const ROUTER_METHODS = new Set(["push", "replace", "prefetch"]);
/** Elements whose attribute names a route: a Link's or an anchor's href, a form's action. */
const NAVIGATING_ATTRIBUTES: Record<string, string> = { Link: "href", a: "href", form: "action" };

/** Hosts that are this machine: a URL on one may be the app's own. */
const LOOPBACK_HOSTS = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::[^/]*)?$/i;
/** A literal URL on another host (`https://api.postmarkapp.com/email`): never a request to this app (I6). A computed host or base stays a path. */
export const foreignHost = (address: string): boolean => {
  const host = /^(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)/i.exec(address)?.[1];
  return host !== undefined && !host.includes("${x}") && !LOOPBACK_HOSTS.test(host);
};

/** A fetched path, and whether it was written from `/` rather than after a base or a host. */
interface Fetched {
  path: string;
  own: boolean;
}

interface Marks {
  paths?: Fetched[];
  unresolved?: boolean;
  /** `x.get(…)` on a binding that may be a client, settled once files are linked. */
  maybe?: Array<{ root: string; path: Fetched | null }>;
}

/**
 * Every request one source makes, for a route's consumer edges (PQA-3201 A2): each direct
 * request's path, and apart from them each navigation's (a link, a form, the router, a redirect),
 * or opaque when an address can't be read. A `x.get(…)` with a literal path
 * counts too (an extra edge only widens); one with an unread address is left out unless `x`
 * is a known client, as the reach leaves a binding it can't prove is one.
 */
/**
 * `resolve`: the paths an address the syntax alone can't read can only be, or null (the
 * scanner's producer trace: `fetch(ownHost("/api/health"))`, BUILD-PLAN §10).
 */
export function requestsIn(
  file: string,
  text: string,
  importedClients: ReadonlySet<string> = new Set(),
  resolve?: (address: ts.Expression) => string[] | null,
  /** `navigation: false` reads the code's own requests only (a test's bound follows links and redirects by its own rules, A5). */
  options: { navigation?: boolean } = {},
): { paths: string[]; navigations: string[]; opaque: boolean } {
  const navigation = options.navigation !== false;
  // Where the code sends the browser (or Next) apart from what it requests: the server follows them callee-ward only (orchestrator ruling 1).
  const navigations = new Set<string>();
  const paths = new Set<string>();
  let opaque = false;
  if (!MENTIONS_REQUEST.test(text) && !(navigation && MENTIONS_NAVIGATION.test(text))) return { paths: [], navigations: [], opaque };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : undefined);
  // A client a factory makes here (`const api = axios.create(…)`), or one imported that another module made.
  const clients = new Set(importedClients);
  const findClients = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && ts.isPropertyAccessExpression(node.initializer.expression) && node.initializer.expression.name.text === "create") {
      const root = staticChain(node.initializer.expression.expression)?.[0];
      if (root && CLIENT.has(root)) clients.add(node.name.text);
    }
    ts.forEachChild(node, findClients);
  };
  findClients(source);
  // `const router = useRouter()`: its push, replace and prefetch navigate.
  const routers = new Set<string>();
  const findRouters = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === "useRouter") routers.add(node.name.text);
    ts.forEachChild(node, findRouters);
  };
  findRouters(source);
  // A navigation's target: a path when it can be read, opaque when it can't; one that isn't this app's (`#top`, `mailto:`) is no edge.
  const navigate = (target: ts.Expression | undefined): void => {
    const address = addressOf(target);
    if (address === null) {
      // The producer trace's paths, when it proves what the target can only be.
      const traced = target && resolve ? resolve(target) : null;
      if (traced) for (const path of traced) navigations.add(path);
      else opaque = true;
      return;
    }
    if (foreignHost(address)) return;
    const path = fetchedPath(address);
    if (path !== null) navigations.add(path.path);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const request = requestOf(node);
      if (request) {
        const client = request.direct || (request.root !== undefined && clients.has(request.root));
        const address = addressOf(node.arguments[0]);
        if (address !== null && foreignHost(address)) {
          // Another host's: no edge, and nothing unread.
        } else {
          const path = address === null ? null : fetchedPath(address);
          if (path !== null) paths.add(path.path);
          else if (client) {
            const traced = node.arguments[0] && resolve ? resolve(node.arguments[0]) : null;
            if (traced === null) opaque = true;
            else for (const p of traced) paths.add(p);
          }
        }
      }
      const callee = node.expression;
      if (!navigation) {
        // The code's own requests only.
      } else if (ts.isIdentifier(callee) && NAVIGATING_CALLS.has(callee.text)) navigate(node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        if (callee.name.text === "redirect" && REDIRECTING_RESPONSES.has(callee.expression.text)) navigate(node.arguments[0]);
        else if (ROUTER_METHODS.has(callee.name.text) && routers.has(callee.expression.text)) navigate(node.arguments[0]);
      }
    }
    if (navigation && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const attribute = ts.isIdentifier(node.tagName) ? NAVIGATING_ATTRIBUTES[node.tagName.text] : undefined;
      for (const prop of attribute ? node.attributes.properties : []) {
        if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name) || prop.name.text !== attribute) continue;
        const init = prop.initializer;
        if (!init) continue;
        if (ts.isStringLiteral(init)) navigate(init);
        else if (ts.isJsxExpression(init) && init.expression) {
          const value = init.expression;
          // A form's action given a function is a server action, tied apart (route-closure.ts), not a URL.
          if (attribute === "action" && (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value) || ts.isArrowFunction(value) || ts.isFunctionExpression(value))) continue;
          // A Link's href object: its pathname.
          if (ts.isObjectLiteralExpression(value)) {
            const pathname = value.properties.find((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "pathname") as ts.PropertyAssignment | undefined;
            navigate(pathname?.initializer);
          } else navigate(value);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { paths: [...paths].sort(), navigations: [...navigations].sort(), opaque };
}

/** The own-host fetched paths a surface meets through the index the reach uses (tests, A3). */
export function meetingPaths(paths: readonly string[], surface: string): string[] {
  const index = new PathIndex<string>();
  for (const p of paths) {
    const fetched = fetchedPath(p);
    if (fetched) index.add(fetched, p);
  }
  return index.meeting(surface);
}

/** The names a module exports that a client factory made (`export const api = axios.create(…)`). */
export function exportedClients(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*([A-Za-z_$][\w$]*)\.create\s*\(/g)) if (CLIENT.has(m[2]!)) out.add(m[1]!);
  return out;
}

const marksOf = (sym: Sym): Marks => (sym.marks.fetch ??= {}) as Marks;
const clientsOf = (facts: FileFacts): Set<string> => (facts.data.fetchClients ??= new Set<string>()) as Set<string>;

/**
 * A fetched address as a footprint would read it: no host, no query, dot segments resolved
 * as the URL standard does, and a segment holding `${x}` as `*+`, one or more segments of
 * anything (PQA-3201 A3: a value may hold `/`, so one `:id` could miss a deeper route). A
 * server fetching its own absolute URL is the same route, whatever the host. Null with no
 * path to read.
 */
export function fetchedPath(literal: string): Fetched | null {
  const address = literal.replace(/^(?:https?:)?\/\/[^/]*/, "").replace(/^\$\{x\}(?=\/)/, "");
  if (!address.startsWith("/")) return null;
  const raw = address.split(/[?#]/)[0]!;
  const resolved = raw.includes("${x}") ? raw : dotless(raw);
  const path = resolved
    .split("/")
    .map((segment) => (segment.includes("${x}") ? "*+" : segment))
    .join("/");
  return { path: path.length > 1 ? path.replace(/\/+$/, "") : path, own: literal.startsWith("/") && !literal.startsWith("//") };
}

/** `.` and `..` segments resolved, as a request resolves them (`/c/../status` is `/status`). */
function dotless(path: string): string {
  const out: string[] = [];
  for (const segment of path.split("/").slice(1)) {
    if (segment === ".") continue;
    if (segment === "..") out.pop();
    else out.push(segment);
  }
  return `/${out.join("/")}`;
}

/** The address in a call's first argument, however it's written, with `${x}` for what's computed. */
export function addressOf(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  // A literal interpolation is its text (`${""}`, `${"../status"}`); anything else is `${x}`.
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `${ts.isStringLiteralLike(span.expression) ? span.expression.text : "${x}"}${span.literal.text}`).join("");
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL") return addressOf(node.arguments?.[0]);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = addressOf(node.left) ?? "${x}";
    const right = addressOf(node.right) ?? "${x}";
    return left + right;
  }
  return null;
}

/** What kind of request a call is, if any. */
function requestOf(call: ts.CallExpression): { direct: boolean; root?: string } | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return CALLABLE.has(callee.text) ? { direct: true } : null;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const chain = staticChain(callee);
  if (!chain) return null;
  const [root, member] = [chain[0]!, chain[chain.length - 1]!];
  if (chain.length === 2 && GLOBALS.has(root) && member === "fetch") return { direct: true };
  if (chain.length === 2 && CLIENT.has(root) && (VERBS.has(member) || root === "$fetch")) return { direct: true };
  if (chain.length === 2 && VERBS.has(member)) return { direct: false, root };
  return null;
}

const pathOf = (call: ts.CallExpression): Fetched | null => {
  const address = addressOf(call.arguments[0]);
  return address === null ? null : fetchedPath(address);
};

/**
 * Whether this fetch is of this route. It must meet it. A path written from `/` is this
 * application's, so one word of its own is enough: nothing but placeholders would tie
 * every route to it. After a computed base or a host it may be another API's, so it must
 * share a word with the route: `${GITHUB}/repos/${o}/${r}/${id}` isn't `/:org/settings/:p`.
 */
function bridges(surface: string, path: string, ownPath: boolean): boolean {
  if (!surfaceMeetsFetched(surface, path)) return false;
  const have = path.split("/").filter(Boolean);
  if (have.length === 0) return true;
  const word = (segment: string) => !segment.startsWith(":") && segment !== "*+";
  if (ownPath) return have.some(word);
  const want = surface.split("/").filter(Boolean);
  const literal = (segment: string) => !/^(?::|\*)/.test(segment);
  // After a `*+` positions shift: any word in common, which the positional rule implies.
  if (have.includes("*+")) return want.some((segment) => literal(segment) && have.some((h) => word(h) && segment.toLowerCase() === h.toLowerCase()));
  return want.some((segment, i) => literal(segment) && have[i] !== undefined && !have[i]!.startsWith(":") && segment.toLowerCase() === have[i]!.toLowerCase());
}

/** Fetched paths by their segments, so a surface finds what might meet it without trying them all. */
class PathIndex<T> {
  private root: TrieNode<T> = { children: new Map(), values: [] };
  private memo = new Map<string, T[]>();

  add(fetched: Fetched, value: T) {
    let node = this.root;
    for (const segment of indexSegments(fetched.path)) {
      let next = node.children.get(segment);
      if (!next) {
        next = { children: new Map(), values: [] };
        node.children.set(segment, next);
      }
      node = next;
    }
    node.values.push({ fetched, value });
  }

  meeting(surface: string): T[] {
    let found = this.memo.get(surface);
    if (found) return found;
    found = [];
    const want = surface.split("/").filter(Boolean);
    const collect = (node: TrieNode<T>) => {
      for (const entry of node.values) if (bridges(surface, entry.fetched.path, entry.fetched.own)) found!.push(entry.value);
      for (const child of node.children.values()) collect(child);
    };
    const visit = (node: TrieNode<T>, at: number) => {
      // A fetched `*+` takes one or more of the surface's segments: everything beneath it, checked whole.
      const many = node.children.get("*+");
      if (many && at < want.length) collect(many);
      if (at === want.length) {
        for (const entry of node.values) if (bridges(surface, entry.fetched.path, entry.fetched.own)) found!.push(entry.value);
        return;
      }
      const segment = want[at]!;
      if (segment === "*" || segment === "**") return collect(node);
      // One or more segments, then the rest: everything beneath, which `bridges` then checks whole.
      if (segment === "*+") {
        for (const child of node.children.values()) collect(child);
        return;
      }
      if (segment.startsWith(":")) {
        for (const [key, child] of node.children) if (key !== "*+") visit(child, at + 1);
        return;
      }
      for (const key of new Set([normal(segment), ":id"])) {
        const child = node.children.get(key);
        if (child) visit(child, at + 1);
      }
    };
    visit(this.root, 0);
    found = [...new Set(found)];
    this.memo.set(surface, found);
    return found;
  }
}

interface TrieNode<T> {
  children: Map<string, TrieNode<T>>;
  values: Array<{ fetched: Fetched; value: T }>;
}

function normal(segment: string): string {
  try {
    return decodeURIComponent(segment.split(";")[0]!).toLowerCase();
  } catch {
    return ":id";
  }
}

function indexSegments(path: string): string[] {
  return path
    .split("/")
    .filter(Boolean)
    .map((segment) => (segment.startsWith(":") ? ":id" : normal(segment)));
}

const BROWSER_FILE = /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use client["']/;

export const fetchCalls: ConventionFactory = () => {
  const holders = new PathIndex<string>();
  return {
    scanSource(file, source) {
      if (!MENTIONS_REQUEST.test(source.text)) return;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && requestOf(node)) {
          const path = pathOf(node);
          if (path !== null) holders.add(path, file);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    },
    readBinding(name, init, _sym, { facts }) {
      if (init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === "create") {
        const root = staticChain(init.expression.expression)?.[0];
        if (root && CLIENT.has(root)) clientsOf(facts).add(name);
      }
      return false;
    },
    readNode(node, sym, { facts, text }) {
      if (!ts.isCallExpression(node)) return false;
      const request = requestOf(node);
      if (!request) return false;
      if ((facts.data.fetchBrowser ??= BROWSER_FILE.test(text)) === true && !request.root) {
        const path = pathOf(node);
        if (path !== null) (marksOf(sym).paths ??= []).push(path);
        return false;
      }
      const path = pathOf(node);
      if (request.root) (marksOf(sym).maybe ??= []).push({ root: request.root, path });
      else if (path !== null) (marksOf(sym).paths ??= []).push(path);
      else marksOf(sym).unresolved = true;
      return false;
    },
    link(view) {
      const fetchers = new PathIndex<Node>();
      const unresolved = new Set<Sym>();
      for (const node of view.nodes()) {
        const marks = node.sym.marks.fetch as Marks | undefined;
        if (!marks) continue;
        for (const path of marks.paths ?? []) fetchers.add(path, node);
        if (marks.unresolved) unresolved.add(node.sym);
        for (const { root, path } of marks.maybe ?? []) {
          // Whether it's a client is in the file it comes from.
          const fact = view.facts(node.file)?.imports.find((i) => i.local === root);
          const source = fact ? view.resolve(node.file, fact.spec) : null;
          if (source) view.read(source);
          const binding = view.bindingOf(node.file, root);
          const facts = binding ? view.facts(binding.file) : undefined;
          if (!binding || !facts || !clientsOf(facts).has(binding.name)) continue;
          if (path !== null) fetchers.add(path, node);
          else if (view.facts(node.file)?.data.fetchBrowser !== true) unresolved.add(node.sym);
        }
      }
      return {
        doubt: (node) => (unresolved.has(node.sym) ? "unresolved_request" : null),
        dependents: (node, surfaces) => surfaces.flatMap((surface) => fetchers.meeting(surface).filter((other) => other.sym !== node.sym)),
        wanted(_reached, surfaces) {
          const files = new Set<string>();
          for (const surface of surfaces) for (const file of holders.meeting(surface)) files.add(file);
          return { files: [...files] };
        },
      };
    },
  };
};
