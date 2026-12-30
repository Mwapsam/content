import type { Draft } from "./types";

/** One sentence of a post. id is "section.number", and section 0 is the intro. */
export type Sentence = { id: string; section: number; text: string };

/** Words that say what someone said, felt or admitted, or when. A check that leaves one out has missed something. */
const TELLING = new RegExp(
  "\\b(?:said|says|(?:told|tells)(?! you\\b)|admit(?:s|ted)|acknowledge[sd]|recall(?:s|ed)|believe[sd]|thinks|thought|feels|felt|argue[sd]|warn(?:s|ed)|claim(?:s|ed)|describe[sd]|explain(?:s|ed)|suggest(?:s|ed)|recommend(?:s|ed)|advise[sd]|insist(?:s|ed)|hope[sd]|wishe[sd]|regret(?:s|ted)|call(?:s|ed)|noted|stresse[sd]|credit(?:s|ed)|predict(?:s|ed)|pointed|mention(?:s|ed)|confesse[sd]|agree[sd]|realize[sd]|realise[sd]|conclude[sd]|ended|closed|began|opened|finally|according to)\\b" +
    "|说|表示|认为|承认|觉得|感到|坦言|相信|指出|强调|预测|回忆|提到|告诉|后悔|最后|一开始",
  "gi",
);
/** What the post says about itself is not a claim about the video. */
const ABOUT_POST = /\b(?:this|the) (?:post|article|section)\b|本文|这篇文章/i;

/** "If it says to see a doctor, ..." reports nothing. */
const CONDITION = /\bif\b[^,.;]*,/gi;

const telling = (s: string) => (ABOUT_POST.test(s) ? [] : [...s.replace(CONDITION, "").matchAll(TELLING)].map((m) => m[0].toLowerCase()));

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

const HEALTH = /\b(?:doctors?|physicians?|hospitals?|emergenc(?:y|ies)|medical|medicines?|medications?|symptoms?|diagnos\w+|treatments?|patients|(?<=\b(?:an?|the|that|this|simulated|sick|his|her|their|your) )patient(?! (?:with|person|approach|when|about))|dos(?:e|es|age)|surgery|therap(?:y|ist)|health advice)\b|医生|就医|医院|急诊|急救|药|症状|诊断|治疗|患者|病人/i;
const ADVICE = /\b(?:should|must|need to|ought to|don['’]t|do not|never|always|avoid|make sure|let|lesson|advice|advises?|recommends?|suggests?|tip|trust|listen to|rely|follow|stop|go (?:see|to)|see a|call|ask)\b|应该|必须|不要|别|务必|建议|一定要|请/i;
/** Wrong health advice can hurt someone, so a person always reads it, whatever the checker says. */
export const healthAdvice = (claim: string, quote = "") => HEALTH.test(`${claim} ${quote}`) && ADVICE.test(claim);

const ONLY = /\b(?:only|never|always|exclusively|solely|entirely)\b(?! (?:\$?\d|(?:a few|one|two|three|four|five|six|seven|eight|nine|ten)\b))|只有|仅有|从不|总是/gi;
const LIMITED = /\b(?:only|just|never|no|not|none|nothing|nobody|always|every|all|any|single|sole|solely|exclusively|entirely|fewer|less|until|unless)\b|n['’]t\b|只|仅|从不|总是|没|不/i;
/** Words such as "only" that the post adds and nothing in the quote backs up. A model reads straight past them. */
export const addedLimits = (claim: string, quote: string) => (LIMITED.test(quote) ? [] : [...new Set([...claim.matchAll(ONLY)].map((m) => m[0].toLowerCase()))]);

/** "The human" in the post, where the video says which one: "the human who owned that page". Returns the video's words. */
export function whichOne(claim: string, heard: string): string | undefined {
  // Only as the one who acts. "Without telling the human" says nothing about who that is.
  const bare = claim.match(/^\W*(?:\w+,? ){0,3}?the (human|person|man|woman|user|employee|researcher|engineer|worker|customer)\b(?! (?:who|that|whose|of|from|at|in charge))/i);
  if (!bare) return;
  const told = heard.match(new RegExp(`\\bthe ${bare[1]} (?:who|that|whose|of) (?:\\w+ ){0,2}\\w+`, "i"));
  // "The owner of that page dropped the rule", said about "the human".
  const role = heard.match(/^\W*(?:\w+,? ){0,2}?(?:the|that|this) (?:\w+['’]s )?(?:owner|author|manager|reviewer|approver|founder|boss|victim|seller|buyer)\b(?: of (?:\w+ )?\w+)?/i);
  return told?.[0] ?? role?.[0].match(/(?:the|that|this) (?:\w+['’]s )?\w+(?: of (?:\w+ )?\w+)?$/i)?.[0];
}

/** "If you ..., consider ..." is the writer talking to the reader. It cannot be true or false. */
export const suggestion = (claim: string) => (/^\W*(?:如果你|如果团队|建议你|你可以|可以考虑|可以先)/.test(claim) && !/说|表示|认为|提到|指出|承认/.test(claim)) || /^\W*suggest(?:ed|ion)\b[^:]{0,20}:/i.test(claim) || !reports(claim) && /^\W*(?:if (?:you|your|a founder|the reader)\b.*,|(?:consider|you could|you might|one option is)\b)/i.test(claim);

const SAYS = "(?:says?|said|admits?|admitted|posted|calls?|called|suggest(?:s|ed)|claim(?:s|ed)|reports?|reported|found|according)";
/** Names somebody other than the presenter as the source: "Musk said", "one account said", "someone at Anthropic suggested". */
export const creditsSource = (claim: string) =>
  new RegExp(`(?:\\b(?!(?:He|She|They|It|We|You|This|That|Who)\\b)\\p{Lu}[\\p{L}\\d.]+|\\b(?:[Ss]ome(?:one|body)|[Aa]n?|[Oo]ne|[Aa]nother) (?!presenter|host|guest|speaker)(?:\\p{L}+ ){0,2}[\\p{L}\\d.]+) ${SAYS}\\b|according to (?!the presenter)`, "u").test(claim) && !/^\W*the presenter (?:says|said|suggests|suggested|recommends|advises)\b(?!.*\b(?:says|said|admits|posted|suggested)\b)/i.test(claim);
