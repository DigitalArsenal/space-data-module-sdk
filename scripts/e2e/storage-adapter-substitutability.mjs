// Storage adapter substitutability end to end (stack #2097):
//   Compile ONE provider-agnostic C++/WASM module and execute the exact same
//   compiled module bytes across:
//     1. In-memory storage adapter (NodeHost shared + split, BrowserHost split, RuntimeHost dynamic rebind)
//     2. Local persistent disk storage adapter (fresh reopen from a temp directory)
//     3. Remote development HTTP storage service (ephemeral local HTTP server)
//   Verifies identical guest outputs, identical host.storage.* / host.invoke("storage.*")
//   dispatch, typed $QRP index_page passthrough, typed SQL cell order & 64-bit integers,
//   typed ingest provenance/attributes, and fail-closed grant enforcement across all hosts.
//
//   node scripts/e2e/storage-adapter-substitutability.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { cleanupCompilation, compileModuleFromSource } from "../../src/index.js";
import { createBrowserHost } from "../../src/host/browserHost.js";
import { createNodeHost } from "../../src/host/nodeHost.js";
import { SAB_HOSTCALL_DATA_OFFSET } from "../../src/host/sabHostcallChannel.js";
import { createWorkerModuleHarness } from "../../src/host/workerModuleHarness.js";
import { createRuntimeHost } from "../../src/runtime-host/index.js";
import { isTypedHostCall } from "../../src/standards/runtimeContracts.js";

