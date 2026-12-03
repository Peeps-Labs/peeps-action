/**
 * The scanner, pure: a tree as a map, the changes as hunks, the reach as the answer.
 * Every doubt must read global; a bounded answer must name exactly the surfaces.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { scan, type ScanInput } from "../src/reach/scan";
import type { FileChange, Reach } from "../src/reach/types";
import { parseSource } from "../src/reach/parse";

/** The change of one line, in the new tree's coordinates. */
function lineChange(file: string, line: number, added = "x", removed = "y"): FileChange {
  return { path: file, status: "modified", binary: false, hunks: [{ newStart: line, newCount: 1, removed: [removed], added: [added] }] };
}

/** The line of `needle` in the file: the tests read as what they change. */
function lineOf(tree: Record<string, string>, file: string, needle: string): number {
  const at = tree[file]!.split("\n").findIndex((text) => text.includes(needle));
  assert.ok(at >= 0, `${needle} not in ${file}`);
  return at + 1;
}

function editAt(tree: Record<string, string>, file: string, needle: string): FileChange {
  const line = lineOf(tree, file, needle);
  const text = tree[file]!.split("\n")[line - 1]!;
  return lineChange(file, line, text, text);
}

function run(tree: Record<string, string>, changes: FileChange[], extra: Partial<ScanInput> = {}): Reach {
  return scan({
    files: Object.keys(tree),
    read: (file) => {
      const text = tree[file];
      if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return text;
    },
    changes,
    specFiles: [],
    base: "b".repeat(40),
    ...extra,
  });
}

function bounded(reach: Reach, surfaces: string[]) {
  assert.equal(reach.global, false, `read global: ${reach.why}`);
  assert.deepEqual(reach.surfaces, [...surfaces].sort());
}

function global(reach: Reach, why?: string) {
  assert.equal(reach.global, true, `read bounded: ${reach.surfaces.join(", ")}`);
  assert.deepEqual(reach.surfaces, []);
  if (why) assert.equal(reach.why, why);
}

const NEXT = { "next.config.js": "module.exports = {};\n", "package.json": '{"dependencies":{"next":"16"}}\n' };

// ---------------------------------------------------------------------------
// The text pass
// ---------------------------------------------------------------------------

