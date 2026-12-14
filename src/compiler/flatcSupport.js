import path from "node:path";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { FlatcRunner } from "flatc-wasm";

const require = createRequire(import.meta.url);
const SDS_ROOT = path.dirname(require.resolve("spacedatastandards.org/package.json"));
const SDS_SCHEMA_DIR = path.join(SDS_ROOT, "schema");

let flatcRunnerPromise = null;
let flatbuffersCppRuntimeHeadersPromise = null;
let invokeCppSchemaHeadersPromise = null;

function loadFlatcRunner() {
  if (!flatcRunnerPromise) {
    flatcRunnerPromise = FlatcRunner.init();
  }
  return flatcRunnerPromise;
}

async function loadSdsInvokeSchemaFiles() {
  return {
    "/sds/TAB/main.fbs": await readFile(
      path.join(SDS_SCHEMA_DIR, "TAB/main.fbs"),
      "utf8",
    ),
    "/sds/PIV/main.fbs": await readFile(
      path.join(SDS_SCHEMA_DIR, "PIV/main.fbs"),
      "utf8",
    ),
  };
}

function rewriteGeneratedHeaderGuard(content, guardName) {
  return String(content).replaceAll("FLATBUFFERS_GENERATED_MAIN_H_", guardName);
}

export async function getFlatbuffersCppRuntimeHeaders() {
  if (!flatbuffersCppRuntimeHeadersPromise) {
    flatbuffersCppRuntimeHeadersPromise = (async () => {
      const flatc = await loadFlatcRunner();
      return flatc.getEmbeddedRuntime("cpp");
    })();
  }
  return flatbuffersCppRuntimeHeadersPromise;
}

const SDS_INCLUDE = /^\s*include\s+"\.\.\/([A-Z0-9_]+)\/main\.fbs"\s*;/gm;

// flatc as the space-data-network-modules repository runs it for module sources
// (scripts/lib/sds-cpp-headers.mjs, generateSdsHeaders): object API, C++17
// (scoped enums: pvnSourceKind::Observation), field names as the IDL spells them.
const SDS_CPP_FLAGS = Object.freeze(["--cpp", "--cpp-std", "c++17", "--gen-object-api", "--preserve-case", "--no-warnings"]);
let sdsCppRun = 0;

/**
 * One C++ translation-unit prefix (object API) for the SDS families a module
 * reads or writes, generated from the module's OWN spacedatastandards.org pin
 * (`standardsRoot`, default SPACE_DATA_STANDARDS_ROOT, else the SDK's pin).
 *
 * Every family named and every family it includes is generated ON ITS OWN, once,
 * in dependency order (each family after the families it includes), its include
 * guard renamed (every SDS header is "main_generated.h") and its includes
 * dropped: a shared include (RFM, through both SIT and TDM) is defined once. The
 * output is byte-identical to the modules repository's generateSdsHeaders for
 * the same families and pin. The code sits in an anonymous namespace: a flow
 * links several modules into one artifact, and two modules built on different
 * SDS releases must each keep their own layout.
 *
 * @param {string[]} codes - SDS family codes, e.g. ["SPW"].
 * @param {{standardsRoot?: string}} [options]
 * @returns {Promise<{header: string, families: string[]}>} families in dependency order.
 */
export async function generateSdsCppHeaders(codes, options = {}) {
  const root = path.resolve(
    options.standardsRoot ?? process.env.SPACE_DATA_STANDARDS_ROOT ?? SDS_ROOT,
  );
  const sources = new Map();
  const families = [];
  const visiting = new Set();
  const visit = async (code) => {
    if (!/^[A-Z0-9_]+$/.test(String(code))) {
      throw new Error(`generateSdsCppHeaders: "${code}" is not an SDS family code.`);
    }
    if (families.includes(code)) return;
    if (visiting.has(code)) throw new Error(`generateSdsCppHeaders: include cycle through ${code}.`);
    visiting.add(code);
    const source = await readFile(path.join(root, "schema", code, "main.fbs"), "utf8");
    sources.set(code, source);
    for (const match of source.matchAll(SDS_INCLUDE)) await visit(match[1]);
    visiting.delete(code);
    families.push(code);
  };
  for (const code of codes) await visit(code);
  if (families.length === 0) throw new Error("generateSdsCppHeaders: name at least one SDS family.");

  const flatc = await loadFlatcRunner();
  const dir = `/sds-cpp-${++sdsCppRun}`;
  const written = [];
  try {
    for (const code of families) {
      const file = `${dir}/schemas/${code}/main.fbs`;
      flatc.mountFile(file, sources.get(code));
      written.push(file);
    }
    const headers = [];
    for (const code of families) {
      const out = `${dir}/out/${code}`;
      flatc.mountFile(`${out}/.keep`, "");
      written.push(`${out}/.keep`);
      const result = flatc.runCommand([...SDS_CPP_FLAGS, "-I", `${dir}/schemas`, "-o", out, `${dir}/schemas/${code}/main.fbs`]);
      if (result.code !== 0 || result.stderr.includes("error:")) {
        throw new Error(`generateSdsCppHeaders: flatc failed for ${code} (${root}):\n${result.stderr || result.stdout}`);
      }
      written.push(`${out}/main_generated.h`);
      headers.push(
        rewriteGeneratedHeaderGuard(flatc.readFile(`${out}/main_generated.h`, { encoding: "utf8" }), `FLATBUFFERS_GENERATED_${code}_MAIN_H_`)
          .replace(/^#include "main_generated\.h"\n/gm, ""),
      );
    }
    const body = headers.join("\n").replaceAll('#include "flatbuffers/flatbuffers.h"\n', "");
    return {
      header: `#include "flatbuffers/flatbuffers.h"\nnamespace {\n${body}\n}  // namespace\n`,
      families,
    };
  } finally {
    for (const file of written) flatc.unlink(file);
  }
}

export async function getInvokeCppSchemaHeaders() {
  if (!invokeCppSchemaHeadersPromise) {
    invokeCppSchemaHeadersPromise = (async () => {
      const flatc = await loadFlatcRunner();
      const generatedHeaders = {};
      const sdsSchemaFiles = await loadSdsInvokeSchemaFiles();
      const tabHeaders = flatc.generateCode(
        { entry: "/sds/TAB/main.fbs", files: sdsSchemaFiles },
        "cpp",
        { genObjectApi: true },
      );
      const pivHeaders = flatc.generateCode(
        { entry: "/sds/PIV/main.fbs", files: sdsSchemaFiles },
        "cpp",
        { genObjectApi: true },
      );
      generatedHeaders["sds/TAB/main_generated.h"] = rewriteGeneratedHeaderGuard(
        tabHeaders["main_generated.h"],
        "FLATBUFFERS_GENERATED_SDS_TAB_MAIN_H_",
      );
      generatedHeaders["sds/PIV/main_generated.h"] = rewriteGeneratedHeaderGuard(
        pivHeaders["main_generated.h"].replace(
          '#include "main_generated.h"',
          '#include "sds/TAB/main_generated.h"',
        ),
        "FLATBUFFERS_GENERATED_SDS_PIV_MAIN_H_",
      );
      return generatedHeaders;
    })();
  }
  return invokeCppSchemaHeadersPromise;
}
