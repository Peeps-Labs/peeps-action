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

test("a closure over its budget says so and gives no closures", () => {
  const all = closures(build(), undefined, 3);
  assert.equal(all.closureBudgetExceeded, true);
  assert.deepEqual(all.routes, []);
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

test("Next's own error pages are no route and not unplaced; a routable _ folder (app/%5Fbench) is its literal route", () => {
  const all = closures(
    build((f) => {
      f.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/_not-found/page": "app/_not-found/page.js", "/_global-error/page": "app/_global-error/page.js", "/_bench/page": "app/_bench/page.js" }));
      f.set("server/pages-manifest.json", JSON.stringify({ "/_app": "pages/_app.js", "/_error": "pages/_error.js", "/_document": "pages/_document.js", "/404": "pages/404.html", "/500": "pages/500.html" }));
    }),
  );
  assert.deepEqual(all.unplaced, []);
  assert.deepEqual(all.routes.map((r) => r.id), ["route:/_bench", "route:/sso"]);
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
