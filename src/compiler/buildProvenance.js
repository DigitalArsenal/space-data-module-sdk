// <package>/dist/build-provenance.json: what built a module's dist (the SDK, the spacedatastandards.org pin and
// the families generated from it, the compiler lane, the thread model, the artifact digest, the signer). A build
// record kept beside the artifact, never data at a module port. Written the way the guest-link metadata is
// (writeGuestLinkFiles): the SDK's canonical encoding, keys sorted, so the same build writes the same bytes, and a
// module's build script holds no JSON encoder of its own.
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

import { canonicalBytes } from "../auth/canonicalize.js";

/** Write `provenance` (a plain object) to `file`, creating its directory. Returns the bytes written. */
export async function writeBuildProvenance(file, provenance) {
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) {
    throw new TypeError("writeBuildProvenance needs a provenance object.");
  }
  const body = canonicalBytes(provenance);
  const bytes = new Uint8Array(body.length + 1);
  bytes.set(body, 0);
  bytes[body.length] = 0x0a;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return bytes;
}
