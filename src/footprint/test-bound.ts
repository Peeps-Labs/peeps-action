/**
 * What each test can observe (PQA-3201 A5, FINAL §3.2): `observable(t)`, read from the
 * syntax of its spec and of the app, never from a recording. Pure over the tracked files.
 *
 * **Seeds.** The addresses a test opens, as literal or const-resolved values: `goto`, a
 * request client's `<verb>` (the `request` fixture, `page.request`, a new request context,
 * any alias of those), `fetch`, `node:http`/`https`; its fixtures' (an auto fixture's reset),
 * its hooks', global setup and teardown's, and the helpers it calls, in the spec or imported,
 * with their arguments bound; one per value of a parameterised case. A browser seed opens a
 * document; a raw seed reads its answer as text, so it activates nothing, but runs its
 * route's server work, and it follows redirects unless the effective options say
 * `maxRedirects: 0`.
 *
 * **Closure.** From each page a document opens, every edge to a fixed point: every link,
 * form, `formAction`, `src`, `location` write, `window.open`, `redirect()`, router call and
 * every request the page's modules make (mount-time fetches included), over the page's
 * whole import closure, its layouts and its segment's special files. Release one closes
 * interaction edges to the full reachable closure.
 *
 * **All routes.** Any call, binding or value the scanner can't resolve makes the test
 * all-routes with a named cause, never a silently smaller bound (BUILD-PLAN §10): `script`
 * for an `evaluate` the scanner can't positively recognise as read-only, and
 * `addInitScript`, `route`, `exposeFunction`; `response` for an address taken from a
 * response; `address` for one it can't read (in the test, or in app code the test
 * reaches), for a call it can't follow that is handed a Playwright object, for a value set
 * past its cap, and for a document no route serves. A leading value is an origin only when
 * proven one (`baseURL`, `URL.origin`); on the app side an unproven one may carry a path
 * prefix, so both the bare path and any prefix are edges (A3's `*+`).
 */
import path from "node:path/posix";
import ts from "typescript";
import { addressOf, fetchedPath, foreignHost, requestsIn } from "../reach/adapters/fetch";
import { dataRoutePage, isMetadataFile, nextEntry } from "../reach/adapters/next";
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
  /** Global setup and teardown modules, repo-relative: their work is in every test's bound. */
  globalSetups?: string[];
  /** The app's own hosts (`host[:port]`, `hostsOf`): a literal URL on one is a request to this app, not another host's (review Fable final, non-blocking 5). */
  ownHosts?: string[];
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
/** A segment's files that render with its pages (layouts, boundaries, a slot's default). */
const SEGMENT_FILE = /^(?:layout|template|loading|error|global-error|not-found|forbidden|unauthorized|default)\.[cm]?[jt]sx?$/;
const IMPORT = /(?:\bimport\s+(?:[^'"`;]*?\sfrom\s*)?|\bexport\s+[^'"`;]*?\sfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(["'])([^"']+)\1/g;
const CAUSE_ORDER: AllRoutesCause[] = ["script", "response", "address"];
const SCRIPTS = new Set(["addInitScript", "route", "routeFromHAR", "routeWebSocket", "exposeFunction", "exposeBinding"]);
const EVALUATES = new Set(["evaluate", "evaluateHandle", "evaluateAll", "$eval", "$$eval", "waitForFunction"]);
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"]);
const HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"]);
const MAX_VALUES = 64;
const MAX_DEPTH = 6;
/** Unknown text inside a value: the whole address can't be read. */
const UNREAD = "\u0002";
/** A proven origin at the head of an address. */
const ORIGIN = "\u0001";
const NO_HOSTS: ReadonlySet<string> = new Set();

/**
 * Playwright methods that send nothing a document's closure doesn't already hold: reads,
 * waits, assertions, locators and the interactions whose effects are the page's own edges,
 * and an API response's readers. Any other method on a Playwright object is unknown.
 */
const SAFE_METHODS = new Set([
  // Locating and reading.
  "locator", "getByRole", "getByText", "getByLabel", "getByPlaceholder", "getByAltText", "getByTitle", "getByTestId", "frameLocator", "contentFrame", "owner",
  "first", "last", "nth", "filter", "and", "or", "all", "count", "textContent", "innerText", "innerHTML", "inputValue", "getAttribute", "isVisible", "isHidden",
  "isEnabled", "isDisabled", "isEditable", "isChecked", "boundingBox", "allTextContents", "allInnerTexts", "ariaSnapshot", "screenshot", "highlight",
  "url", "title", "content", "frames", "mainFrame", "frame", "viewportSize", "pages", "context", "browser", "cookies", "storageState", "isClosed", "video",
  // Waiting.
  "waitFor", "waitForURL", "waitForLoadState", "waitForTimeout", "waitForSelector", "waitForResponse", "waitForRequest", "waitForEvent", "on", "once", "off",
  "removeListener", "addListener", "removeAllListeners",
  // Interactions: their effects are the page's own edges.
  "click", "dblclick", "fill", "type", "press", "pressSequentially", "check", "uncheck", "setChecked", "selectOption", "selectText", "hover", "focus", "blur",
  "tap", "dragTo", "dragAndDrop", "setInputFiles", "dispatchEvent", "scrollIntoViewIfNeeded", "clear", "down", "up", "move", "wheel", "insertText",
  "reload", "goBack", "goForward", "bringToFront", "close", "setViewportSize", "emulateMedia", "setDefaultTimeout", "setDefaultNavigationTimeout",
  "newPage", "newContext", "addCookies", "clearCookies", "grantPermissions", "clearPermissions", "setGeolocation", "setOffline", "setExtraHTTPHeaders",
  "dispose", "pause", "addLocatorHandler", "removeLocatorHandler",
  // Playwright's own lists of what is open (a teardown closing leftovers reads them).
  "_allContexts",
  // An API response's readers.
  "json", "text", "body", "ok", "status", "statusText", "headers", "headersArray", "allHeaders", "headerValue", "request", "response", "finished",
  // Promises, and the plain values a fixture or a read gives.
  "then", "catch", "finally",
  "map", "forEach", "some", "every", "find", "findIndex", "filter", "reduce", "flatMap", "sort", "concat", "indexOf", "includes", "join", "slice", "toString",
  "valueOf", "keys", "values", "entries", "push", "at", "trim", "trimStart", "trimEnd", "split", "replace", "replaceAll", "match", "matchAll", "search",
  "startsWith", "endsWith", "toLowerCase", "toUpperCase", "substring", "padStart", "padEnd", "charAt", "localeCompare", "normalize", "toFixed", "getTime",
]);
/** `fn.call(…)`/`.apply`/`.bind`: the method they invoke decides. */
const INVOKERS = new Set(["call", "apply", "bind"]);
/** Functions that take a Playwright object and send nothing with it. */
const SAFE_FUNCTIONS = new Set(["expect", "String", "Number", "Boolean", "JSON", "console", "Promise", "Array", "Object", "setTimeout", "clearTimeout", "structuredClone"]);
/** Fixtures that are plain values: they send nothing. */
const VALUE_FIXTURES = new Set(["browserName", "channel", "headless", "isMobile", "hasTouch", "javaScriptEnabled", "locale", "timezoneId", "viewport", "colorScheme", "testIdAttribute", "deviceScaleFactor", "userAgent", "offline", "acceptDownloads", "ignoreHTTPSErrors", "bypassCSP", "storageState"]);

// ---------------------------------------------------------------------------
// The app: routes, each with its edges
// ---------------------------------------------------------------------------

interface RouteEdges {
  pattern: string;
  /** Where a document on this page can navigate: links, forms, router calls, location writes. */
  links: string[];
  /** What this page's code requests: from the server, or once mounted. */
  requests: string[];
  /** Where answering a request to it sends the client. */
  redirects: string[];
  /** It has a navigation, request or redirect whose address can't be read. */
  unresolvedLinks: boolean;
  unresolvedRequests: boolean;
  unresolvedRedirects: boolean;
}

export interface AppEdges {
  links: string[];
  requests: string[];
  redirects: string[];
  /** `NextResponse.rewrite(url)`: the target's handler answers this request. */
  rewrites: string[];
  /** `revalidatePath(path)`: the target renders again (route closure only; a test follows none). */
  revalidates: string[];
  /** Literal targets relative to the page (`../y`, `y`): only a route knows what they resolve to. */
  relative: string[];
  /** A form whose action is a function (a server action): tied by Next's action manifest, not a URL. */
  serverActions: boolean;
  unresolvedLinks: boolean;
  unresolvedRequests: boolean;
  unresolvedRedirects: boolean;
}

/** Nothing could be read: every kind unresolved. */
const UNREAD_EDGES = (): AppEdges => ({ links: [], requests: [], redirects: [], rewrites: [], revalidates: [], relative: [], serverActions: false, unresolvedLinks: true, unresolvedRequests: true, unresolvedRedirects: true });

/** A literal address on a scheme no request to this app has (`mailto:`, `tel:`, `javascript:`…). */
const OTHER_SCHEME = /^(?!https?:)[a-z][a-z0-9+.-]*:/i;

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

/** A `const` declared in a block enclosing `at`, nearest first: its initializer. */
function enclosingConst(at: ts.Node, name: string): ts.Expression | undefined {
  for (let node: ts.Node | undefined = at.parent; node; node = node.parent) {
    const statements = ts.isBlock(node) || ts.isSourceFile(node) ? node.statements : null;
    if (!statements) continue;
    for (const statement of statements) {
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return d.initializer;
    }
  }
  return undefined;
}

/**
 * An app-side address as text: constants inlined, a proven origin (`x.origin`) `${origin}`,
 * anything else `${x}`; null with nothing to read.
 */
function appAddress(node: ts.Expression | undefined, depth = 0): string | null {
  if (!node || depth > 6) return null;
  if (ts.isIdentifier(node)) {
    const init = enclosingConst(node, node.text);
    return init ? appAddress(init, depth + 1) : null;
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return appAddress(node.expression, depth);
  if (ts.isPropertyAccessExpression(node) && node.name.text === "origin") return "${origin}";
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => (appAddress(span.expression, depth + 1) ?? "${x}") + span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return (appAddress(node.left, depth + 1) ?? "${x}") + (appAddress(node.right, depth + 1) ?? "${x}");
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL") return appAddress(node.arguments?.[0], depth + 1);
  return addressOf(node);
}

/**
 * An app-side address as the fetched paths it can be (A3's fold: an interpolated segment is
 * `*+`), or null. A proven origin before the path is dropped; an unproven leading value may
 * be an origin or a path prefix, so both the bare path and `/*+` before it (review A5-2).
 */
function appPaths(node: ts.Expression | undefined, ownHosts: ReadonlySet<string> = NO_HOSTS): string[] | null {
  const address = appAddress(node);
  if (address === null) return null;
  // A literal URL on another host is no request to this app (I6: the bench's Postmark `/email`); on one of the app's own hosts it is (review Fable final, non-blocking 5).
  if (foreignHost(address, ownHosts)) return [];
  const proven = address.replace(/^(?:\$\{origin\})+(?=\/|$)/, "");
  const bare = proven.replace(/^(?:\$\{x\})+(?=\/)/, "");
  const one = fetchedPath(bare === "" ? "/" : bare)?.path ?? null;
  if (one === null) return null;
  return bare === proven ? [one] : [one, one === "/" ? "/*+" : `/*+${one}`];
}

/** Import bindings of a module: local name → [module, exported name]. */
function importsOf(source: ts.SourceFile): Map<string, [string, string]> {
  const out = new Map<string, [string, string]>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (clause?.name) out.set(clause.name.text, [from, "default"]);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) out.set(bindings.name.text, [from, "*"]);
    if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) out.set(el.name.text, [from, (el.propertyName ?? el.name).text]);
  }
  return out;
}

