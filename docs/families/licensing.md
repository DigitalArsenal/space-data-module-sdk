# Licensing

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Protect a module's bytes, grant them to a licensee, and open them on the
licensee's side. The family covers sealing, grants, key wrapping and client
decryption. It does not decide prices or take payments.

What an author does to protect and sign an artifact is on
[Protect and sign](../protect-and-sign.html). This page is about the modules that
carry a protected artifact to the person allowed to run it.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it does | Records in and out |
| --- | --- | --- |
| `licensing/core` | Both roles in one module: the server publishes, retires and grants; the client asks for a grant, decrypts and verifies | `$LCF`, `$LCH`, `$LPF`, `$PLG`, `$FIL` to `$LCH`, `$LGR`, `$PLG`, `$FIL` |
| `licensing/client-decrypt` | Opens a protected artifact from its grant, post-quantum only, with no host calls | `$LGR`, `$KMF`, `$FIL` to `$FIL` |
| `licensing/publication-seal` | Seals file bytes into a protected publication | `$FIL`, `$KMF` to `$FIL` |

A contract for this family will have to fix at least these rules:

- No key leaves the module on a port that is not declared to carry one, and none
  is written to a log or an error message.
- A grant that fails any check yields no bytes. There is no partial decrypt.
- The license terms are data in the grant. The module enforces what the record
  says and adds nothing of its own.

## Declaring it

Declare `"pluginFamily": "licensing"` (SDK 0.30.0 or later). The modules above
were built before the member existed and declare `infrastructure` until their
repository releases them again.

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
as the modules above do, declare `"pluginFamily": "licensing"`, and expect to migrate to the family ABI
when it is ratified.
