import type { Draft } from "./types";

/** One sentence of a post. id is "section.number", and section 0 is the intro. */
export type Sentence = { id: string; section: number; text: string };

/** Words that say what someone said, felt or admitted, or when. A check that leaves one out has missed something. */
const TELLING = new RegExp(
  "\\b(?:said|says|told|tells|admit(?:s|ted)|acknowledge[sd]|recall(?:s|ed)|believe[sd]|thinks|thought|feels|felt|argue[sd]|warn(?:s|ed)|claim(?:s|ed)|describe[sd]|explain(?:s|ed)|suggest(?:s|ed)|recommend(?:s|ed)|advise[sd]|insist(?:s|ed)|hope[sd]|wishe[sd]|regret(?:s|ted)|call(?:s|ed)|noted|stresse[sd]|credit(?:s|ed)|predict(?:s|ed)|pointed|mention(?:s|ed)|confesse[sd]|agree[sd]|realize[sd]|realise[sd]|conclude[sd]|ended|closed|began|opened|finally|according to)\\b" +
    "|说|表示|认为|承认|觉得|感到|坦言|相信|指出|强调|预测|回忆|提到|告诉|后悔|最后|一开始",
  "gi",
);
/** What the post says about itself is not a claim about the video. */
const ABOUT_POST = /\b(?:this|the) (?:post|article|section)\b|本文|这篇文章/i;

const telling = (s: string) => (ABOUT_POST.test(s) ? [] : [...s.matchAll(TELLING)].map((m) => m[0].toLowerCase()));

/** Whether a claim reports what somebody said, felt or thought. */
export const reports = (s: string) => telling(s).length > 0;

export function sentencesOf(draft: Pick<Draft, "intro" | "sections">, sections: number[]): Sentence[] {
  const splitter = new Intl.Segmenter(undefined, { granularity: "sentence" });
  return sections.flatMap((section) => {
    const { heading, body } = section === 0 ? { heading: "", body: draft.intro } : draft.sections[section - 1];
    const texts = body.split(/\r?\n/)
      .map((line) => line.replace(/^\s*(?:[-*+>]|\d+[.)]|#{1,6})\s+/, "").replace(/\*+/g, "").trim())
      .filter((line) => line && !/^\[.*\]$/.test(line)) // A line in square brackets marks a gap to fill in.
      .flatMap((line) => [...splitter.segment(line)].map((s) => s.segment.trim()))
      .filter((s) => /[\p{L}\p{N}]/u.test(s));
    // A heading is only checked when it reports what somebody said.
    const all = texts.map((text, i) => ({ id: `${section}.${i + 1}`, section, text }));
    return telling(heading).length ? [{ id: `${section}.0`, section, text: heading }, ...all] : all;
  });
}

/** What the claims leave out of a sentence: telling words such as "admitted", or all of it when nothing was listed. */
export function leftOut(sentence: Sentence, claims: { claim: string; opinion?: boolean }[]): string[] {
  if (!claims.length) return [sentence.text];
  const have = claims.filter((c) => !c.opinion).flatMap((c) => telling(c.claim));
  return telling(sentence.text).filter((word) => {
    const i = have.indexOf(word);
    if (i >= 0) have.splice(i, 1);
    return i < 0;
  });
}

/** Words that may take back or limit what was just said. The reviewer decides whether they do. */
export const TURNS = /\b(?:but|however|although|though|unless|except|unfortunately|sadly|until|never|failed|no longer|wrong|stopped|(?:did|does|do|was|were|is|has|have)(?:n['’]t| not))\b|但|然而|不过|可惜|没有|失败/i;
/** Plain failure, which no fair post leaves out. */
const FAILED = /\b(?:did|does|do|has|have)(?:n['’]t| not) (?:\w+ )?(?:work|happen|last|succeed)\w*(?! (?:\w+ )?(?:for (?:a|some)|at first|initially|right away|immediately|yet|until))|\bfailed\b|\bfell (?:apart|through)\b|\bno longer\b|\bnot any ?more\b|\bturned out (?:to be )?wrong\b|没(?:有)?成功|失败/i;
const NEGATIVE = /\b(?:not|never|no|without|fail\w*|unsuccessful\w*|struggl\w*|setbacks?|wrong|collapsed?)\b|n['’]t\b|没|未|不|失败|受挫/i;

/** Whether the very next sentence says it failed, and the post says nothing of the kind here. */
export function hidesFailure(after: string, post: string): boolean {
  return FAILED.test(after.match(/^[^.!?。！？]*[.!?。！？]?/)![0]) && !NEGATIVE.test(post);
}