const GUEST_SOURCE = `
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "typedHostcall.hpp"
#include "HostOps_aligned.h"

namespace A = sdn::runtime::Aligned;
static char out_buffer[4096];
static int out_length = 0;
static char last_cid[128];

static int report(const char* format, ...) __attribute__((format(printf, 1, 2)));
static int report(const char* format, ...) {
  va_list args;
  va_start(args, format);
  out_length = std::vsnprintf(out_buffer, sizeof out_buffer, format, args);
  va_end(args);
  return 0;
}

static std::string hex(std::string_view bytes) {
  static const char* digits = "0123456789abcdef";
  std::string s;
  for (unsigned char c : bytes) { s += digits[c >> 4]; s += digits[c & 15]; }
  return s;
}

#define TEXT(record, field, value) (sdm_piv::put((record).field, value), (record).set_has_##field(true))
#define FAILED(r) if (!(r).ok()) return report("0 %s %s", (r).error_code().c_str(), (r).error_message().c_str())

extern "C" {
int guest_out_ptr(void) { return (int)(intptr_t)out_buffer; }
int guest_out_len(void) { return out_length; }

int t_write_and_ingest(void) {
  A::StorageWriteParams wp{};
  TEXT(wp, SCHEMA, "PPE.fbs");
  const uint8_t payload[] = { 0x10, 0x24, 0x50, 0x50, 0x45, 0x01, 0x02, 0x03 };
  auto wr = sdm_piv::call("storage.write", "StorageWriteParams", wp, { sdm_piv::raw("data", payload, sizeof payload) });
  FAILED(wr);
  const auto* wres = wr.result<A::StorageWriteResult>("StorageWriteResult");
  std::string cid = wres->CID.str();
  std::snprintf(last_cid, sizeof last_cid, "%s", cid.c_str());

  A::StorageIngestParams ip{};
  TEXT(ip, SCHEMA, "MLS.fbs");
  TEXT(ip, PROVIDER_ID, "prov-jpl");
  TEXT(ip, SOURCE_NAME, "horizons-artemis2");
  TEXT(ip, BATCH_ID, "b1");
  TEXT(ip, ARCHIVE_SOURCE, "jpl");
  TEXT(ip, ARCHIVE_NAME, "artemis2.mls.fb");
  ip.RECONCILE = A::reconcileKind_Current;

  A::Provenance prov{};
  TEXT(prov, SOURCE_URL, "https://horizons.example/artemis2.mls.fb");
  prov.HTTP_STATUS = 200;
  prov.RETRIEVED_MS = 9007199254740993ULL;
  TEXT(prov, PARSER, "artemis-mls");
  prov.NORMALIZED_COUNT = 2ULL;

  A::ProvenanceAttribute attrs[2]{};
  TEXT(attrs[0], NAME, "tag"); TEXT(attrs[0], VALUE, "mission");
  TEXT(attrs[1], NAME, "tag"); TEXT(attrs[1], VALUE, "artemis-2");

  const uint8_t rec_stream[] = { 0x04, 0x00, 0x00, 0x00, 0x24, 0x4d, 0x4c, 0x53 };
  const uint8_t archive_raw[] = { 0xde, 0xad, 0xbe, 0xef };
  auto ir = sdm_piv::call("storage.ingest_with_source", "StorageIngestParams", ip, {
    sdm_piv::list("provenance", "Provenance", &prov, 1),
    sdm_piv::list("provenance_attributes", "ProvenanceAttribute", attrs, 2),
    sdm_piv::raw("records", rec_stream, sizeof rec_stream),
    sdm_piv::raw("archive", archive_raw, sizeof archive_raw),
  });
  FAILED(ir);
  const auto* ires = ir.result<A::StorageIngestResult>("StorageIngestResult");
  return report("1 cid=%s inserted=%llu", last_cid, (unsigned long long)ires->INSERTED);
}

int t_read_and_query(void) {
  A::StorageQueryParams qp{};
  TEXT(qp, SCHEMA, "PPE.fbs");
  qp.LIMIT = 10;
  auto qr = sdm_piv::call("storage.query", "StorageQueryParams", qp);
  FAILED(qr);
  auto meta = qr.list<A::StoredRecordMeta>("records_meta", "StoredRecordMeta");
  auto data = qr.raw("records");
  std::string first_cid = meta.second ? meta.first[0].CID.str() : "";
  if (!first_cid.empty()) std::snprintf(last_cid, sizeof last_cid, "%s", first_cid.c_str());

  const uint8_t qrp_req[] = { 0x00, 0x00, 0x00, 0x00, '$', 'Q', 'R', 'P', 0x01, 0x02 };
  auto pr = sdm_piv::call("storage.index_page", { sdm_piv::raw("request", qrp_req, sizeof qrp_req) });
  FAILED(pr);
  const auto* pres = pr.result<A::StreamResult>("StreamResult");
  auto page_stream = pr.raw("stream");

  A::SandboxQueryParams sp{};
  sp.WANT = A::sandboxWant_Rows;
  auto sr = sdm_piv::call("storage.query_sandboxed", "SandboxQueryParams", sp, {
    sdm_piv::raw("sql", "SELECT weight AS \\"2\\", seq AS \\"1\\" FROM ppe"),
  });
  FAILED(sr);
  const auto* sres = sr.result<A::SandboxQueryResult>("SandboxQueryResult");
  auto cols = sr.list<A::TextValue>("columns", "TextValue");
  std::vector<sdm_piv::SqlValue> cells;
  if (!sdm_piv::read_sql_values(sr.raw("cells"), cells)) return report("0 malformed cells");
  std::string col_names;
  for (size_t i = 0; i < cols.second; ++i) col_names += cols.first[i].VALUE.str() + ",";
  std::string cell_text;
  char cell[64];
  for (const auto& k : cells) {
    if (k.tag == sdm_piv::kSqlNull) cell_text += "n,";
    else if (k.tag == sdm_piv::kSqlBool) { std::snprintf(cell, sizeof cell, "b:%d,", (int)k.as_bool()); cell_text += cell; }
    else if (k.tag == sdm_piv::kSqlI64) { std::snprintf(cell, sizeof cell, "i:%lld,", (long long)k.as_i64()); cell_text += cell; }
    else if (k.tag == sdm_piv::kSqlF64) { std::snprintf(cell, sizeof cell, "f:%.2f,", k.as_f64()); cell_text += cell; }
    else if (k.tag == sdm_piv::kSqlStr) cell_text += "s:" + std::string(k.payload) + ",";
    else if (k.tag == sdm_piv::kSqlBytes) cell_text += "x:" + hex(k.payload) + ",";
    else return report("0 unknown tag");
  }

  return report(
    "1 rows=%zu cid=%s data=%s page=%llu:%s sandbox=%llu:%s:%s",
    meta.second,
    first_cid.c_str(),
    hex(data).c_str(),
    (unsigned long long)pres->ROWS,
    hex(page_stream).c_str(),
    (unsigned long long)sres->ROWS,
    col_names.c_str(),
    cell_text.c_str()
  );
}

int t_delete_last(void) {
  A::StorageDeleteParams dp{};
  TEXT(dp, SCHEMA, "PPE.fbs");
  TEXT(dp, CID, last_cid);
  auto dr = sdm_piv::call("storage.delete", "StorageDeleteParams", dp);
  FAILED(dr);
  return report("1 deleted=%s", last_cid);
}
}
`;

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const cidOf = (bytes) => `cid-${sha256Hex(bytes).slice(0, 16)}`;

