/** Next's entry conventions as routes, metadata routes included (Fable re-check B4). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { isMetadataFile, nextEntry } from "../src/reach/adapters/next";

test("metadata conventions are entries at the URL Next serves them: robots, sitemap, manifest, favicon, icons and social images, static or generated, nested under their segment", () => {
  const rows: Array<[string, string | null]> = [
    ["app/robots.ts", "/robots.txt"],
    ["app/robots.txt", "/robots.txt"],
    ["app/sitemap.ts", "/sitemap.xml"],
    ["app/sitemap.xml", "/sitemap.xml"],
    ["app/products/sitemap.ts", "/products/sitemap.xml"],
    ["app/manifest.ts", "/manifest.webmanifest"],
    ["app/manifest.json", "/manifest.json"],
    ["app/manifest.webmanifest", "/manifest.webmanifest"],
    ["app/favicon.ico", "/favicon.ico"],
    ["app/icon.tsx", "/icon"],
    ["app/icon.png", "/icon.png"],
    ["app/icon2.png", "/icon2.png"],
    ["app/apple-icon.png", "/apple-icon.png"],
    ["app/apple-icon.tsx", "/apple-icon"],
    ["app/opengraph-image.tsx", "/opengraph-image"],
    ["app/twitter-image.tsx", "/twitter-image"],
    ["app/blog/opengraph-image.tsx", "/blog/opengraph-image"],
    ["app/blog/[slug]/opengraph-image.png", "/blog/:slug/opengraph-image.png"],
    ["src/app/robots.ts", "/robots.txt"],
    ["apps/web/app/sitemap.ts", "/sitemap.xml"],
    ["app/sitemap.xml/route.ts", "/sitemap.xml"],
    ["app/robots.txt/route.js", "/robots.txt"],
    ["app/page.tsx", "/"],
    ["app/robots.md", null],
    ["app/lib/robots.ts", "/lib/robots.txt"],
    ["pages/robots.ts", "/robots"],
    ["app/_private/robots.ts", null],
  ];
  for (const [file, expected] of rows) assert.equal(nextEntry(file, ["", "apps/web"]), expected, file);
  for (const name of ["robots.ts", "sitemap.xml", "manifest.webmanifest", "favicon.ico", "icon.png", "opengraph-image.tsx", "twitter-image2.jpg"]) assert.equal(isMetadataFile(name), true, name);
  for (const name of ["page.tsx", "route.ts", "layout.tsx", "robots.md", "icon.d.ts"]) assert.equal(isMetadataFile(name), false, name);
});
