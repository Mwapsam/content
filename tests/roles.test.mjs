import test from "node:test";
import assert from "node:assert/strict";
import { bestTrack, spokenLanguage } from "../lib/youtube.ts";
import { betterName, keepsFigures, onlyHearing, sameScript } from "../lib/alike.ts";
import { toFigures } from "../lib/numbers.ts";
import { hasRole, nameRoles, peopleIn, realName } from "../lib/roles.ts";
import { addedLimits, creditsSource, healthAdvice, reports, suggestion, whichOne } from "../lib/sentences.ts";
import { correct, passageAt, sourceText, verifyClaims } from "../lib/transcript.ts";

// Made up, in the style of a news video with one presenter.
const raw = `[0:00] So the shop tested a new oven called Vega.
[0:05] It baked a hundred and seventy-six point three loaves.
[0:10] The human who owned the shop first agreed, and then dropped the rule.
[0:15] Somebody at the bakery school posted a tip.
[0:20] If the first answer says go see a doctor, don't talk it out of it.
[1:20] It costs four dollars and thirty cents.`;
const solo = { host: "GUEST", guest: "", turns: [{ seconds: 0, words: "So the shop", who: "guest" }], fixes: [] };
const one = (o, prep = solo) => verifyClaims([{ section: 0, supported: true, ...o }], raw, prep)[0];
const draft = { titles: ["Why GUEST likes Vega", "Other"], description: "GUEST's test.", intro: "GUEST says it works. According to GUEST, it is fast.", sections: [{ heading: "What the GUEST found", body: "- GUEST tried it.\n\nBe our guest." }], tags: ["GUEST", "ovens"] };