for (const file of ["app/layout.tsx", "src/app/layout.tsx", "package.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "next.config.js", "next.config.ts", "playwright.config.ts", "middleware.ts", "src/middleware.ts", "proxy.ts", "src/proxy.ts", "tsconfig.json", "pages/_app.tsx"]) {
  test(`${file} changed answers global without parsing anything`, () => {
    let parsed = 0;
    const reach = run({ ...NEXT, [file]: "export default 1;\n", "app/page.tsx": "export default function P() {}\n" }, [lineChange(file, 1)], {
      parse: (name, text) => {
        parsed++;
        return parseSource(name, text);
      },
    });
    global(reach, "global_file");
    assert.equal(parsed, 0);
    assert.deepEqual(reach.reasons, [{ surface: null, file }]);
  });
}

test("a file the root layout imports reads global from its closure alone", () => {
  let parsed = 0;
  const tree = {
    ...NEXT,
    "app/layout.tsx": 'import { Shell } from "../components/shell";\nexport default function L() { return Shell; }\n',
    "components/shell.tsx": "export function Shell() {}\n",
  };
  const reach = run(tree, [lineChange("components/shell.tsx", 1)], {
    parse: (name, text) => {
      parsed++;
      return parseSource(name, text);
    },
  });
  global(reach, "global_file");
  assert.equal(parsed, 0);
});

test("only the closure is parsed", () => {
  const parsed: string[] = [];
  const tree = {
    ...NEXT,
    "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n',
    "app/b/page.tsx": "export default function P() {}\n",
    "lib/x.ts": "export function x() {}\n",
    "lib/unrelated.ts": "export const y = 1;\n",
  };
  const reach = run(tree, [lineChange("lib/x.ts", 1)], {
    parse: (name, text) => {
      parsed.push(name);
      return parseSource(name, text);
    },
  });
  bounded(reach, ["/a"]);
  assert.deepEqual(parsed.sort(), ["app/a/page.tsx", "lib/x.ts"]);
});

test("more than 300 changed files is global, and past the deadline is global", () => {
  const many = Array.from({ length: 301 }, (_, i) => lineChange(`lib/f${i}.ts`, 1));
  const reach = run({ ...NEXT }, many);
  global(reach, "too_many_files");
  assert.equal(reach.changedFiles.length, 301);
  let now = 0;
  const late = run(
    { ...NEXT, "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n', "lib/x.ts": "export function x() {}\n" },
    [lineChange("lib/x.ts", 1)],
    { now: () => (now += 60_000), deadlineMs: 90_000 },
  );
  global(late, "timeout");
});

test("more tracked files than the limit is global", () => {
  global(run({ ...NEXT }, [lineChange("lib/x.ts", 1)], { files: Array.from({ length: 50_001 }, (_, i) => `f${i}.ts`) }), "too_many_tracked_files");
});

// ---------------------------------------------------------------------------
// Next.js
// ---------------------------------------------------------------------------

test("a hunk in a dynamic page is its matcher; a route group adds nothing", () => {
  const tree = {
    ...NEXT,
    "app/orders/[id]/page.tsx": "export default function P() { return 1; }\n",
    "app/(dashboard)/[orgSlug]/test-cases/page.tsx": "export default function P() { return 1; }\n",
    "app/docs/[...rest]/page.tsx": "export default function P() { return 1; }\n",
    "app/help/[[...rest]]/page.tsx": "export default function P() { return 1; }\n",
    "src/app/nested/page.tsx": "export default function P() { return 1; }\n",
    "pages/about.tsx": "export default function P() { return 1; }\n",
    "pages/blog/[slug].tsx": "export default function P() { return 1; }\n",
    "pages/index.tsx": "export default function P() { return 1; }\n",
    "pages/api/ping.ts": "export default function h() {}\n",
    "app/api/orders/route.ts": "export async function GET() {}\n",
  };
  const cases: Array<[string, string]> = [
    ["app/orders/[id]/page.tsx", "/orders/:id"],
    ["app/(dashboard)/[orgSlug]/test-cases/page.tsx", "/:orgSlug/test-cases"],
    ["app/docs/[...rest]/page.tsx", "/docs/*"],
    ["app/help/[[...rest]]/page.tsx", "/help/**"],
    ["src/app/nested/page.tsx", "/nested"],
    ["pages/about.tsx", "/about"],
    ["pages/blog/[slug].tsx", "/blog/:slug"],
    ["pages/index.tsx", "/"],
    ["pages/api/ping.ts", "/api/ping"],
    ["app/api/orders/route.ts", "/api/orders"],
  ];
  for (const [file, surface] of cases) bounded(run(tree, [lineChange(file, 1)]), [surface]);
});

test("a nested layout, loading or error file meets what's beneath it", () => {
  const tree = {
    ...NEXT,
    "app/settings/layout.tsx": "export default function L() {}\n",
    "app/settings/loading.tsx": "export default function L() {}\n",
    "app/settings/error.tsx": "export default function L() {}\n",
  };
  for (const file of Object.keys(tree).filter((f) => f.startsWith("app/"))) bounded(run(tree, [lineChange(file, 1)]), ["/settings/**"]);
});

test("a component imported by two pages reaches both; a page importing a page reaches both", () => {
  const tree = {
    ...NEXT,
    "components/card.tsx": "export function Card() { return 1; }\nexport function Other() { return 2; }\n",
    "app/a/page.tsx": 'import { Card } from "../../components/card";\nexport default function P() { return <Card />; }\n',
    "app/b/page.tsx": 'import { Card } from "../../components/card";\nexport default function P() { return <Card />; }\n',
    "app/c/page.tsx": 'import B from "../b/page";\nexport default function P() { return <B />; }\n',
    "app/d/page.tsx": 'import { Other } from "../../components/card";\nexport default function P() { return <Other />; }\n',
  };
  bounded(run(tree, [lineChange("components/card.tsx", 1)]), ["/a", "/b", "/c"]);
  bounded(run(tree, [lineChange("app/b/page.tsx", 2)]), ["/b", "/c"]);
});

test("a route's file not known to Next's conventions has no entry", () => {
  // `app/sitemap.ts` is a metadata route (`/sitemap.xml`) since Fable re-check B4; a name no convention knows still has none.
  const tree = { ...NEXT, "app/sitemap.config.ts": "export default function s() {}\n", "app/(.)photo/page.tsx": "export default function p() {}\n" };
  global(run(tree, [lineChange("app/sitemap.config.ts", 1)]), "no_entry");
  global(run(tree, [lineChange("app/(.)photo/page.tsx", 1)]), "no_entry");
});

// Fable re-check 2, B6: metadata files Next injects into every page's <head> under their segment (icons, social images,
// the manifest, favicon) reach the segment's layout surface on the reach path, never their own URL; robots and a plain
// sitemap are their URL; a sitemap with generateSitemaps serves /sitemap/<id>.xml. A deleted file takes the surface
// directly: a bounded ["/**"], which meets every footprint.
test("B6: head-injected metadata files reach their segment's layout surface; robots and sitemap their URL; a generateSitemaps sitemap /sitemap/*", () => {
  const tree: Record<string, string> = {
    ...NEXT,
    "lib/site.ts": 'export const SITE = "https://x.test";\n',
    "components/Hero.tsx": "export function Hero() { return null; }\n",
    "app/layout.tsx": "export default function L({ children }: any) { return children; }\n",
    "app/page.tsx": 'import { SITE } from "../lib/site";\nexport default function Home() { return <a href={SITE}>home</a>; }\n',
    "app/blog/page.tsx": "export default function Blog() { return null; }\n",
    "app/blog/[slug]/page.tsx": "export default function Post() { return null; }\n",
    "app/opengraph-image.tsx": 'import { Hero } from "../components/Hero";\nexport default function Image() { return <Hero />; }\n',
    "app/blog/opengraph-image.tsx": "export default function Image() { return null; }\n",
    "app/icon.tsx": "export default function Icon() { return null; }\n",
    "app/favicon.ico": "ico-bytes",
    "app/manifest.ts": 'export default function manifest() { return { name: "x" }; }\n',
    "app/robots.ts": 'import { SITE } from "../lib/site";\nexport default function robots() { return { sitemap: SITE + "/sitemap.xml" }; }\n',
    "app/sitemap.ts": "export async function generateSitemaps() { return [{ id: 0 }, { id: 1 }]; }\nexport default function sitemap({ id }: { id: number }) { return []; }\n",
    "app/products/sitemap.ts": "export default function sitemap() { return []; }\n",
    "app/docs/sitemap.ts": "// TODO: switch to generateSitemaps once the catalog is big\nexport default function sitemap() { return []; }\n",
    "app/static/sitemap.xml": "<urlset />\n",
  };
  const without = (file: string) => Object.fromEntries(Object.entries(tree).filter(([f]) => f !== file));
  const renamed = (from: string, to: string): FileChange => ({ path: to, oldPath: from, status: "renamed", binary: false, hunks: [{ newStart: 1, newCount: 1, removed: [], added: [tree[from]!.split("\n")[0]!] }] });
  const deleted = (file: string): FileChange => ({ path: file, status: "deleted", binary: false, hunks: [] });
  const added = (file: string): FileChange => ({ path: file, status: "added", binary: false, hunks: [{ newStart: 1, newCount: 1, removed: [], added: [tree[file]!.split("\n")[0]!] }] });
  const binary = (file: string): FileChange => ({ path: file, status: "modified", binary: true, hunks: [] });
  bounded(run(tree, [editAt(tree, "app/robots.ts", "sitemap:")]), ["/robots.txt"]);
  bounded(run(tree, [editAt(tree, "lib/site.ts", "SITE")]), ["/", "/robots.txt"]);
  // A sitemap code file serves /sitemap.xml, or /sitemap/<id>.xml with generateSitemaps: Next decides by export names, which the
  // reach doesn't read, so both surfaces, always (Fable re-check 3, B7: a comment naming generateSitemaps must not narrow).
  bounded(run(tree, [editAt(tree, "app/sitemap.ts", "export default")]), ["/sitemap.xml", "/sitemap/*"]);
  bounded(run(tree, [editAt(tree, "app/products/sitemap.ts", "export default")]), ["/products/sitemap.xml", "/products/sitemap/*"]);
  bounded(run(tree, [editAt(tree, "app/docs/sitemap.ts", "export default")]), ["/docs/sitemap.xml", "/docs/sitemap/*"]);
  bounded(run(tree, [lineChange("app/static/sitemap.xml", 1)]), ["/static/sitemap.xml"]);
  // Injected into every page under the root: everything, as before the metadata entries.
  global(run(tree, [editAt(tree, "app/manifest.ts", "export default")]), "global_surface");
  global(run(tree, [editAt(tree, "app/opengraph-image.tsx", "export default")]), "global_surface");
  global(run(tree, [editAt(tree, "components/Hero.tsx", "Hero")]), "global_surface");
  global(run(tree, [editAt(tree, "app/icon.tsx", "export default")]), "global_surface");
  global(run(tree, [binary("app/favicon.ico")]));
  global(run(tree, [added("app/icon.tsx")]), "global_surface");
  // Under a segment: that segment's pages (`/blog/hello` included), narrower than before and sound.
  bounded(run(tree, [editAt(tree, "app/blog/opengraph-image.tsx", "export default")]), ["/blog/**"]);
  // A deleted file takes the surface directly: bounded, and `/**` meets every footprint.
  bounded(run(without("app/opengraph-image.tsx"), [deleted("app/opengraph-image.tsx")]), ["/**"]);
  bounded(run(without("app/manifest.ts"), [deleted("app/manifest.ts")]), ["/**"]);
  bounded(run(without("app/blog/opengraph-image.tsx"), [deleted("app/blog/opengraph-image.tsx")]), ["/blog/**"]);
  bounded(run(without("app/robots.ts"), [deleted("app/robots.ts")]), ["/robots.txt"]);
  // A deleted or renamed sitemap takes both surfaces of its path, nothing read (Fable re-check 3, B8): the old URL is met.
  bounded(run(without("app/sitemap.ts"), [deleted("app/sitemap.ts")]), ["/sitemap.xml", "/sitemap/*"]);
  bounded(run(without("app/products/sitemap.ts"), [deleted("app/products/sitemap.ts")]), ["/products/sitemap.xml", "/products/sitemap/*"]);
  const moved = { ...without("app/products/sitemap.ts"), "app/store/sitemap.ts": tree["app/products/sitemap.ts"]! };
  bounded(run(moved, [renamed("app/products/sitemap.ts", "app/store/sitemap.ts")]), ["/products/sitemap.xml", "/products/sitemap/*", "/store/sitemap.xml", "/store/sitemap/*"]);
  const movedImage = { ...without("app/blog/opengraph-image.tsx"), "app/blog/[slug]/opengraph-image.tsx": tree["app/blog/opengraph-image.tsx"]! };
  bounded(run(movedImage, [renamed("app/blog/opengraph-image.tsx", "app/blog/[slug]/opengraph-image.tsx")]), ["/blog/**", "/blog/:slug/**"]);
});

test("app/ without Next isn't a Next app: a plain file in it has no entry", () => {
  const tree = { "package.json": "{}\n", "app/page.js": "module.exports = function p() {};\n" };
  global(run(tree, [lineChange("app/page.js", 1)]), "no_entry");
});

test("a config that moves routes can't be placed", () => {
  for (const word of ["basePath", "rewrites", "i18n"]) {
    const tree = { "package.json": '{"dependencies":{"next":"16"}}\n', "next.config.js": `module.exports = { ${word}: 1 };\n`, "app/a/page.tsx": "export default function P() {}\n" };
    global(run(tree, [lineChange("app/a/page.tsx", 1)]), "next_config_routing");
  }
});

test("a deleted page is its route; a deleted plain file is global; a renamed page is both routes", () => {
  const tree = { ...NEXT, "app/new/page.tsx": "export default function P() {}\n" };
  bounded(run(tree, [{ path: "app/old/page.tsx", status: "deleted", binary: false, hunks: [{ newStart: 0, newCount: 0, removed: ["x"], added: [] }] }]), ["/old"]);
  global(run(tree, [{ path: "lib/gone.ts", status: "deleted", binary: false, hunks: [{ newStart: 0, newCount: 0, removed: ["x"], added: [] }] }]), "deleted_file");
  bounded(run(tree, [{ path: "app/new/page.tsx", oldPath: "app/old/page.tsx", status: "renamed", binary: false, hunks: [] }]), ["/new", "/old"]);
});

test("a renamed or patch-less file is its whole module", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function a() {}\nexport function b() {}\n",
    "app/a/page.tsx": 'import { a } from "../../lib/x";\nexport default function P() { return a(); }\n',
    "app/b/page.tsx": 'import { b } from "../../lib/x";\nexport default function P() { return b(); }\n',
  };
  bounded(run(tree, [{ path: "lib/x.ts", oldPath: "lib/y.ts", status: "renamed", binary: false, hunks: [] }]), ["/a", "/b"]);
  bounded(run(tree, [{ path: "lib/x.ts", status: "modified", binary: false, hunks: [] }]), ["/a", "/b"]);
});

