# AGENTS

This directory is the reference implementation for manifest encoding,
normalization, and round-trip behavior.

## What Authors Should Use It For

- Keep manifest encode/decode round-trips stable.
- Prefer canonical SDS schema names and file identifiers; do not add repo-local
  aliases when a standards name already exists.

## Module Families

- `schemas/PluginManifest.fbs` is the source of `PluginFamily`. It is append-only.
  After an edit run `node scripts/generate-orbpro-bindings.mjs --plugin-family`;
  `npm run check:generated-bindings` fails when the bindings are stale.
- `normalize.js` maps each member to its name, its `$CCT` capability class and its
  legacy `$PLG` category. `families.js` is the one home of the harness-family
  taxonomy: the site, `docs/llms.txt` and `src/graph` all read it.
- A new member needs all three, a page under `docs/families/`, a row in
  `docs/harness-family-matrix.md`, and `npm run build:docs`.
  `test/plugin-family-coverage.test.js` fails until they agree.

## Note

Use the public manifest helpers from this repo to build manifests. Only edit
this directory when you are intentionally changing the manifest standard.
