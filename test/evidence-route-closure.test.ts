/** Each route's build closure, the outputs it owns, its consumers and what the build admits (PQA-3201 A2). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { fingerprintBuild } from "../src/evidence/fingerprint/rules";
import { routeClosures, type RouteRequests } from "../src/evidence/server/route-closure";
import type { RouteBuild } from "../src/evidence/server/bound-types";
import { BASE, chunk, nextBuild } from "./support/next-build";

const P = "turbopack:///[project]/";

/** The fixture app (Turbopack), plus an API route whose handler is its own chunk, and a webpack-shaped page. */
function build(extra: (files: Map<string, string>) => void = () => {}): Map<string, string> {
  const files = nextBuild({ ...BASE, ssoStatic: true, ssoHeading: "Sign in" });
  const api = chunk([{ source: `${P}src/app/api/items/route.ts`, code: `function GET() {\n  return fetch("/sso");\n}` }], "route.js.map");
  files.set("server/app/api/items/route.js", api.code);
  files.set("server/app/api/items/route.js.map", api.map);
  files.set("server/app/api/items/route.js.nft.json", JSON.stringify({ version: 1, files: ["../../../../../src/lib/db.ts", "../../../../../node_modules/pg/index.js"] }));
  // Webpack: the entry chunk holds the page module itself, and its trace names only the runtime and shared chunks.
  const page = chunk([{ source: "webpack://_N_E/./src/app/w/page.tsx", code: "function WPage() {\n  return 1;\n}" }], "page.js.map", "(self.webpackChunk_N_E = self.webpackChunk_N_E || []).push([[1], {");
  files.set("server/app/w/page.js", page.code);
  files.set("server/app/w/page.js.map", page.map);
  files.set("server/app/w/page.js.nft.json", JSON.stringify({ version: 1, files: ["../../webpack-runtime.js"] }));
  files.set(
    "server/app-paths-manifest.json",
    JSON.stringify({ "/sso/page": "app/sso/page.js", "/api/items/route": "app/api/items/route.js", "/w/page": "app/w/page.js" }),
  );
  // A complete build writes its server config (required by the closure reader).
  files.set("required-server-files.json", JSON.stringify({ version: 1, config: {} }));
  extra(files);
  return files;
}

function closures(files: Map<string, string>, requests?: ReadonlyMap<string, RouteRequests>, budget?: number) {
  const read = (file: string) => files.get(file) ?? null;
  const fingerprint = fingerprintBuild({ files: [...files.keys()], read, sourcePrefix: "" });
  return routeClosures({ files: [...files.keys()], read, sourcePrefix: "", fingerprint, requests, budget });
}

const route = (all: { routes: RouteBuild[] }, id: string) => {
  const found = all.routes.find((r) => r.id === id);
  assert.ok(found, `${id} in ${all.routes.map((r) => r.id).join(", ")}`);
  return found!;
};

test("a Turbopack page's closure holds the sources of the server chunks its trace names, not node_modules", () => {
  const sso = route(closures(build()), "route:/sso");
  assert.ok(sso.closure.includes("file:src/app/sso/page.tsx"), sso.closure.join(", "));
  assert.ok(sso.closure.includes("file:src/app/login/LoginForm.tsx"), "from the ssr chunk its trace names");
  assert.ok(sso.closure.some((id) => id.startsWith("fn:server:src/app/login/LoginForm.tsx")));
  assert.ok(!sso.closure.some((id) => id.includes("node_modules")), sso.closure.join(", "));
  assert.deepEqual(sso.closure, [...sso.closure].sort());
});

test("a webpack page's entry chunk is in its closure although its trace omits it", () => {
  const w = route(closures(build()), "route:/w");
  assert.ok(w.closure.includes("file:src/app/w/page.tsx"), w.closure.join(", "));
  assert.ok(w.closure.some((id) => id.startsWith("fn:server:src/app/w/page.tsx")));
});

test("traced workspace sources are in the closure; traced node_modules aren't", () => {
  const api = route(closures(build()), "route:/api/items");
  assert.ok(api.closure.includes("file:src/lib/db.ts"), api.closure.join(", "));
  assert.ok(api.closure.includes("file:src/app/api/items/route.ts"));
  assert.ok(!api.closure.some((id) => id.includes("node_modules")));
});

test("a route owns its built html, rsc and meta outputs; a prerendered dynamic path's belong to its source route", () => {
  const all = closures(
    build((files) => {
      files.set("server/app/sso.meta", "{}");
      files.set("server/app/items/one.html", "<p>one</p>");
      files.set("server/app/items/[id]/page.js", chunk([{ source: `${P}src/app/items/[id]/page.tsx`, code: "function Item() {}" }], "page.js.map").code);
      files.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/items/[id]/page": "app/items/[id]/page.js" }));
      files.set("prerender-manifest.json", JSON.stringify({ version: 4, routes: { "/sso": {}, "/items/one": { srcRoute: "/items/[id]" } }, dynamicRoutes: {}, preview: {} }));
    }),
  );
  assert.deepEqual(route(all, "route:/sso").outputs, ["out:server/app/sso.html", "out:server/app/sso.meta", "out:server/app/sso.rsc"]);
  assert.deepEqual(route(all, "route:/items/:id").outputs, ["out:server/app/items/one.html"]);
  assert.deepEqual(route(all, "route:/sso").flags, ["prerendered"]);
  assert.deepEqual(route(all, "route:/items/:id").flags, ["prerendered"]);
});

test("a literal own-host request in a route's closure makes it a consumer of the route it meets; a computed one sets opaque", () => {
  const requests = new Map<string, RouteRequests>([["src/app/api/items/route.ts", { paths: ["/sso"], opaque: false }]]);
  const all = closures(build(), requests);
  assert.deepEqual(route(all, "route:/sso").consumers, ["route:/api/items"]);
  assert.deepEqual(route(all, "route:/api/items").consumers, []);
  assert.deepEqual(route(all, "route:/api/items").flags, []);
  const opaque = closures(build(), new Map([["src/app/api/items/route.ts", { paths: [], opaque: true }]]));
  assert.deepEqual(route(opaque, "route:/api/items").flags, ["opaque_dispatch"]);
  assert.ok(!route(opaque, "route:/sso").flags.includes("opaque_dispatch"));
});

test("routes that run the same server action consume each other", () => {
  const all = closures(
    build((files) =>
      files.set("server/server-reference-manifest.json", JSON.stringify({ node: { abc123: { workers: { "app/sso/page": { moduleId: 1 }, "app/w/page": { moduleId: 2 } } } }, edge: {} })),
    ),
  );
  assert.deepEqual(route(all, "route:/sso").consumers, ["route:/w"]);
  assert.deepEqual(route(all, "route:/w").consumers, ["route:/sso"]);
});

