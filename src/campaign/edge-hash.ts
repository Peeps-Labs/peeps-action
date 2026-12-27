/**
 * Which copy of peeps' `coverage-campaign/edge/` this action holds in `edge/`:
 * `rootHash` of that folder. A job says it when it attaches, and Peeps turns
 * away one whose copy is another. Written down here because `dist/` is one
 * bundled file with no folder to hash; `test/campaign-edge.test.ts` checks it.
 */
export const EDGE_HASH = "a494b5dbc07034e6ed84dc5d36bf37cab56b3d5dc2ffa293e2b8023bb1159442";