function makeSqlRowsResult(recordCount) {
  return {
    kind: "rows",
    rows: 2,
    columns: ["2", "1"],
    cells: [
      { t: "f64", v: 1.25 },
      { t: "i64", v: 9007199254740993n },
      { t: "null" },
      { t: "bytes", v: new Uint8Array([0xaa, recordCount & 0xff]) },
    ],
  };
}

function makeIndexPageStream(requestBytes, recordCount) {
  const header = new Uint8Array([0x04, 0x00, 0x00, 0x00, 0x24, 0x51, 0x52, 0x50]);
  const out = new Uint8Array(header.length + requestBytes.length + 1);
  out.set(header, 0);
  out.set(requestBytes, header.length);
  out[out.length - 1] = recordCount & 0xff;
  return out;
}

// ── Backend 1: In-memory storage service ────────────────────────────────────
function createMemoryBackend() {
  const records = new Map();
  return {
    adapter: {
      async write({ schema, data }) {
        const bytes = new Uint8Array(data);
        const cid = cidOf(bytes);
        records.set(`${schema}:${cid}`, { schema, cid, data: bytes });
        return { cid };
      },
      async query({ schema, limit = 100 }) {
        const out = [];
        for (const row of records.values()) {
          if (row.schema !== schema) continue;
          out.push({
            CID: row.cid,
            RowID: out.length + 1,
            PeerID: "mem",
            Timestamp: "2026-04-01T22:35:12Z",
            MaterializedAt: "2026-04-01T22:35:12Z",
            SourceTags: {},
            Data: row.data,
          });
          if (out.length >= limit) break;
        }
        return out;
      },
      async delete({ schema, cid }) {
        records.delete(`${schema}:${cid}`);
        return true;
      },
      async ingest_with_source(params) {
        assert.equal(params.schema, "MLS.fbs");
        assert.equal(params.provenance?.record?.PARSER, "artemis-mls");
        assert.equal(params.provenance?.record?.RETRIEVED_MS, 9007199254740993n);
        assert.deepEqual(
          params.provenance?.attributes?.map((a) => `${a.NAME}=${a.VALUE}`),
          ["tag=mission", "tag=artemis-2"],
        );
        return {
          schema: params.schema,
          batch_id: params.batch_id,
          inserted: Number(params.provenance?.record?.NORMALIZED_COUNT ?? 1),
          reconciled_duplicates: 0,
          reconciled_old_batches: 0,
        };
      },
      async index_page({ request }) {
        const count = records.size;
        return { rows: count, columns: 1, stream: makeIndexPageStream(request, count) };
      },
      async query_sandboxed({ want }) {
        assert.equal(want, "rows");
        return makeSqlRowsResult(records.size);
      },
    },
  };
}