const LINK_ATTRS = new Set(["href", "formAction"]);
const SRC_TAGS = new Set(["img", "Image", "iframe", "script", "Script", "source", "video", "audio", "embed", "track"]);

/** An object literal that is a response's headers: a `headers:` value, `writeHead`'s, `new Headers(…)`'s. */
function isHeadersObject(o: ts.ObjectLiteralExpression): boolean {
  const p = o.parent;
  if (ts.isPropertyAssignment(p) && /^["'`]?headers["'`]?$/i.test(p.name.getText())) return true;
  if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === "writeHead") return true;
  return ts.isNewExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "Headers";
}

/** `ownHosts`: the app's own hosts (`hostsOf`), so a literal URL on one is this app's edge. */
export function appEdges(file: string, text: string, ownHosts: ReadonlySet<string> = NO_HOSTS): AppEdges {
  const source = parse(file, text);
  if (!source) return UNREAD_EDGES();
  const imports = importsOf(source);
  const named = (local: string, from: RegExp, exported: string) => {
    const i = imports.get(local);
    return !!i && from.test(i[0]) && i[1] === exported;
  };
  const linkTags = new Set(["Link", "a"]);
  const formTags = new Set(["form", "Form"]);
  const redirectNames = new Set(["redirect", "permanentRedirect"]);
  const revalidateNames = new Set(["revalidatePath"]);
  const routers = new Set<string>();
  for (const [local, [from, exported]] of imports) {
    if (/^next\/link$/.test(from) && exported === "default") linkTags.add(local);
    if (/^next\/form$/.test(from) && exported === "default") formTags.add(local);
    if (/^next\/navigation$/.test(from) && (exported === "redirect" || exported === "permanentRedirect")) redirectNames.add(local);
    if (/^next\/cache$/.test(from) && exported === "revalidatePath") revalidateNames.add(local);
    if (/^next\/router$/.test(from) && exported === "default") routers.add(local);
  }
  // A router under any name: `const nav = useRouter()`.
  // A router method taken out of it: `const { push } = useRouter()` (review Fable B5).
  const routerMethods = new Set<string>();
  const findRouters = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression)) {
      const hook = node.initializer.expression.text;
      if (hook === "useRouter" || named(hook, /^next\/(?:navigation|router)$/, "useRouter")) {
        if (ts.isIdentifier(node.name)) routers.add(node.name.text);
        else if (ts.isObjectBindingPattern(node.name)) {
          for (const el of node.name.elements) {
            const method = (el.propertyName ?? el.name).getText(source);
            if (ts.isIdentifier(el.name) && (method === "push" || method === "replace" || method === "prefetch")) routerMethods.add(el.name.text);
          }
        }
      }
    }
    ts.forEachChild(node, findRouters);
  };
  findRouters(source);
  // From a router variable: `const { push } = router`, `const go = nav.push` (review Fable re-check B5).
  const fromRouters = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrap(node.initializer);
      if (ts.isIdentifier(init) && routers.has(init.text) && ts.isObjectBindingPattern(node.name)) {
        for (const el of node.name.elements) {
          const method = (el.propertyName ?? el.name).getText(source);
          if (ts.isIdentifier(el.name) && (method === "push" || method === "replace" || method === "prefetch")) routerMethods.add(el.name.text);
        }
      }
      if (ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression) && routers.has(init.expression.text) && ["push", "replace", "prefetch"].includes(init.name.text) && ts.isIdentifier(node.name)) routerMethods.add(node.name.text);
    }
    ts.forEachChild(node, fromRouters);
  };
  fromRouters(source);
  const out: AppEdges = { links: [], requests: [], redirects: [], rewrites: [], revalidates: [], relative: [], serverActions: false, unresolvedLinks: false, unresolvedRequests: false, unresolvedRedirects: false };
  const add = (kind: "links" | "requests" | "redirects" | "rewrites" | "revalidates", node: ts.Expression | undefined) => {
    // `?step=2` or `#top`: the same page, whatever follows.
    const raw = appAddress(node);
    if (raw !== null && /^[?#]/.test(raw)) return;
    // `mailto:`, `tel:`: not this app's.
    if (raw !== null && OTHER_SCHEME.test(raw)) return;
    // A literal relative target (`../y`, `y`): the route resolves it against its own path.
    if (kind !== "requests" && raw !== null && raw !== "" && !raw.includes("${") && !raw.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
      out.relative.push(raw);
      return;
    }
    const paths = appPaths(node, ownHosts);
    if (paths === null) out[kind === "links" ? "unresolvedLinks" : kind === "requests" ? "unresolvedRequests" : "unresolvedRedirects"] = true;
    else out[kind].push(...paths);
  };
  const tagOf = (element: ts.Node) => (ts.isJsxOpeningElement(element) || ts.isJsxSelfClosingElement(element) ? element.tagName.getText(source) : "");
  const attributeValue = (value: ts.JsxAttributeValue | undefined): ts.Expression | undefined | null =>
    value === undefined ? null : ts.isStringLiteral(value) ? value : ts.isJsxExpression(value) ? value.expression : undefined;
  // A function (local, declared, or imported: an import in an action prop is a server action module's) or a member of one.
  const functionNames = new Set<string>();
  const findFunctions = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) functionNames.add(node.name.text);
    ts.forEachChild(node, findFunctions);
  };
  findFunctions(source);
  const isServerAction = (value: ts.Expression): boolean => {
    const v = unwrap(value);
    if (ts.isArrowFunction(v) || ts.isFunctionExpression(v)) return true;
    if (ts.isPropertyAccessExpression(v) && ts.isIdentifier(v.expression) && imports.has(v.expression.text)) return true;
    if (!ts.isIdentifier(v)) return false;
    if (functionNames.has(v.text) || imports.has(v.text)) return true;
    const init = enclosingConst(v, v.text);
    return !!init && (ts.isArrowFunction(unwrap(init)) || ts.isFunctionExpression(unwrap(init)));
  };
  const isLocation = (node: ts.Expression): boolean => {
    const t = node.getText(source).replace(/\s+/g, "");
    return /^(?:window\.|document\.|globalThis\.|self\.)?location(?:\.href)?$/.test(t);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSpreadAttribute(node)) {
      const tag = tagOf(node.parent.parent);
      // A spread on a link or form can carry its target.
      if (linkTags.has(tag) || formTags.has(tag)) out.unresolvedLinks = true;
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const tag = tagOf(node.parent.parent);
      const attr = node.name.text;
      const value = attributeValue(node.initializer);
      if (LINK_ATTRS.has(attr) || (attr === "action" && formTags.has(tag))) {
        if (value === null) out.unresolvedLinks = true;
        else if ((attr === "action" || attr === "formAction") && value && isServerAction(value)) out.serverActions = true;
        // A Link's href object: its pathname (none: unread).
        else if (value && ts.isObjectLiteralExpression(value)) add("links", (value.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(source) === "pathname") as ts.PropertyAssignment | undefined)?.initializer);
        else add("links", value);
      } else if (attr === "src" && SRC_TAGS.has(tag)) {
        if (value === null) out.unresolvedRequests = true;
        else add("requests", value);
      }
    }
    // `location.href = …`, `window.location = …`
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isLocation(node.left)) add("links", node.right);
    // `{ redirect: { destination } }` from getServerSideProps, and next.config-style objects.
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "destination" && ts.isObjectLiteralExpression(node.parent) && ts.isPropertyAssignment(node.parent.parent) && node.parent.parent.name.getText(source) === "redirect") add("redirects", node.initializer);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "EventSource" || node.expression.text === "WebSocket")) add("requests", node.arguments?.[0]);
    // A `Location` header in a headers object (an object value is a document describing one, as in OpenAPI's, not a header): `new Response(null, { headers: { Location } })`, `res.writeHead(302, { Location })`, `new Headers({ … })`.
    if (ts.isPropertyAssignment(node) && /^location$/i.test(node.name.getText(source).replace(/^["'`]|["'`]$/g, "")) && ts.isObjectLiteralExpression(node.parent) && isHeadersObject(node.parent) && !ts.isObjectLiteralExpression(unwrap(node.initializer))) add("redirects", node.initializer);
    // `{ Location }` (review Fable re-check B4).
    if (ts.isShorthandPropertyAssignment(node) && /^location$/i.test(node.name.text) && ts.isObjectLiteralExpression(node.parent) && isHeadersObject(node.parent)) add("redirects", node.name);
    // `new Headers([["Location", …]])`.
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Headers" && node.arguments?.[0] && ts.isArrayLiteralExpression(node.arguments[0])) {
      for (const pair of node.arguments[0].elements) if (ts.isArrayLiteralExpression(pair) && pair.elements[0] && ts.isStringLiteralLike(pair.elements[0]) && /^location$/i.test(pair.elements[0].text)) add("redirects", pair.elements[1]);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const object = ts.isPropertyAccessExpression(callee) ? callee.expression.getText(source) : "";
      if (ts.isIdentifier(callee) && redirectNames.has(name)) add("redirects", node.arguments[0]);
      else if (ts.isIdentifier(callee) && revalidateNames.has(name)) add("revalidates", node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && name === "redirect" && (object === "NextResponse" || object === "Response")) add("redirects", node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && name === "rewrite" && object === "NextResponse") add("rewrites", node.arguments[0]);
      // The Pages Router API's `res.redirect(url)` or `res.redirect(status, url)`.
      else if (ts.isPropertyAccessExpression(callee) && name === "redirect" && ts.isIdentifier(callee.expression)) add("redirects", node.arguments[node.arguments.length - 1]);
      else if (ts.isPropertyAccessExpression(callee) && (routers.has(object) || /router$/i.test(object)) && (name === "push" || name === "replace" || name === "prefetch")) add("links", node.arguments[0]);
      else if (ts.isIdentifier(callee) && routerMethods.has(name)) add("links", node.arguments[0]);
      // A raw `Location` header set by name: `res.setHeader("Location", …)`, `headers.set("location", …)` (review Fable B4).
      else if (ts.isPropertyAccessExpression(callee) && ["setHeader", "set", "append", "header"].includes(name) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && /^location$/i.test(node.arguments[0].text)) add("redirects", node.arguments[1]);
      else if (ts.isPropertyAccessExpression(callee) && (name === "assign" || name === "replace") && isLocation(callee.expression)) add("links", node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && name === "open" && /^(?:window|globalThis|self)$/.test(object)) add("links", node.arguments[0]);
      else if (ts.isPropertyAccessExpression(callee) && name === "sendBeacon") add("requests", node.arguments[0]);
      else if ((ts.isIdentifier(callee) && name === "fetch") || (ts.isPropertyAccessExpression(callee) && ["globalThis", "window", "self", "axios", "ky"].includes(object) && (name === "fetch" || VERBS.has(name)))) add("requests", node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // Clients made by a factory or imported (`api.get`): the reach's own reading of requests.
  try {
    // Its own requests: links and redirects are read above.
    const more = requestsIn(file, text, new Set(), { ownHosts });
    out.requests.push(...more.paths);
    if (more.opaque) out.unresolvedRequests = true;
  } catch {
    out.unresolvedRequests = true;
  }
  return out;
}

/**
 * A source's navigations, as a route closure records them (review sol P1, Opus B2): the test
 * bound's own reader, so there is one. Links, redirects and revalidations go to `navigations`; a
 * rewrite runs its target's handler for this request, so it is a request; a relative target is
 * resolved by each route that holds the source. A navigation whose target isn't read is opaque.
 */
export function navigationsIn(file: string, text: string, ownHosts: ReadonlySet<string> = NO_HOSTS): { navigations: string[]; rewrites: string[]; relative: string[]; opaque: boolean } {
  const e = appEdges(file, text, ownHosts);
  const sorted = (xs: string[]) => [...new Set(xs)].sort();
  return { navigations: sorted([...e.links, ...e.redirects, ...e.revalidates]), rewrites: sorted(e.rewrites), relative: sorted(e.relative), opaque: e.unresolvedLinks || e.unresolvedRedirects };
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
  const edgesOf = new Map<string, AppEdges>();
  const own = new Set(input.ownHosts ?? []);
  const moduleEdges = (file: string): AppEdges => {
    let edges = edgesOf.get(file);
    if (!edges) {
      const t = text(file);
      edges = t === null ? UNREAD_EDGES() : appEdges(file, t, own);
      edgesOf.set(file, edges);
    }
    return edges;
  };
  const underRoot = (dir: string) => input.appRoots.some((root) => root === "" || dir === root || dir.startsWith(`${root}/`));
  const pagesDir = (file: string) => /(?:^|\/)(?:src\/)?pages\//.test(file);
  const closureOf = (entry: string): string[] => {
    const seen = new Set<string>();
    const stack = [entry];
    if (pagesDir(entry)) {
      // Every Pages Router page renders through `_app` and `_document`.
      const base = entry.slice(0, entry.search(/(?:^|\/)pages\//) + (entry.startsWith("pages/") ? 0 : 1));
      for (const f of input.files) if (f.startsWith(`${base}pages/_app.`) || f.startsWith(`${base}pages/_document.`)) stack.push(f);
    } else {
      // The segment files above a page render with it, its parallel slots' among them (review A5-8).
      let dir = path.dirname(entry);
      for (;;) {
        for (const f of input.files) {
          const d = path.dirname(f);
          if ((d === dir || (path.dirname(d) === dir && path.basename(d).startsWith("@"))) && SEGMENT_FILE.test(path.basename(f))) stack.push(f);
        }
        if (dir === "." || !underRoot(dir)) break;
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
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
    // App Router entries by name; every Pages Router module that is a route (review A5-9).
    // App Router entries by name, metadata routes (robots, sitemap, icons; Fable re-check B4) included; every Pages Router module that is a route (review A5-9).
    if (!ENTRY.test(path.basename(file)) && !isMetadataFile(path.basename(file)) && !(pagesDir(file) && /\.[cm]?[jt]sx?$/.test(file))) continue;
    // Bound by the URL a `%5F` folder serves (`/_bench`), the form its route record has (I6).
    const pattern = nextEntry(file, input.appRoots)?.replace(/%5F/gi, "_") ?? null;
    if (pattern === null) continue;
    const route: RouteEdges = { pattern, links: [], requests: [], redirects: [], unresolvedLinks: false, unresolvedRequests: false, unresolvedRedirects: false };
    const links = new Set<string>();
    const requests = new Set<string>();
    const redirects = new Set<string>();
    for (const module of closureOf(file)) {
      const e = moduleEdges(module);
      for (const n of e.links) links.add(n);
      for (const n of e.requests) requests.add(n);
      // A redirect anywhere in the closure is where a request to this route can be sent.
      for (const r of e.redirects) redirects.add(r);
      // A rewrite sends the request on, as a redirect does; a relative target or a server action is read only per route.
      for (const r of e.rewrites) redirects.add(r);
      if (e.relative.length > 0 || e.serverActions) route.unresolvedLinks = true;
      route.unresolvedLinks ||= e.unresolvedLinks;
      route.unresolvedRequests ||= e.unresolvedRequests;
      route.unresolvedRedirects ||= e.unresolvedRedirects;
    }
    routes.push({ ...route, links: [...links], requests: [...requests], redirects: [...redirects] });
  }
  return routes;
}

// ---------------------------------------------------------------------------
// The tests: seeds per test call
// ---------------------------------------------------------------------------

type Binding =
  | { kind: "expr"; expr: ts.Expression; env: Env }
  | { kind: "each"; exprs: ts.Expression[]; env: Env; prop?: string }
  | { kind: "response" }
  | { kind: "unknown" }
  | { kind: "origin" }
  /** A Playwright object (a fixture, or a value from one); a request client when `requester`. */
  | { kind: "pw"; requester: boolean; from?: ts.Expression; env?: Env }
  /** `node:http`'s `request`/`get`, or the module itself. */
  | { kind: "http"; module: boolean }
  /** Calling it sends nothing: a fixture's `use`. */
  | { kind: "inert" }
  | { kind: "import"; file: string | null; name: string }
  | { kind: "fn"; fn: ts.FunctionLikeDeclaration; env: Env };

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
  /** A fixture's body hands a request client to its `use` (review Fable B2). */
  usesRequester?: boolean;
}

/** What the scan shares: the repository, parsed modules, their mutations and envs. */
interface Context {
  files: Set<string>;
  read: (file: string) => string;
  resolver: Resolver;
  parsed: Map<string, ts.SourceFile | null>;
  mutations: Map<ts.Node, Map<string, Mutation>>;
  modules: Map<string, Env>;
  /** The spec's fixtures that are request clients: `api: async ({ playwright }, use) => use(await playwright.request.newContext())`. */
  requesterFixtures: Set<string>;
}

interface Mutation {
  /** Every `name = value` in the file. */
  assigned: ts.Expression[];
  /** A compound update, `++`, or a property write: its values can't be listed. */
  unknown: boolean;
}

function sourceOf(ctx: Context, file: string): ts.SourceFile | null {
  if (!ctx.parsed.has(file)) {
    let text: string | null = null;
    try {
      text = ctx.read(file);
    } catch {
      text = null;
    }
    ctx.parsed.set(file, text === null ? null : parse(file, text));
  }
  return ctx.parsed.get(file)!;
}

/** The node a declaration's name is scoped to: its block, function body or file. */
function scopeOf(d: ts.VariableDeclaration): ts.Node {
  const statement = d.parent.parent;
  if (ts.isForOfStatement(statement) || ts.isForInStatement(statement) || ts.isForStatement(statement)) return statement;
  return statement.parent ?? d.getSourceFile();
}

/** A name redeclared in a nested scope: assignments there are to another binding. */
function redeclares(node: ts.Node, name: string): boolean {
  const own = (list: ts.NodeArray<ts.Statement>) =>
    list.some((s) => (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)) || (ts.isFunctionDeclaration(s) && s.name?.text === name));
  if (ts.isBlock(node) && own(node.statements)) return true;
  if (ts.isFunctionLike(node) && node.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === name)) return true;
  return false;
}

/** Every assignment to a name within its scope (review A5-3); nested scopes that redeclare it are another binding. */
function mutationsOf(ctx: Context, scope: ts.Node, name: string): Mutation {
  let byName = ctx.mutations.get(scope);
  if (!byName) ctx.mutations.set(scope, (byName = new Map()));
  const cached = byName.get(name);
  if (cached) return cached;
  const m: Mutation = { assigned: [], unknown: false };
  byName.set(name, m);
  const rootName = (node: ts.Expression): string | null => {
    let e = node;
    while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text : null;
  };
  const writes = (n: ts.Node): boolean => {
    let found = false;
    const names = (x: ts.Node): void => {
      if (ts.isIdentifier(x) && x.text === name) found = true;
      ts.forEachChild(x, names);
    };
    names(n);
    return found;
  };
  const visit = (node: ts.Node): void => {
    if (node !== scope && redeclares(node, name)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      if (ts.isIdentifier(node.left) && node.left.text === name) {
        if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) m.assigned.push(node.right);
        else m.unknown = true;
      } else if (!ts.isIdentifier(node.left)) {
        // A property write (`body.link = …`) or a destructuring assignment that writes it.
        if (rootName(node.left) === name || ((ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left)) && writes(node.left))) m.unknown = true;
      }
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) && rootName(node.operand) === name) m.unknown = true;
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return m;
}

/** A declaration's binding: its initializer, unioned with every later assignment, or unknown when one can't be listed. */
function declared(ctx: Context, d: ts.VariableDeclaration, env: Env): Binding | null {
  if (!ts.isIdentifier(d.name)) return null;
  const m = mutationsOf(ctx, scopeOf(d), d.name.text);
  if (m.unknown) return { kind: "unknown" };
  if (!d.initializer) return m.assigned.length > 0 ? { kind: "each", exprs: m.assigned, env } : null;
  if (m.assigned.length > 0) return { kind: "each", exprs: [d.initializer, ...m.assigned], env };
  return { kind: "expr", expr: d.initializer, env };
}

/** The values an expression can take: strings, or object literals for `c.id`; null when unknown or past the cap. */
type Value = { kind: "string"; text: string } | { kind: "object"; expr: ts.ObjectLiteralExpression; env: Env };

const unwrap = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) || ts.isSatisfiesExpression(n) ? unwrap(n.expression) : n);

const inQuery = (text: string) => /[?#]/.test(text);

function valuesOf(node: ts.Expression, env: Env, depth = 0): { values: Value[] | null; response: boolean } {
  const none = { values: null, response: false };
  if (depth > 12) return none;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return valuesOf(node.expression, env, depth + 1);
  if (ts.isStringLiteralLike(node)) return { values: [{ kind: "string", text: node.text }], response: false };
  if (ts.isNumericLiteral(node)) return { values: [{ kind: "string", text: node.text }], response: false };
  if (ts.isObjectLiteralExpression(node)) return { values: [{ kind: "object", expr: node, env }], response: false };
  const strings = (v: { values: Value[] | null }): string[] | null => (v.values && v.values.every((x) => x.kind === "string") ? v.values.map((x) => (x as { text: string }).text) : null);
  if (ts.isTemplateExpression(node)) {
    let acc = [node.head.text];
    let response = false;
    for (const span of node.templateSpans) {
      const v = valuesOf(span.expression, env, depth + 1);
      response ||= v.response;
      // An unread value past `?` or `#` is in the query or fragment: the path stands.
      const texts = strings(v) ?? (!v.response && acc.every(inQuery) ? [""] : null);
      if (texts === null) return { values: null, response };
      acc = acc.flatMap((a) => texts.map((t) => a + t + span.literal.text));
      if (acc.length > MAX_VALUES) return none;
    }
    return { values: acc.map((text) => ({ kind: "string", text })), response };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = valuesOf(node.left, env, depth + 1);
    const r = valuesOf(node.right, env, depth + 1);
    const response = l.response || r.response;
    // A non-string operand (an object, a response, an unknown) makes the sum unreadable (review A5-6).
    const lt = strings(l);
    const rt = strings(r) ?? (lt !== null && !r.response && lt.every(inQuery) ? [""] : null);
    if (lt === null || rt === null) return { values: null, response };
    const all = lt.flatMap((a) => rt.map((b) => ({ kind: "string" as const, text: a + b })));
    return all.length > MAX_VALUES ? none : { values: all, response };
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.[0]) return valuesOf(node.arguments[0], env, depth + 1);
  if (ts.isIdentifier(node)) {
    const b = lookup(env, node.text);
    if (!b) return none;
    if (b.kind === "response") return { values: null, response: true };
    if (b.kind === "origin") return { values: [{ kind: "string", text: ORIGIN }], response: false };
    if (b.kind === "expr") return valuesOf(b.expr, b.env, depth + 1);
    if (b.kind === "each") {
      const all: Value[] = [];
      let response = false;
      for (const e of b.exprs) {
        const v = b.prop === undefined ? valuesOf(e, b.env, depth + 1) : propertyOf(valuesOf(e, b.env, depth + 1), b.prop, depth);
        response ||= v.response;
        if (!v.values) return { values: null, response };
        all.push(...v.values);
        if (all.length > MAX_VALUES) return none;
      }
      return { values: all, response };
    }
    return none;
  }
  if (ts.isPropertyAccessExpression(node)) {
    // A proven origin: `new URL(x).origin`, `request.nextUrl.origin`, a project's `use.baseURL`.
    if (node.name.text === "origin" || node.name.text === "baseURL") return { values: [{ kind: "string", text: ORIGIN }], response: false };
    return propertyOf(valuesOf(node.expression, env, depth + 1), node.name.text, depth);
  }
  // An address read from a response: `(await res.json()).link`.
  if (node.getText().includes(".json()")) return { values: null, response: true };
  return none;
}

function propertyOf(of: { values: Value[] | null; response: boolean }, name: string, depth: number): { values: Value[] | null; response: boolean } {
  if (of.response) return { values: null, response: true };
  if (!of.values) return { values: null, response: false };
  const out: Value[] = [];
  for (const v of of.values) {
    if (v.kind !== "object") return { values: null, response: false };
    const prop = v.expr.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === name) as ts.PropertyAssignment | undefined;
    if (!prop) return { values: null, response: false };
    const inner = valuesOf(prop.initializer, v.env, depth + 1);
    if (!inner.values) return inner;
    out.push(...inner.values);
  }
  return { values: out, response: false };
}

/** The path an address names, or null when it can't be read: a leading proven origin is dropped. */
function seedPath(text: string): string | null {
  const head = text.replace(new RegExp(`^${ORIGIN}+`), "");
  if (head.includes(ORIGIN) || head.includes(UNREAD)) return null;
  const noQuery = (head === "" ? "/" : head).split(/[?#]/)[0]!;
  // Text that isn't an absolute path or URL (`${page.url()}…` read as unknown never reaches here).
  if (!/^(?:\/|https?:\/\/)/.test(noQuery)) return null;
  const fetched = fetchedPath(noQuery);
  if (!fetched) return null;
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
 * as `new Image().src = …`, `el["click"]()` or `import(…)`, could send a request no
 * denylist names (review A5-7).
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
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) ok = false;
    else if (ts.isElementAccessExpression(node) && !ts.isNumericLiteral(node.argumentExpression)) ok = false;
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

/** The identifier an expression hangs from: `page` for `page.getByRole("x").first()`. */
function rootOf(node: ts.Expression): ts.Identifier | null {
  let e = unwrap(node);
  for (;;) {
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = unwrap(e.expression);
    else if (ts.isCallExpression(e)) e = unwrap(e.expression);
    else break;
  }
  return ts.isIdentifier(e) ? e : null;
}

/** The binding an identifier resolves to, through aliases (`const client = request`) and arguments bound to parameters. */
function resolve(env: Env, name: string, depth = 0): Binding | undefined {
  const b = lookup(env, name);
  if (b?.kind === "expr" && depth < 12) {
    const e = unwrap(b.expr);
    if (ts.isIdentifier(e)) return resolve(b.env, e.text, depth + 1) ?? b;
  }
  return b;
}

/** A Playwright object, or a value hanging from one. */
/** Reads that give plain data, never a Playwright object: a response's JSON, a locator's text. */
const DATA_READS = new Set([
  "json", "text", "body", "headers", "headersArray", "allHeaders", "headerValue", "status", "statusText", "ok", "url", "title", "content", "textContent",
  "innerText", "innerHTML", "inputValue", "getAttribute", "count", "isVisible", "isHidden", "isEnabled", "isDisabled", "isChecked", "isEditable", "boundingBox",
  "allTextContents", "allInnerTexts", "cookies", "storageState", "evaluate", "$eval", "$$eval", "ariaSnapshot", "screenshot",
]);

function isPw(node: ts.Expression, env: Env): boolean {
  const e = unwrap(node);
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && DATA_READS.has(e.expression.name.text)) return false;
  if ((ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) && !isPw(e.expression, env)) return false;
  const root = rootOf(node);
  return !!root && resolve(env, root.text)?.kind === "pw";
}

/** The member a function value is: `open` from `const open = playwright._allContexts` is `_allContexts`. */
function invokedName(node: ts.Expression, env: Env): string {
  const e = unwrap(node);
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  if (ts.isIdentifier(e)) {
    const b = lookup(env, e.text);
    if (b?.kind === "expr") return invokedName(b.expr, b.env);
    if (b?.kind === "pw" && b.from && b.env) return invokedName(b.from, b.env);
  }
  return "";
}

/** A request client: a requester binding, or `<Playwright object>.request`. */
function isRequester(node: ts.Expression, env: Env): boolean {
  const e = unwrap(node);
  if (ts.isIdentifier(e)) {
    const b = resolve(env, e.text);
    return b?.kind === "pw" && b.requester;
  }
  return ts.isPropertyAccessExpression(e) && e.name.text === "request" && isPw(e.expression, env);
}

/** The binding a declaration's value gives: a Playwright object it derives from, or its value. */
/** `playwright.request.newContext()`, `request.newContext()`, or a client itself: a request client. */
function requesterOf(init: ts.Expression, env: Env): boolean {
  return (
    isRequester(init, env) ||
    (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === "newContext" && (isRequester(init.expression.expression, env) || /(?:^|\.)request$/.test(init.expression.expression.getText())))
  );
}

/**
 * A value that is a Playwright object where it's written: in `env`, or in the fixture-like
 * function it sits in (`test.beforeAll(async ({ browser }) => { page = await browser.newPage(); })`).
 */
function pwAt(expr: ts.Expression, env: Env): { requester: boolean; env: Env } | null {
  const e = unwrap(expr);
  if (isPw(e, env)) return { requester: requesterOf(e, env), env };
  for (let n: ts.Node | undefined = expr.parent; n; n = n.parent) {
    if (!ts.isFunctionLike(n)) continue;
    const first = n.parameters[0];
    if (!first || !ts.isObjectBindingPattern(first.name)) continue;
    const inner = bindFixtureParams(n as ts.FunctionLikeDeclaration, env);
    // Its own locals too: `const ctx = await browser.newContext(); page = await ctx.newPage()` (review Fable re-check B1).
    const fnBody = (n as ts.FunctionLikeDeclaration).body;
    const locals = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isPw(node.initializer, inner)) inner.names.set(node.name.text, { kind: "pw", requester: requesterOf(unwrap(node.initializer), inner), from: unwrap(node.initializer), env: inner });
      if (!ts.isFunctionLike(node)) ts.forEachChild(node, locals);
    };
    if (fnBody) ts.forEachChild(fnBody, locals);
    if (isPw(e, inner)) return { requester: requesterOf(e, inner), env: inner };
    // A helper handed a Playwright object may return one (`page = await makePage(browser)`): taken as one, the wider reading.
    if (ts.isCallExpression(e) && !(ts.isPropertyAccessExpression(e.expression) && DATA_READS.has(e.expression.name.text)) && e.arguments.some((a) => isPw(a, inner))) return { requester: false, env: inner };
  }
  return null;
}

