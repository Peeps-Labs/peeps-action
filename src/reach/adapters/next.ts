/**
 * Next.js conventions: which files are entries, and the route matcher of each. A
 * segment `[id]` is `:id`, `[...rest]` is `*`, `[[...rest]]` is `**`, and a route
 * group or a parallel slot adds nothing. A convention this doesn't know is no entry.
 */
import path from "node:path/posix";
import type { ConventionFactory } from "../convention";

const PAGE = /^page\.[cm]?[jt]sx?$/;
const ROUTE = /^route\.[cm]?[jt]sx?$/;
const BENEATH = /^(?:layout|template|loading|error|not-found|default|global-error)\.[cm]?[jt]sx?$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
const CONFIG = /^next\.config\.[cm]?[jt]s$/;
const ROOT_LAYOUT = /^(?:src\/)?app\/layout\.[cm]?[jt]sx?$|^(?:src\/)?pages\/_(?:app|document)\.[cm]?[jt]sx?$/;
const ROOT_FILE = /^(?:src\/)?(?:middleware|proxy)\.[cm]?[jt]s$/;
const INSTRUMENTATION = /^(?:src\/)?instrumentation(?:-client)?\.[cm]?[jt]sx?$/;

/** Where Next is configured, or a dependency: and whether a route's URL is no longer its file's. */
function rootsOf(files: string[], read: (file: string) => string): { roots: string[]; moved: boolean } {
  const roots = new Set<string>();
  let moved = false;
  for (const file of files) {
    const base = path.basename(file);
    const dir = path.dirname(file) === "." ? "" : path.dirname(file);
    if (CONFIG.test(base)) {
      roots.add(dir);
      try {
        if (/\b(?:basePath|rewrites|i18n|pageExtensions)\b/.test(read(file))) moved = true;
      } catch {
        moved = true;
      }
    } else if (base === "package.json") {
      try {
        const { dependencies, devDependencies } = JSON.parse(read(file)) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
        if (dependencies?.next !== undefined || devDependencies?.next !== undefined) roots.add(dir);
      } catch {
        // An unreadable package.json names no framework.
      }
    }
  }
  return { roots: [...roots], moved };
}

/** The path below a Next root, for each root holding this file. */
function belowRoots(file: string, roots: string[]): string[] {
  return roots.filter((root) => root === "" || file.startsWith(`${root}/`)).map((root) => (root === "" ? file : file.slice(root.length + 1)));
}