test("one speaker gets no HOST or GUEST mark", () => {
  assert.doesNotMatch(sourceText(raw, solo), /GUEST|HOST/);
  assert.match(sourceText(raw, { ...solo, turns: [...solo.turns, { seconds: 15, words: "Somebody", who: "host" }] }), /HOST: Somebody/);
  assert.equal(one({ claim: "It baked loaves", quote: "It baked a hundred", speaker: "GUEST" }).speaker, undefined);
});
test("a role is never printed as a name", () => {
  const plain = nameRoles(draft, peopleIn(solo, true), "en");
  assert.equal(plain.titles[0], "Why the presenter likes Vega");
  assert.equal(plain.description, "The presenter's test.");
  assert.equal(plain.intro, "The presenter says it works. According to the presenter, it is fast.");
  assert.deepEqual(plain.sections[0], { heading: "What the presenter found", body: "- The presenter tried it.\n\nBe our guest." });
  assert.deepEqual(plain.tags, ["ovens"]);
  assert.equal(nameRoles(draft, { solo: false, host: "", guest: "Ann Lee" }, "en").description, "Ann Lee's test.");
  assert.equal(nameRoles(draft, peopleIn(solo, true), "zh").titles[0], "Why 主讲人 likes Vega");
  assert.deepEqual([hasRole(draft, 0), hasRole(plain, 0), hasRole({ ...plain, intro: "HOST asks" }, 0)], [true, false, true]);
  assert.deepEqual(["GUEST", "Speaker 1", "unknown", "Ann Guest"].map(realName), ["", "", "", "Ann Guest"]);
  assert.match(one({ claim: "GUEST likes Vega", quote: "a new oven called Vega" }).problem, /GUEST/);
});
test("numbers become figures, and other words stay", () => {
  for (const [a, b] of [
    ["a hundred and seventy-six point three", "176.3"], ["It costs four dollars", "It costs $4"], ["thirty cents per million", "30 cents per million"], ["on November ninth", "on November 9"],
    ["Twenty-nine minutes in", "29 minutes in"], ["twenty-six billion parameters", "26 billion parameters"], ["one point five million dollars", "$1.5 million"], ["ninety percent", "90%"],
    ["twenty twenty-six", "2026"], ["page one hundred and sixteen", "page 116"], ["fifteen hundred", "1,500"], ["between ten and twenty", "between 10 and 20"], ["two thousand and five", "2,005"], ["December twenty-first", "December 21"], ["under five gigabytes", "under 5 gigabytes"], ["two out of 10", "2 out of 10"], ["for two weeks", "for 2 weeks"], ["costs 4 dollars", "costs $4"], ["1.5 million dollars", "$1.5 million"], ["a two and a half trillion parameter model", "a 2.5 trillion parameter model"],
  ]) assert.equal(toFigures(a), b);
  for (const same of ["one of the seven models", "one or two dollars", "one day it broke", "hundreds of people", "the $4 fee", "someone often tends", "the first step", "a million reasons", "May first of the month", "twenty-four seven", "4 dogs"]) assert.equal(toFigures(same), same);
});
test("a figure counts as written when the captions spell it out", () => {
  assert.deepEqual(one({ claim: "It baked 176.3 loaves", quote: "It baked a hundred and seventy-six point three loaves" }).names, [{ text: "176.3", written: true }]);
});
test("the passage around a quote shows who 'it' is", () => {
  assert.match(passageAt(raw, solo, 5), /oven called Vega\. It baked/);
  assert.doesNotMatch(passageAt(raw, solo, 5), /four dollars/);
});
test("an added 'only' is caught, and one the video says is not", () => {
  assert.deepEqual(addedLimits("That chart only lists seven models", "the chart now includes seven models"), ["only"]);
  assert.deepEqual(addedLimits("The chart only lists seven models", "it just lists seven"), []);
  assert.deepEqual(addedLimits("It scored only 14 points", "it got fourteen"), []);
  const c = one({ claim: "The shop only tested an oven", quote: "the shop tested a new oven" });
  assert.deepEqual([c.status, c.problem], ["mismatch", "+ “only”"]);
});
test("'the human' is unclear when the video says which one", () => {
  const heard = "the human who owned that page first agreed with the AI";
  assert.match(whichOne("The human later dropped the rule", heard), /^the human who owned that page/);
  assert.equal(whichOne("The page's owner later dropped the rule", heard), undefined);
  assert.equal(whichOne("The human who owned the page dropped it", heard), undefined);
  assert.equal(whichOne("The human later dropped the rule", "Then the owner of that page dropped the rule"), "the owner of that page");
  assert.equal(whichOne("The human approved the change", "the human tells it they can approve it"), undefined);
});
test("a doubt about a name needs a reason", () => {
  assert.equal(betterName("San Jose University", "San Jose State University", "known", ""), true);
  assert.equal(betterName("Coursera", "Udacity", "transcript", "he co-founded Udacity"), true);
  for (const [a, b] of [["GPT-6.3 Astra", "GPT-5"], ["Neutrino 2", "Nemotron 2"], ["Fermion Research", "NVIDIA Research"], ["Opus 5.6", "Opus 5.0"]]) assert.equal(betterName(a, b, "known", ""), false, a);
});
test("a caption correction never changes a version", () => {
  const fixes = [["Grok 4.8", "Grok 3"], ["Gemini 4 Neon 2", "Gemini 1.5 Pro 2"], ["Whimo", "Waymo"]].map(([wrong, right]) => ({ wrong, right, sure: true }));
  assert.deepEqual(fixes.map(keepsFigures), [false, false, true]);
  assert.equal(correct("Grok 4.8, Gemini 4 Neon 2 and Whimo", { ...solo, fixes }), "Grok 4.8, Gemini 4 Neon 2 and Waymo");
});
test("named sources and the writer's own suggestions are not flagged", () => {
  for (const c of ["Elon Musk said it was too big", "One account said it was coming", "Someone at Anthropic suggested cleaning up", "The presenter says Anthropic admits the pause hurt"]) assert.equal(creditsSource(c), true, c);
  for (const c of ["The presenter suggests regularly cleaning them out", "It is too big to serve", "He said it was coming"]) assert.equal(creditsSource(c), false, c);
  assert.equal(suggestion("If you are choosing models for routine work, consider testing cheaper ones"), true);
  assert.equal(suggestion("Suggested step: if an AI says to see a doctor, do not argue"), true);
  assert.equal(suggestion("The presenter said that if you wait, prices fall"), false);
  assert.equal(whichOne("wrote an undo without telling the human", "it messaged the owner of that page"), undefined);
});
test("dubbed videos use the captions of the original sound", () => {
  const asr = (languageCode) => ({ languageCode, kind: "asr" });
  const audio = ["ja.10", "ar.10", "en.4", "fr-FR.10"].map((audioTrackId) => ({ audioTrackId }));
  assert.equal(spokenLanguage(audio, 0), "en");
  assert.equal(spokenLanguage([{ audioTrackId: "ar.10" }, { audioTrackId: "zh-CN.3" }], 1), "zh");
  assert.equal(spokenLanguage([{}], 0), undefined);
  assert.equal(bestTrack([asr("ar"), asr("en"), asr("zh")], "zh").languageCode, "zh");
  assert.equal(bestTrack([asr("ar"), asr("en")]).languageCode, "en");
  assert.equal(bestTrack([asr("ar"), asr("en"), { languageCode: "en-GB" }], "en").languageCode, "en-GB");
  assert.equal(bestTrack([{ languageCode: "en" }, asr("fr")]).languageCode, "fr");
});
test("a translation is not a correction, and a condition is not a report", () => {
  assert.deepEqual([["وايمو", "Waymo"], ["Whimo", "Waymo"]].map(([wrong, right]) => sameScript({ wrong, right })), [false, true]);
  assert.equal(reports("If it says go see a doctor, do not talk it out of it."), false);
  assert.equal(reports("She said that if it rains, they stay."), true);
});
test("a correction repairs the hearing, never the facts", () => {
  const ok = (wrong, right) => onlyHearing({ wrong, right });
  assert.deepEqual([ok("audacity", "Udacity"), ok("the firehouse", "the firehose"), ok("Whimo", "Waymo"), ok("co-ounded Kittyhawk", "co-founded Kitty Hawk")], [true, true, true, true]);
  assert.deepEqual([ok("co-founded Udacity", "founded Udacity"), ok("I can complain", "I can't complain"), ok("one regret. I wish", "one regret. I'm too old. I wish")], [false, false, false]);
  assert.equal(healthAdvice("People shouldn't be patient with ideas", "should be patient when it comes to a vision"), false);
  assert.equal(healthAdvice("Do not let a simulated patient talk the chatbot into backing down"), true);
  assert.equal(betterName("加州大学教职员工协会", "California Faculty Association", "transcript", "the California Faculty Association called"), false);
  assert.deepEqual([suggestion("如果你正在选择方向，最后给自己设定一条规则。"), suggestion("如果你愿意，他说可以先开始。")], [true, false]);
});
test("health advice is always read by a person", () => {
  assert.equal(one({ claim: "Don't talk the chatbot out of it", quote: "If the first answer says go see a doctor" }).health, true);
  assert.equal(one({ claim: "Always listen when it says to see a doctor", quote: "", opinion: true }).health, true);
  assert.equal(healthAdvice("The study used patients in one hospital"), false);
  assert.equal(healthAdvice("Founders should clean out old rules"), false);
});
test("'Vega said' is not second-hand when the post credits Vega", () => {
  const t = "[0:00] Anthropic said the model is finished now.";
  const c = (claim) => verifyClaims([{ section: 0, claim, quote: "Anthropic said the model is finished", supported: true }], t)[0].secondhand;
  assert.deepEqual([c("Anthropic says it is finished"), c("The presenter says it is finished")], [undefined, true]);
});
