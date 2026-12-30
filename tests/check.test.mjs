import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { leftOut, sentencesOf } from "../lib/sentences.ts";
import { verifyClaims } from "../lib/transcript.ts";

const transcript = readFileSync(new URL("fixtures/9jyAYHFLEd0.txt", import.meta.url), "utf8");
const raw = (o) => ({ section: 1, claim: "x", supported: true, quote: "", ...o });
const one = (o) => verifyClaims([raw(o)], transcript)[0];
const s = (text) => ({ id: "4.2", section: 4, text });

test("numbers every sentence, but not headings or the gap for the client's view", () => {
  const draft = { intro: "One **bold** claim. Two!", sections: [{ heading: "Keep going", body: "[Add your own view here]\n\n- He said yes.\n- It cost 1.5 million. Really." }, { heading: "Thrun admitted it", body: "他说可以。然后走了。" }] };
  assert.deepEqual(sentencesOf(draft, [0, 1]).map((x) => [x.id, x.text]), [["0.1", "One bold claim."], ["0.2", "Two!"], ["1.1", "He said yes."], ["1.2", "It cost 1.5 million."], ["1.3", "Really."]]);
  assert.deepEqual(sentencesOf(draft, [2]).map((x) => x.id), ["2.0", "2.1", "2.2"]);
});
test("'he admitted' cannot be left out unnoticed", () => {
  const sentence = s("That sounds simple, but he admitted it is emotionally difficult.");
  assert.deepEqual(leftOut(sentence, [{ claim: "That sounds simple" }]), ["admitted"]);
  assert.deepEqual(leftOut(sentence, [{ claim: "he admitted it is emotionally difficult", opinion: true }]), ["admitted"]);
  assert.deepEqual(leftOut(sentence, [{ claim: "he admitted it is emotionally difficult" }]), []);
});
test("'He ended by' cannot be left out unnoticed", () => {
  const sentence = s("He ended by saying life is amazing.");
  assert.deepEqual(leftOut(sentence, [{ claim: "life is amazing" }]), ["ended"]);
  assert.equal(leftOut(sentence, []).length, 1);
});
test("what the post says about itself may be an opinion", () =>
  assert.deepEqual(leftOut(s("This post walks through what he says about setbacks."), [{ claim: "This post walks through", opinion: true }]), []));
test("'He ended by' is flagged when the words come at 14:05 of 49 minutes", () => {
  const quote = "Life is amazing and most of the things I touch don't work out correctly and that's okay";
  const c = one({ claim: "He ended by saying life is amazing", quote });
  assert.deepEqual([c.seconds, c.order > 2900], [845, true]);
  assert.equal(one({ claim: "He said life is amazing", quote }).order, undefined);
  assert.equal(one({ claim: "Waymo ended with a 71.4% pass rate", quote }).order, undefined);
});
test("whether a quote exists and whether it supports the claim are separate", () => {
  const quote = "It's much harder to to stay with it";
  assert.equal(one({ quote }).status, "supported");
  assert.equal(one({ quote, supported: false }).status, "mismatch");
  assert.equal(one({ quote, problem: "he says the opposite" }).status, "mismatch");
  assert.equal(one({ quote: "I cried for a week about it" }).status, "unverified");
  assert.equal(one({ quote: "", supported: false }).status, "unsupported");
  assert.equal(one({ opinion: true }).status, "opinion");
  assert.equal(one({ skipped: true }).status, "unchecked");
});
test("names and figures are listed even when the transcript has them", () => {
  const c = one({ claim: "Udacity worked with San Francisco University at $150 and 71.4% with Waymo", names: ["San Francisco University", "Waymo", "Not In Claim"], doubt: "San Jose elsewhere" });
  assert.deepEqual(c.names, [{ text: "San Francisco University", written: true }, { text: "Waymo", written: false }, { text: "$150", written: true }, { text: "71.4%", written: true }]);
  assert.equal(c.doubt, "San Jose elsewhere");
});
test("the host repeating the guest at 23:55 is second-hand, the guest himself is not", () => {
  assert.equal(one({ quote: "The real skill isn't having an idea. It's knowing fast whether it's worth building", speaker: "Sebastian Thrun" }).secondhand, true);
  assert.equal(one({ quote: "Life is amazing and most of the things I touch don't work out" }).secondhand, undefined);
});