function bindingOf(ctx: Context, d: ts.VariableDeclaration, env: Env): Binding | null {
  const init = d.initializer ? unwrap(d.initializer) : undefined;
  if (init && init.getText().includes(".json()")) return { kind: "response" };
  if (init && isPw(init, env)) return { kind: "pw", requester: requesterOf(init, env), from: init, env };
  const b = declared(ctx, d, env);
  // A `let` a hook assigns a Playwright object to stays one (`let page; beforeAll(… page = await browser.newPage())`, review Fable B1).
  if (b?.kind === "each") {
    const pw = b.exprs.map((e) => pwAt(e, env)).filter((x): x is NonNullable<typeof x> => x !== null);
    if (pw.length > 0) return { kind: "pw", requester: pw.some((x) => x.requester), from: b.exprs[b.exprs.length - 1]!, env: pw[0]!.env };
  }
  return b;
}

/** Binds a fixture function's first parameter: `{ page, request, baseURL }`; its `use` sends nothing. */
function bindFixtureParams(fn: ts.FunctionLikeDeclaration, env: Env, fixture = false, requesters: ReadonlySet<string> = new Set()): Env {
  const out: Env = { names: new Map(), parent: env };
  const [first, second] = fn.parameters;
  if (first && ts.isObjectBindingPattern(first.name)) {
    for (const el of first.name.elements) {
      if (!ts.isIdentifier(el.name)) continue;
      const key = (el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name).text;
      out.names.set(el.name.text, key === "baseURL" ? { kind: "origin" } : VALUE_FIXTURES.has(key) ? { kind: "unknown" } : { kind: "pw", requester: key === "request" || requesters.has(key) });
    }
  }
  if (fixture && second && ts.isIdentifier(second.name)) out.names.set(second.name.text, { kind: "inert" });
  return out;
}

