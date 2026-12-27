/**
 * Which copy of peeps' `coverage-campaign/edge/` this action holds in `edge/`:
 * `rootHash` of that folder. A job says it when it attaches, and Peeps turns
 * away one whose copy is another. Written down here because `dist/` is one
 * bundled file with no folder to hash; `test/campaign-edge.test.ts` checks it.
 */
export const EDGE_HASH = "03db9250405bff372cd6cadf99b74f861e108c186ec333d4b6aece31eaeff7da";
