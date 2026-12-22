/**
 * SharedArrayBuffer hostcall channel — the async in-WASM host bridge.
 *
 * Guest WASM modules issue synchronous `space_data_module_host.call`
 * invocations, but browser host capabilities (http/ipfs/storage/pubsub/...)
 * are async. This channel lets a guest running inside a Worker block while
 * the async host operation resolves on the controlling thread:
 *
 *   worker (guest thread)                     controlling thread (host)
 *   ─────────────────────                     ─────────────────────────
 *   dispatch(op, params):
 *     state ← PENDING
 *     postRequest(request) ─────────────────▶  onmessage:
 *     Atomics.wait(state == PENDING)            await the requested operation
 *                                               write response bytes into SAB
 *                                               state ← DONE; Atomics.notify
 *     read response bytes           ◀────────┘
 *     return value (or throw on error status)
 *
 * The worker-side dispatch is synchronous, so it plugs directly into
 * `createHostcallBridge({ dispatch })` (src/host/abi.js). `Atomics.wait` is illegal on
 * the main thread, so the guest MUST run in a Worker (see
 * src/host/workerModuleHarness.js).
 *
 * Typed requests cross unchanged as SDS $PIV bytes, including typed errors.
 * Other operations use the hostcall value envelope (hostcallWire.js), so
 * binary leaves (Uint8Array) survive without base64/JSON round-trips.
 *
 * An answer larger than the buffer crosses in chunks: each DONE carries the
 * answer's total length beside the chunk's, and the worker asks for the next
 * chunk (postRequest({continuation: true})) until it holds every byte. The
 * buffer size bounds memory per round trip, never what an operation may
 * answer, so a browser guest reads exactly what a WasmEdge guest reads.
 */

import {
  decodeHostcallValueEnvelope,
  encodeHostcallValueEnvelope,
} from "./hostcallWire.js";
import { answerTypedHostCall } from "./typedDispatch.js";

// Int32 header slots at the front of the SharedArrayBuffer.
const SLOT_STATE = 0;
const SLOT_STATUS = 1;
const SLOT_LENGTH = 2;
const SLOT_TOTAL = 3; // the whole answer's length; > SLOT_LENGTH while chunks remain
const HEADER_INT32S = 4; // keeps the data region 16-byte aligned

const STATE_IDLE = 0;
const STATE_PENDING = 1;
const STATE_DONE = 2;

export const SAB_HOSTCALL_STATUS_OK = 0;
export const SAB_HOSTCALL_STATUS_ERROR = 1;
export const SAB_HOSTCALL_DATA_OFFSET = HEADER_INT32S * 4;
export const DEFAULT_SAB_HOSTCALL_RESPONSE_BYTES = 4 * 1024 * 1024;

function assertSharedArrayBuffer(buffer) {
  if (
    typeof SharedArrayBuffer !== "function" ||
    !(buffer instanceof SharedArrayBuffer)
  ) {
    throw new TypeError(
      "SAB hostcall channel requires a SharedArrayBuffer (cross-origin isolation in browsers).",
    );
  }
}

function serializeChannelError(error, operation) {
  return {
    name: error?.name ?? "Error",
    message: error?.message ?? String(error),
    code: error?.code ?? null,
    operation: error?.operation ?? operation ?? null,
    capability: error?.capability ?? null,
    // the typed hostcall's error code (typedDispatch.js hostcallErrorCode), so it survives the channel
    hostcallCode: error?.hostcallCode ?? null,
  };
}

/**
 * Allocate the shared buffer backing one hostcall channel.
 */
export function createSabHostcallBuffer(options = {}) {
  if (typeof SharedArrayBuffer !== "function") {
    throw new Error(
      "SharedArrayBuffer is unavailable; the async hostcall bridge requires it " +
        "(browsers additionally require cross-origin isolation: COOP+COEP).",
    );
  }
  const maxResponseBytes = Number.isInteger(options.maxResponseBytes)
    ? options.maxResponseBytes
    : DEFAULT_SAB_HOSTCALL_RESPONSE_BYTES;
  if (maxResponseBytes <= 0) {
    throw new RangeError("maxResponseBytes must be a positive integer.");
  }
  return new SharedArrayBuffer(SAB_HOSTCALL_DATA_OFFSET + maxResponseBytes);
}

/**
 * Worker-side half: a synchronous dispatch(operation, params) that blocks on
 * Atomics.wait until the controlling thread services the request.
 *
 * postRequest must forward the complete request to the controlling thread.
 * With typed: true, params and the response are complete $PIV records.
 */