/** Binds a module's imports, functions and constants: what its helpers see. */
function moduleEnv(ctx: Context, file: string, source: ts.SourceFile): Env {
  const cached = ctx.modules.get(file);
  if (cached) return cached;
  const env: Env = { names: new Map(), parent: null };
  ctx.modules.set(file, env);
  bindImports(ctx, file, source, env);
  hoist(ctx, source.statements, env);
  return env;
}

function bindImports(ctx: Context, file: string, source: ts.SourceFile, env: Env): void {
  for (const [local, [from, name]] of importsOf(source)) {
    if (/^(?:node:)?https?$/.test(from)) env.names.set(local, { kind: "http", module: name === "default" || name === "*" });
    else if (from === "@playwright/test" && name === "request") env.names.set(local, { kind: "pw", requester: false });
    else env.names.set(local, { kind: "import", file: from.startsWith(".") || from.startsWith("/") ? ctx.resolver.resolve(file, from) : null, name });
  }
}

/** Function declarations and declared names of a block, bound before any statement runs (hoisting, review A5-1). */
function hoist(ctx: Context, statements: readonly ts.Statement[], env: Env): void {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) env.names.set(statement.name.text, { kind: "fn", fn: statement, env });
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        const b = bindingOf(ctx, d, env);
        if (b && ts.isIdentifier(d.name)) env.names.set(d.name.text, b);
      }
    }
  }
}