test("a stylesheet is placed by what imports it; an image nothing names is global", () => {
  const tree = {
    ...NEXT,
    "app/a/page.tsx": 'import "./a.css";\nexport default function P() {}\n',
    "app/a/a.css": "body {}\n",
    "public/logo.png": "",
  };
  bounded(run(tree, [lineChange("app/a/a.css", 1)]), ["/a"]);
  global(run(tree, [{ path: "public/logo.png", status: "modified", binary: true, hunks: [] }]), "unplaced_file");
});

test("a side-effect import makes every symbol of the importer depend on it", () => {
  const tree = {
    ...NEXT,
    "lib/setup.ts": "export const unused = 1;\n",
    "components/c.tsx": 'import "../lib/setup";\nexport function C() {}\n',
    "app/a/page.tsx": 'import { C } from "../../components/c";\nexport default function P() { return C(); }\n',
  };
  bounded(run(tree, [lineChange("lib/setup.ts", 1)]), ["/a"]);
});

test("docs change nothing", () => {
  bounded(run({ ...NEXT, "README.md": "# x\n", "docs/a.txt": "x\n" }, [lineChange("README.md", 1), lineChange("docs/a.txt", 1)]), []);
});

// ---------------------------------------------------------------------------
// Symbols, not files
// ---------------------------------------------------------------------------

const SYMBOLS = {
  ...NEXT,
  "lib/a.ts": [
    'import type { T } from "./types";',
    'import { helper } from "./helper";',
    "// a comment",
    "export function used() { return helper(); }",
    "export function other(x: T) { return x; }",
    "export type Local = string;",
    "/** A doc block",
    " * on two lines */",
    "export const value = 1;",
    "",
  ].join("\n"),
  "lib/helper.ts": "export function helper() {}\n",
  "lib/types.ts": "export type T = string;\n",
  "app/a/page.tsx": 'import { used } from "../../lib/a";\nexport default function P() { return used(); }\n',
  "app/b/page.tsx": 'import { other } from "../../lib/a";\nexport default function P() { return other("x"); }\n',
  "app/c/page.tsx": 'import { value } from "../../lib/a";\nexport default function P() { return value; }\n',
};

test("a hunk in a symbol reaches that symbol's users, not the file's", () => {
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "function used")]), ["/a"]);
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "function other")]), ["/b"]);
});

test("a type-only import is no edge", () => {
  bounded(run(SYMBOLS, [lineChange("lib/types.ts", 1)]), []);
});

test("a type-only import doesn't tie a file to the root layout", () => {
  const tree = {
    ...NEXT,
    "app/layout.tsx": 'import type { T } from "../lib/shared";\nexport default function L(x: T) { return x; }\n',
    "lib/shared.ts": "export type T = string;\nexport function used() {}\n",
    "app/a/page.tsx": 'import { used } from "../../lib/shared";\nexport default function P() { return used(); }\n',
  };
  bounded(run(tree, [lineChange("lib/shared.ts", 2)]), ["/a"]);
});

test("a runtime import line marks every symbol using what it imports", () => {
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", 'from "./helper"')]), ["/a"]);
});

test("a type-only import line, a type declaration and a comment pick nothing", () => {
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "import type")]), []);
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "export type Local")]), []);
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "// a comment")]), []);
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "/** A doc block")]), []);
  bounded(run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", " * on two lines")]), []);
});

test("a comment inside a function picks nothing; removing one too; removing code doesn't", () => {
  const tree = { ...NEXT, "lib/x.ts": "export function x() {\n  // why\n  return 1;\n}\n", "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n' };
  bounded(run(tree, [lineChange("lib/x.ts", 2, "  // why", "  // old")]), []);
  bounded(run(tree, [{ path: "lib/x.ts", status: "modified", binary: false, hunks: [{ newStart: 2, newCount: 0, removed: ["  // gone"], added: [] }] }]), []);
  bounded(run(tree, [{ path: "lib/x.ts", status: "modified", binary: false, hunks: [{ newStart: 2, newCount: 0, removed: ["  doSomething();"], added: [] }] }]), ["/a"]);
});

test("removing a statement between declarations marks the whole file: it could have been an import with an effect", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function a() {}\n\nexport function b() {}\n",
    "app/a/page.tsx": 'import { a } from "../../lib/x";\nexport default function P() { return a(); }\n',
    "app/b/page.tsx": 'import { b } from "../../lib/x";\nexport default function P() { return b(); }\n',
  };
  bounded(run(tree, [{ path: "lib/x.ts", status: "modified", binary: false, hunks: [{ newStart: 2, newCount: 0, removed: ['import "./effect";'], added: [] }] }]), ["/a", "/b"]);
});

test("a top-level statement that isn't a route is an effect nobody can place", () => {
  const tree = { ...NEXT, "lib/x.ts": "export function x() {}\nregister(x);\nfunction register(f) {}\n", "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n' };
  global(run(tree, [lineChange("lib/x.ts", 2)]), "module_effect");
  global(run(tree, [lineChange("lib/x.ts", 1)]), "module_effect");
});

test("re-exports carry the edge, by name and by star; a hunk on the re-export line marks its users", () => {
  const tree = {
    ...NEXT,
    "lib/real.ts": "export function a() {}\nexport function b() {}\n",
    "lib/named.ts": 'export { a as renamed } from "./real";\n',
    "lib/star.ts": 'export * from "./real";\n',
    "app/a/page.tsx": 'import { renamed } from "../../lib/named";\nexport default function P() { return renamed(); }\n',
    "app/b/page.tsx": 'import { b } from "../../lib/star";\nexport default function P() { return b(); }\n',
  };
  bounded(run(tree, [lineChange("lib/real.ts", 1)]), ["/a"]);
  bounded(run(tree, [lineChange("lib/real.ts", 2)]), ["/b"]);
  bounded(run(tree, [lineChange("lib/named.ts", 1)]), ["/a"]);
  bounded(run(tree, [lineChange("lib/star.ts", 1)]), ["/b"]);
});

test("a namespace import narrows by the member read, and reaches everything when it can't", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function a() {}\nexport function b() {}\n",
    "app/a/page.tsx": 'import * as x from "../../lib/x";\nexport default function P() { return x.a(); }\n',
    "app/b/page.tsx": 'import * as x from "../../lib/x";\nexport default function P() { return Object.keys(x); }\n',
  };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a", "/b"]);
  bounded(run(tree, [lineChange("lib/x.ts", 2)]), ["/b"]);
});

test("a dynamic import and next/dynamic are edges", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export default function x() {}\n",
    "app/a/page.tsx": 'import dynamic from "next/dynamic";\nconst X = dynamic(() => import("../../lib/x"));\nexport default function P() { return <X />; }\n',
  };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a"]);
});

