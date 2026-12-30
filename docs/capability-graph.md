# Capability graph

`space-data-module graph` answers questions about a set of modules from their
manifests alone: which module produces a record, which modules can read it, how
to get from one record to another, and what a change would reach. It reads
`plugin-manifest.json` files on disk. It opens no network connection, runs no
module and sends nothing anywhere.

Run a search before writing a new module. The capability may already exist.

## Commands

Point it at one or more module repositories with `--root`, which may be repeated.
With no `--root` it reads the current directory.

```sh
# Find modules, methods, families and record types by word
npx space-data-module graph search "solar array" --root ./modules

# Everything known about one module, one family or one record type
npx space-data-module graph explain analysis/reentry --root ./modules
npx space-data-module graph explain family:dynamics --root ./modules
npx space-data-module graph explain OEM.fbs --root ./modules

# Who writes a record, and who reads it
npx space-data-module graph producers OEM.fbs --root ./modules
npx space-data-module graph consumers OEM.fbs --root ./modules

# Do these modules fit together, and what is still missing
npx space-data-module graph compose analysis/schedule-bridge analysis/mission-scheduler --root ./modules

# The shortest chain of modules from one record to another
npx space-data-module graph path OMM.fbs CDM.fbs --root ./modules --depth 6

# What could be affected downstream
npx space-data-module graph impact analysis/reentry --root ./modules --depth 3

# Does every module belong to a documented family
npx space-data-module graph coverage --root ./modules --root ./more-modules
```

| Option | Meaning |
| --- | --- |
| `--root <dir>` | A module repository to read. Repeat it for several |
| `--depth <n>` | The longest chain for `path` (default 6), or the number of hops for `impact` (default 3) |
| `--limit <n>` | The number of results from `search` |
| `--json` | Print the whole result as JSON |

A record type is named by its schema (`OEM.fbs`), its code (`OEM`) or its file
identifier (`$OEM`). Quote the last form, because a shell reads `$OEM` as a
variable: `'$OEM'`.

A module is named by its `pluginId` or by its path under a root. If two modules
share a `pluginId`, name the one you mean by path; an ambiguous name is refused.

## How modules are linked

Two modules are linked when an output port of one and an input port of the other
accept the same type. The comparison is the SDK's own `payloadTypeRefsMatch`:
wire format, schema name, file identifier, root type, and the version and hash
where a port states them.

- **A port that accepts any FlatBuffer never links.** It would connect to
  everything and say nothing. `explain` shows such ports.
- **A path goes through methods.** Each step enters and leaves one method, so a
  module that reads `$OMM` in one method and writes `$CDM` in another is not a
  path. Each step also lists the other inputs that method requires.
- **Impact is an upper bound.** It works on whole modules. It shows what could be
  reached, not what will change.

## What a link does not prove

The graph compares types, not meanings. `$PCE` carries named parameters and
`MCFG` carries settings, and many unrelated modules use both. A path through
either is possible on paper and may mean nothing. The same record can also carry
another frame, time scale or unit than the reader expects. Treat a path as a
candidate and read both manifests. [`flow check`](families/flow.html) applies
more rules than this graph does, and it has the last word on a real composition.

## Coverage

`coverage` checks that every manifest's `pluginFamily` is in the SDK vocabulary
and that its [family](index.html) has a page on this site. It exits with code 1,
and names the modules, when any is not accounted for or when it finds no modules
at all, so it can gate a repository's CI.

The totals count modules by declared family, by harness family and by `$CCT`
capability class. A module that still declares the deprecated `basilisk` family
is counted as accounted for and listed separately.

## What is read, and what is skipped

Every `plugin-manifest.json` under a root counts, except below directories named
`.git`, `node_modules`, `dist`, `fixtures`, `test` or `tests`. A manifest that
cannot be parsed is reported as unreadable rather than left out in silence.
Results do not depend on the order in which the files are found.

## From JavaScript

```js
import {
  buildCapabilityGraph,
  searchGraph,
  explainNode,
  findSchemaProducers,
  findSchemaConsumers,
  composeModules,
  findSchemaPath,
  findImpact,
  auditCoverage,
} from "space-data-module-sdk";

const graph = buildCapabilityGraph({ roots: ["./modules"] });
const chain = findSchemaPath(graph, "OMM.fbs", "CDM.fbs", { maxDepth: 6 });
const audit = auditCoverage(graph);
```

These functions read files, so they run in Node, not in a browser. The code is
`src/graph/capabilityGraph.js`.
