import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { indexTranscript, parseTranscript, refind, verifyClaims } from "../lib/transcript.ts";

// The layout YouTube gives when its transcript panel is copied. The words are made up.
const pasted = `Chapter 1: Welcome
0:000 secondsWelcome back. [music]
0:077 secondsThis is a guest who built
0:1212 secondsthe first self-driving car [laughter] at his lab.
Chapter 2: Early life
1:001 minuteSo that was only the start,
1:021 minute, 2 secondsand he never looked back.
10:0510 minutes, 5 seconds7 seconds later it stopped.
1:01:051 hour, 1 minute, 5 secondsThank you all for coming today.`;
const find = indexTranscript(pasted);
const at = (quote) => find(quote).seconds;

test("splits a pasted transcript into times and words", () => {
  assert.deepEqual(parseTranscript(pasted), [
    { seconds: 0, text: "Welcome back." },
    { seconds: 7, text: "This is a guest who built" },
    { seconds: 12, text: "the first self-driving car at his lab." },
    { seconds: 60, text: "So that was only the start," },
    { seconds: 62, text: "and he never looked back." },
    { seconds: 605, text: "7 seconds later it stopped." },
    { seconds: 3665, text: "Thank you all for coming today." },
  ]);
});
test("time and words on separate lines", () =>
  assert.deepEqual(parseTranscript("0:07\n7 seconds\nThis is it\n0:12\n12 secondsand more"), [{ seconds: 7, text: "This is it" }, { seconds: 12, text: "and more" }]));
test("keeps real words that look like a time", () => {
  assert.deepEqual(parseTranscript("[0:07] 7 seconds is short"), [{ seconds: 7, text: "7 seconds is short" }]);
  assert.deepEqual(parseTranscript("0:07 7 seconds later he left"), [{ seconds: 7, text: "7 seconds later he left" }]);
});
test("finds quotes that cross timestamps, chapters and tags", () => {
  assert.equal(at("a guest who built the first self driving car"), 7);
  assert.equal(at("CAR, at his lab! So that was only"), 12);
  assert.equal(at("only the start, and he never looked back. [music] 7 seconds later"), 60);
  assert.equal(at("Thank you all for coming"), 3665);
});
test("joined quotes need every part, in order", () => {
  assert.equal(at("This is a guest who built ... Thank you all for coming today"), 7);
  assert.equal(at("Welcome back. This is a guest. and he never looked back."), 0);
  assert.equal(find("Thank you all for coming today ... This is a guest who built").found, false);
  assert.equal(find("This is a guest who built ... and then sold the company").found, false);
});
test("an invented quote fails", () => assert.equal(find("a guest who built the first flying car").found, false));
test("a real quote does not make an unsupported claim supported", () => {
  const [c] = verifyClaims([{ section: 0, claim: "He sold the car", supported: false, quote: "the first self-driving car" }], pasted);
  assert.equal(c.status, "mismatch");
});
test("saved posts lose their false flags, and only those", () => {
  const c = (status, quote) => ({ section: 0, claim: "x", quote, status, seconds: null });
  const [a, b, d] = refind([c("unverified", "a guest who built the first self driving car"), c("unverified", "this was never said at all"), c("unsupported", "the first self-driving car")], pasted);
  assert.deepEqual([a.status, a.seconds, b.status, d.status], ["supported", 7, "unverified", "mismatch"]);
});

// A real pasted transcript, and the 27 quotes that a real post was wrongly or rightly flagged for.
const fixture = (name) => readFileSync(new URL(`fixtures/9jyAYHFLEd0.${name}`, import.meta.url), "utf8");
test("real post: 25 quotes are found at the right time, and 2 that were reworded are not", () => {
  const look = indexTranscript(fixture("txt"));
  const quotes = JSON.parse(fixture("quotes.json"));
  for (const { quote, seconds } of quotes) {
    const hit = look(quote);
    assert.deepEqual([hit.found, hit.seconds], [seconds !== null, seconds], quote);
  }
  assert.equal(quotes.filter((q) => q.seconds !== null).length, 25);
  assert.equal(look("He founded Google X, co-founded Coursera, and started the self-driving car project").found, false);
});
