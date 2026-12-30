import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { alike, spread } from "../lib/prepare.ts";
import { indexTranscript, parseTranscript, sourceText, swapped, verifyClaims } from "../lib/transcript.ts";

const raw = readFileSync(new URL("fixtures/9jyAYHFLEd0.txt", import.meta.url), "utf8");
const prep = {
  host: "Marina Mogilko", guest: "Sebastian Thrun",
  turns: [
    { seconds: 7, words: "This is Sebastian", who: "host" }, { seconds: 353, words: "Yeah. And that's", who: "host" }, { seconds: 369, words: "As a founder", who: "guest" },
    { seconds: 1435, words: "Sebastian's built", who: "promo" }, { seconds: 1473, words: "Question. When you", who: "host" }, { seconds: 1484, words: "Oh, man.", who: "guest" },
  ],
  fixes: [{ wrong: "Whimo", right: "Waymo", sure: true }, { wrong: "Thrron", right: "Thrun", sure: true }, { wrong: "Kim Lani", right: "Kim Lanier", sure: false }],
};
const source = sourceText(raw, prep);
const one = (claim, quote, p = prep) => verifyClaims([{ section: 1, claim, quote, supported: true }], raw, p)[0];

test("the writer sees speakers, corrected names and no promotion", () => {
  assert.match(source, /\[6:01\] HOST: founders often have/);
  assert.match(source, /\[6:09\] HOST: concrete idea and still pursue the vision\?\n\[6:09\] GUEST: As a founder/);
  assert.doesNotMatch(source, /newsletter|real skill|Whimo|Thrron/);
  assert.match(source, /\[24:33\] HOST: Question\. When you were leaving/);
});
test("quotes match the raw captions and the corrected ones", () => {
  const find = indexTranscript(raw, prep);
  assert.equal(find("Whimo took us 15 years to build").seconds, 429);
  assert.equal(find("Waymo took us 15 years to build").seconds, 429);
});
test("the host's and the promotion's words are not the guest's", () => {
  assert.equal(one("Thrun said founders often have the right intuition", "founders often have the right intuition but they have wrong ideas").from, "host");
  assert.equal(one("The host said founders often have the right intuition", "founders often have the right intuition but they have wrong ideas").from, undefined);
  assert.equal(one("Thrun said the real skill is knowing fast", "The real skill isn't having an idea. It's knowing fast").from, "promo");
  assert.equal(one("Thrun said to keep pushing", "then you should keep pushing it").from, undefined);
});
test("founded is not co-founded, and an idea is not a vision", () => {
  assert.equal(one("He founded Google X", "You co-founded Google X").status, "mismatch");
  assert.match(one("Sebastian Thrun founded Google X", "He founded Google X").doubt, /co-founded Google X.*0:47/);
  assert.deepEqual(swapped("pivot when something invalidates the vision", "something new that invalidates the idea"), ["vision → idea"]);
  assert.deepEqual(swapped("be patient with a vision, not an idea", "not patient when it comes to ideas, but patient with a vision"), []);
});
test("a sole founder, and a thought he leaves us with", () => {
  assert.equal(one("Sebastian Thrun is the sole founder of Google X", "He founded Google X").status, "mismatch");
  assert.ok(one("He leaves us with a hopeful thought", "Life is amazing and most of the things I touch").order);
});
test("a sure correction holds nearby, but not far away or for words that sound different", () => {
  const s = [{ seconds: 0, text: "Turn on dark mode now." }, { seconds: 2044, text: "The modes are a big mode. We" }, { seconds: 2052, text: "because the mode was owned" }];
  const fixes = spread([{ wrong: "a big mode", right: "a big moat", sure: true }], s);
  assert.deepEqual(fixes.map((f) => f.right), ["a big moat", "The moats are", "big moat. We", "the moat was"]);
  assert.equal(alike("Thrron", "Thrun"), true);
  assert.equal(alike("Shane", "Sebastian"), false);
  assert.equal(parseTranscript(raw).length > 300, true);
});