test("tsconfig paths are followed, through extends and baseUrl", () => {
  const tree = {
    ...NEXT,
    "tsconfig.base.json": '{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["./src/*"] } } }\n',
    "tsconfig.json": '{ "extends": "./tsconfig.base.json", }\n',
    "src/lib/x.ts": "export function x() {}\n",
    "src/app/a/page.tsx": 'import { x } from "~/lib/x";\nexport default function P() { return x(); }\n',
  };
  bounded(run(tree, [lineChange("src/lib/x.ts", 1)]), ["/a"]);
});

test("an ESM .js naming a TypeScript source resolves", () => {
  const tree = { ...NEXT, "lib/x.ts": "export function x() {}\n", "app/a/page.tsx": 'import { x } from "../../lib/x.js";\nexport default function P() { return x(); }\n' };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a"]);
});

test("a workspace package imported by name can't be followed", () => {
  const tree = {
    ...NEXT,
    "packages/ui/package.json": '{"name":"@acme/ui"}\n',
    "packages/ui/src/button.tsx": "export function B() {}\n",
    "packages/ui/src/index.ts": 'export { B } from "./button";\n',
    "apps/web/next.config.js": "module.exports = {};\n",
    "apps/web/app/a/page.tsx": 'import { B } from "@acme/ui";\nimport { rel } from "../../../../packages/ui/src/button";\nexport default function P() { return B(rel); }\n',
  };
  global(run(tree, [lineChange("packages/ui/src/button.tsx", 1)]), "workspace_package");
});

test("a Next app in a package of a monorepo has its own root", () => {
  const tree = {
    "package.json": "{}\n",
    "apps/web/next.config.js": "module.exports = {};\n",
    "apps/web/app/a/page.tsx": "export default function P() {}\n",
    "apps/web/src/app/b/page.tsx": "export default function P() {}\n",
  };
  bounded(run(tree, [lineChange("apps/web/app/a/page.tsx", 1)]), ["/a"]);
  bounded(run(tree, [lineChange("apps/web/src/app/b/page.tsx", 1)]), ["/b"]);
});

// ---------------------------------------------------------------------------
// tRPC
// ---------------------------------------------------------------------------

const TRPC = {
  ...NEXT,
  "server/trpc.ts": "export const createTRPCRouter = (x) => x;\nexport const publicProcedure = { query: (f) => f, mutation: (f) => f };\n",
  "server/routers/runs.ts": [
    'import { createTRPCRouter, publicProcedure } from "../trpc";',
    'import { listRuns } from "../services/runs";',
    "export const runsRouter = createTRPCRouter({",
    "  list: publicProcedure.query(() => listRuns()),",
    "  get: publicProcedure.query(() => 2),",
    "  rename: publicProcedure.mutation(() => {",
    "    return 3;",
    "  }),",
    "});",
    "",
  ].join("\n"),
  "server/routers/cases.ts": [
    'import { createTRPCRouter, publicProcedure } from "../trpc";',
    "export const casesRouter = createTRPCRouter({",
    "  list: publicProcedure.query(() => 1),",
    "});",
    "",
  ].join("\n"),
  "server/services/runs.ts": "export function listRuns() { return []; }\nexport function unused() {}\n",
  "server/root.ts": [
    'import { createTRPCRouter } from "./trpc";',
    'import { runsRouter } from "./routers/runs";',
    'import { casesRouter } from "./routers/cases";',
    "export const appRouter = createTRPCRouter({ runs: runsRouter, cases: casesRouter });",
    "export type AppRouter = typeof appRouter;",
    "",
  ].join("\n"),
  "app/api/trpc/[trpc]/route.ts": [
    'import { fetchRequestHandler } from "@trpc/server/adapters/fetch";',
    'import { appRouter } from "../../../../server/root";',
    'const handler = (req) => fetchRequestHandler({ endpoint: "/api/trpc", req, router: appRouter });',
    "export { handler as GET, handler as POST };",
    "",
  ].join("\n"),
  "trpc/react.tsx": 'import type { AppRouter } from "../server/root";\nexport const api = {} as AppRouter;\n',
  "app/runs/page.tsx": 'import { api } from "../../trpc/react";\nexport default function P() { return api.runs.list.useQuery(); }\n',
  "trpc/server.ts": [
    'import { appRouter } from "../server/root";',
    "const caller = appRouter.createCaller({});",
    "export const api = caller;",
    "",
  ].join("\n"),
  "app/server-page/page.tsx": 'import { api } from "../../trpc/server";\nexport default async function P() { return api.runs.get(); }\n',
};

test("a hunk in a procedure is that procedure alone", () => {
  bounded(run(TRPC, [editAt(TRPC, "server/routers/runs.ts", "list: publicProcedure")]), ["/api/trpc/runs.list"]);
  bounded(run(TRPC, [editAt(TRPC, "server/routers/runs.ts", "return 3;")]), ["/api/trpc/runs.rename"]);
  bounded(run(TRPC, [editAt(TRPC, "server/routers/cases.ts", "list: publicProcedure")]), ["/api/trpc/cases.list"]);
});

test("a service called by one procedure is that procedure", () => {
  bounded(run(TRPC, [editAt(TRPC, "server/services/runs.ts", "function listRuns")]), ["/api/trpc/runs.list"]);
});

test("a server component calling through createCaller is reached; the client's useQuery isn't", () => {
  bounded(run(TRPC, [editAt(TRPC, "server/routers/runs.ts", "get: publicProcedure")]), ["/api/trpc/runs.get", "/server-page"]);
});

test("a local createCaller in a handler is reached", () => {
  const tree = {
    ...TRPC,
    "app/api/hook/route.ts": 'import { appRouter } from "../../../server/root";\nexport async function POST() {\n  const caller = appRouter.createCaller({});\n  return caller.runs.get();\n}\n',
  };
  bounded(run(tree, [editAt(tree, "server/routers/runs.ts", "get: publicProcedure")]), ["/api/hook", "/api/trpc/runs.get", "/server-page"]);
});

test("a change to the router itself reaches its handler and everything through it", () => {
  const reach = run(TRPC, [editAt(TRPC, "server/root.ts", "export const appRouter")]);
  assert.equal(reach.global, false, String(reach.why));
  assert.ok(reach.surfaces.includes("/api/trpc/:trpc"), reach.surfaces.join());
});

test("a handler with no endpoint outside a route file can't say where it serves", () => {
  const tree = {
    "package.json": "{}\n",
    "server/routers.ts": 'export const appRouter = createTRPCRouter({\n  x: publicProcedure.query(() => 1),\n});\n',
    "server/main.js": 'const { appRouter } = require("./routers");\nexport const h = createExpressMiddleware({ router: appRouter });\n',
  };
  global(run(tree, [lineChange("server/routers.ts", 2)]), "unknown_route");
});

test("a router no handler serves has no entry", () => {
  const tree = { ...TRPC, "server/routers/orphan.ts": 'import { createTRPCRouter, publicProcedure } from "../trpc";\nexport const orphan = createTRPCRouter({ x: publicProcedure.query(() => 1) });\n' };
  global(run(tree, [lineChange("server/routers/orphan.ts", 2)]), "no_entry");
});

test("a router spreading another can't name its procedures", () => {
  const tree = {
    ...TRPC,
    "server/root.ts": [
      'import { createTRPCRouter } from "./trpc";',
      'import { runsRouter } from "./routers/runs";',
      "export const appRouter = createTRPCRouter({ ...runsRouter });",
      "",
    ].join("\n"),
  };
  // The spread reaches the handler as a reference, so the walk still has an entry: the whole API.
  const reach = run(tree, [editAt(tree, "server/routers/runs.ts", "get: publicProcedure")]);
  if (!reach.global) assert.ok(reach.surfaces.includes("/api/trpc/:trpc"), reach.surfaces.join());
});

// ---------------------------------------------------------------------------
// Bridges
// ---------------------------------------------------------------------------