/** The function a module exports under a name, with the env its body sees. */
function exported(ctx: Context, file: string, name: string, depth = 0): { fn: ts.FunctionLikeDeclaration; env: Env } | null {
  const source = sourceOf(ctx, file);
  if (!source || depth > 4) return null;
  const env = moduleEnv(ctx, file, source);
  const fnOf = (local: string): { fn: ts.FunctionLikeDeclaration; env: Env } | null => {
    const b = lookup(env, local);
    if (b?.kind === "fn") return { fn: b.fn, env: b.env };
    if (b?.kind === "expr" && (ts.isArrowFunction(b.expr) || ts.isFunctionExpression(b.expr))) return { fn: b.expr, env: b.env };
    if (b?.kind === "import" && b.file) return exported(ctx, b.file, b.name, depth + 1);
    return null;
  };
  for (const statement of source.statements) {
    const isExported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(statement) && isExported && ((isDefault && name === "default") || statement.name?.text === name)) return { fn: statement, env };
    if (ts.isVariableStatement(statement) && isExported) for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return fnOf(name);
    if (ts.isExportAssignment(statement) && name === "default") {
      const e = unwrap(statement.expression);
      if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { fn: e, env };
      if (ts.isIdentifier(e)) return fnOf(e.text);
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const el of statement.exportClause.elements) {
        if (el.name.text !== name) continue;
        const local = (el.propertyName ?? el.name).text;
        if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
          const target = ctx.resolver.resolve(file, statement.moduleSpecifier.text);
          return target ? exported(ctx, target, local, depth + 1) : null;
        }
        return fnOf(local);
      }
    }
    if (ts.isExportDeclaration(statement) && !statement.exportClause && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      const target = ctx.resolver.resolve(file, statement.moduleSpecifier.text);
      const found = target ? exported(ctx, target, name, depth + 1) : null;
      if (found) return found;
    }
  }
  return null;
}

