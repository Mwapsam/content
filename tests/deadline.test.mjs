import test from "node:test";
import assert from "node:assert/strict";
import { runCheck } from "../lib/workflow.ts";

process.env.NVIDIA_API_KEY = "test";
const real = { fetch: globalThis.fetch, timeout: AbortSignal.timeout };
test.after(() => { globalThis.fetch = real.fetch; AbortSignal.timeout = real.timeout; });

test("when every second look hangs, the first look still reaches the page", async () => {
  const waited = [];
  // The deadline for second looks, without waiting for it.
  AbortSignal.timeout = (ms) => real.timeout.call(AbortSignal, ms === 190_000 ? 300 : ms);
  const line = "a small team can build a great product today";
  globalThis.fetch = (_, { body, signal }) => {
    const prompt = JSON.parse(body).messages[0].content;
    if (prompt.startsWith("You check a blog post") && !prompt.includes("An earlier check")) {
      const ats = [...prompt.matchAll(/^\[(\d+\.\d+)\] (.*)$/gm)];
      const claims = ats.map(([, at, claim]) => ({ at, claim, kind: "fact", quote: line, supported: !claim.includes("wrong"), problem: claim.includes("wrong") ? "not said" : "", names: ["Alex"] }));
      return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ claims }) } }] })}\n\n`));
    }
    waited.push(prompt.slice(0, 20));
    return new Promise((_, reject) => signal.aborted ? reject(signal.reason) : signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const events = [];
  const transcript = `[0:05] Alex says ${line}.\n${"[0:20] More talk about teams.\n".repeat(10)}`;
  const draft = { intro: "Alex says it works.", sections: [1, 2, 3].map((n) => ({ heading: `H${n}`, body: n === 2 ? "Alex says something wrong." : "Alex says it is great." })) };
  await runCheck(
    { clientId: "cheng", videoUrl: "https://youtu.be/aaaaaaaaaaa", language: "en", audience: "x", view: "", transcript, model: "m", source: { title: "", channel: "", url: "" }, prep: { host: "", guest: "", turns: [], fixes: [] }, draft },
    (e) => events.push(e), real.timeout.call(AbortSignal, 8000),
  );
  const { claims } = events.find((e) => e.type === "checked");
  assert.deepEqual(claims.map((c) => c.status), ["supported", "supported", "mismatch", "supported"]);
  assert.ok(waited.length >= 3, "second looks were asked for");
});