export function createSabHostcallClientDispatch(options = {}) {
  assertSharedArrayBuffer(options.buffer);
  const postRequest = options.postRequest;
  if (typeof postRequest !== "function") {
    throw new TypeError(
      "createSabHostcallClientDispatch requires a postRequest function.",
    );
  }
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 120_000;
  const header = new Int32Array(options.buffer, 0, HEADER_INT32S);
  const capacity = options.buffer.byteLength - SAB_HOSTCALL_DATA_OFFSET;

  // One round trip: post, wait for DONE, return the chunk's bytes (copied) and the answer's total length.
  function roundTrip(operation, request) {
    Atomics.store(header, SLOT_STATE, STATE_PENDING);
    postRequest(request);
    const outcome = Atomics.wait(header, SLOT_STATE, STATE_PENDING, timeoutMs);
    if (outcome === "timed-out") {
      Atomics.store(header, SLOT_STATE, STATE_IDLE);
      throw new Error(
        `Hostcall "${operation}" timed out after ${timeoutMs}ms waiting for the controlling thread.`,
      );
    }
    const length = Atomics.load(header, SLOT_LENGTH);
    const total = Atomics.load(header, SLOT_TOTAL);
    if (length < 0 || length > capacity || total < length) {
      Atomics.store(header, SLOT_STATE, STATE_IDLE);
      throw new RangeError(
        `Hostcall "${operation}" response chunk ${length} of ${total} bytes does not fit channel capacity ${capacity}.`,
      );
    }
    const status = Atomics.load(header, SLOT_STATUS);
    const chunk = new Uint8Array(options.buffer, SAB_HOSTCALL_DATA_OFFSET, length).slice();
    Atomics.store(header, SLOT_STATE, STATE_IDLE);
    return { chunk, total, status };
  }

  function exchange(request) {
    const { operation } = request;
    const first = roundTrip(operation, request);
    const status = first.status;
    let bytes = first.chunk;
    if (first.total > first.chunk.length) {
      bytes = new Uint8Array(first.total);
      bytes.set(first.chunk, 0);
      for (let received = first.chunk.length; received < first.total;) {
        const { chunk } = roundTrip(operation, { continuation: true });
        if (chunk.length === 0 || received + chunk.length > first.total) {
          throw new RangeError(`Hostcall "${operation}" response continuation broke off at ${received} of ${first.total} bytes.`);
        }
        bytes.set(chunk, received);
        received += chunk.length;
      }
    }
    if (request.typed) {
      if (status !== SAB_HOSTCALL_STATUS_OK) {
        throw Object.assign(new Error(`Hostcall "${operation}" response exceeds channel capacity ${capacity}.`), { hostcallCode: "too-large" });
      }
      return bytes;
    }
    const value = decodeHostcallValueEnvelope(bytes);
    if (status !== SAB_HOSTCALL_STATUS_OK) {
      const error = new Error(
        value?.message ?? `Hostcall "${operation}" failed on the host thread.`,
      );
      error.name = value?.name ?? "Error";
      error.code = value?.code ?? null;
      error.operation = value?.operation ?? operation;
      error.capability = value?.capability ?? null;
      if (value?.hostcallCode) error.hostcallCode = value.hostcallCode;
      throw error;
    }
    return value;
  }

  const dispatch = (operation, params = null) => exchange({ operation, params });
  dispatch.typedHostCall = (operation, params) => exchange({ operation, params, typed: true });
  return dispatch;
}

/**
 * Controlling-thread half: services one request at a time against an async
 * dispatch (e.g. createAsyncHostDispatcher(host)) and wakes the worker.
 */
export function createSabHostcallServer(options = {}) {
  assertSharedArrayBuffer(options.buffer);
  const dispatch = options.dispatch;
  if (typeof dispatch !== "function") {
    throw new TypeError("createSabHostcallServer requires a dispatch function.");
  }
  const header = new Int32Array(options.buffer, 0, HEADER_INT32S);
  const capacity = options.buffer.byteLength - SAB_HOSTCALL_DATA_OFFSET;
  const data = new Uint8Array(options.buffer, SAB_HOSTCALL_DATA_OFFSET, capacity);

  // The rest of an answer larger than the buffer, sent a chunk per continuation request.
  let remaining = null;
  function sendChunk() {
    const { status, bytes, offset } = remaining;
    const length = Math.min(capacity, bytes.length - offset);
    data.set(bytes.subarray(offset, offset + length), 0);
    remaining = offset + length < bytes.length ? { status, bytes, offset: offset + length } : null;
    Atomics.store(header, SLOT_STATUS, status);
    Atomics.store(header, SLOT_LENGTH, length);
    Atomics.store(header, SLOT_TOTAL, bytes.length);
    Atomics.store(header, SLOT_STATE, STATE_DONE);
    Atomics.notify(header, SLOT_STATE);
  }
  function complete(status, bytes) {
    remaining = { status, bytes, offset: 0 };
    sendChunk();
  }

  async function handleRequest(request = {}) {
    if (request.continuation) {
      if (remaining) sendChunk();
      else complete(SAB_HOSTCALL_STATUS_ERROR, encodeHostcallValueEnvelope(serializeChannelError(new RangeError("no hostcall answer is pending"), null)));
      return;
    }
    const operation = request.operation;
    if (request.typed) {
      const response = await answerTypedHostCall(request.params, dispatch, { allowAsync: true });
      complete(SAB_HOSTCALL_STATUS_OK, response);
      return;
    }
    let status = SAB_HOSTCALL_STATUS_OK;
    let value;
    try {
      value = await dispatch(operation, request.params ?? null);
      if (value === undefined) value = null;
    } catch (error) {
      status = SAB_HOSTCALL_STATUS_ERROR;
      value = serializeChannelError(error, operation);
    }
    let bytes;
    try {
      bytes = encodeHostcallValueEnvelope(value);
    } catch (error) {
      status = SAB_HOSTCALL_STATUS_ERROR;
      bytes = encodeHostcallValueEnvelope(serializeChannelError(error, operation));
    }
    complete(status, bytes);
  }

  return { handleRequest };
}