/** `maxRedirects: 0` in the options as they take effect: the last word wins, and a spread after it may undo it (review A5-5). */
function followsRedirects(options: ts.Expression | undefined): boolean {
  if (!options) return true;
  const o = unwrap(options);
  if (!ts.isObjectLiteralExpression(o)) return true;
  let follow = true;
  for (const p of o.properties) {
    if (ts.isSpreadAssignment(p)) follow = true;
    else if (ts.isPropertyAssignment(p) && p.name.getText() === "maxRedirects") follow = !(ts.isNumericLiteral(p.initializer) && p.initializer.text === "0");
  }
  return follow;
}

/** What a function body does: its seeds and causes, helpers followed with their arguments bound. */
function collect(ctx: Context, body: ts.Node, env: Env, into: Collected, depth = 0): void {
  const local: Env = { names: new Map(), parent: env };
  if (ts.isBlock(body) || ts.isSourceFile(body)) hoist(ctx, body.statements, local);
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
  const follow = (fn: ts.FunctionLikeDeclaration, fnEnv: Env, args: readonly ts.Expression[]) => {
    if (!fn.body) return;
    // Past the depth the scanner follows, what the helper does is unknown (review A5-1).
    if (depth >= MAX_DEPTH) {
      into.causes.add("address");
      return;
    }
    const bound: Env = { names: new Map(), parent: fnEnv };
    fn.parameters.forEach((p, i) => {
      const arg = args[i];
      if (ts.isIdentifier(p.name)) bound.names.set(p.name.text, arg ? { kind: "expr", expr: arg, env: local } : p.initializer ? { kind: "expr", expr: p.initializer, env: fnEnv } : { kind: "unknown" });
      else if (ts.isObjectBindingPattern(p.name)) {
        // `({ page })` handed a fixtures object: each name the argument's own.
        for (const el of p.name.elements) if (ts.isIdentifier(el.name)) bound.names.set(el.name.text, arg && isPw(arg, local) ? { kind: "pw", requester: (el.propertyName ?? el.name).getText() === "request" } : { kind: "unknown" });
      }
    });
    collect(ctx, fn.body, bound, into, depth + 1);
  };
  /** A call the scanner can't follow, handed a Playwright object, could send anything (review A5-1). */
  // A Playwright object made by a call counts too (`mystery(await browser.newPage())`, review Fable B3); data read from one doesn't.
  const handsPw = (args: readonly ts.Expression[] | undefined) => (args ?? []).some((a) => !ts.isArrowFunction(a) && !ts.isFunctionExpression(a) && isPw(a, local));
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const b = bindingOf(ctx, node, local);
      if (b) local.names.set(node.name.text, b);
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      // Destructuring: from a response, a response value; from a Playwright object, Playwright objects; else unknown.
      const fromResponse = node.initializer.getText().includes(".json()");
      const fromPw = isPw(node.initializer, local);
      const names = (n: ts.BindingName): void => {
        if (ts.isIdentifier(n)) local.names.set(n.text, fromResponse ? { kind: "response" } : fromPw ? { kind: "pw", requester: n.text === "request" } : { kind: "unknown" });
        else for (const e of n.elements) if (!ts.isOmittedExpression(e)) names(e.name);
      };
      names(node.name);
    }
    if (ts.isNewExpression(node) && handsPw(node.arguments)) into.causes.add("address");
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      const root = rootOf(callee);
      const rootBinding = root ? resolve(local, root.text) : undefined;
      if (ts.isPropertyAccessExpression(callee) && name === "goto") seed(node.arguments[0], true, true);
      else if (ts.isPropertyAccessExpression(callee) && VERBS.has(name) && isRequester(callee.expression, local)) seed(node.arguments[0], false, followsRedirects(node.arguments[1]));
      else if (ts.isIdentifier(callee) && name === "fetch" && !lookup(local, "fetch")) seed(node.arguments[0], false, true);
      // `node:http`/`https`: a raw request that never follows a redirect.
      else if (ts.isIdentifier(callee) && rootBinding?.kind === "http" && !rootBinding.module) seed(node.arguments[0], false, false);
      else if (ts.isPropertyAccessExpression(callee) && (name === "request" || name === "get") && rootBinding?.kind === "http" && rootBinding.module) seed(node.arguments[0], false, false);
      else if (ts.isPropertyAccessExpression(callee) && SCRIPTS.has(name)) into.causes.add("script");
      else if (ts.isPropertyAccessExpression(callee) && EVALUATES.has(name)) {
        // `$eval(selector, fn)`: the callback, never the selector.
        const args = name === "$eval" || name === "$$eval" ? node.arguments.slice(1) : [...node.arguments];
        const callback = args.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) ?? args.find((a) => ts.isStringLiteralLike(a)) ?? args.find((a) => ts.isIdentifier(a));
        if (!callback || !readOnlyCallback(callback)) into.causes.add("script");
        // Its callback runs in the browser: nothing in it is a seed.
        for (const a of node.arguments) if (a !== callback) visit(a);
        return;
      } else if (ts.isIdentifier(callee) && SAFE_FUNCTIONS.has(name)) {
        // `expect(page)`: reads it, sends nothing.
      } else if (ts.isIdentifier(callee)) {
        const helper = resolve(local, name);
        if (helper?.kind === "fn") follow(helper.fn, helper.env, node.arguments);
        else if (helper?.kind === "expr" && (ts.isArrowFunction(unwrap(helper.expr)) || ts.isFunctionExpression(unwrap(helper.expr)))) follow(unwrap(helper.expr) as ts.FunctionLikeDeclaration, helper.env, node.arguments);
        else if (helper?.kind === "import" && helper.file) {
          const found = exported(ctx, helper.file, helper.name);
          if (found) follow(found.fn, found.env, node.arguments);
          else if (handsPw(node.arguments)) into.causes.add("address");
        } else if (helper?.kind === "inert") {
          // A fixture's `use(client)`: tests that take it take a request client.
          if (node.arguments[0] && requesterOf(unwrap(node.arguments[0]), local)) into.usesRequester = true;
        } else if (!SAFE_FUNCTIONS.has(name) && handsPw(node.arguments)) into.causes.add("address");
      } else if (rootBinding?.kind === "pw" && ts.isPropertyAccessExpression(callee)) {
        // A method on a Playwright object: positively recognised, or unknown (review A5-1).
        if (!SAFE_METHODS.has(INVOKERS.has(name) ? invokedName(callee.expression, local) : name)) into.causes.add("address");
      } else if (ts.isPropertyAccessExpression(callee) && !(root && SAFE_FUNCTIONS.has(root.text)) && handsPw(node.arguments)) into.causes.add("address");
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

