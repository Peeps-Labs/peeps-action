# Vendored code

`artifact-scrubber.mjs` is Peeps' masker for test artifacts. The action runs it
on a run's files before uploading them (`src/mask-artifacts.ts`), and a
Peeps-hosted run uses the same program. It reads files and writes masked
copies. It makes no network calls.

It is built, not written, here. To update it, in the peeps repository:

```bash
npm run artifact-scrubber:build
cp dist/artifact-scrubber.mjs <this repository>/vendor/
```

Its source is `src/server/security/artifact-redaction/scrub-cli.ts`, and
`docs/artifacts/README.md` there ("Masked on the runner") says what it masks.
