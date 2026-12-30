# Flow

**Status: EXPERIMENTAL.** The compiler, the runtime hosts and the checks ship in
this SDK, and first-party nodes run flows compiled with them. The flow document
format and the composed artifact have no ratified schema and no conformance kit,
and both still change between SDK releases.

## Scope

Many modules joined into one. A flow is a document that names its nodes, the
module each one runs, and the edges from output ports to input ports. The
compiler checks the types on every edge and produces one signed WebAssembly
artifact. A host loads it, gives each node its own instance, and moves records
along the edges.

A flow computes nothing itself. Work that belongs in C++ goes in a module, and
the flow calls it.

## What exists today

| Piece | Where |
| --- | --- |
| Check a flow document against the manifests it uses | `space-data-module flow check <flow.json> --deps <root>` |
| Compile it to one artifact | `space-data-module flow compile <flow.json> --deps <root>` |
| The compiler as a library | `space-data-module-sdk/flow/compiler`, `src/flow/flowCompiler.js` |
| Browser host, with children verified by hash and signature | `createIsomorphicFlowRuntimeHost` in `src/flow/isomorphicFlowHost.js` |
| WasmEdge host | `createWasmEdgeFlowRuntimeHost` in `space-data-module-sdk/flow/wasmedge` |

Rules the compiler enforces:

- A composed flow does not declare its runtime targets. It derives them from its
  parts, and a part that costs it a runtime is named.
- An edge joins two ports that accept a common type.
- A flow that runs a [data proxy](data-proxy.html) keeps no records, and if it
  serves HTTP it serves only the records route.
- A repeated `edgeId` is refused.

First-party flows built this way ingest data sources, serve data proxies, build
an object catalog, answer public queries and report node status. Composed
artifacts declare `"pluginFamily": "flow"`; the compiler writes that manifest.

To find which modules can feed one another before writing a flow, use
[`space-data-module graph compose`](../capability-graph.html).

## Declaring it

Do not write a manifest for a flow by hand. The compiler derives it, with the
`flow` family, from the document and its parts.

## What remains before Shipped

- A ratified `.fbs` source for the flow document and for the runtime tables
  inside the artifact.
- A conformance kit: a set of flows with known outputs, and a planted defect the
  kit must catch, run through every host.
- A stated parity envelope between the browser and WasmEdge hosts.