/** A hook's or fixture's callback, inline or by name. */
function callbackOf(args: readonly ts.Expression[], env: Env): { fn: ts.FunctionLikeDeclaration; env: Env } | null {
  for (const a of [...args].reverse()) {
    if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) return { fn: a, env };
    if (ts.isIdentifier(a)) {
      const b = lookup(env, a.text);
      if (b?.kind === "fn") return { fn: b.fn, env: b.env };
      if (b?.kind === "expr" && (ts.isArrowFunction(b.expr) || ts.isFunctionExpression(b.expr))) return { fn: b.expr, env: b.env };
    }
  }
  return null;
}

/** Each fixture function in a `.extend({…})` object: `name: fn` or `name: [fn, { auto }]`. */
function fixturesIn(ctx: Context, arg: ts.Expression, env: Env, into: Collected): void {
  const o = unwrap(arg);
  if (!ts.isObjectLiteralExpression(o)) {
    into.causes.add("address");
    return;
  }
  for (const p of o.properties) {
    let value: ts.Expression | undefined = ts.isPropertyAssignment(p) ? unwrap(p.initializer) : undefined;
    const own: Collected = { seeds: [], causes: new Set() };
    if (ts.isMethodDeclaration(p)) collect(ctx, p.body!, bindFixtureParams(p, env, true, ctx.requesterFixtures), own);
    else {
      if (value && ts.isArrayLiteralExpression(value)) value = value.elements[0] ? unwrap(value.elements[0]) : undefined;
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) collect(ctx, value.body, bindFixtureParams(value, env, true, ctx.requesterFixtures), own);
      else if (value && ts.isIdentifier(value)) {
        const cb = callbackOf([value], env);
        if (cb) collect(ctx, cb.fn.body!, bindFixtureParams(cb.fn, cb.env, true, ctx.requesterFixtures), own);
      }
    }
    if (own.usesRequester && p.name) ctx.requesterFixtures.add(p.name.getText().replace(/^["'`]|["'`]$/g, ""));
    merge(into, own);
  }
}

/** Hooks at a module's top level, and the fixtures of every `.extend` in it. */
function moduleWork(ctx: Context, source: ts.SourceFile, env: Env, into: Collected): void {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "extend") {
      for (const arg of node.arguments) fixturesIn(ctx, arg, env, into);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const callee = statement.expression.expression;
    if (ts.isPropertyAccessExpression(callee) && HOOKS.has(callee.name.text)) {
      const cb = callbackOf(statement.expression.arguments, env);
      if (cb?.fn.body) collect(ctx, cb.fn.body, bindFixtureParams(cb.fn, cb.env), into);
    }
  }
}

/** The seeds of every fixture a spec's `test` comes from: imported modules' `.extend({…})` and top-level hooks, re-exports followed (review A5-10). */
function fixtureSeeds(ctx: Context, spec: string, source: ts.SourceFile, seen = new Set<string>()): Collected {
  const out = emptyCollected();
  for (const statement of source.statements) {
    const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
    if (!specifier) continue;
    const target = ctx.resolver.resolve(spec, specifier);
    if (!target || seen.has(target)) continue;
    seen.add(target);
    const module = sourceOf(ctx, target);
    if (!module) continue;
    moduleWork(ctx, module, moduleEnv(ctx, target, module), out);
    merge(out, fixtureSeeds(ctx, target, module, seen));
  }
  return out;
}

/** What global setup and teardown do: every test's bound holds it. */
function setupSeeds(ctx: Context, files: readonly string[]): Collected {
  const out = emptyCollected();
  for (const file of files) {
    const found = exported(ctx, file, "default");
    if (!found) {
      // A setup the scanner can't read or find a default export in could open anything.
      out.causes.add("address");
      continue;
    }
    if (found.fn.body) collect(ctx, found.fn.body, { names: new Map(), parent: found.env }, out);
  }
  return out;
}

/**
 * A metadata file under an app root's `app/` (not in a `_private` or intercepting `(.)` segment, which Next never
 * serves; robots, manifest and favicon at the app root only, as Next reads them) that the conventions can't place:
 * a route the source graph lacks (Fable check 3).
 */
function metadataFileUnplaced(file: string, appRoots: string[]): boolean {
  const name = path.basename(file);
  if (!isMetadataFile(name)) return false;
  return appRoots.some((root) => {
    const rest = root === "" ? file : file.startsWith(`${root}/`) ? file.slice(root.length + 1) : null;
    const under = rest === null ? null : /^(?:src\/)?app\/(.*)$/.exec(rest);
    if (!under) return false;
    const segments = under[1]!.split("/").slice(0, -1);
    if (segments.some((part) => part.startsWith("_") || /^\(\.+\)/.test(part))) return false;
    if (/^(?:robots|manifest|favicon)\b/.test(name) && segments.length > 0) return false;
    return nextEntry(file, appRoots) === null;
  });
}

/** The not-found record's route under the app roots: `/_not-found` with any `app/` file, else a Pages `/404` page, else `/_error`, else null. */
function notFoundRecordOf(files: readonly string[], appRoots: readonly string[]): string | null {
  const under = (re: RegExp) => appRoots.some((root) => files.some((f) => re.test(root === "" ? f : f.startsWith(`${root}/`) ? f.slice(root.length + 1) : "")));
  if (under(/^(?:src\/)?app\//)) return "/_not-found";
  if (under(/^(?:src\/)?pages\/404\.[cm]?[jt]sx?$/)) return "/404";
  if (under(/^(?:src\/)?pages\/_error\.[cm]?[jt]sx?$/)) return "/_error";
  return null;
}

export function testBounds(input: TestBoundInput): TestBoundResult[] {
  const routes = appGraph(input);
  const files = new Set(input.files);
  const ctx: Context = { files, read: input.read, resolver: new Resolver(files, input.read), parsed: new Map(), mutations: new Map(), modules: new Map(), requesterFixtures: new Set() };
  const results: TestBoundResult[] = [];
  // Files a document can open without a route: `public/`.
  const publicPaths = new Set<string>();
  for (const root of input.appRoots) {
    const prefix = `${root === "" ? "" : `${root}/`}public/`;
    for (const f of input.files) if (f.startsWith(prefix)) publicPaths.add(`/${f.slice(prefix.length)}`);
  }
  // The record Next answers a path no route serves with, as route-closure records it: the App Router's `/_not-found`
  // (always built when `app/` exists), else a Pages `/404` page, else `/_error`; none, the literal path (no record: unbounded).
  const notFound = notFoundRecordOf(input.files, input.appRoots);
  // The mapping may replace only a path the source graph is complete for (Fable re-check B4): a metadata file under an app
  // root the conventions can't place means a route the graph lacks, so every unmatched path keeps its literal form.
  const metadataUnplaced = input.files.some((f) => metadataFileUnplaced(f, input.appRoots));
  const hasExtension = (p: string) => /\.[A-Za-z0-9]+$/.test(p.slice(p.lastIndexOf("/") + 1));
  const shared = setupSeeds(ctx, input.globalSetups ?? []);

  const matching = (p: string) => routes.filter((r) => surfaceMeetsFetched(r.pattern, p));
  const boundOf = (collected: Collected): TestBound => {
    const cause = CAUSE_ORDER.find((c) => collected.causes.has(c));
    if (cause) return { state: "all_routes", cause };
    const bound = new Set<string>();
    const opened = new Set<RouteEdges>();
    const served = new Set<RouteEdges>();
    const redirected = new Set<RouteEdges>();
    const documents: RouteEdges[] = [];
    let unresolved = false;
    /** A request to a path: its routes serve it (their server work runs), and redirects send it on. */
    const request = (requested: string, follow: boolean, browser: boolean, seeded = false): void => {
      // A `/_next/data/<buildId>/<path>.json` request runs that page's data handler: the page's route; one whose page can't be read could be any page's.
      const data = dataRoutePage(requested);
      if (data === null) return void (unresolved = true);
      const p = data ?? requested;
      const hit = matching(p);
      if (hit.length === 0) {
        // A document the test opens that no route serves, unless a public file: what answered it is unknown (review A5-9).
        // An app edge to nowhere is a 404 the app renders, or a prefix variant (`/*+/x`) no route has.
        if (seeded && browser && !publicPaths.has(p)) unresolved = true;
        // A 404 the app renders is the not-found record's (when the app has one); a public file, Next's own path, or a path
        // with a file extension (a generated sitemap entry the graph can't place) is itself: unbounded on the server, never a cut.
        if (!p.startsWith("/*+")) bound.add(notFound === null || metadataUnplaced || publicPaths.has(p) || p.startsWith("/_next/") || hasExtension(p) ? p : notFound);
      }
      for (const r of hit) {
        bound.add(r.pattern);
        if (browser) documents.push(r);
        if (!served.has(r)) {
          served.add(r);
          // A raw read runs the route's server work too: its requests (review A5-5).
          unresolved ||= r.unresolvedRequests;
          for (const target of r.requests) request(target, true, false);
        }
        if (follow && !redirected.has(r)) {
          redirected.add(r);
          unresolved ||= r.unresolvedRedirects;
          for (const target of r.redirects) request(target, true, browser);
        }
      }
    };
    for (const s of collected.seeds) request(s.path, s.follow, s.browser, true);
    // A document's every edge, to a fixed point.
    while (documents.length > 0) {
      const r = documents.pop()!;
      if (opened.has(r)) continue;
      opened.add(r);
      unresolved ||= r.unresolvedLinks || r.unresolvedRedirects;
      for (const target of r.links) request(target, true, true);
      for (const target of r.redirects) request(target, true, true);
    }
    if (unresolved) return { state: "all_routes", cause: "address" };
    return { state: "verified", routes: [...bound].sort() };
  };

  for (const spec of input.specs) {
    const source = sourceOf(ctx, spec);
    if (!source) continue;
    // Each spec's own fixtures decide which names are request clients.
    ctx.requesterFixtures = new Set();
    const fixtures = fixtureSeeds(ctx, spec, source);
    merge(fixtures, shared);
    // `test` is whatever the spec imports under that name, or makes from one with `.extend`.
    const testNames = new Set(["test"]);
    for (const statement of source.statements) {
      const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) if ((el.propertyName ?? el.name).text === "test") testNames.add(el.name.text);
      }
    }
    const fileScope: Scope = { env: { names: new Map(), parent: null }, hooks: emptyCollected(), parent: null };
    bindImports(ctx, spec, source, fileScope.env);
    // A spec-local `const test = base.extend({…})`: its fixtures, and its name, a test (review A5-10).
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const d of statement.declarationList.declarations) {
        const init = d.initializer ? unwrap(d.initializer) : undefined;
        if (ts.isIdentifier(d.name) && init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === "extend" && ts.isIdentifier(init.expression.expression) && testNames.has(init.expression.expression.text)) {
          testNames.add(d.name.text);
        }
      }
    }
    const hooksOf = (scope: Scope | null): Collected => {
      const all = emptyCollected();
      for (let s = scope; s; s = s.parent) merge(all, s.hooks);
      return all;
    };
    const isHook = (statement: ts.Node) =>
      ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) && ts.isPropertyAccessExpression(statement.expression.expression) && HOOKS.has(statement.expression.expression.name.text);
    // Declarations first (hoisting), then hooks, which apply to every test in their scope wherever they sit, then the rest.
    function block(node: ts.Node, scope: Scope): void {
      const statements = ts.isSourceFile(node) || ts.isBlock(node) ? [...node.statements] : null;
      if (!statements) return walk(node, scope);
      hoist(ctx, statements, scope.env);
      for (const statement of statements) if (isHook(statement)) walk(statement, scope);
      for (const statement of statements) if (!isHook(statement)) walk(statement, scope);
    }
    const eachScope = (scope: Scope, declaration: ts.BindingName | undefined, list: { exprs: ts.Expression[]; env: Env } | null): Scope => {
      const inner: Scope = { env: { names: new Map(), parent: scope.env }, hooks: emptyCollected(), parent: scope };
      if (declaration && ts.isIdentifier(declaration)) inner.env.names.set(declaration.text, list ? { kind: "each", exprs: list.exprs, env: list.env } : { kind: "unknown" });
      // `for (const { url, heading } of pages)`: each property, per element (review sol 7).
      else if (declaration && ts.isObjectBindingPattern(declaration)) {
        for (const el of declaration.elements) {
          if (!ts.isIdentifier(el.name)) continue;
          const prop = (el.propertyName ?? el.name).getText();
          inner.env.names.set(el.name.text, list ? { kind: "each", exprs: list.exprs, env: list.env, prop } : { kind: "unknown" });
        }
      } else if (declaration) {
        const names = (n: ts.BindingName): void => {
          if (ts.isIdentifier(n)) inner.env.names.set(n.text, { kind: "unknown" });
          else for (const e of n.elements) if (!ts.isOmittedExpression(e)) names(e.name);
        };
        names(declaration);
      }
      return inner;
    };
    const walk = (node: ts.Node, scope: Scope): void => {
      if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          const b = bindingOf(ctx, d, scope.env);
          if (b && ts.isIdentifier(d.name)) scope.env.names.set(d.name.text, b);
          // A spec-local `.extend({…})`: its fixtures run for every test of this spec.
          const init = d.initializer ? unwrap(d.initializer) : undefined;
          if (init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === "extend") for (const arg of init.arguments) fixturesIn(ctx, arg, scope.env, fixtures);
        }
      }
      if (ts.isFunctionDeclaration(node) && node.name) scope.env.names.set(node.name.text, { kind: "fn", fn: node, env: scope.env });
      // A parameterised case: one test per element of a const list.
      if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
        const list = valuesListOf(node.expression, scope.env);
        // A loop over something not a const list: its values are unknown.
        block(node.statement, eachScope(scope, node.initializer.declarations[0]?.name, list));
        return;
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        // `CASES.forEach((c) => test(…))`
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === "forEach") {
          const fn = node.arguments[0];
          const list = valuesListOf(callee.expression, scope.env);
          if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
            block(fn.body, eachScope(scope, fn.parameters[0]?.name, list));
            return;
          }
        }
        const isDescribe = (ts.isPropertyAccessExpression(callee) && callee.name.text === "describe") || (ts.isPropertyAccessExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === "describe");
        if (isDescribe) {
          const fn = [...node.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as ts.FunctionLikeDeclaration | undefined;
          if (fn?.body) {
            const inner: Scope = { env: { names: new Map(), parent: scope.env }, hooks: emptyCollected(), parent: scope };
            block(fn.body, inner);
            return;
          }
        }
        if (ts.isPropertyAccessExpression(callee) && HOOKS.has(callee.name.text) && ts.isIdentifier(callee.expression) && testNames.has(callee.expression.text)) {
          // Inline or a named callback (review A5-10).
          const cb = callbackOf(node.arguments, scope.env);
          if (cb?.fn.body) collect(ctx, cb.fn.body, bindFixtureParams(cb.fn, cb.env, false, ctx.requesterFixtures), scope.hooks);
          return;
        }
        const call = testCall(node, testNames);
        if (call && call.fn.body) {
          const collected = emptyCollected();
          merge(collected, fixtures);
          merge(collected, hooksOf(scope));
          collect(ctx, call.fn.body, bindFixtureParams(call.fn, scope.env, false, ctx.requesterFixtures), collected);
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

/** The elements of a const array literal, wherever the name was bound; null past the cap (review A5-4). */
function valuesListOf(node: ts.Expression, env: Env): { exprs: ts.Expression[]; env: Env } | null {
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(ts.isSpreadElement) || node.elements.length > MAX_VALUES ? null : { exprs: [...node.elements], env };
  if (ts.isIdentifier(node)) {
    const b = lookup(env, node.text);
    if (b?.kind === "expr") return valuesListOf(b.expr, b.env);
  }
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) return valuesListOf(node.expression, env);
  return null;
}
