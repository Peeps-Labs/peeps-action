/**
 * `src/campaign/edge/` is peeps' folder, byte for byte. Its own tests are in
 * peeps; here only that the copy is whole, and that the hash a job sends is
 * this copy's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { rootHash, sharedFiles } from "../src/campaign/edge/root-hash";
import { EDGE_HASH } from "../src/campaign/edge-hash";

const dir = path.resolve(__dirname, "../src/campaign/edge");

test("the copy is the one EDGE_HASH names", () => {
  assert.deepEqual(sharedFiles(dir), ["breaking-proxy.ts", "edge-break.ts", "exchange.ts", "no-proxy.ts", "request-rules.ts", "root-hash.ts", "wire.ts", "words.ts"]);
  assert.equal(rootHash(dir), EDGE_HASH);
});

test("SOURCE says where the copy is from, at the same hash", () => {
  const source = readFileSync(path.resolve(__dirname, "fixtures/campaign-edge/SOURCE"), "utf8");
  assert.match(source, /repository: Peeps-Labs\/peeps\ncommit: +[0-9a-f]{40} /);
  assert.match(source, /path: +src\/server\/coverage-campaign\/edge\/\n/);
  assert.match(source, new RegExp(`root hash: +${EDGE_HASH} `));
});
