import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hidesFailure, TURNS } from "../lib/sentences.ts";
import { alike } from "../lib/alike.ts";
import { spread } from "../lib/prepare.ts";
import { echoes, indexTranscript, parseTranscript, sourceText, speakerPieces, swapped, verifyClaims } from "../lib/transcript.ts";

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

// The labels a real run gave, with the opening clips wrongly given to the host.
const turns = [
  [0, "I have one regret", "host"], [47, "You co-founded Google X", "host"], [57, "We just sold", "guest"], [60, "Oh, congratulations", "host"], [77, "I wish I was", "guest"],
  [93, "This is interesting", "host"], [116, "I think it's both", "guest"], [151, "Talk to me", "host"], [165, "I just stepped", "guest"], [212, "Okay, so I have", "host"], [221, "My god", "guest"],
  [353, "Yeah. And that's", "host"], [369, "As a founder", "guest"], [441, "Was San Francisco", "host"], [441, "And it turns out", "guest"], [563, "This part of", "promo"], [597, "Talk to me", "host"], [613, "I often tell", "guest"],
  [833, "What if the thought", "host"], [838, "That's just so wrong", "guest"], [870, "Is that what", "host"], [876, "Well, Udacity", "guest"], [2353, "small favor", "host"],
].map(([seconds, words, who]) => ({ seconds, words, who }));
const real = { ...prep, turns, fixes: [] };
const said = (words) => speakerPieces(raw, real).find((p) => p.text.includes(words));

test("opening clips take the speaker of the passage they come from", () => {
  for (const words of ["I wish I was in my 20s", "Sadly, it wasn't a good product. AI wasn't ready", "People shouldn't be patient", "should be patient when it comes to a vision", "That's just so wrong", "I have this rule"]) {
    assert.ok(said(words).seconds < 60, words);
    assert.equal(said(words).who, "guest", words);
  }
  for (const words of ["This is Sebastian", "So, I have to bring this up", "How do you know when you stop", "What if the thought", "Can you name top three", "You co-founded Google X"]) assert.equal(said(words).who, "host", words);
  // Labelling must not lose a word.
  const text = (p) => speakerPieces(raw, p).map((x) => x.text).join(" ").replace(/\s+/g, " ");
  assert.equal(text(real), text(undefined));
});
test("an answer in the same line as the question is the guest's", () => assert.equal(speakerPieces(raw, real).find((p) => p.text.startsWith("I am one regret")).who, "guest"));
test("the host's advice at 9:14 is never the guest's, however it is worded", () => {
  for (const claim of ["Thrun said to work out who will buy it first", "Work out who will buy it before you spend months building"]) {
    const c = one(claim, "That is worth figuring out before you spend months building", real);
    assert.deepEqual([c.seconds, c.speaker, c.secondhand], [554, "Marina Mogilko", true], claim);
  }
});
test("the host is recognised when labelling the speakers failed", () => {
  const [c, d] = verifyClaims([
    { section: 1, claim: "Thrun said to work out who will buy it", quote: "Sebastian said they built Google Glass without fully understanding who would buy it", speaker: "HOST", supported: true },
    { section: 1, claim: "Thrun said to work out who will buy it", quote: "That is worth figuring out before you spend months building", speaker: "HOST", supported: true },
    { section: 1, claim: "Life is amazing", quote: "Life is amazing and most of the things I touch", speaker: "GUEST", supported: true },
  ], raw);
  assert.deepEqual([c.secondhand, c.from, d.from], [true, "host", "host"]);
});
test("a quote that only repeats the claim is rejected", () => {
  const claim = "Sebastian Thrun offers several practices founders can use";
  const c = one(claim, claim);
  assert.deepEqual([c.quote, c.status], ["", "unverified"]);
  assert.equal(echoes(claim, "Thrun offers practices founders can use."), true);
  assert.equal(echoes("他建议创始人保持耐心", "创始人保持耐心"), true);
  assert.equal(echoes("He said founders should keep going", "I tell people to stay with it when it is hard"), false);
  // Words that really are in the transcript stay, even when the claim uses the same ones.
  assert.equal(one("life is amazing", "Life is amazing").status, "supported");
});
test("the sentence after a quote is read, and a hidden failure is caught", () => {
  const { after } = indexTranscript(raw)("we work with the government in in Washington");
  assert.match(after, /^It didn't work out either but it did work out in the Middle East in Egypt\. We managed/);
  assert.ok(TURNS.test(after));
  assert.equal(hidesFailure(after, "Udacity also worked with the government in Washington."), true);
  assert.equal(hidesFailure(after, "Udacity worked with the government in Washington, but it did not work out."), false);
  assert.equal(hidesFailure("It was a great year. It didn't work out later.", "He worked there."), false);
  assert.equal(hidesFailure("And it didn't work for a long time.", "Waymo took 15 years."), false);
  assert.equal(indexTranscript(raw, real)("Is that what you said to yourself when you you launched Udacity right with San Jose University?").after, undefined);
  assert.equal(verifyClaims([{ section: 1, claim: "x", quote: "we work with the government", supported: true, omitted: after }], raw)[0].omitted, after);
});