const TASKS = {
  ...NEXT,
  "trigger/send.ts": 'import { task } from "@trigger.dev/sdk";\nexport const send = task({\n  id: "send-email",\n  run: async () => 1,\n});\n',
  "trigger/ids.ts": 'export const NIGHTLY_ID = "nightly-job";\n',
  "trigger/nightly.ts": 'import { task } from "@trigger.dev/sdk";\nimport { NIGHTLY_ID } from "./ids";\nexport const nightly = task({ id: NIGHTLY_ID, run: async () => 1 });\n',
  "app/api/send/route.ts": 'import { tasks } from "@trigger.dev/sdk";\nexport async function POST() { return tasks.trigger("send-email", {}); }\n',
  "app/api/nightly/route.ts": 'import { tasks } from "@trigger.dev/sdk";\nimport { NIGHTLY_ID } from "../../../trigger/ids";\nexport async function POST() { return tasks.trigger(NIGHTLY_ID, {}); }\n',
  "trigger/orphan.ts": 'import { task } from "@trigger.dev/sdk";\nexport const orphan = task({ id: "nobody-calls-me", run: async () => 1 });\n',
};

test("a Trigger task is reached by its id, literal or a constant", () => {
  bounded(run(TASKS, [editAt(TASKS, "trigger/send.ts", "run: async")]), ["/api/send"]);
  bounded(run(TASKS, [editAt(TASKS, "trigger/nightly.ts", "export const nightly")]), ["/api/nightly"]);
});

test("a task nobody dispatches has no entry", () => {
  global(run(TASKS, [lineChange("trigger/orphan.ts", 2)]), "no_entry");
});

test('fetch("/api/orders") bridges a route to its caller', () => {
  const tree = {
    ...NEXT,
    "app/api/orders/route.ts": "export async function GET() {}\n",
    "app/api/orders/[id]/route.ts": "export async function GET() {}\n",
    "lib/client.ts": 'export function load() { return fetch("/api/orders"); }\nexport function one(id) { return fetch(`/api/orders/${id}`); }\n',
    "app/a/page.tsx": 'import { load } from "../../lib/client";\nexport default function P() { return load(); }\n',
    "app/b/page.tsx": 'import { one } from "../../lib/client";\nexport default function P() { return one(1); }\n',
  };
  bounded(run(tree, [lineChange("app/api/orders/route.ts", 1)]), ["/a", "/api/orders"]);
  bounded(run(tree, [lineChange("app/api/orders/[id]/route.ts", 1)]), ["/api/orders/:id", "/b"]);
});

test("a server fetching its own absolute URL is bridged, by the path", () => {
  const tree = {
    ...NEXT,
    "app/api/orders/route.ts": "export async function GET() {}\n",
    "app/a/page.tsx": 'export default async function P() { return fetch("https://app.example.com/api/orders"); }\n',
    "app/b/page.tsx": "export default async function P() { return fetch(`${process.env.API}/api/orders`); }\n",
    "app/c/page.tsx": 'export default async function P() { return fetch(new URL("/api/orders", base)); }\n',
    "app/d/page.tsx": "export default async function P() { return fetch(`https://${host}/api/orders?x=1`); }\n",
    "app/e/page.tsx": 'export default async function P() { return fetch("https://stripe.com/v1/charges"); }\n',
  };
  bounded(run(tree, [lineChange("app/api/orders/route.ts", 1)]), ["/a", "/api/orders", "/b", "/c", "/d"]);
});

test("a regex can't start a comment and hide what comes after", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function x() {}\n",
    "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n',
    "app/b/page.tsx": 'const t = "a".replace(/\\/*$/, "");\nconst L = () => import("../../lib/x");\n/* a comment later on */\nexport default function P() { return L; }\n',
    "app/c/page.tsx": 'if (a) /\\/*x/.test(b);\nconst L = () => import("../../lib/x");\nexport default function P() { return L; }\n',
  };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a", "/b", "/c"]);
});

test("a regex after return is one", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function x() {}\n",
    "app/a/page.tsx": 'function f() { return /\\/*x/; }\nconst L = () => import("../../lib/x");\nexport default function P() { return [f, L]; }\n',
  };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a"]);
});

test("stripping stays linear: a file full of slashes costs no more than its size", () => {
  const big = "const a = 1 / 2;\n".repeat(60_000);
  const started = Date.now();
  run({ ...NEXT, "lib/big.ts": big, "lib/x.ts": "export function x() {}\n", "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n' }, [lineChange("lib/x.ts", 1)]);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
});

test("a division isn't a regex, and a comment after it still is", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function x() {}\n",
    "app/a/page.tsx": '// import "../../lib/x";\nconst q = (a) / 2; /* import("../../lib/x") */\nexport default function P() { return q; }\n',
    "app/b/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n',
  };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/b"]);
});

test("with Playwright's rootDir holding the app, a shared helper and a deleted page are the app's", () => {
  const tree = {
    ...NEXT,
    "apps/web/next.config.js": "module.exports = {};\n",
    "apps/web/tests/cart.spec.ts": 'import { fmt } from "../lib/fmt";\nimport { CartPage } from "./pages/cart";\ntest("x", () => CartPage(fmt));\n',
    "apps/web/tests/pages/cart.ts": "export function CartPage() {}\n",
    "apps/web/lib/fmt.ts": "export function fmt() {}\n",
    "apps/web/app/cart/page.tsx": 'import { fmt } from "../../lib/fmt";\nexport default function P() { return fmt(); }\n',
  };
  const input = { specFiles: ["apps/web/tests/cart.spec.ts"] };
  const shared = run(tree, [lineChange("apps/web/lib/fmt.ts", 1)], input);
  bounded(shared, ["/cart"]);
  assert.deepEqual(shared.changedTestFiles, ["apps/web/lib/fmt.ts"]);
  bounded(run(tree, [{ path: "apps/web/app/old/page.tsx", status: "deleted", binary: false, hunks: [{ newStart: 0, newCount: 0, removed: ["x"], added: [] }] }], input), ["/old"]);
  bounded(run(tree, [lineChange("apps/web/app/cart/page.tsx", 2)], input), ["/cart"]);
  bounded(run(tree, [lineChange("apps/web/tests/pages/cart.ts", 1)], input), []);
});

test("what reads as a document but isn't one widens", () => {
  global(run({ ...NEXT, "pages/about.md": "# x\n" }, [lineChange("pages/about.md", 1)]), "unplaced_file");
  global(run({ ...NEXT, "app/a/copy.md": "# x\n" }, [lineChange("app/a/copy.md", 1)]), "unplaced_file");
  const site = { "package.json": "{}\n", "docs/next.config.js": "module.exports = {};\n", "docs/app/page.tsx": "export default function P() {}\n", "docs/content/a.md": "# x\n", "docs/README.md": "# x\n" };
  bounded(run(site, [lineChange("docs/app/page.tsx", 1)]), ["/"]);
  global(run(site, [lineChange("docs/content/a.md", 1)]), "unplaced_file");
  bounded(run(site, [lineChange("docs/README.md", 1)]), []);
  const prompt = { ...NEXT, "lib/prompt.md": "x\n", "lib/p.ts": 'export const p = "lib/prompt.md";\n', "app/a/page.tsx": 'import { p } from "../../lib/p";\nexport default function P() { return p; }\n' };
  bounded(run(prompt, [lineChange("lib/prompt.md", 1)]), ["/a"]);
});