export const next: ConventionFactory = ({ files, read }) => {
  const { roots, moved } = rootsOf(files, read);
  return {
    refusal: () => (moved ? "next_config_routing" : null),
    isGlobalFile: (file) => CONFIG.test(path.basename(file)) || belowRoots(file, roots).some((rest) => ROOT_LAYOUT.test(rest) || ROOT_FILE.test(rest)),
    isGlobalSymbol: (file) => belowRoots(file, roots).some((rest) => INSTRUMENTATION.test(rest)),
    fileSurface: (file) => reachSurface(file, roots, read),
    ownsFile: (file) =>
      belowRoots(file, roots).some((rest) => /^(?:src\/)?(?:app|pages)\//.test(rest)) ||
      roots.some((root) => root !== "" && file.startsWith(`${root}/`) && !/(?:^|\/)(?:README|CHANGELOG|LICENSE)[^/]*$/i.test(file)),
  };
};

/** The surface of an entry file, or null when it isn't one. */
/**
 * The page a `/_next/data/<buildId>/<path>.json` request runs: Next serves a Pages Router page's
 * getServerSideProps/getStaticProps data there, so it is a request to `/<path>` (`index.json` is
 * `/`). `undefined` for any other path; `null` for a data path whose page can't be read (no page
 * segment, not `.json`), which could be any page's.
 */
export function dataRoutePage(p: string): string | null | undefined {
  if (!p.startsWith("/_next/data/")) return undefined;
  const m = /^\/_next\/data\/[^/]+\/(.+)\.json$/.exec(p);
  if (!m) return null;
  const page = m[1]!;
  return page === "index" ? "/" : `/${page.replace(/\/index$/, "")}`;
}

export function nextEntry(file: string, roots: string[]): string | null {
  for (const root of roots) {
    const prefix = root === "" ? "" : `${root}/`;
    if (!file.startsWith(prefix)) continue;
    const rest = file.slice(prefix.length);
    for (const dir of ["app/", "src/app/"]) {
      if (rest.startsWith(dir)) {
        const surface = appEntry(rest.slice(dir.length));
        if (surface) return surface;
      }
    }
    for (const dir of ["pages/", "src/pages/"]) {
      if (rest.startsWith(dir)) {
        const surface = pagesEntry(rest.slice(dir.length));
        if (surface) return surface;
      }
    }
  }
  return null;
}

/**
 * The App Router's metadata conventions (Fable re-check B4), each at the URL Next serves it, as the
 * build's `app-paths-manifest` keys it (`/robots.txt/route`, `/icon.png/route`, `/opengraph-image/route`):
 * a generated `robots.ts`, `sitemap.ts` or `manifest.ts` gets its file's extension; a generated image
 * route is the bare name; a static file keeps its own name. `generateSitemaps` entries (`/sitemap/0.xml`)
 * are not read here: a request to one keeps its literal path.
 */
const METADATA_GENERATED: Record<string, string> = { robots: "robots.txt", sitemap: "sitemap.xml", manifest: "manifest.webmanifest" };
const METADATA_IMAGE = /^(?:icon|apple-icon|opengraph-image|twitter-image)\d*$/;
const METADATA_STATIC = /^(?:robots\.txt|sitemap\.xml|manifest\.(?:json|webmanifest)|favicon\.ico|(?:icon|apple-icon|opengraph-image|twitter-image)\d*\.(?:ico|jpe?g|png|svg|gif|webp))$/;

/** The URL segment a metadata file is served at, or null when the name is no metadata convention. */
function metadataEntry(name: string): string | null {
  if (METADATA_STATIC.test(name)) return name;
  const code = /^([a-z-]+\d*)\.[cm]?[jt]sx?$/.exec(name);
  if (!code) return null;
  const stem = code[1]!;
  if (Object.hasOwn(METADATA_GENERATED, stem)) return METADATA_GENERATED[stem]!;
  return METADATA_IMAGE.test(stem) ? stem : null;
}

/** Metadata Next injects into the <head> of every page under the file's segment: icons, social images, the manifest, the favicon. */
const HEAD_INJECTED = /^(?:(?:icon|apple-icon|opengraph-image|twitter-image)\d*\.[a-z0-9]+|manifest\.[a-z]+|favicon\.ico)$/;
const SITEMAP_CODE = /^sitemap\.[cm]?[jt]sx?$/;

/**
 * What a file serves on the reach path (Fable re-check 2, B6): the metadata Next injects into every page's <head>
 * under its segment (`icon`, `apple-icon`, `opengraph-image`, `twitter-image`, `manifest`, `favicon.ico`) is that
 * segment's layout surface (`/**` at the root: everything, as a layout), never its own URL, since a change rewrites
 * every page beneath; a sitemap with `generateSitemaps` serves `/sitemap/<id>.xml`, so `/sitemap/*`; one that can't
 * be read (deleted) has no surface, as before. Everything else is `nextEntry`'s (robots, a plain sitemap, pages, routes).
 */
export function reachSurface(file: string, roots: string[], read: (file: string) => string): string | null {
  for (const rest of belowRoots(file, roots)) {
    for (const dir of ["app/", "src/app/"]) {
      if (!rest.startsWith(dir)) continue;
      const parts = rest.slice(dir.length).split("/");
      const name = parts.pop()!;
      const segments = routeSegments(parts);
      if (segments === null) return null;
      if (HEAD_INJECTED.test(name) && metadataEntry(name) !== null) return join([...segments, "**"]);
      if (SITEMAP_CODE.test(name)) {
        let text: string;
        try {
          text = read(file);
        } catch {
          return null;
        }
        return /\bgenerateSitemaps\b/.test(text) ? join([...segments, "sitemap", "*"]) : join([...segments, "sitemap.xml"]);
      }
    }
  }
  return nextEntry(file, roots);
}

/** Whether a file name is an App Router metadata convention (`isMetadataFile("robots.ts")`). */
export function isMetadataFile(name: string): boolean {
  return metadataEntry(name) !== null;
}

function appEntry(rest: string): string | null {
  const parts = rest.split("/");
  const name = parts.pop()!;
  const segments = routeSegments(parts);
  if (segments === null) return null;
  if (PAGE.test(name) || ROUTE.test(name)) return join(segments);
  if (BENEATH.test(name)) return join([...segments, "**"]);
  const metadata = metadataEntry(name);
  if (metadata !== null) return join([...segments, metadata]);
  return null;
}

function pagesEntry(rest: string): string | null {
  if (!SOURCE.test(rest)) return null;
  const parts = rest.replace(SOURCE, "").split("/");
  if (parts[parts.length - 1] === "index") parts.pop();
  if (parts[0]?.startsWith("_")) return null;
  const segments = routeSegments(parts);
  return segments === null ? null : join(segments);
}

function routeSegments(parts: string[]): string[] | null {
  const out: string[] = [];
  for (const part of parts) {
    if (part.startsWith("@")) continue;
    // An intercepting route, `(.)photo`, shows another route's page: not read here.
    if (/^\(\.+\)/.test(part)) return null;
    if (part.startsWith("(") && part.endsWith(")")) continue;
    if (part.startsWith("_")) return null;
    const optional = /^\[\[\.\.\.(.+)\]\]$/.exec(part);
    if (optional) { out.push("**"); continue; }
    const catchAll = /^\[\.\.\.(.+)\]$/.exec(part);
    if (catchAll) { out.push("*"); continue; }
    const param = /^\[(.+)\]$/.exec(part);
    out.push(param ? `:${param[1]}` : part);
  }
  return out;
}

function join(segments: string[]): string {
  return `/${segments.join("/")}`;
}