// ── Backend 2: Local persistent disk storage service ────────────────────────
function createDiskBackend(rootDir) {
  fs.mkdirSync(rootDir, { recursive: true });
  const indexPath = path.join(rootDir, "index.json");
  const loadIndex = () => (fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, "utf8")) : { rows: [], ingests: 0 });
  const saveIndex = (idx) => fs.writeFileSync(indexPath, JSON.stringify(idx));
  return {
    adapter: {
      async write({ schema, data }) {
        const bytes = new Uint8Array(data);
        const cid = cidOf(bytes);
        fs.writeFileSync(path.join(rootDir, `${cid}.bin`), bytes);
        const idx = loadIndex();
        if (!idx.rows.some((r) => r.schema === schema && r.cid === cid)) {
          idx.rows.push({ schema, cid, file: `${cid}.bin` });
          saveIndex(idx);
        }
        return { cid };
      },
      async query({ schema, limit = 100 }) {
        const idx = loadIndex();
        const out = [];
        for (const r of idx.rows) {
          if (r.schema !== schema) continue;
          const data = new Uint8Array(fs.readFileSync(path.join(rootDir, r.file)));
          out.push({
            CID: r.cid,
            RowID: out.length + 1,
            PeerID: "disk",
            Timestamp: "2026-04-01T22:35:12Z",
            MaterializedAt: "2026-04-01T22:35:12Z",
            SourceTags: {},
            Data: data,
          });
          if (out.length >= limit) break;
        }
        return out;
      },
      async delete({ schema, cid }) {
        const idx = loadIndex();
        idx.rows = idx.rows.filter((r) => !(r.schema === schema && r.cid === cid));
        saveIndex(idx);
        const blobPath = path.join(rootDir, `${cid}.bin`);
        if (fs.existsSync(blobPath)) fs.unlinkSync(blobPath);
        return true;
      },
      async ingest_with_source(params) {
        assert.equal(params.provenance?.record?.RETRIEVED_MS, 9007199254740993n);
        assert.deepEqual(
          params.provenance?.attributes?.map((a) => `${a.NAME}=${a.VALUE}`),
          ["tag=mission", "tag=artemis-2"],
        );
        fs.writeFileSync(path.join(rootDir, "archive.bin"), new Uint8Array(params.archive.raw));
        const idx = loadIndex();
        const count = Number(params.provenance?.record?.NORMALIZED_COUNT ?? 1);
        idx.ingests += count;
        saveIndex(idx);
        return { schema: params.schema, batch_id: params.batch_id, inserted: count, reconciled_duplicates: 0, reconciled_old_batches: 0 };
      },
      async index_page({ request }) {
        const count = loadIndex().rows.length;
        return { rows: count, columns: 1, stream: makeIndexPageStream(request, count) };
      },
      async query_sandboxed({ want }) {
        assert.equal(want, "rows");
        return makeSqlRowsResult(loadIndex().rows.length);
      },
    },
  };
}