test("a tracked source file missing from a sparse checkout might import anything", () => {
  const tree = { ...NEXT, "lib/x.ts": "export function x() {}\n", "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n' };
  global(run(tree, [lineChange("lib/x.ts", 1)], { files: [...Object.keys(tree), "app/b/page.tsx"] }), "unread_file");
});

test("a global reach stays under the announce's cap too", () => {
  const changes = Array.from({ length: 6000 }, (_, i) => lineChange(`src/some/long/path/to/a/file/number/${i}/module-name.ts`, 1));
  const reach = run({ ...NEXT }, changes);
  global(reach, "too_many_files");
  assert.ok(Buffer.byteLength(JSON.stringify(reach)) <= 256 * 1024);
  assert.deepEqual(reach.changedFiles, [], "better no list than a refused announce");
});

// ---------------------------------------------------------------------------
// Second reviews: what the scanner doesn't positively understand reads as unknown
// ---------------------------------------------------------------------------

function hunk(file: string, line: number, removed: string[], added: string[]): FileChange {
  return { path: file, status: "modified", binary: false, hunks: [{ newStart: line, newCount: added.length, removed, added }] };
}

const SERVER = {
  "package.json": "{}\n",
  "server.js": 'const express = require("express");\nconst app = express();\napp.get("/basket", (req, res) => res.send(1));\napp.post("/keep", (req, res) => res.send(2));\n',
};

test("a route's path changing can't lose the old one", () => {
  global(run(SERVER, [hunk("server.js", 3, ['app.get("/cart", (req, res) => res.send(1));'], ['app.get("/basket", (req, res) => res.send(1));'])]), "removed_route");
  global(run(SERVER, [hunk("server.js", 4, ['app.delete("/gone", h);'], [])]), "removed_route");
  bounded(run(SERVER, [hunk("server.js", 3, ['app.get("/basket", (req, res) => res.send(0));'], ['app.get("/basket", (req, res) => res.send(1));'])]), ["/basket"]);
});

test("a procedure's name changing can't lose the old one", () => {
  const tree = { ...TRPC };
  global(run(tree, [hunk("server/routers/runs.ts", 5, ["  fetch: publicProcedure.query(() => 2),"], ["  get: publicProcedure.query(() => 2),"])]), "removed_route");
});

test("a spec importing the server doesn't make the app the tests' alone", () => {
  const tree = {
    ...SERVER,
    "app/cart.js": 'const router = require("express").Router();\nrouter.get("/cart", (req, res) => res.send(1));\nmodule.exports = router;\n',
    "server.js": 'const express = require("express");\nconst app = express();\napp.use("/", require("./app/cart"));\napp.listen(3000);\n',
    "e2e/a.spec.ts": 'import "../server";\ntest("x", () => {});\n',
    "e2e/pages/p.ts": 'export function P() {}\nsetup(P);\n',
    "e2e/b.spec.ts": 'import { P } from "./pages/p";\ntest("x", P);\n',
  };
  const input = { specFiles: ["e2e/a.spec.ts", "e2e/b.spec.ts"] };
  const cart = run(tree, [lineChange("app/cart.js", 2)], input);
  bounded(cart, ["/cart"]);
  assert.deepEqual(cart.changedTestFiles, ["app/cart.js"]);
  bounded(run(tree, [lineChange("e2e/pages/p.ts", 1)], input), []);
});

const FETCHES = (body: string) => ({
  ...NEXT,
  "lib/x.ts": "export function x() { return 1; }\n",
  "app/a/page.tsx": `import { x } from "../../lib/x";\nexport default async function P() { x(); ${body} }\n`,
});

for (const [why, body] of [
  ["a variable", "return fetch(url);"],
  ["a computed call", "return globalThis.fetch(url);"],
  ["all placeholders", "return fetch(`${a}${b}`);"],
  ["a client's computed path", 'return axios.get(url);'],
] as const) {
  test(`reached server code requesting ${why} can't be bounded`, () => {
    const tree = FETCHES(body);
    global(run(tree, [lineChange("lib/x.ts", 1)]), "unresolved_request");
  });
}

test("what a browser runs is the trace's business, not an unresolved request", () => {
  const tree = { ...FETCHES("return 1;"), "components/c.tsx": '"use client";\nimport { x } from "../lib/x";\nexport function C() { x(); return fetch(url); }\n', "app/b/page.tsx": 'import { C } from "../../components/c";\nexport default function P() { return C(); }\n' };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a", "/b"]);
});

test("a base before a path is that path, however it's written, with a client instance too", () => {
  const route = { ...NEXT, "app/api/orders/route.ts": "export async function GET() {}\n" };
  const tree = {
    ...route,
    "app/a/page.tsx": 'export default async function P() { return fetch(API + "/api/orders"); }\n',
    "app/b/page.tsx": 'export default async function P() { return globalThis.fetch(`${c["api"]}/api/orders`); }\n',
    "lib/http.ts": 'import axios from "axios";\nexport const api = axios.create({});\n',
    "app/c/page.tsx": 'import { api } from "../../lib/http";\nexport default async function P() { return api.get("/api/orders"); }\n',
    "app/d/page.tsx": 'export default async function P() { return fetch("/api/other"); }\n',
  };
  bounded(run(tree, [lineChange("app/api/orders/route.ts", 1)]), ["/a", "/api/orders", "/b", "/c"]);
});

test("a URL after a computed base must share a word with the route; a path written from / needs only one word of its own", () => {
  const settings = "app/[org]/settings/project/[acronym]/repository/page.tsx";
  const tree = {
    ...NEXT,
    [settings]: "export default function P() {}\n",
    "app/api/orders/route.ts": "export async function GET() {}\n",
    "app/github/page.tsx": "const hooks = (o, r, id) => fetch(`${GITHUB}/repos/${o}/${r}/hooks/${id}`);\nexport default function P() { return hooks; }\n",
    "app/own/page.tsx": "export default async function P() { return fetch(`${BASE}/api/orders`); }\n",
    "app/host/page.tsx": 'export default async function P() { return fetch("https://app.example.com/api/orders"); }\n',
    "app/written/page.tsx": "const f = (o, r, id) => fetch(`/repos/${o}/${r}/hooks/${id}`);\nexport default function P() { return f; }\n",
  };
  bounded(run(tree, [lineChange("app/api/orders/route.ts", 1)]), ["/api/orders", "/host", "/own"]);
  bounded(run(tree, [lineChange(settings, 1)]), ["/:org/settings/project/:acronym/repository", "/written"]);
});

test("a fetch of nothing but placeholders doesn't bridge, one with a word does", () => {
  const tree = {
    ...NEXT,
    "app/[org]/[project]/page.tsx": "export default function P() {}\n",
    "app/a/page.tsx": 'const f = (a, b) => fetch(`/${a}/${b}`);\nexport default function P() { return f; }\n',
    "app/b/page.tsx": 'const f = (a) => fetch(`/x/${a}`);\nexport default function P() { return f; }\n',
  };
  bounded(run(tree, [lineChange("app/[org]/[project]/page.tsx", 1)]), ["/:org/:project", "/b"]);
});

test("a fetch with a placeholder bridges a route with a word there", () => {
  const tree = {
    ...NEXT,
    "app/api/orders/export/route.ts": "export async function GET() {}\n",
    "app/a/page.tsx": "export default async function P() { return fetch(`/api/orders/${id}`); }\n",
  };
  bounded(run(tree, [lineChange("app/api/orders/export/route.ts", 1)]), ["/a", "/api/orders/export"]);
});

test("a document something reads isn't only a document", () => {
  const tree = { ...NEXT, "docs/prompt.md": "x\n", "lib/p.ts": 'export const p = "docs/prompt.md";\n', "app/a/page.tsx": 'import { p } from "../../lib/p";\nexport default function P() { return p; }\n' };
  bounded(run(tree, [lineChange("docs/prompt.md", 1)]), ["/a"]);
});

test("a dynamic import through an alias is an edge", () => {
  const tree = {
    ...NEXT,
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["./src/*"] } } }\n',
    "src/lib/x.ts": "export function x() {}\n",
    "app/a/page.tsx": 'const L = () => import("~/lib/x");\nexport default function P() { return L; }\n',
  };
  bounded(run(tree, [lineChange("src/lib/x.ts", 1)]), ["/a"]);
});

test("the bridges stay fast on a large tree", () => {
  const tree: Record<string, string> = { ...NEXT, "lib/x.ts": "export function x() {}\n", "app/api/orders/route.ts": 'import { x } from "../../../lib/x";\nexport async function GET() { return x(); }\n' };
  for (let i = 0; i < 6000; i++) tree[`app/p${i}/page.tsx`] = `import { x } from "../../lib/x";\nexport default async function P() { x(); return fetch("/api/p${i}"); }\n`;
  const started = Date.now();
  const reach = run(tree, [lineChange("lib/x.ts", 1)]);
  assert.equal(reach.global, true, "too many surfaces");
  assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`);
});

for (const path of ["/users{/:id}", "/user-:id", "/v:version/x", "/a/*/b", "/x(y)?"]) {
  test(`Express: ${path} isn't a matcher this reads`, () => {
    const tree = { "package.json": "{}\n", "s.js": `const app = require("express")();\nfunction h() {}\napp.get(${JSON.stringify(path)}, h);\n` };
    global(run(tree, [lineChange("s.js", 2)]), "unknown_route");
  });
}

