// http.request_batch as every SDK JS host serves it (HostOps.fbs, HOST_OPERATIONS in src/standards/runtimeContracts.js):
// N requests through the host's own http.request, at most `concurrency` in flight, started in request order, answered
// in request order. A request that fails answers its own item - {error: {code, message}} with the request URL - and
// never fails the others or the call. Items are plain values: they cross the worker harness's channel.
import { hostcallErrorCode } from "./typedDispatch.js";

/** The SDK hosts' bound when the embedder sets none (option httpBatchConcurrency). */
export const DEFAULT_HTTP_BATCH_CONCURRENCY = 8;

/** The embedder's bound: a positive integer, else the default. */
export function httpBatchConcurrency(value) {
  if (value === undefined || value === null) return DEFAULT_HTTP_BATCH_CONCURRENCY;
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`httpBatchConcurrency must be a positive integer, not ${value}`);
  return value;
}

/**
 * An http.request whose TIMEOUT_MS elapsed, in the words every SDK host uses (the browser's and Node's fetch abort
 * with different text): code "timeout", message "timed out after <ms> ms".
 */
export function httpTimeoutError(timeoutMs) {
  return Object.assign(new Error(`timed out after ${timeoutMs} ms`), { name: "TimeoutError", hostcallCode: "timeout" });
}

// One request's failure: its code and message, the request URL.
function failure(request, error) {
  return { url: String(request.url ?? ""), error: { code: hostcallErrorCode(error), message: String(error?.message ?? error) }, retrievedMs: Date.now() };
}

/**
 * @param {object[]} requests the http.request arguments of each request ({url, method, headers, body, timeoutMs,
 *   maxBytes, redirect, responseType})
 * @param {(request: object) => Promise<{url, status, headers, body}>} perform the host's http.request
 * @param {number} concurrency the host's bound
 * @returns {Promise<object[]>} one item per request, in request order: {url, status, headers, body, retrievedMs} or
 *   {url, error: {code, message}, retrievedMs}
 */
export async function requestHttpBatch(requests, perform, concurrency) {
  if (!Array.isArray(requests) || requests.length === 0) {
    throw Object.assign(new Error("http.request_batch needs at least one request"), { hostcallCode: "invalid-params" });
  }
  const out = new Array(requests.length);
  let next = 0;
  const lane = async () => {
    while (next < requests.length) {
      const i = next++;
      const request = requests[i];
      try {
        const answer = await perform(request);
        const body = answer?.body instanceof Uint8Array ? answer.body : new Uint8Array(answer?.body ?? 0);
        if (request.maxBytes && body.length > request.maxBytes) {
          throw Object.assign(new Error(`HTTP body of ${body.length} bytes exceeds MAX_BYTES ${request.maxBytes}`), { hostcallCode: "too-large" });
        }
        out[i] = { url: String(answer?.url || request.url), status: answer?.status ?? 0, headers: answer?.headers ?? {}, body, retrievedMs: Date.now() };
      } catch (error) {
        out[i] = failure(request, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, lane));
  return out;
}