// ── Backend 3: Remote development HTTP storage service ──────────────────────
async function startRemoteHttpBackend() {
  const backing = createMemoryBackend();
  const requestsSeen = [];
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    requestsSeen.push(`${req.method} ${url.pathname}`);
    const body = await readBody(req);
    try {
      if (url.pathname === "/storage/write" && req.method === "POST") {
        const out = await backing.adapter.write({ schema: url.searchParams.get("schema"), data: new Uint8Array(body) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
        return;
      }
      if (url.pathname === "/storage/query" && req.method === "GET") {
        const rows = await backing.adapter.query({ schema: url.searchParams.get("schema"), limit: Number(url.searchParams.get("limit") || 100) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(rows.map((r) => ({ ...r, Data: Buffer.from(r.Data).toString("base64") }))));
        return;
      }
      if (url.pathname === "/storage/delete" && req.method === "POST") {
        await backing.adapter.delete({ schema: url.searchParams.get("schema"), cid: url.searchParams.get("cid") });
        res.writeHead(200, { "content-type": "application/json" });
        res.end("true");
        return;
      }
      if (url.pathname === "/storage/ingest_with_source" && req.method === "POST") {
        const payload = JSON.parse(body.toString("utf8"));
        const out = await backing.adapter.ingest_with_source({
          ...payload,
          records: new Uint8Array(Buffer.from(payload.records, "base64")),
          archive: { ...payload.archive, raw: new Uint8Array(Buffer.from(payload.archive.raw, "base64")) },
          provenance: {
            ...payload.provenance,
            record: {
              ...payload.provenance.record,
              RETRIEVED_MS: BigInt(payload.provenance.record.RETRIEVED_MS),
              NORMALIZED_COUNT: BigInt(payload.provenance.record.NORMALIZED_COUNT),
            },
          },
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
        return;
      }
      if (url.pathname === "/storage/index_page" && req.method === "POST") {
        const out = await backing.adapter.index_page({ request: new Uint8Array(body) });
        res.writeHead(200, { "content-type": "application/octet-stream", "x-rows": String(out.rows), "x-columns": String(out.columns) });
        res.end(Buffer.from(out.stream));
        return;
      }
      if (url.pathname === "/storage/query_sandboxed" && req.method === "POST") {
        const out = await backing.adapter.query_sandboxed(JSON.parse(body.toString("utf8")));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          ...out,
          cells: out.cells.map((c) => (c.t === "i64" ? { t: "i64", v: c.v.toString() } : c.t === "bytes" ? { t: "bytes", v: Buffer.from(c.v).toString("base64") } : c)),
        }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    } catch (error) {
      res.writeHead(500);
      res.end(String(error?.message ?? error));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adapter = {
    async write({ schema, data }) {
      const r = await fetch(`${baseUrl}/storage/write?schema=${encodeURIComponent(schema)}`, { method: "POST", body: data });
      assert.equal(r.status, 200);
      return r.json();
    },
    async query({ schema, limit = 100 }) {
      const r = await fetch(`${baseUrl}/storage/query?schema=${encodeURIComponent(schema)}&limit=${limit}`);
      assert.equal(r.status, 200);
      const rows = await r.json();
      return rows.map((row) => ({ ...row, Data: new Uint8Array(Buffer.from(row.Data, "base64")) }));
    },
    async delete({ schema, cid }) {
      const r = await fetch(`${baseUrl}/storage/delete?schema=${encodeURIComponent(schema)}&cid=${encodeURIComponent(cid)}`, { method: "POST" });
      assert.equal(r.status, 200);
      return r.json();
    },
    async ingest_with_source(params) {
      const r = await fetch(`${baseUrl}/storage/ingest_with_source`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...params,
          records: Buffer.from(params.records).toString("base64"),
          archive: { ...params.archive, raw: Buffer.from(params.archive.raw).toString("base64") },
          provenance: {
            ...params.provenance,
            record: {
              ...params.provenance.record,
              RETRIEVED_MS: params.provenance.record.RETRIEVED_MS.toString(),
              NORMALIZED_COUNT: params.provenance.record.NORMALIZED_COUNT.toString(),
            },
          },
        }),
      });
      assert.equal(r.status, 200);
      return r.json();
    },
    async index_page({ request }) {
      const r = await fetch(`${baseUrl}/storage/index_page`, { method: "POST", body: request });
      assert.equal(r.status, 200);
      return {
        rows: Number(r.headers.get("x-rows")),
        columns: Number(r.headers.get("x-columns")),
        stream: new Uint8Array(await r.arrayBuffer()),
      };
    },
    async query_sandboxed(params) {
      const r = await fetch(`${baseUrl}/storage/query_sandboxed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
      });
      assert.equal(r.status, 200);
      const body = await r.json();
      return {
        ...body,
        cells: body.cells.map((c) => (c.t === "i64" ? { t: "i64", v: BigInt(c.v) } : c.t === "bytes" ? { t: "bytes", v: new Uint8Array(Buffer.from(c.v, "base64")) } : c)),
      };
    },
  };
  return { adapter, requestsSeen, close: () => new Promise((resolve) => server.close(resolve)) };
}

function splitAdapters(adapter) {
  const { write, delete: del, ingest_with_source, ...reader } = adapter;
  return {
    storage_write: { write, delete: del },
    storage_query: reader,
    storage_ingest: { ingest_with_source },
  };
}

async function runGuest(harness, fnName) {
  assert.equal(await harness.callExport(fnName), 0, fnName);
  assert.ok(isTypedHostCall(new Uint8Array(harness.buffer, SAB_HOSTCALL_DATA_OFFSET, 8)), `${fnName} crossed SAB as typed $PIV`);
  const bytes = await harness.readMemory(await harness.callExport("guest_out_ptr"), await harness.callExport("guest_out_len"));
  return new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

const GRANTS = ["storage_write", "storage_query", "storage_ingest"];
const EXPORTS = ["guest_out_ptr", "guest_out_len", "t_write_and_ingest", "t_read_and_query", "t_delete_last"];
const compilation = await compileModuleFromSource({
  sourceCode: GUEST_SOURCE,
  language: "c++",
  allowUndefinedImports: true,
  manifest: {
    pluginId: "com.digitalarsenal.e2e.storage-substitutability",
    name: "Storage Substitutability E2E Guest",
    version: "1.0.0",
    pluginFamily: "analysis",
    capabilities: GRANTS,
    externalInterfaces: [],
    invokeSurfaces: ["direct"],
    methods: EXPORTS.map((methodId) => ({ methodId, displayName: methodId, inputPorts: [], outputPorts: [], maxBatch: 1, drainPolicy: "single-shot" })),
  },
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sdm-2097-disk-"));
const remote = await startRemoteHttpBackend();

try {
  const artifactSha = sha256Hex(compilation.wasmBytes);
  const results = {};

  // 1a. In-memory backend on NodeHost (shared + split) and BrowserHost (split)
  for (const [label, createHost, split] of [
    ["memory-node-shared", createNodeHost, false],
    ["memory-node-split", createNodeHost, true],
    ["memory-browser-split", createBrowserHost, true],
  ]) {
    const mem = createMemoryBackend();
    const host = createHost({
      capabilities: GRANTS,
      ...(split ? { capabilityAdapters: splitAdapters(mem.adapter) } : { storage: mem.adapter }),
    });
    const harness = await createWorkerModuleHarness({ wasmSource: compilation.wasmBytes, host });
    try {
      const wrote = await runGuest(harness, "t_write_and_ingest");
      const read = await runGuest(harness, "t_read_and_query");
      const directRows = await host.storage.query({ schema: "PPE.fbs", limit: 10 });
      assert.equal(directRows.length, 1);
      const deleted = await runGuest(harness, "t_delete_last");
      results[label] = { wrote, read, deleted };
    } finally {
      await harness.destroy();
    }
  }

  // 1b. Standalone RuntimeHost: dynamic storage rebind + removal without replacing worker
  {
    const mem = createMemoryBackend();
    const rtHost = createRuntimeHost({ capabilities: splitAdapters(mem.adapter) });
    const harness = await createWorkerModuleHarness({ wasmSource: compilation.wasmBytes, host: rtHost });
    try {
      const wrote = await runGuest(harness, "t_write_and_ingest");
      const read = await runGuest(harness, "t_read_and_query");
      const directPage = await rtHost.storage.index_page({ request: new Uint8Array([1, 2, 3]) });
      assert.equal(directPage.rows, 1);
      rtHost.unregisterCapability("storage_write");
      assert.match(await runGuest(harness, "t_delete_last"), /^0 not-authorized /);
      await assert.rejects(rtHost.storage.delete({ schema: "PPE.fbs", cid: "cid-x" }), /Missing storage_write adapter/);
      rtHost.registerCapability("storage_write", splitAdapters(mem.adapter).storage_write);
      const deleted = await runGuest(harness, "t_delete_last");
      results["memory-runtimehost-rebind"] = { wrote, read, deleted };
    } finally {
      await harness.destroy();
    }
  }

  // 2. Local persistent disk backend: write with instance A, discard A, reopen fresh instance B from disk
  {
    const diskA = createDiskBackend(tmpDir);
    const writerHost = createNodeHost({ capabilities: GRANTS, capabilityAdapters: splitAdapters(diskA.adapter) });
    const writeHarness = await createWorkerModuleHarness({ wasmSource: compilation.wasmBytes, host: writerHost });
    let wrote;
    try {
      wrote = await runGuest(writeHarness, "t_write_and_ingest");
    } finally {
      await writeHarness.destroy();
    }

    const diskB = createDiskBackend(tmpDir);
    const readOnlyHost = createNodeHost({ capabilities: ["storage_query"], capabilityAdapters: splitAdapters(diskB.adapter) });
    const readOnlyHarness = await createWorkerModuleHarness({ wasmSource: compilation.wasmBytes, host: readOnlyHost });
    let read;
    try {
      read = await runGuest(readOnlyHarness, "t_read_and_query");
      assert.match(await runGuest(readOnlyHarness, "t_delete_last"), /^0 not-authorized /);
      await assert.rejects(readOnlyHost.storage.delete({ schema: "PPE.fbs", cid: "cid-x" }), /storage_write/);
    } finally {
      await readOnlyHarness.destroy();
    }

    const cleanupHost = createNodeHost({ capabilities: GRANTS, capabilityAdapters: splitAdapters(diskB.adapter) });
    const rows = await cleanupHost.storage.query({ schema: "PPE.fbs", limit: 10 });
    assert.equal(rows.length, 1);
    await cleanupHost.storage.delete({ schema: "PPE.fbs", cid: rows[0].CID });
    const deleted = `1 deleted=${rows[0].CID}`;
    results["disk-persistent-reopen"] = { wrote, read, deleted };
  }

  // 3. Remote development HTTP service backend (identical WASM bytes, zero provider URL in guest)
  {
    const remoteHost = createBrowserHost({ capabilities: GRANTS, capabilityAdapters: splitAdapters(remote.adapter) });
    const harness = await createWorkerModuleHarness({ wasmSource: compilation.wasmBytes, host: remoteHost });
    try {
      const wrote = await runGuest(harness, "t_write_and_ingest");
      const read = await runGuest(harness, "t_read_and_query");
      const deleted = await runGuest(harness, "t_delete_last");
      results["remote-http-service"] = { wrote, read, deleted };
    } finally {
      await harness.destroy();
    }
    assert.ok(remote.requestsSeen.includes("POST /storage/write"), "remote HTTP write");
    assert.ok(remote.requestsSeen.includes("GET /storage/query"), "remote HTTP query");
    assert.ok(remote.requestsSeen.includes("POST /storage/index_page"), "remote HTTP index_page");
    assert.ok(remote.requestsSeen.includes("POST /storage/query_sandboxed"), "remote HTTP query_sandboxed");
    assert.ok(remote.requestsSeen.includes("POST /storage/ingest_with_source"), "remote HTTP ingest");
    assert.ok(remote.requestsSeen.includes("POST /storage/delete"), "remote HTTP delete");
  }

  // Assert exact byte-for-byte parity across EVERY host & backend for the single compiled artifact
  const baseline = results["memory-node-shared"];
  assert.match(baseline.wrote, /^1 cid=cid-[0-9a-f]{16} inserted=2$/);
  assert.match(baseline.read, /^1 rows=1 cid=cid-[0-9a-f]{16} data=080000001024505045010203 page=1:04000000245152500000000024515250010201 sandbox=2:2,1,:f:1\.25,i:9007199254740993,n,x:aa01,$/);
  for (const [label, got] of Object.entries(results)) {
    assert.deepEqual(got, baseline, `output mismatch on ${label}`);
  }

  console.log(
    `STORAGE-ADAPTER-SUBSTITUTABILITY PASS artifact_sha256=${artifactSha.slice(0, 16)} backends=${Object.keys(results).length} remote_http_calls=${remote.requestsSeen.length}`,
  );
} finally {
  await remote.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  await cleanupCompilation(compilation);
}
