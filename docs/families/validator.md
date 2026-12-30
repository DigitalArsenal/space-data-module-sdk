# Validator

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Decide whether records can be relied on before anything uses them: the signature
and the signer, the content ID, physical bounds, continuity, and the rules a
publication must meet. A validator returns the verdict and the reason. It does
not repair what it is given.

The SDK's own checks on a module artifact are not part of this family. They are
the [conformance kit](../conformance.html) and the compliance commands, and they
run on modules rather than in them.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it checks | Records in and out |
| --- | --- | --- |
| `gnc/plan-reader` | A signed burn plan: the ML-DSA-65 signature against the key the caller trusts, the content ID, then every record. A plan that fails any check is refused whole | `$PNM`, `$REC`, `$EPM` to `$MNV`, `$ACU`, `$APM`, `$GNC` |
| `analysis/skydex-vetter` | A finding offered to a public sky catalog: schema, size, secrets, duplicates | `$ADF`, `$FIL` to `$ADF`, `$RPT` |

One closed first-party validator ships as well.

## Declaring it

Declare `"pluginFamily": "validator"`. `gnc/plan-reader` does;
`analysis/skydex-vetter` declares `analysis`.

A silent pass does more harm here than in any other family. A validator should
say what it did not check, and should have a test in which a bad record is
refused.

## What ratification requires

A family reaches Designed when an ABI has been drafted against a real consumer,
and Shipped only when all of the following exist:

- A single `.fbs` schema as the source of the wire layout.
- A generated ABI header with size and offset locks, plus a drift gate that
  fails when the schema and the committed header disagree.
- Declared units and frames per field, named sentinels, and named negative error
  codes.
- A conformance kit carrying its own negative control, and a reference module.
- A stated tri-runtime parity envelope.
- Exactly one generic consumer port.

Until then there is no family ABI to build against. Build a records-in,
records-out module through the [BYO-wasm quickstart](../byo-wasm-quickstart.html),
as the modules above do, declare `"pluginFamily": "validator"`, and expect to migrate to the family ABI
when it is ratified.
