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

/**
 * One C++ translation-unit prefix (object API) for the SDS families a module
 * reads or writes, generated from the module's OWN spacedatastandards.org pin
 * (`standardsRoot`, default SPACE_DATA_STANDARDS_ROOT, else the SDK's pin).
 * Every included family is generated in (flatc --gen-all) and the code sits in
 * an anonymous namespace: a flow links several modules into one artifact, and
 * two modules built on different SDS releases must each keep their own layout.
 *
 * @param {string[]} codes - SDS family codes, e.g. ["SPW"].
 * @param {{standardsRoot?: string}} [options]
 * @returns {Promise<{header: string, families: string[]}>}
 */
export async function generateSdsCppHeaders(codes, options = {}) {
  const root = path.resolve(
    options.standardsRoot ?? process.env.SPACE_DATA_STANDARDS_ROOT ?? SDS_ROOT,
  );
  const families = [];
  const files = {};
  const visit = async (code) => {
    if (!/^[A-Z0-9_]+$/.test(String(code))) {
      throw new Error(`generateSdsCppHeaders: "${code}" is not an SDS family code.`);
    }
    if (families.includes(code)) return;
    const source = await readFile(path.join(root, "schema", code, "main.fbs"), "utf8");
    files[`/sds/${code}/main.fbs`] = source;
    families.push(code);
    for (const match of source.matchAll(SDS_INCLUDE)) await visit(match[1]);
  };
  for (const code of codes) await visit(code);
  if (families.length === 0) throw new Error("generateSdsCppHeaders: name at least one SDS family.");
  const flatc = await loadFlatcRunner();
  const parts = [];
  for (const code of codes) {
    const generated = flatc.generateCode(
      { entry: `/sds/${code}/main.fbs`, files },
      "cpp",
      { genObjectApi: true, genAll: true, noWarnings: true },
    )["main_generated.h"];
    parts.push(
      rewriteGeneratedHeaderGuard(generated, `FLATBUFFERS_GENERATED_SDS_${code}_MAIN_H_`)
        .replace('#include "flatbuffers/flatbuffers.h"\n', ""),
    );
  }
  return {
    header: `#include "flatbuffers/flatbuffers.h"\nnamespace {\n${parts.join("\n")}\n}  // namespace\n`,
    families,
  };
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
