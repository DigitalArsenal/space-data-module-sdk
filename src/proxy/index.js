/**
 * The data_proxy request grammar's canonical encoder (docs/data-proxy.md, "Request grammar").
 *
 * A client asks a data_proxy source for records with
 *
 *   GET /api/v1/source/<SOURCE_ID>/records?<query>
 *
 * where every query parameter is a $QRP field named exactly as in the IDL. The module decodes the query
 * inside WASM (src/host/cpp/space_data_module_proxy.hpp, sdm::proxy::queryFromHttp); this encoder is the
 * one canonical spelling of it, so two clients asking for the same records send the same URL and an edge
 * cache keys them once:
 *
 *   - parameters in the order SCHEMA_NAME, FROM_EPOCH_MS, TO_EPOCH_MS, LIMIT, CURSOR, then FILTERS in the
 *     caller's order; a zero or absent value is omitted;
 *   - numbers in canonical decimal (no sign but '-', no leading zero);
 *   - every byte of the UTF-8 value percent-encoded as %HH (upper case) except A-Z a-z 0-9 - . _ ~ and ':'.
 *
 * No JSON and no base64 anywhere. The POST form (one size-prefixed $QRP body) needs no encoder here.
 */

export const DATA_PROXY_RECORDS_PATH_PREFIX = "/api/v1/source/";
export const DATA_PROXY_QUERY_PARAMETERS = Object.freeze([
  "SCHEMA_NAME",
  "FROM_EPOCH_MS",
  "TO_EPOCH_MS",
  "LIMIT",
  "CURSOR",
  "FILTERS",
]);
/** qrpFilterOp member names, in ordinal order. */
export const DATA_PROXY_FILTER_OPS = Object.freeze(["Eq", "Ne", "Lt", "Lte", "Gt", "Gte", "Contains", "In"]);

const SOURCE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SCHEMA_CODE = /^[A-Z0-9]{3}$/;
const FIELD_NAME = /^[A-Z][A-Z0-9_]*$/;
const KEEP = /[A-Za-z0-9\-._~:]/;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const UINT32_MAX = 2n ** 32n - 1n;

function percentEncode(text) {
  let out = "";
  for (const byte of new TextEncoder().encode(text)) {
    const ch = String.fromCharCode(byte);
    out += byte < 0x80 && KEEP.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

function integer(name, value, min, max) {
  if (value === undefined || value === null) return null;
  let big;
  if (typeof value === "bigint") big = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) big = BigInt(value);
  else throw new TypeError(`${name} must be an integer (number or bigint), not ${String(value)}.`);
  if (big < min || big > max) throw new RangeError(`${name} ${big} is out of range.`);
  return big === 0n ? null : big.toString();
}

function text(name, value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new TypeError(`${name} must be a string.`);
  return value;
}

/**
 * The canonical query string (no leading '?') for a $QRP request given with its IDL field names:
 * `{ SCHEMA_NAME, FROM_EPOCH_MS, TO_EPOCH_MS, LIMIT, CURSOR, FILTERS: [{ FIELD, OP, VALUE }] }`.
 * OP is a qrpFilterOp name ("Gte") or ordinal. Any other key is refused.
 */
export function encodeProxyQuery(query = {}) {
  for (const key of Object.keys(query)) {
    if (!DATA_PROXY_QUERY_PARAMETERS.includes(key)) {
      throw new TypeError(`${key} is not a data_proxy query parameter (${DATA_PROXY_QUERY_PARAMETERS.join(", ")}).`);
    }
  }
  const schema = text("SCHEMA_NAME", query.SCHEMA_NAME);
  if (!schema || !SCHEMA_CODE.test(schema)) throw new TypeError("SCHEMA_NAME is an SDS code without '$', e.g. \"SPW\".");
  const pairs = [["SCHEMA_NAME", schema]];
  const from = integer("FROM_EPOCH_MS", query.FROM_EPOCH_MS, INT64_MIN, INT64_MAX);
  const to = integer("TO_EPOCH_MS", query.TO_EPOCH_MS, INT64_MIN, INT64_MAX);
  if (from !== null && to !== null && BigInt(from) > BigInt(to)) throw new RangeError("FROM_EPOCH_MS is after TO_EPOCH_MS.");
  if (from !== null) pairs.push(["FROM_EPOCH_MS", from]);
  if (to !== null) pairs.push(["TO_EPOCH_MS", to]);
  const limit = integer("LIMIT", query.LIMIT, 0n, UINT32_MAX);
  if (limit !== null) pairs.push(["LIMIT", limit]);
  const cursor = text("CURSOR", query.CURSOR);
  if (cursor !== null) pairs.push(["CURSOR", cursor]);
  for (const filter of query.FILTERS ?? []) {
    const field = text("FILTERS FIELD", filter?.FIELD);
    if (!field || !FIELD_NAME.test(field)) throw new TypeError(`FILTERS FIELD ${JSON.stringify(filter?.FIELD)} is not an IDL field name.`);
    const op = typeof filter.OP === "number" ? DATA_PROXY_FILTER_OPS[filter.OP] : (filter.OP ?? "Eq");
    if (!DATA_PROXY_FILTER_OPS.includes(op)) throw new TypeError(`FILTERS OP ${JSON.stringify(filter.OP)} is not a qrpFilterOp.`);
    const value = text("FILTERS VALUE", filter.VALUE);
    if (value === null) throw new TypeError("FILTERS VALUE is empty.");
    pairs.push(["FILTERS", `${field}:${op}:${value}`]);
  }
  return pairs.map(([name, value]) => `${name}=${percentEncode(value)}`).join("&");
}

/** `/api/v1/source/<sourceId>/records`: the route an SDN node mounts a data_proxy flow at. */
export function proxyRecordsPath(sourceId) {
  if (typeof sourceId !== "string" || !SOURCE_ID.test(sourceId)) {
    throw new TypeError(`source id ${JSON.stringify(sourceId)} must be lowercase kebab-case.`);
  }
  return `${DATA_PROXY_RECORDS_PATH_PREFIX}${sourceId}/records`;
}

/** The source id of a records route `/api/v1/source/<sourceId>/records`, or null when `path` is not one. */
export function proxyRecordsSourceId(path) {
  if (typeof path !== "string" || !path.startsWith(DATA_PROXY_RECORDS_PATH_PREFIX) || !path.endsWith("/records")) return null;
  const sourceId = path.slice(DATA_PROXY_RECORDS_PATH_PREFIX.length, -"/records".length);
  return SOURCE_ID.test(sourceId) ? sourceId : null;
}