test("custom pageExtensions aren't routes this reads", () => {
  const tree = { "package.json": '{"dependencies":{"next":"16"}}\n', "next.config.js": 'module.exports = { pageExtensions: ["page.tsx"] };\n', "app/a/page.tsx": "export default function P() {}\n" };
  global(run(tree, [lineChange("app/a/page.tsx", 1)]), "next_config_routing");
});

for (const [why, body] of [
  ["after an escaped slash in a division-looking place", 'const r = (x) / 2; const s = "a".split(/\\/*/);\nconst L = () => import("../../lib/x");\n/* later */'],
  ["after a block", 'function g() {}\n/\\/*x/.test(a);\nconst L = () => import("../../lib/x");\n/* later */'],
  ["after a string and an increment", 'let i = 0; i++ / 2; const q = "return" / 2;\nconst L = () => import("../../lib/x");'],
  ["in JSX", 'const j = <a href="/*">http://x</a>;\nconst L = () => import("../../lib/x");\n/* later */'],
] as const) {
  test(`what follows reads whole: ${why}`, () => {
    const tree = { ...NEXT, "lib/x.ts": "export function x() {}\n", "app/a/page.tsx": `${body}\nexport default function P() { return L; }\n` };
    bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a"]);
  });
}

test("a source file is never a document, and a markdown file only where documents live", () => {
  const tree = { "package.json": "{}\n", "docs/server.js": 'require("http").createServer();\n', "content/post.md": "# x\n", "docs/guide.md": "# x\n", "src/README.md": "# x\n", ".claude/notes.md": "x\n", "CHANGELOG.md": "x\n" };
  global(run(tree, [lineChange("docs/server.js", 1)]));
  global(run(tree, [lineChange("content/post.md", 1)]), "unplaced_file");
  for (const file of ["docs/guide.md", "src/README.md", ".claude/notes.md", "CHANGELOG.md"]) bounded(run(tree, [lineChange(file, 1)]), []);
});

test("instrumentation is a composition root: reaching it is global", () => {
  const tree = {
    ...NEXT,
    "lib/container.ts": "export function getContainer() {}\n",
    "instrumentation.ts": 'import { getContainer } from "./lib/container";\nexport function register() { getContainer(); }\n',
    "app/a/page.tsx": 'import { getContainer } from "../../lib/container";\nexport default function P() { return getContainer(); }\n',
  };
  global(run(tree, [lineChange("lib/container.ts", 1)]), "global_file");
});

// ---------------------------------------------------------------------------
// Express
// ---------------------------------------------------------------------------

const EXPRESS_APP = {
  "package.json": '{"dependencies":{"express":"5"}}\n',
  "app/server.js": [
    'const express = require("express");',
    'const cart = require("./cart");',
    'const { orders } = require("./orders");',
    'const handlers = require("./handlers");',
    "const app = express();",
    'app.get("/catalog", (req, res) => {',
    "  res.send(1);",
    "});",
    'app.get("/about", handlers.about);',
    'app.get("/users/:id", handlers.user);',
    'app.post("/api/cart/add", handlers.addToCart);',
    'app.use("/cart", cart);',
    'app.use("/orders", orders);',
    "app.listen(3000);",
    "",
  ].join("\n"),
  "app/cart.js": [
    'const express = require("express");',
    "const router = express.Router();",
    'router.get("/", (req, res) => res.send(1));',
    'router.post("/items", (req, res) => res.send(2));',
    "module.exports = router;",
    "",
  ].join("\n"),
  "app/orders.js": [
    'const { Router } = require("express");',
    "const orders = Router();",
    'orders.get("/:id", (req, res) => res.send(1));',
    "module.exports = { orders };",
    "",
  ].join("\n"),
  "app/handlers.js": [
    "exports.about = function about(req, res) { res.send(1); };",
    "exports.user = function user(req, res) { res.send(2); };",
    "function addToCart(req, res) { res.send(3); }",
    "exports.addToCart = addToCart;",
    "",
  ].join("\n"),
};

test("Express: a hunk in a literal route is its path", () => {
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/server.js", "res.send(1);")]), ["/catalog"]);
});

test("Express: a handler in another file reaches its routes, narrowed by the member read", () => {
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/handlers.js", "exports.about")]), ["/about"]);
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/handlers.js", "exports.user")]), ["/users/:id"]);
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/handlers.js", "function addToCart")]), ["/api/cart/add"]);
});