test("an intercepting route is never a routes[] record: it is named as unplaced, for the route_unplaced cause", () => {
  const all = closures(build((f) => f.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/(.)photo/[id]/page": "app/(.)photo/[id]/page.js" }))));
  assert.ok(all.routes.every((r) => r.id.startsWith("route:")), all.routes.map((r) => r.id).join(", "));
  assert.deepEqual(all.unplaced, ["server/app/(.)photo/[id]/page.js"]);
  assert.ok(all.admission.includes("route_unplaced"), "the build says so, on a head-only fingerprint too");
  assert.deepEqual(closures(build((f) => f.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js" })))).unplaced, []);
});

test("admission: a plain build admits everything", () => {
  assert.deepEqual(closures(build()).admission, []);
  assert.equal(closures(build()).closureBudgetExceeded, false);
});

test("admission: middleware, proxy, tracing config, unreadable manifests and routing config each set their bit", () => {
  const bit = (extra: (files: Map<string, string>) => void) => closures(build(extra)).admission;
  assert.equal(bit((f) => f.set("server/middleware-manifest.json", JSON.stringify({ version: 3, middleware: { "/": { name: "middleware", files: ["server/middleware.js"] } }, functions: {} }))).includes("middleware"), true);
  assert.equal(bit((f) => f.set("server/middleware-manifest.json", JSON.stringify({ version: 3, middleware: {}, functions: {} }))).includes("middleware"), false);
  assert.equal(bit((f) => f.set("server/middleware-manifest.json", JSON.stringify({ version: 3, middleware: { "/": { name: "proxy", files: ["server/proxy.js"] } }, functions: {} }))).includes("proxy"), true);
  assert.equal(bit((f) => f.set("required-server-files.json", JSON.stringify({ config: { outputFileTracingIncludes: { "/api/*": ["./data/**"] } } }))).includes("tracing_config"), true);
  assert.equal(bit((f) => f.set("required-server-files.json", JSON.stringify({ config: { outputFileTracingExcludes: {}, outputFileTracingIncludes: {} } }))).includes("tracing_config"), false);
  assert.equal(bit((f) => f.set("server/app-paths-manifest.json", "{not json")).includes("manifests_unreadable"), true);
  assert.equal(bit((f) => f.set("server/app/sso/page.js.nft.json", "{not json")).includes("manifests_unreadable"), true);
  assert.equal(bit((f) => f.set("routes-manifest.json", JSON.stringify({ version: 3, basePath: "/docs", rewrites: [] }))).includes("routing_config"), true);
  assert.equal(bit((f) => f.set("routes-manifest.json", JSON.stringify({ version: 3, basePath: "", rewrites: { beforeFiles: [{ source: "/a", destination: "/b" }], afterFiles: [], fallback: [] } }))).includes("routing_config"), true);
  assert.equal(bit((f) => f.set("routes-manifest.json", JSON.stringify({ version: 3, basePath: "", rewrites: [], i18n: { locales: ["en", "fr"], defaultLocale: "en" } }))).includes("routing_config"), true);
});

test("a closure over its budget says so and gives no closures: admission bit 7, closure_over_budget (BUILD-PLAN §10)", () => {
  const all = closures(build(), undefined, 3);
  assert.equal(all.closureBudgetExceeded, true);
  assert.deepEqual(all.routes, []);
  assert.deepEqual(all.admission, ["closure_over_budget"]);
});

test("read from a .next on disk, the closures are the same as from its files", () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const files = build();
  const dir = mkdtempSync(nodePath.join(require("node:os").tmpdir(), "peeps-next-"));
  for (const [file, text] of files) {
    mkdirSync(nodePath.dirname(nodePath.join(dir, file)), { recursive: true });
    writeFileSync(nodePath.join(dir, file), text);
  }
  const { fingerprintNextDir, routeClosuresOfNextDir } = require("../src/evidence/fingerprint/read-build") as typeof import("../src/evidence/fingerprint/read-build");
  assert.deepEqual(routeClosuresOfNextDir(dir, "", fingerprintNextDir(dir, "")), closures(files));
});

test("a dependency bundled into a route's chunk is not in its closure; Next's template copy for that route is", () => {
  const all = closures(
    build((files) => {
      const page = chunk(
        [
          { source: "webpack://_N_E/./src/app/w/page.tsx", code: "function WPage() {\n  return 1;\n}" },
          { source: "webpack://_N_E/./node_modules/left-pad/index.js", code: "function leftPad() {\n  return 2;\n}" },
          { source: "webpack://_N_E/./node_modules/next/dist/esm/build/templates/app-page.js?page=/w/page", code: "function handler() {\n  return 3;\n}" },
        ],
        "page.js.map",
        "(self.webpackChunk_N_E = self.webpackChunk_N_E || []).push([[1], {",
      );
      files.set("server/app/w/page.js", page.code);
      files.set("server/app/w/page.js.map", page.map);
    }),
  );
  const w = route(all, "route:/w");
  assert.ok(!w.closure.some((id) => id.includes("left-pad")), w.closure.join(", "));
  assert.ok(w.closure.some((id) => id.includes("build/templates/app-page.js")), w.closure.join(", "));
  assert.ok(w.closure.includes("file:src/app/w/page.tsx"));
});

test("the client chunks and stylesheets a client reference manifest names are in the closure, with or without /_next/", () => {
  for (const prefix of ["/_next/", "", "7:"]) {
    const all = closures(
      build((files) => files.set("server/app/sso/page_client-reference-manifest.js", `globalThis.__RSC_MANIFEST["/sso/page"] = {"entryCSSFiles":{"x":[{"path":"${prefix}static/chunks/${BASE.hash}c3.css"}]}};`)),
    );
    assert.ok(route(all, "route:/sso").closure.includes("file:src/app/globals.css"), prefix);
  }
});

test("requestsIn: a source's literal requests are paths, from the server or a client; one it can't read is opaque", () => {
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  assert.deepEqual(requestsIn("a.ts", `export async function GET() { await fetch("/api/items?x=1"); return fetch(\`/c/\${id}/edit\`); }`), { paths: ["/api/items", "/c/*+/edit"], opaque: false });
  assert.deepEqual(requestsIn("b.tsx", `"use client";\nexport function B() { axios.post("/api/save"); }`), { paths: ["/api/save"], opaque: false });
  assert.deepEqual(requestsIn("c.ts", `export function C(url: string) { return fetch(url); }`), { paths: [], opaque: true });
  // A `.get` on something not proven a client is no request, as the reach reads it.
  assert.deepEqual(requestsIn("d.ts", `const m = new Map(); m.get(key);`), { paths: [], opaque: false });
  assert.deepEqual(requestsIn("e.ts", `export const x = 1;`), { paths: [], opaque: false });
});

test("a build whose middleware or proxy refuses route mode writes no closures, only its admission", () => {
  for (const name of ["middleware", "proxy"]) {
    const all = closures(build((f) => f.set("server/middleware-manifest.json", JSON.stringify({ version: 3, middleware: { "/": { name, files: [`server/${name}.js`] } }, functions: {} }))));
    assert.deepEqual([all.routes, all.admission], [[], [name]]);
  }
});

/**
 * Next 16 on Node writes a proxy (or Node middleware) as `server/middleware.js` loading its
 * chunks, with an empty middleware manifest: the shape of Peeps' own build with `src/proxy.ts`
 * (2026-12-01, next 16.4.3, Turbopack).
 */
function nodeProxy(source: string) {
  return (files: Map<string, string>) => {
    const proxy = chunk([{ source: `${P}${source}`, code: "function proxy(request) {\n  return request;\n}" }], "proxy-chunk.js.map");
    files.set("server/chunks/[root-of-the-server]__proxy._.js", proxy.code);
    files.set("server/chunks/[root-of-the-server]__proxy._.js.map", proxy.map);
    files.set("server/middleware.js", `var R=require("./chunks/[turbopack]_runtime.js")("server/middleware.js")\nR.c("server/chunks/[root-of-the-server]__proxy._.js")\nR.m(489997)\nmodule.exports=R.m(489997).exports\n`);
    files.set("server/middleware-manifest.json", JSON.stringify({ version: 3, middleware: {}, sortedMiddleware: [], functions: {} }));
    files.set("server/functions-config-manifest.json", JSON.stringify({ version: 1, functions: { "/_middleware": { runtime: "nodejs", matchers: [{ regexp: "^/.*$", originalSource: "/:path*" }] } } }));
  };
}

test("Next 16's Node proxy, an empty middleware manifest beside server/middleware.js, is a proxy; a Node middleware.ts is middleware", () => {
  assert.deepEqual(closures(build(nodeProxy("src/proxy.ts"))).admission, ["proxy"]);
  assert.deepEqual(closures(build(nodeProxy("proxy.ts"))).admission, ["proxy"]);
  assert.deepEqual(closures(build(nodeProxy("src/middleware.ts"))).admission, ["middleware"]);
  assert.deepEqual(closures(build(nodeProxy("src/proxy.ts"))).routes, []);
});

test("functions-config-manifest's /_middleware alone says a Node handler runs before every route, even with its entry unreadable", () => {
  const all = closures(build((f) => f.set("server/functions-config-manifest.json", JSON.stringify({ version: 1, functions: { "/_middleware": { runtime: "nodejs" }, "/api/x": { maxDuration: 60 } } }))));
  assert.deepEqual([all.routes, all.admission], [[], ["middleware"]]);
});

// All_routes precision (ii): the handlers any request can end on (not-found, global-error, the
// Pages error page) are route records, so their stores can be read; the Pages wrappers and a
// static 404/500 run no handler of the app's own and stay out.
test("Next's handlers are route records (/_not-found, /_global-error, /_error), its wrappers and static error pages aren't; a routable _ folder (app/%5Fbench) is its literal route", () => {
  const handler = (f: Map<string, string>, file: string, source: string) => {
    const built = chunk([{ source, code: "function Handler() {\n  return 1;\n}" }], "h.js.map");
    f.set(`server/${file}`, built.code);
    f.set(`server/${file}.map`, built.map);
    f.set(`server/${file}.nft.json`, JSON.stringify({ version: 1, files: [] }));
  };
  const all = closures(
    build((f) => {
      f.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/_not-found/page": "app/_not-found/page.js", "/_global-error/page": "app/_global-error/page.js", "/_bench/page": "app/_bench/page.js" }));
      f.set("server/pages-manifest.json", JSON.stringify({ "/_app": "pages/_app.js", "/_error": "pages/_error.js", "/_document": "pages/_document.js", "/404": "pages/404.html", "/500": "pages/500.html" }));
      handler(f, "app/_not-found/page.js", `${P}src/app/not-found.tsx`);
      handler(f, "app/_global-error/page.js", `${P}src/app/global-error.tsx`);
      handler(f, "pages/_error.js", `${P}src/pages/_error.tsx`);
      handler(f, "app/_bench/page.js", `${P}src/app/%5Fbench/page.tsx`);
    }),
  );
  assert.deepEqual(all.unplaced, []);
  assert.deepEqual(all.admission, []);
  assert.deepEqual(all.routes.map((r) => r.id), ["route:/_bench", "route:/_error", "route:/_global-error", "route:/_not-found", "route:/sso"]);
  assert.ok(route(all, "route:/_not-found").closure.includes("file:src/app/not-found.tsx"), route(all, "route:/_not-found").closure.join(", "));
});

// Fable final review B2: a target no route or public file serves is answered by Next's not-found
// handler, so the edge goes there; with no such record the route is opaque, never nothing.
test("a request or navigation to a path no route or public file serves is an edge to the not-found record (/_not-found, else a Pages /404 or /_error); with none the route is opaque; a public file or /_next is neither", () => {
  const handler = (f: Map<string, string>, file: string, source: string) => {
    const built = chunk([{ source, code: "function Handler() {\n  return 1;\n}" }], "h.js.map");
    f.set(`server/${file}`, built.code);
    f.set(`server/${file}.map`, built.map);
    f.set(`server/${file}.nft.json`, JSON.stringify({ version: 1, files: [] }));
  };
  const withRequests = (files: Map<string, string>, requests: RouteRequests) => {
    const read = (file: string) => files.get(file) ?? null;
    const fingerprint = fingerprintBuild({ files: [...files.keys()], read, sourcePrefix: "" });
    return routeClosures({ files: [...files.keys()], read, sourcePrefix: "", fingerprint, requests: new Map([["src/app/api/items/route.ts", requests]]), publicFiles: [{ path: "/robots.txt", file: "public/robots.txt" }] });
  };
  const dangling: RouteRequests = { paths: ["/api/missing", "/c/*+/edit"], navigations: ["/missing"], opaque: false };
  const appNotFound = (f: Map<string, string>) => {
    f.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/api/items/route": "app/api/items/route.js", "/w/page": "app/w/page.js", "/_not-found/page": "app/_not-found/page.js" }));
    handler(f, "app/_not-found/page.js", `${P}src/app/not-found.tsx`);
  };
  const app = withRequests(build(appNotFound), dangling);
  assert.deepEqual(route(app, "route:/api/items").navigates, ["route:/_not-found"]);
  assert.deepEqual(route(app, "route:/_not-found").consumers, ["route:/api/items"]);
  assert.deepEqual(route(app, "route:/api/items").flags, [], "the target is known, so nothing is opaque");
  assert.deepEqual(route(app, "route:/sso").consumers, []);
  // No not-found record: the route whose target is unknown is opaque.
  const none = withRequests(build(), dangling);
  assert.deepEqual(route(none, "route:/api/items").flags, ["opaque_dispatch"]);
  assert.deepEqual(route(none, "route:/api/items").navigates, []);
  assert.deepEqual(withRequests(build(), { paths: [], navigations: ["/missing"], opaque: false }).routes.find((r) => r.id === "route:/api/items")!.flags, ["opaque_dispatch"], "a navigation alone");
  // A public file no route claims, Next's own /_next, and a route the build has: served, so no edge and nothing opaque.
  const benign = withRequests(build(appNotFound), { paths: ["/robots.txt", "/_next/image", "/sso"], navigations: ["/robots.txt", "/_next/static/chunks/x.js"], opaque: false });
  assert.deepEqual(route(benign, "route:/api/items").flags, []);
  assert.deepEqual(route(benign, "route:/api/items").navigates, []);
  assert.deepEqual(route(benign, "route:/_not-found").consumers, []);
  assert.deepEqual(route(benign, "route:/sso").consumers, ["route:/api/items"]);
  // A relative target resolves against the route's own path first (A5): one no route serves reaches the not-found record too.
  const relative = withRequests(build(appNotFound), { paths: [], navigations: [], relative: ["missing", "../robots.txt", "../sso"], opaque: false });
  assert.deepEqual(route(relative, "route:/api/items").navigates, ["route:/_not-found", "route:/sso"]);
  assert.deepEqual(route(relative, "route:/api/items").flags, []);
  assert.deepEqual(route(withRequests(build(), { paths: [], navigations: [], relative: ["missing"], opaque: false }), "route:/api/items").flags, ["opaque_dispatch"]);
  // Pages Router: a `/404` page with code is the app's not-found; else `/_error`.
  const pages = (manifest: Record<string, string>) =>
    build((f) => {
      f.set("server/pages-manifest.json", JSON.stringify(manifest));
      for (const [key, file] of Object.entries(manifest)) if (file.endsWith(".js")) handler(f, file, `${P}src/pages${key}.tsx`);
    });
  const with404 = withRequests(pages({ "/_app": "pages/_app.js", "/_error": "pages/_error.js", "/404": "pages/404.js" }), dangling);
  assert.deepEqual(route(with404, "route:/api/items").navigates, ["route:/404"]);
  assert.deepEqual(route(with404, "route:/404").consumers, ["route:/api/items"]);
  const withError = withRequests(pages({ "/_app": "pages/_app.js", "/_error": "pages/_error.js", "/404": "pages/404.html" }), dangling);
  assert.deepEqual(route(withError, "route:/api/items").navigates, ["route:/_error"]);
  assert.deepEqual(route(withError, "route:/_error").consumers, ["route:/api/items"]);
  assert.deepEqual(route(withError, "route:/api/items").flags, []);
  // A `/_next/data/<buildId>/<path>.json` request runs the page's data handler (Pages Router getServerSideProps/getStaticProps):
  // it is a request to that page, `index.json` the root; one whose page can't be read is opaque. Other `/_next/*` is Next's own.
  const data = withRequests(build(appNotFound), { paths: ["/_next/data/abc123/sso.json", "/_next/data/*+/w.json", "/_next/data/*+/index.json", "/_next/static/chunks/x.js"], navigations: [], opaque: false });
  assert.deepEqual(route(data, "route:/sso").consumers, ["route:/api/items"]);
  assert.deepEqual(route(data, "route:/w").consumers, ["route:/api/items"]);
  assert.deepEqual(route(data, "route:/_not-found").consumers, ["route:/api/items"], "no root page: its data request is a 404");
  assert.deepEqual(route(data, "route:/api/items").flags, []);
  assert.deepEqual(route(withRequests(build(), { paths: ["/_next/data/*+"], navigations: [], opaque: false }), "route:/api/items").flags, ["opaque_dispatch"], "a data request whose page isn't read");
  assert.deepEqual(route(withRequests(build(), { paths: ["/_next/data/abc123/sso"], navigations: [], opaque: false }), "route:/api/items").flags, ["opaque_dispatch"], "not .json: not the shape");
  // Fable re-check B4: a dangling path whose last segment has a file extension may be a metadata route the records lack (a
  // sitemap's generated `/sitemap/0.xml`): not a 404 to assume, so the route is opaque even with a not-found record.
  const ext = withRequests(build(appNotFound), { paths: ["/sitemap/0.xml"], navigations: ["/report.csv"], opaque: false });
  assert.deepEqual(route(ext, "route:/api/items").flags, ["opaque_dispatch"]);
  assert.deepEqual(route(ext, "route:/_not-found").consumers, []);
  assert.deepEqual(route(ext, "route:/api/items").navigates, []);
});


test("under a proxy no closure is read at all: a route's unreadable trace isn't even opened (fingerprint budget)", () => {
  let traces = 0;
  const files = build(nodeProxy("src/proxy.ts"));
  const read = (file: string) => (file.endsWith(".nft.json") && traces++, files.get(file) ?? null);
  const fingerprint = fingerprintBuild({ files: [...files.keys()], read: (f) => files.get(f) ?? null, sourcePrefix: "" });
  const all = routeClosures({ files: [...files.keys()], read, sourcePrefix: "", fingerprint });
  assert.deepEqual([all.routes, all.admission, traces], [[], ["proxy"], 0]);
});

test("the closure budget counts distinct ids plus each route's set references, not ids once per route", () => {
  // Three routes; the whole build holds few distinct ids, so a budget of distinct + references fits where a per-route sum wouldn't.
  const all = closures(build());
  const perRoute = all.routes.reduce((n, r) => n + r.closure.length, 0);
  const { closureSetsOf } = require("../src/evidence/server/closure-sets") as typeof import("../src/evidence/server/closure-sets");
  const { sets, byRoute } = closureSetsOf(all.routes.map((r) => r.closure));
  const measure = sets.reduce((n, s) => n + s.length, 0) + byRoute.reduce((n, r) => n + r.length, 0);
  assert.equal(closures(build(), undefined, measure).closureBudgetExceeded, false);
  assert.equal(closures(build(), undefined, measure - 1).closureBudgetExceeded, true);
  assert.ok(measure <= perRoute + all.routes.length);
});

test("a consumer whose request folds to *+ still consumes the deeper route it may reach (A3)", () => {
  const requests = new Map<string, RouteRequests>([["src/app/api/items/route.ts", { paths: ["/w/*+"], opaque: false }]]);
  const all = closures(build((f) => f.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/api/items/route": "app/api/items/route.js", "/w/page": "app/w/page.js", "/w/deep/er/page": "app/w/deep/er/page.js" }))), requests);
  assert.deepEqual(route(all, "route:/w/deep/er").consumers, ["route:/api/items"]);
  assert.deepEqual(route(all, "route:/w").consumers, [], "*+ needs a segment");
});

// ---- review fixes (sol, opus on A2) ----

test("a page and its parallel @slot entries normalise to one route: every entry's closure is that route's (sol P1-2, opus #3a)", () => {
  const all = closures(
    build((files) => {
      const slot = chunk([{ source: `${P}src/app/sso/@panel/page.tsx`, code: "function Panel() {\n  return 1;\n}" }], "slot.js.map");
      files.set("server/app/sso/@panel/page.js", slot.code);
      files.set("server/app/sso/@panel/page.js.map", slot.map);
      files.set("server/app/sso/@panel/page.js.nft.json", JSON.stringify({ version: 1, files: [] }));
      files.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/sso/@panel/page": "app/sso/@panel/page.js" }));
    }),
  );
  const sso = route(all, "route:/sso");
  assert.ok(sso.closure.includes("file:src/app/sso/page.tsx") && sso.closure.includes("file:src/app/sso/@panel/page.tsx"), sso.closure.join(", "));
  assert.equal(all.routes.filter((r) => r.id === "route:/sso").length, 1);
});

test("incomplete build metadata refuses as manifests_unreadable, never an admitted empty closure (sol P1-3, opus #5)", () => {
  const bit = (extra: (files: Map<string, string>) => void) => closures(build(extra)).admission.includes("manifests_unreadable");
  assert.equal(bit(() => {}), false);
  assert.equal(bit((f) => f.set("server/app/sso/page.js.nft.json", JSON.stringify({}))), true, "a trace with no files list");
  assert.equal(bit((f) => f.delete("server/app/w/page.js.nft.json")), true, "a route with no trace");
  assert.equal(bit((f) => (f.delete("server/app/w/page.js"), f.delete("server/app/w/page.js.map"))), true, "an entry the fingerprint never indexed");
  for (const required of ["routes-manifest.json", "required-server-files.json", "prerender-manifest.json"]) assert.equal(bit((f) => f.delete(required)), true, required);
  assert.equal(bit((f) => f.set("server/app-paths-manifest.json", JSON.stringify(["not", "a", "map"]))), true, "a manifest of the wrong shape");
});

test("a Pages Router page Next made static (pages/about.html) is placed by its URL, not unplaced (sol P2-8, opus #2)", () => {
  const all = closures(
    build((f) => {
      f.set("server/pages-manifest.json", JSON.stringify({ "/about": "pages/about.html", "/_app": "pages/_app.js" }));
      f.set("server/pages/about.html", "<p>about</p>");
    }),
  );
  assert.deepEqual(all.unplaced, []);
  assert.ok(!all.admission.includes("route_unplaced"));
  assert.deepEqual(route(all, "route:/about").outputs, ["out:server/pages/about.html"]);
});

test("a chunk a client chunk loads later (import(), next/dynamic) is in the closure too (opus #3b)", () => {
  const all = closures(
    build((files) => {
      const lazy = chunk([{ source: `${P}src/components/Lazy.tsx`, code: "function Lazy() {\n  return 2;\n}" }], `${BASE.hash}lazy.js.map`);
      files.set(`static/chunks/${BASE.hash}lazy.js`, lazy.code);
      files.set(`static/chunks/${BASE.hash}lazy.js.map`, lazy.map);
      // The client chunk the route's manifest names loads the lazy one by its path.
      files.set(`static/chunks/${BASE.hash}c1.js`, `${files.get(`static/chunks/${BASE.hash}c1.js`)}\n__turbopack_load__("/_next/static/chunks/${BASE.hash}lazy.js");`);
    }),
  );
  assert.ok(route(all, "route:/sso").closure.includes("file:src/components/Lazy.tsx"), route(all, "route:/sso").closure.join(", "));
});

test("consumer edges come from each source's own requests, read once per source, server and client alike (sol P1-1, P2-10)", () => {
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  const sources: Record<string, string> = { "src/app/api/items/route.ts": 'export async function GET() { return fetch("/sso"); }' };
  const seen: string[] = [];
  const files = build();
  const read = (file: string) => files.get(file) ?? null;
  const fingerprint = fingerprintBuild({ files: [...files.keys()], read, sourcePrefix: "" });
  const all = routeClosures({
    files: [...files.keys()],
    read,
    sourcePrefix: "",
    fingerprint,
    requestsFor: (source, server) => {
      seen.push(`${source}:${server}`);
      const text = sources[source];
      return text === undefined ? undefined : requestsIn(source, text);
    },
  });
  assert.deepEqual(route(all, "route:/sso").consumers, ["route:/api/items"]);
  assert.equal(new Set(seen).size, seen.length, "each source asked once per route at most, never per target");
  assert.ok(seen.includes("src/app/api/items/route.ts:true"));
});

test("the closure budget counts a heavily shared closure factored, far below its expanded size (sol P2-10)", () => {
  const shared = (files: Map<string, string>) => {
    const manifest: Record<string, string> = {};
    for (let i = 0; i < 20; i++) {
      const page = chunk([{ source: `${P}src/app/p${i}/page.tsx`, code: `function P${i}() {\n  return ${i};\n}` }], `p${i}.js.map`);
      files.set(`server/app/p${i}/page.js`, page.code);
      files.set(`server/app/p${i}/page.js.map`, page.map);
      files.set(`server/app/p${i}/page.js.nft.json`, JSON.stringify({ version: 1, files: [`../../chunks/ssr/${BASE.hash}s1.js`] }));
      manifest[`/p${i}/page`] = `app/p${i}/page.js`;
    }
    files.set("server/app-paths-manifest.json", JSON.stringify(manifest));
  };
  const all = closures(build(shared));
  const expanded = all.routes.reduce((n, r) => n + r.closure.length, 0);
  const { closureSetsOf } = require("../src/evidence/server/closure-sets") as typeof import("../src/evidence/server/closure-sets");
  const { sets, byRoute } = closureSetsOf(all.routes.map((r) => r.closure));
  const factored = sets.reduce((n, s) => n + s.length, 0) + byRoute.reduce((n, r) => n + r.length, 0);
  assert.ok(expanded > 2 * factored, `${expanded} vs ${factored}`);
  assert.equal(closures(build(shared), undefined, factored).closureBudgetExceeded, false);
  assert.equal(closures(build(shared), undefined, factored - 1).closureBudgetExceeded, true);
});

test("requestsIn: a client a factory makes (axios.create), here or imported from another module, requests like the factory's own (sol P1-1)", () => {
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  assert.deepEqual(requestsIn("a.ts", `const api = axios.create({ baseURL: "/" });\nexport const load = () => api.get("/api/items");`), { paths: ["/api/items"], opaque: false });
  assert.deepEqual(requestsIn("b.ts", `const api = axios.create();\nexport const load = (u) => api.post(u);`), { paths: [], opaque: true });
  assert.deepEqual(requestsIn("c.ts", `import { api } from "./client";\nexport const load = (u) => api.get(u);`, new Set(["api"])), { paths: [], opaque: true });
  assert.deepEqual(requestsIn("d.ts", `import { api } from "./client";\nexport const load = () => api.get("/c/x");`, new Set(["api"])), { paths: ["/c/x"], opaque: false });
  // Not a client: a Map's get stays no request.
  assert.deepEqual(requestsIn("e.ts", `const m = new Map();\nexport const f = (k) => m.get(k);`), { paths: [], opaque: false });
});

test("Peeps' own Next 16.4.3 build (src/proxy.ts): its real server/middleware.js and empty middleware manifest read as a proxy (review opus #5)", () => {
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const dir = require("node:path").join(__dirname, "fixtures/next16-proxy");
  const middleware = readFileSync(`${dir}/middleware.js`, "utf8");
  const sources = JSON.parse(readFileSync(`${dir}/chunk-sources.json`, "utf8")) as string[];
  const all = closures(
    build((files) => {
      files.set("server/middleware.js", middleware);
      files.set("server/middleware-manifest.json", readFileSync(`${dir}/middleware-manifest.json`, "utf8"));
      // The chunk middleware.js loads, with its map's real sources (the code is a stand-in).
      const name = /R\.c\("server\/chunks\/(\[root-of-the-server\][^"]+)"\)/.exec(middleware)![1]!;
      const root = chunk(sources.map((source, i) => ({ source, code: `function m${i}() {\n  return ${i};\n}` })), `${name}.map`);
      files.set(`server/chunks/${name}`, root.code);
      files.set(`server/chunks/${name}.map`, root.map);
    }),
  );
  assert.deepEqual([all.routes, all.admission], [[], ["proxy"]]);
});

/** A .next and a repository on disk: every real closure source written, generated module ids left as they are. */
function onDisk(files: Map<string, string>, skip: (source: string) => boolean) {
  const { mkdtempSync, mkdirSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const repo = mkdtempSync(nodePath.join(require("node:os").tmpdir(), "peeps-repo-"));
  const next = nodePath.join(repo, ".next");
  for (const [file, text] of files) {
    mkdirSync(nodePath.dirname(nodePath.join(next, file)), { recursive: true });
    writeFileSync(nodePath.join(next, file), text);
  }
  for (const id of new Set(closures(files).routes.flatMap((r) => r.closure))) {
    if (!id.startsWith("file:")) continue;
    const source = id.slice("file:".length);
    if (skip(source)) continue;
    mkdirSync(nodePath.dirname(nodePath.join(repo, source)), { recursive: true });
    writeFileSync(nodePath.join(repo, source), "export const x = 1;\n");
  }
  return { repo, next };
}

test("generated module ids (templates with ?/#, node_modules/next/src, Turbopack's client proxy, a route-entry) are no repository files and never make a route opaque (Fable A2 blocking 1)", () => {
  const { enrichNextDir } = require("../src/evidence/enrich") as typeof import("../src/evidence/enrich");
  const { fingerprintNextDir } = require("../src/evidence/fingerprint/read-build") as typeof import("../src/evidence/fingerprint/read-build");
  const { unfactor } = require("../src/evidence/enrich-wire") as typeof import("../src/evidence/enrich-wire");
  const files = build((f) => {
    const page = chunk(
      [
        { source: "webpack://_N_E/./src/app/w/page.tsx", code: "function WPage() {\n  return 1;\n}" },
        { source: "webpack://_N_E/./node_modules/next/dist/esm/build/templates/app-page.js?page=/w/page#server/app/w/page.js", code: "function handler() {\n  return 3;\n}" },
        { source: "webpack://_N_E/./node_modules/next/src/build/templates/app-page-runtime.ts", code: "function runtime() {\n  return 4;\n}" },
        { source: "webpack://_N_E/./src/app/w/Button.tsx/__nextjs-internal-proxy.mjs", code: "function proxy() {\n  return 5;\n}" },
        { source: "webpack://_N_E/./src/app/favicon.ico--route-entry.js", code: "function icon() {\n  return 6;\n}" },
      ],
      "page.js.map",
      "(self.webpackChunk_N_E = self.webpackChunk_N_E || []).push([[1], {",
    );
    f.set("server/app/w/page.js", page.code);
    f.set("server/app/w/page.js.map", page.map);
  });
  const generated = (source: string) => /node_modules\/|[?#]|__nextjs-internal-proxy\.mjs$|--route-entry\.js$/.test(source);
  const w = route(closures(files), "route:/w");
  for (const shape of ["?page=", "next/src/build/templates", "__nextjs-internal-proxy.mjs", "--route-entry.js"]) assert.ok(w.closure.some((id) => id.includes(shape)), `${shape} in ${w.closure.join(", ")}`);
  const { repo, next } = onDisk(files, generated);
  const enriched = unfactor(enrichNextDir(next, "", fingerprintNextDir(next, ""), repo).closures);
  assert.deepEqual(enriched.routes.filter((r) => r.flags.includes("opaque_dispatch")).map((r) => r.id), []);
  // Any other source whose read fails stays opaque: the change can only widen.
  const missing = onDisk(files, (source) => generated(source) || source === "src/app/w/page.tsx");
  const opaque = unfactor(enrichNextDir(missing.next, "", fingerprintNextDir(missing.next, ""), missing.repo).closures);
  assert.deepEqual(opaque.routes.filter((r) => r.flags.includes("opaque_dispatch")).map((r) => r.id), ["route:/w"]);
});

test("a Pages Router 404 or 500 with data fetching (pages/404.js) is a route with a record, not Next's own; a static one (.html) stays Next's (Fable A2 #3)", () => {
  const all = closures(
    build((f) => {
      f.set("server/pages-manifest.json", JSON.stringify({ "/_app": "pages/_app.js", "/404": "pages/404.js", "/500": "pages/500.html" }));
      const page = chunk([{ source: "webpack://_N_E/./src/pages/404.tsx", code: "function NotFound() {\n  return 1;\n}" }], "404.js.map", "(self.webpackChunk_N_E = self.webpackChunk_N_E || []).push([[1], {");
      f.set("server/pages/404.js", page.code);
      f.set("server/pages/404.js.map", page.map);
      f.set("server/pages/404.js.nft.json", JSON.stringify({ version: 1, files: [] }));
    }),
  );
  assert.ok(route(all, "route:/404").closure.includes("file:src/pages/404.tsx"), route(all, "route:/404").closure.join(", "));
  assert.ok(!all.routes.some((r) => r.id === "route:/500"));
  assert.deepEqual(all.unplaced, []);
});

test("a traced workspace file outside the app directory keeps its repository path; one escaping the repository is left out (Fable A2 #4)", () => {
  const files = build((f) => {
    f.set("server/app/api/items/route.js.nft.json", JSON.stringify({ version: 1, files: ["../../../../../src/lib/db.ts", "../../../../../../../packages/ui/x.json", "../../../../../../../../outside.ts"] }));
  });
  const read = (file: string) => files.get(file) ?? null;
  const fingerprint = fingerprintBuild({ files: [...files.keys()], read, sourcePrefix: "apps/web" });
  const api = route(routeClosures({ files: [...files.keys()], read, sourcePrefix: "apps/web", fingerprint }), "route:/api/items");
  assert.ok(api.closure.includes("file:apps/web/src/lib/db.ts"), api.closure.join(", "));
  assert.ok(api.closure.includes("file:packages/ui/x.json"), api.closure.join(", "));
  assert.ok(!api.closure.some((id) => id.includes("outside.ts") || id.includes("..")), api.closure.join(", "));
});

test("the committed dist/reach.js answers kind enrich as the job drives it: fingerprint, then enrichment over the fingerprint file (Fable A2 #14)", async () => {
  const nodePath = require("node:path") as typeof import("node:path");
  const { writeFileSync } = require("node:fs") as typeof import("node:fs");
  const { runBundled } = require("../src/reach/process") as typeof import("../src/reach/process");
  const { toWire, fromWire } = require("../src/evidence/fingerprint/wire") as typeof import("../src/evidence/fingerprint/wire");
  const { enrichNextDir } = require("../src/evidence/enrich") as typeof import("../src/evidence/enrich");
  const files = build();
  const { repo, next } = onDisk(files, (source) => /node_modules\//.test(source));
  const scanner = nodePath.join(__dirname, "../dist/reach.js");
  const wire = await runBundled<import("../src/evidence/fingerprint/wire").WireFingerprint>(scanner, { kind: "fingerprint", root: next, nextDir: next, sourcePrefix: "" }, 60_000);
  assert.ok(wire && wire !== "timeout");
  const fingerprintFile = nodePath.join(repo, "fingerprint.json");
  writeFileSync(fingerprintFile, JSON.stringify(wire));
  const answer = await runBundled<import("../src/evidence/enrich-wire").Enrichment>(scanner, { kind: "enrich", root: next, nextDir: next, sourcePrefix: "", fingerprintFile, repoRoot: repo }, 60_000);
  assert.ok(answer && answer !== "timeout");
  const inProcess = enrichNextDir(next, "", fromWire(JSON.parse(JSON.stringify(toWire(fromWire(wire))))), repo);
  // Timings differ run to run, whatever parts the enrichment carries (A11 adds route states and their `statesMs`).
  const untimed = (e: object) => ({ ...e, ms: 0, ...("statesMs" in e ? { statesMs: 0 } : {}) });
  // The scanner's process lists the repository, so it reads each route's state (A9, A10); this
  // in-process call lists nothing, so it reads none. The rest is the same.
  const { states, statesMs: _statesMs, ...rest } = answer as typeof answer & { states?: unknown; statesMs?: unknown };
  assert.ok(Array.isArray(states), "the scanner reads route states");
  const { states: _none, statesMs: _noMs, ...local } = inProcess as typeof inProcess & { states?: unknown; statesMs?: unknown };
  assert.deepEqual(untimed(rest), JSON.parse(JSON.stringify(untimed(local))));
  assert.ok(answer.closures.routes.length >= 3);
});

test("a client chunk shared by many routes is read once, not once per route (Fable A2 #10)", () => {
  const files = build((f) => f.set("server/app/w/page_client-reference-manifest.js", f.get("server/app/sso/page_client-reference-manifest.js")!));
  const reads = new Map<string, number>();
  const read = (file: string) => ((reads.set(file, (reads.get(file) ?? 0) + 1)), files.get(file) ?? null);
  const fingerprint = fingerprintBuild({ files: [...files.keys()], read: (file) => files.get(file) ?? null, sourcePrefix: "" });
  const all = routeClosures({ files: [...files.keys()], read, sourcePrefix: "", fingerprint });
  const shared = `static/chunks/${BASE.hash}c1.js`;
  assert.ok(route(all, "route:/w").closure.some((id) => route(all, "route:/sso").closure.includes(id) && id.includes("Login")), "both routes reach the shared client chunk");
  assert.equal(reads.get(shared), 1, [...reads].filter(([f]) => f.startsWith("static/")).join("; "));
});

test("the enrichment walks the repository listing once, for consumers and the suite alike (Fable A2 #10)", () => {
  const { enrichNextDir } = require("../src/evidence/enrich") as typeof import("../src/evidence/enrich");
  const { fingerprintNextDir } = require("../src/evidence/fingerprint/read-build") as typeof import("../src/evidence/fingerprint/read-build");
  const { repo, next } = onDisk(build(), (source) => /node_modules\//.test(source));
  let walks = 0;
  enrichNextDir(next, "", fingerprintNextDir(next, ""), repo, { config: null, specs: [], globalSetups: [] }, () => ((walks += 1), ["src/app/api/items/route.ts"]));
  assert.equal(walks, 1);
});

test("a request through a one-argument passthrough (fetch(ownHost(\"/sso\"))) is a consumer edge, not opaque; a computed base stays opaque (BUILD-PLAN §10, Fable A2 blocking 3)", () => {
  const { writeFileSync, mkdirSync } = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const { enrichNextDir } = require("../src/evidence/enrich") as typeof import("../src/evidence/enrich");
  const { fingerprintNextDir } = require("../src/evidence/fingerprint/read-build") as typeof import("../src/evidence/fingerprint/read-build");
  const { unfactor } = require("../src/evidence/enrich-wire") as typeof import("../src/evidence/enrich-wire");
  const listing = (repo: string) => () => require("node:child_process").execSync("find . -type f -not -path './.next/*'", { cwd: repo }).toString().trim().split("\n").map((f: string) => f.slice(2));
  const relay = (route: string, helper: string) => {
    const { repo, next } = onDisk(build(), (source) => /node_modules\//.test(source));
    writeFileSync(nodePath.join(repo, "src/app/api/items/route.ts"), route);
    mkdirSync(nodePath.join(repo, "src/lib"), { recursive: true });
    writeFileSync(nodePath.join(repo, "src/lib/own-host.ts"), helper);
    return unfactor(enrichNextDir(next, "", fingerprintNextDir(next, ""), repo, undefined, listing(repo)).closures);
  };
  const route = 'import { ownHost } from "../../../lib/own-host";\nexport async function GET() { return fetch(ownHost("/sso")); }\n';
  const literal = relay(route, "const PORT = process.env.PORT ?? 3000;\nexport function ownHost(path) { return `http://127.0.0.1:${PORT}${path}`; }\n");
  assert.deepEqual(literal.routes.find((r) => r.id === "route:/sso")!.consumers, ["route:/api/items"]);
  assert.deepEqual(literal.routes.find((r) => r.id === "route:/api/items")!.flags, []);
  const computed = relay(route, "export function ownHost(path) { return `${process.env.BASE}${path}`; }\n");
  assert.deepEqual(computed.routes.find((r) => r.id === "route:/api/items")!.flags, ["opaque_dispatch"]);
});

// S4b review (Fable B1): navigation sends the browser to a route as surely as a fetch does. Each
// primitive is an own-host request edge when its target is readable, and opaque when it isn't.
test("navigationsIn: a Link, an anchor, a form action, router.push/replace/prefetch, redirect, permanentRedirect, NextResponse.redirect and revalidatePath are navigations, apart from requests; an unreadable target is opaque", () => {
  const { navigationsIn } = require("../src/footprint/test-bound") as typeof import("../src/footprint/test-bound");
  const one = (file: string, text: string) => navigationsIn(file, text);
  assert.deepEqual(one("a.tsx", `import Link from "next/link";\nexport default function P() { return <Link href="/c/timing/dispatch-board">go</Link>; }`), { navigations: ["/c/timing/dispatch-board"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("b.tsx", `export default function P() { return <a href="/y?x=1">y</a>; }`), { navigations: ["/y"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("c.tsx", `export default function P() { return <form action="/api/save" method="post"><button /></form>; }`), { navigations: ["/api/save"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("d.tsx", `"use client";\nimport { useRouter } from "next/navigation";\nexport function P() { const router = useRouter(); return <button onClick={() => { router.push("/y"); router.replace(\`/z/\${id}\`); router.prefetch("/w"); }} />; }`), { navigations: ["/w", "/y", "/z/*+"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("e.ts", `import { redirect, permanentRedirect } from "next/navigation";\nexport function GET() { if (x) permanentRedirect("/old"); redirect("/y"); }`), { navigations: ["/old", "/y"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("f.ts", `import { NextResponse } from "next/server";\nexport function GET(req: Request) { return NextResponse.redirect(new URL("/c/timing/dispatch-board", req.url), 303); }`), { navigations: ["/c/timing/dispatch-board"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("g.ts", `import { revalidatePath } from "next/cache";\nexport async function save() { "use server"; revalidatePath("/list"); }`), { navigations: ["/list"], rewrites: [], relative: [], opaque: false });
  // Unreadable targets: opaque.
  assert.equal(one("h.tsx", `export default function P({ to }: { to: string }) { return <Link href={to}>go</Link>; }`).opaque, true);
  assert.equal(one("i.ts", `import { redirect } from "next/navigation";\nexport function GET() { redirect(pick()); }`).opaque, true);
  assert.equal(one("j.ts", `import { NextResponse } from "next/server";\nexport function GET(req: Request) { return NextResponse.redirect(target(req)); }`).opaque, true);
  assert.equal(one("k.tsx", `"use client";\nimport { useRouter } from "next/navigation";\nexport function P({ to }: { to: string }) { const router = useRouter(); router.push(to); return null; }`).opaque, true);
  // A Link's href object with a literal pathname is that path; another host's link or a fragment isn't this app's route.
  assert.deepEqual(one("l.tsx", `export default function P() { return <Link href={{ pathname: "/y", query: { a: 1 } }}>y</Link>; }`), { navigations: ["/y"], rewrites: [], relative: [], opaque: false });
  assert.deepEqual(one("m.tsx", `export default function P() { return <><a href="#top">top</a><a href="mailto:x@y.z">mail</a></>; }`), { navigations: [], rewrites: [], relative: [], opaque: false });
  // A form whose action is a server action (a function) is that action's, not a URL: route-closure ties server actions apart.
  assert.deepEqual(one("n.tsx", `import { save } from "./actions";\nexport default function P() { return <form action={save}><button /></form>; }`), { navigations: [], rewrites: [], relative: [], opaque: false });
});

test("a store-free route that redirects to Y navigates to Y; Y's consumers stay code requests only (Fable nav-probe shape, orchestrator ruling 1)", () => {
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  const sources: Record<string, string> = { "src/app/api/items/route.ts": `import { NextResponse } from "next/server";\nexport async function GET(req: Request) { return NextResponse.redirect(new URL("/sso", req.url), 303); }` };
  const files = build();
  const read = (file: string) => files.get(file) ?? null;
  const fingerprint = fingerprintBuild({ files: [...files.keys()], read, sourcePrefix: "" });
  const { navigationsIn } = require("../src/footprint/test-bound") as typeof import("../src/footprint/test-bound");
  const requestsFor = (source: string) => (sources[source] === undefined ? undefined : { ...requestsIn(source, sources[source]!), navigations: navigationsIn(source, sources[source]!).navigations });
  const all = routeClosures({ files: [...files.keys()], read, sourcePrefix: "", fingerprint, requestsFor });
  assert.deepEqual(route(all, "route:/sso").consumers, []);
  assert.deepEqual(route(all, "route:/api/items").navigates, ["route:/sso"]);
  assert.deepEqual(route(all, "route:/sso").navigates, []);
});

test("requestsIn reads the code's own requests only: links and redirects are navigationsIn's (review Opus B2: one reader)", () => {
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  const text = `import { redirect } from "next/navigation";\nexport default function P() { fetch("/api/a"); redirect(pick()); return <Link href="/y">y</Link>; }`;
  assert.deepEqual(requestsIn("p.tsx", text), { paths: ["/api/a"], opaque: false });
});

test("a navigation target built from an imported value is the producer trace's, before any syntax-only stripping (sol P1b)", () => {
  const { navigationsIn } = require("../src/footprint/test-bound") as typeof import("../src/footprint/test-bound");
  const { Producers } = require("../src/footprint/producer-trace") as typeof import("../src/footprint/producer-trace");
  const files: Record<string, string> = {
    "lib/p.ts": 'export const prefix = "/scope";\n',
    "app/x/page.tsx": 'import { prefix } from "../../lib/p";\nexport default function P() { return <a href={prefix + "/y"}>y</a>; }\n',
  };
  const producers = new Producers({ files: Object.keys(files), read: (f: string) => { const t = files[f]; if (t === undefined) throw new Error(`ENOENT ${f}`); return t; } });
  assert.deepEqual(navigationsIn("app/x/page.tsx", files["app/x/page.tsx"]!, producers), { navigations: ["/scope/y"], rewrites: [], relative: [], opaque: false });
  // A requested address the trace reads stays a request.
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  const resolve = () => ["/api/a"];
  assert.deepEqual(requestsIn("r.ts", `export function GET() { return fetch(ownHost("/api/a")); }`, new Set(), resolve), { paths: ["/api/a"], opaque: false });
});


// I6 (bench /email): a request to another host by a literal URL is never this app's route.
test("requestsIn: a literal URL on another host is no request or navigation; a loopback host or a computed base still is", () => {
  const { requestsIn } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  const foreign = `export async function send() { await fetch("https://api.postmarkapp.com/email", { method: "POST" }); await axios.post("//hooks.example.com/notify"); }`;
  assert.deepEqual(requestsIn("m.ts", foreign), { paths: [], opaque: false });
  const own = `export async function GET() { await fetch("http://127.0.0.1:3000/api/a"); await fetch("http://localhost/api/b"); await fetch(\`\${process.env.BASE}/api/c\`); }`;
  assert.deepEqual(requestsIn("o.ts", own), { paths: ["/api/a", "/api/b", "/api/c"], opaque: false });
  // Review Fable final (non-blocking 5): the app's own host under another name (`http://app:3000`, a container) is this app, when the job names it.
  const named = `export async function GET() { await fetch("http://app:3000/api/a"); await fetch("https://API.Postmarkapp.com/email"); redirect("http://host.docker.internal:3000/sso"); await fetch("http://127.0.0.2:3000/api/d"); }`;
  assert.deepEqual(requestsIn("n.ts", named), { paths: ["/api/d"], opaque: false }, "unnamed, another host; any 127.x is this machine");
  const hosts = new Set(["app:3000", "host.docker.internal:3000"]);
  assert.deepEqual(requestsIn("n.ts", named, new Set(), undefined, hosts), { paths: ["/api/a", "/api/d"], opaque: false });
  const { navigationsIn } = require("../src/footprint/test-bound") as typeof import("../src/footprint/test-bound");
  assert.deepEqual(navigationsIn("n.ts", named), { navigations: [], rewrites: [], relative: [], opaque: false }, "a redirect to another host is no navigation of this app");
  assert.deepEqual(navigationsIn("n.ts", named, undefined, hosts), { navigations: ["/sso"], rewrites: [], relative: [], opaque: false }, "to the app's own host, it is");
  const { hostsOf } = require("../src/reach/adapters/fetch") as typeof import("../src/reach/adapters/fetch");
  assert.deepEqual([...hostsOf(["http://App:3000/health", "https://web.internal:8443/", "http://localhost:3000", "not a url", "/relative"])], ["app:3000", "web.internal:8443", "localhost:3000"]);
});

// I6 (bench /robots.txt): a public file no route claims is a static route, its closure the file, no code run.
test("a public file no route claims is a static route record: its closure is the file, nothing consumes or navigates; one a route claims is not", () => {
  const { writeFileSync, mkdirSync } = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const { enrichNextDir } = require("../src/evidence/enrich") as typeof import("../src/evidence/enrich");
  const { fingerprintNextDir } = require("../src/evidence/fingerprint/read-build") as typeof import("../src/evidence/fingerprint/read-build");
  const { unfactor } = require("../src/evidence/enrich-wire") as typeof import("../src/evidence/enrich-wire");
  const { repo, next } = onDisk(build(), (source) => /node_modules\//.test(source));
  mkdirSync(nodePath.join(repo, "public/api"), { recursive: true });
  writeFileSync(nodePath.join(repo, "public/robots.txt"), "User-agent: *\n");
  writeFileSync(nodePath.join(repo, "public/api/items"), "shadowed by the route\n");
  const listing = () => require("node:child_process").execSync("find . -type f -not -path './.next/*'", { cwd: repo }).toString().trim().split("\n").map((f: string) => f.slice(2));
  const enriched = enrichNextDir(next, "", fingerprintNextDir(next, ""), repo, undefined, listing);
  const routes = unfactor(enriched.closures).routes;
  const robots = routes.find((r) => r.id === "route:/robots.txt");
  assert.deepEqual(robots, { id: "route:/robots.txt", closure: ["file:public/robots.txt"], outputs: [], consumers: [], navigates: [], flags: [] });
  assert.ok(enriched.traceOnly.some(([id]) => id === "file:public/robots.txt"), "the file is named, so a change to it reaches the route");
  assert.equal(routes.filter((r) => r.id === "route:/api/items").length, 1, "the app's route keeps the path");
  assert.ok(!routes.find((r) => r.id === "route:/api/items")!.closure.includes("file:public/api/items"));
  // No listing of the repository: no public files are known, and none are placed (as today).
  assert.equal(unfactor(enrichNextDir(next, "", fingerprintNextDir(next, ""), repo).closures).routes.some((r) => r.id === "route:/robots.txt"), false);
});

// Review (sol P1, Opus B2): one reader of navigation, the test bound's own, positively recognised;
// anything that looks like navigation with a target it can't read is opaque, never dropped.
test("navigationsIn reads every navigation shape the test bound follows; an unread target is opaque", () => {
  const { navigationsIn } = require("../src/footprint/test-bound") as typeof import("../src/footprint/test-bound");
  const nav = (file: string, text: string) => navigationsIn(file, text);
  const to = (navigations: string[]) => ({ navigations, rewrites: [], relative: [], opaque: false });
  assert.deepEqual(nav("a.tsx", `import NextLink from "next/link";\nexport default function P() { return <NextLink href="/y">y</NextLink>; }`), to(["/y"]));
  assert.equal(nav("b.tsx", `import Link from "next/link";\nexport default function P(p) { return <Link {...p}>y</Link>; }`).opaque, true, "a spread link");
  assert.deepEqual(nav("c.tsx", `export default function P() { return <form><button formAction="/y">go</button></form>; }`), to(["/y"]));
  assert.deepEqual(nav("d.tsx", `export default function P() { const target = "/y"; return <form action={target}><button /></form>; }`), to(["/y"]));
  assert.deepEqual(nav("e.ts", `import { redirect as go } from "next/navigation";\nexport function GET() { go("/y"); }`), to(["/y"]));
  assert.deepEqual(nav("f.tsx", `"use client";\nimport { useRouter } from "next/navigation";\nexport function P() { const { push, replace: swap } = useRouter(); return <button onClick={() => { push("/y"); swap("/z"); }} />; }`), to(["/y", "/z"]));
  assert.deepEqual(nav("g.ts", `export default function handler(req, res) { res.redirect(307, "/y"); }`), to(["/y"]));
  assert.deepEqual(nav("h.ts", `export function GET() { return new Response(null, { status: 302, headers: { Location: "/y" } }); }`), to(["/y"]));
  assert.deepEqual(nav("i.ts", `export default function handler(req, res) { res.setHeader("Location", "/y"); res.statusCode = 302; res.end(); }`), to(["/y"]));
  assert.deepEqual(nav("j.tsx", `"use client";\nexport function P() { return <button onClick={() => { location.href = "/y"; location.assign("/z"); window.location = "/w"; }} />; }`), to(["/w", "/y", "/z"]));
  assert.deepEqual(nav("k.tsx", `export async function getServerSideProps() { return { redirect: { destination: "/y", permanent: false } }; }\nexport default function P() { return null; }`), to(["/y"]));
  // A rewrite runs the target's handler for this request: a request, not a navigation.
  assert.deepEqual(nav("l.ts", `import { NextResponse } from "next/server";\nexport function GET(req) { return NextResponse.rewrite(new URL("/y", req.url)); }`), { navigations: [], rewrites: ["/y"], relative: [], opaque: false });
  // Relative targets go to the route, which resolves them against its own path.
  assert.deepEqual(nav("m.tsx", `import Link from "next/link";\nexport default function P() { return <><a href="../y">y</a><Link href="z?x=1">z</Link></>; }`), { navigations: [], rewrites: [], relative: ["../y", "z?x=1"], opaque: false });
  // Not this app's: another scheme, a fragment, another host.
  assert.deepEqual(nav("n.tsx", `export default function P() { return <><a href="mailto:a@b.c">m</a><a href="#top">t</a><a href="https://github.com/x">g</a></>; }`), to([]));
  // A server action given as a function is tied by the action manifest, not read as a URL.
  assert.deepEqual(nav("o.tsx", `import { save } from "./actions";\nexport default function P() { async function local() { "use server"; } return <><form action={save}><button /></form><form action={local}><button /></form></>; }`), to([]));
  // Unreadable targets: opaque.
  for (const text of [
    `import Link from "next/link";\nexport default function P({ to }) { return <Link href={to}>go</Link>; }`,
    `import { redirect } from "next/navigation";\nexport function GET() { redirect(pick()); }`,
    `export default function P({ to }) { return <form action={to.url}><button /></form>; }`,
    `export function GET(req) { return new Response(null, { headers: { Location: req.headers.get("x") } }); }`,
  ]) assert.equal(nav("u.tsx", text).opaque, true, text);
});

test("a route resolves its relative links against its own path, and a rewrite makes it a consumer of its target", () => {
  const { writeFileSync, mkdirSync } = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const { enrichNextDir } = require("../src/evidence/enrich") as typeof import("../src/evidence/enrich");
  const { fingerprintNextDir } = require("../src/evidence/fingerprint/read-build") as typeof import("../src/evidence/fingerprint/read-build");
  const { unfactor } = require("../src/evidence/enrich-wire") as typeof import("../src/evidence/enrich-wire");
  const { repo, next } = onDisk(build(), (source) => /node_modules\//.test(source));
  mkdirSync(nodePath.join(repo, "src/app/sso"), { recursive: true });
  writeFileSync(nodePath.join(repo, "src/app/sso/page.tsx"), 'export default function P() { return <><a href="./w">w</a><a href="../api/../w?x=1">w</a></>; }\n');
  writeFileSync(nodePath.join(repo, "src/app/api/items/route.ts"), 'import { NextResponse } from "next/server";\nexport function GET(req) { return NextResponse.rewrite(new URL("/sso", req.url)); }\n');
  const listing = () => require("node:child_process").execSync("find . -type f -not -path './.next/*'", { cwd: repo }).toString().trim().split("\n").map((f: string) => f.slice(2));
  const routes = unfactor(enrichNextDir(next, "", fingerprintNextDir(next, ""), repo, undefined, listing).closures).routes;
  const at = (id: string) => routes.find((r) => r.id === id)!;
  assert.deepEqual(at("route:/sso").navigates, ["route:/w"]);
  assert.deepEqual(at("route:/sso").flags.includes("opaque_dispatch"), false);
  assert.ok(at("route:/sso").consumers.includes("route:/api/items"), "the rewrite runs /sso's handler for /api/items' request");
  assert.deepEqual(at("route:/api/items").navigates, []);
});
