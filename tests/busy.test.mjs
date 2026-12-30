import test from "node:test";
import assert from "node:assert/strict";
import { complete } from "../lib/nvidia.ts";

process.env.NVIDIA_API_KEY = "test";
const real = globalThis.fetch;
test.after(() => { globalThis.fetch = real; });
/** Refuses the first requests for asking too often, then answers. */
const limited = (refusals) => {
  let calls = 0;
  globalThis.fetch = async () => (++calls <= refusals ? new Response("slow down", { status: 429 }) : new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
  return () => calls;
};
const ask = (signal = AbortSignal.timeout(5000)) => complete("m", [{ role: "user", content: "x" }], false, signal);

test("waits out the request limit, but not for ever", async () => {
  process.env.NVIDIA_BUSY_WAIT_MS = "10";
  let calls = limited(2);
  assert.equal(await ask(), "ok");
  assert.equal(calls(), 3);
  calls = limited(9);
  await assert.rejects(ask(), { code: "busy" });
  assert.equal(calls(), 3);
});
test("Stop ends the wait", async () => {
  process.env.NVIDIA_BUSY_WAIT_MS = "60000";
  const calls = limited(9);
  await assert.rejects(ask(AbortSignal.timeout(50)));
  assert.equal(calls(), 1);
});
