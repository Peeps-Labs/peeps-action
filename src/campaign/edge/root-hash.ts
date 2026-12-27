/**
 * One value for everything in this folder. peeps-action holds a copy of it and
 * names the hash it was taken at, so either side can tell whether the two are
 * still the same.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** What is copied: every file but the tests. The folder has no folders in it. */
export const sharedFiles = (dir: string) =>
  readdirSync(dir)
    .filter((file) => !file.endsWith(".test.ts"))
    .sort();

/** The sha256 of a "<sha256>  <file>" line for each, as load testing's MANIFEST is hashed. */
export const rootHash = (dir: string) =>
  sha256(
    sharedFiles(dir)
      .map((file) => `${sha256(readFileSync(path.join(dir, file)))}  ${file}\n`)
      .join(""),
  );
