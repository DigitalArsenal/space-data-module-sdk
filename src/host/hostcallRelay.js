// The SDK JS host's side of the WasmEdge runner's hostcall relay (src/testing/native/wasmedge_wasi_threads_runner.c,
// --sdm-hostcall-fd): each typed hostcall arrives on the stream as [u32 op length][u32 payload length][op][payload]
// (little-endian) and is answered, in arrival order, as [u32 length][$PIV answer] by answerTypedHostCall - the same
// typed adapters the browser bridge uses - with async operations (http, http.request_batch, ...) awaited while the
// guest thread blocks in the runner. Node-only.
import { answerTypedHostCall } from "./typedDispatch.js";

/**
 * @param {import("node:stream").Duplex} stream the runner's relay stream (a child's extra stdio pipe)
 * @param {(operation: string, params: any) => any} dispatch the host's dispatch (createAsyncHostDispatcher(host))
 */
export function serveHostcallRelay(stream, dispatch) {
  let pending = Buffer.alloc(0);
  let chain = Promise.resolve();
  stream.on("error", () => {});
  stream.on("data", (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    while (pending.length >= 8) {
      const opLength = pending.readUInt32LE(0);
      const payloadLength = pending.readUInt32LE(4);
      if (pending.length < 8 + opLength + payloadLength) break;
      const payload = new Uint8Array(pending.subarray(8 + opLength, 8 + opLength + payloadLength));
      pending = pending.subarray(8 + opLength + payloadLength);
      chain = chain.then(async () => {
        const answer = await answerTypedHostCall(payload.slice(), dispatch, { allowAsync: true });
        const header = Buffer.alloc(4);
        header.writeUInt32LE(answer.length, 0);
        if (!stream.destroyed) stream.write(Buffer.concat([header, Buffer.from(answer.buffer, answer.byteOffset, answer.byteLength)]));
      });
    }
  });
}