test("Express: a router mounted by a literal joins the paths", () => {
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/cart.js", 'router.get("/"')]), ["/cart"]);
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/cart.js", 'router.post("/items"')]), ["/cart/items"]);
  bounded(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/orders.js", 'orders.get("/:id"')]), ["/orders/:id"]);
});

test("Express: an inline require mount and an ESM router", () => {
  const tree = {
    "package.json": "{}\n",
    "server.mjs": 'import express from "express";\nimport cart from "./cart.mjs";\nconst app = express();\napp.use("/cart", cart);\napp.use("/inline", (await import("./other.mjs")).default);\n',
    "cart.mjs": 'import express from "express";\nconst router = express.Router();\nrouter.get("/x", () => 1);\nexport default router;\n',
    "other.mjs": "export default function other() {}\n",
  };
  bounded(run(tree, [lineChange("cart.mjs", 3)]), ["/cart/x"]);
  const req = {
    "package.json": "{}\n",
    "server.js": 'const express = require("express");\nconst app = express();\napp.use("/cart", require("./cart"));\n',
    "cart.js": 'const router = require("express").Router();\nrouter.get("/y", () => 1);\nmodule.exports = router;\n',
  };
  bounded(run(req, [lineChange("cart.js", 2)]), ["/cart/y"]);
});

test("Express: a router mounted by a variable is global", () => {
  const tree = {
    ...EXPRESS_APP,
    "app/server.js": EXPRESS_APP["app/server.js"].replace('app.use("/cart", cart);', 'const prefix = process.env.PREFIX;\napp.use(prefix, cart);'),
  };
  global(run(tree, [editAt(tree, "app/cart.js", 'router.get("/"')]), "unknown_route");
});

test("Express: a route with a computed path is global", () => {
  const tree = { "package.json": "{}\n", "s.js": 'const app = require("express")();\nfunction h() {}\napp.get(process.env.P, h);\n' };
  global(run(tree, [lineChange("s.js", 2)]), "unknown_route");
});

test("Express: middleware for everything is global; for a path, that path and beneath", () => {
  const tree = {
    "package.json": "{}\n",
    "s.js": 'const app = require("express")();\nfunction audit() {}\nfunction limit() {}\napp.use(audit);\napp.use("/api", limit);\n',
  };
  global(run(tree, [lineChange("s.js", 2)]), "global_surface");
  bounded(run(tree, [lineChange("s.js", 3)]), ["/api/**"]);
});

test("Express: app.get with one argument reads a setting, and isn't a route", () => {
  const tree = { "package.json": "{}\n", "s.js": 'const app = require("express")();\nfunction h() {}\napp.get("views");\nexport { h };\n' };
  global(run(tree, [lineChange("s.js", 3)]), "module_effect");
});

test("Express: a change to the app's construction reaches everything", () => {
  global(run(EXPRESS_APP, [editAt(EXPRESS_APP, "app/server.js", "const app = express()")]));
});

test("a server routing by hand in http.createServer has no entry", () => {
  const tree = {
    "package.json": "{}\n",
    "app/server.js": [
      'const http = require("http");',
      "function cart(req, res) { res.end(1); }",
      "const server = http.createServer((req, res) => {",
      '  if (req.url === "/cart") return cart(req, res);',
      "});",
      "server.listen(3000);",
      "",
    ].join("\n"),
  };
  global(run(tree, [editAt(tree, "app/server.js", "function cart")]));
});

// ---------------------------------------------------------------------------
// What can't be read
// ---------------------------------------------------------------------------

test("an unparseable file in the closure is global", () => {
  const tree = { ...NEXT, "app/a/page.tsx": "export default function P( {{{\n" };
  global(run(tree, [lineChange("app/a/page.tsx", 1)]), "unparsed_file");
});

test("an annotated async arrow in a ternary parses: one file like it must not make every change around it global", () => {
  const tree = {
    ...NEXT,
    "lib/x.ts": "export function x() { return 1; }\n",
    "app/a/route.ts": 'import { x } from "../../lib/x";\nconst r = 1 ? async (p: string): Promise<number | null> => {\n  return x();\n} : null;\nexport async function GET() { return r; }\n',
  };
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a"]);
});

test("a file over 1 MB in the closure is global; a 90 KB router parses whole", () => {
  const big = `export const x = 1;\n${"// pad\n".repeat(160_000)}`;
  const tree = { ...NEXT, "lib/big.ts": big, "app/a/page.tsx": 'import { x } from "../../lib/big";\nexport default function P() { return x; }\n' };
  global(run(tree, [lineChange("lib/big.ts", 1)]), "unparsed_file");
  const padded = ["export const appRouter = createTRPCRouter({", ...Array.from({ length: 2400 }, (_, i) => `  p${i}: publicProcedure.query(() => ${i}),`), "});", ""].join("\n");
  assert.ok(padded.length > 90_000);
  const router = {
    ...NEXT,
    "server/root.ts": padded,
    "app/api/trpc/[trpc]/route.ts": 'import { appRouter } from "../../../../server/root";\nexport const GET = (req) => fetchRequestHandler({ req, router: appRouter });\n',
  };
  bounded(run(router, [editAt(router, "server/root.ts", "p2399:")]), ["/api/trpc/p2399"]);
});

test("a tracked file missing from the tree, in the closure, is global", () => {
  const reach = run({ ...NEXT, "app/a/page.tsx": "export default function P() {}\n" }, [lineChange("lib/x.ts", 1)], { files: [...Object.keys(NEXT), "app/a/page.tsx", "lib/x.ts"] });
  global(reach);
});

// ---------------------------------------------------------------------------
// The test root
// ---------------------------------------------------------------------------

const SUITE = {
  ...NEXT,
  "e2e/cart.spec.ts": 'import { CartPage } from "./pages/cart";\nimport data from "./data.json";\ntest("x", () => CartPage(data));\n',
  "e2e/pages/cart.ts": "export function CartPage() {}\n",
  "e2e/data.json": "{}\n",
  "e2e/stray.txt": "not named\n",
  "app/a/page.tsx": "export default function P() {}\n",
};
const SPECS = { specFiles: ["e2e/cart.spec.ts"] };

test("a spec, a page object and a fixture go in changedTestFiles and pick nothing themselves", () => {
  for (const file of ["e2e/cart.spec.ts", "e2e/pages/cart.ts", "e2e/data.json"]) {
    const reach = run(SUITE, [lineChange(file, 1)], SPECS);
    bounded(reach, []);
    assert.deepEqual(reach.changedTestFiles, [file]);
    assert.deepEqual(reach.changedFiles, [file]);
  }
});

test("a file under the test root no spec reaches is global", () => {
  global(run(SUITE, [lineChange("e2e/stray.txt", 1)], SPECS), "unplaced_file");
});

test("with the config at the repository root the same holds, and an app file a spec imports counts as both", () => {
  const tree = {
    ...NEXT,
    "tests/cart.spec.ts": 'import { CartPage } from "./pages/cart";\nimport { fmt } from "../lib/fmt";\ntest("x", () => CartPage(fmt));\n',
    "tests/pages/cart.ts": "export function CartPage() {}\n",
    "lib/fmt.ts": "export function fmt() {}\n",
    "app/a/page.tsx": 'import { fmt } from "../../lib/fmt";\nexport default function P() { return fmt(); }\n',
  };
  const input = { specFiles: ["tests/cart.spec.ts"] };
  const page = run(tree, [lineChange("tests/pages/cart.ts", 1)], input);
  bounded(page, []);
  assert.deepEqual(page.changedTestFiles, ["tests/pages/cart.ts"]);
  const both = run(tree, [lineChange("lib/fmt.ts", 1)], input);
  bounded(both, ["/a"]);
  assert.deepEqual(both.changedTestFiles, ["lib/fmt.ts"]);
});

test("what only Playwright's config reaches is the suite's: a global setup isn't the app, even with a top-level effect", () => {
  const tree = {
    ...NEXT,
    "e2e/playwright.config.ts": 'export default { globalSetup: "./setup.ts" };\n',
    "e2e/setup.ts": 'import { vars } from "./vars";\nconsole.log(vars);\nexport default () => {};\n',
    "e2e/vars.ts": 'import { shared } from "../lib/shared";\nexport const vars = shared;\n',
    "e2e/a.spec.ts": 'import { vars } from "./vars";\ntest("x", () => vars);\n',
    "lib/shared.ts": "export const shared = 1;\n",
    "app/a/page.tsx": 'import { shared } from "../../lib/shared";\nexport default function P() { return shared; }\n',
  };
  bounded(run(tree, [lineChange("lib/shared.ts", 1)], { specFiles: ["e2e/a.spec.ts"] }), ["/a"]);
});

test("a unit test beside the code changes no app surface", () => {
  const tree = { ...NEXT, "lib/x.ts": "export function x() {}\n", "lib/x.test.ts": 'import { x } from "./x";\ntest("x", () => x());\n', "app/a/page.tsx": 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n' };
  bounded(run(tree, [lineChange("lib/x.test.ts", 1)]), []);
  bounded(run(tree, [lineChange("lib/x.ts", 1)]), ["/a"]);
});

// ---------------------------------------------------------------------------
// What's sent
// ---------------------------------------------------------------------------

test("reasons name the changed file behind each surface, and nothing of the source goes out", () => {
  const reach = run(SYMBOLS, [editAt(SYMBOLS, "lib/a.ts", "function used")]);
  assert.deepEqual(reach.reasons, [{ surface: "/a", file: "lib/a.ts" }]);
  assert.equal(reach.base, "b".repeat(40));
  assert.ok(!JSON.stringify(reach).includes("helper()"));
});

test("too many surfaces is global", () => {
  const tree: Record<string, string> = { ...NEXT, "lib/x.ts": "export function x() {}\n" };
  for (let i = 0; i < 2001; i++) tree[`app/p${i}/page.tsx`] = 'import { x } from "../../lib/x";\nexport default function P() { return x(); }\n';
  global(run(tree, [lineChange("lib/x.ts", 1)]), "too_many_surfaces");
});

// ---------------------------------------------------------------------------
// PQA-3201 A3: an interpolated segment folds to *+, which only widens
// ---------------------------------------------------------------------------

test("a fetch of /c/${c.id} reaches a two-segment route, which the old one-segment :id fold missed", () => {
  const tree = {
    ...NEXT,
    "app/c/timing/fleet-status/page.tsx": "export default function P() {}\n",
    "app/c/[id]/page.tsx": "export default function P() {}\n",
    "app/sweep/page.tsx": "export default async function P() { return Promise.all(CHALLENGES.map((c) => fetch(`/c/${c.id}`))); }\n",
  };
  bounded(run(tree, [lineChange("app/c/timing/fleet-status/page.tsx", 1)]), ["/c/timing/fleet-status", "/sweep"]);
  bounded(run(tree, [lineChange("app/c/[id]/page.tsx", 1)]), ["/c/:id", "/sweep"]);
});

test("a literal interpolation is inlined, not folded: /c/${\"\"} is /c and /c/${\"../status\"} is /status", () => {
  const tree = {
    ...NEXT,
    "app/c/[id]/page.tsx": "export default function P() {}\n",
    "app/c/page.tsx": "export default function P() {}\n",
    "app/status/page.tsx": "export default function P() {}\n",
    "app/empty/page.tsx": 'export default async function P() { return fetch(`/c/${""}`); }\n',
    "app/up/page.tsx": 'export default async function P() { return fetch(`/c/${"../status"}`); }\n',
  };
  bounded(run(tree, [lineChange("app/c/[id]/page.tsx", 1)]), ["/c/:id"]);
  bounded(run(tree, [lineChange("app/c/page.tsx", 1)]), ["/c", "/empty"]);
  bounded(run(tree, [lineChange("app/status/page.tsx", 1)]), ["/status", "/up"]);
});
