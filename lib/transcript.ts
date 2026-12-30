import { alike, keepsFigures } from "./alike";
import { toFigures } from "./numbers";
import { realName, ROLE } from "./roles";
import { addedLimits, creditsSource, healthAdvice, reports } from "./sentences";
import type { Claim, Prep, RawClaim } from "./types";

const STAMP = /^\s*([[(]?)((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*/;
const CHAPTER = /^\s*chapter \d+\s*:/i;
/** Notes such as [music] and [laughter]. */
const TAG = /\[[^\]\d]{0,30}\]/g;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** YouTube encodes some captions twice, which leaves codes such as &#39; in the text and stops true quotes from matching. */
export const decodeEntities = (s: string) =>
  s.replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|(amp|lt|gt|quot|apos|nbsp));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()];
    const code = parseInt(dec ?? hex, dec ? 10 : 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

function stampOf(offset: number): string {
  const s = Math.floor(offset);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`;
}

/** One "[m:ss] text" line per caption, which is what indexTranscript() reads. */
export function formatSegments(segments: { text: string; offset: number }[]): string {
  return segments
    .map(({ text, offset }) => {
      return { stamp: stampOf(offset), text: decodeEntities(text).replace(/\s+/g, " ").trim() };
    })
    .filter((l) => l.text)
    .map((l) => `[${l.stamp}] ${l.text}`)
    .join("\n");
}

const norm = (s: string) => decodeEntities(s).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const toSeconds = (t: string) => t.split(":").reduce((a, n) => a * 60 + Number(n), 0);

export type Segment = { seconds: number | null; text: string };

/** Text copied from YouTube's transcript panel has the time again in words, stuck to what is said: "0:077 secondsThis is". */
function spoken(total: number): RegExp {
  if (!total) return /^0 seconds(?=\S|\s*$)/i;
  const units = [[Math.floor(total / 3600), "hour"], [Math.floor(total / 60) % 60, "minute"], [total % 60, "second"]] as const;
  const words = units.map(([n, unit]) => (n ? `${n} ${unit}${n === 1 ? "" : "s"},?\\s*` : `(?:0 ${unit}s,?\\s*)?`));
  // With a space after it, it is something the speaker said, such as "7 seconds later".
  return new RegExp(`^${words.join("")}(?<!\\s)(?=\\S|\\s*$)`, "i");
}

/** What was said and when, without timestamps, chapter headings and tags. */
export function parseTranscript(transcript: string): Segment[] {
  const segments: Segment[] = [];
  let seconds: number | null = null;
  let pasted = false;
  for (let line of transcript.split(/\r?\n/)) {
    const m = line.match(STAMP);
    if (m) {
      seconds = toSeconds(m[2]);
      pasted = !m[1];
      line = line.slice(m[0].length);
    } else if (CHAPTER.test(line)) continue;
    if (pasted && seconds !== null) line = line.trimStart().replace(spoken(seconds), "");
    const text = line.replace(TAG, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    pasted = false;
    segments.push({ seconds, text });
  }
  return segments;
}

type Who = Prep["turns"][number]["who"];
/** recap: the host sums up what the guest said, so these are not the guest's own words. */
type Piece = Segment & { who?: Who; recap?: boolean };

const wordsOf = (s: string) => s.split(/\s+/).map(norm).filter(Boolean);
const sentencesIn = (s: string) => s.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [s];

/** Many videos open with clips from later on. The later passage has the questions and answers around it, so its speaker is the one to trust. */
const CLIPS_UNTIL = 60;
function labelClips(pieces: Piece[]): Piece[] {
  const later: { word: string; who?: Who; seconds: number }[] = pieces.flatMap((p) => wordsOf(p.text).map((word) => ({ word, who: p.who, seconds: p.seconds ?? 0 })));
  const speakerOf = (sentence: string, seconds: number): Who | undefined => {
    const words = wordsOf(sentence);
    let best = { run: 0, who: undefined as Who | undefined };
    for (let i = 0; i < words.length; i++) {
      for (let k = 0; k < later.length; k++) {
        if (later[k].seconds < seconds + 30 || later[k].word !== words[i] || later[k].who === "promo") continue;
        let run = 1;
        while (i + run < words.length && later[k + run]?.word === words[i + run] && later[k + run].who === later[k].who) run++;
        if (run > best.run) best = { run, who: later[k].who };
      }
    }
    return best.run >= 4 && best.run >= words.length * 0.6 ? best.who : undefined;
  };
  return pieces.flatMap((p) => {
    if (p.seconds === null || p.seconds >= CLIPS_UNTIL) return [p];
    const cut: Piece[] = [];
    for (const text of sentencesIn(p.text)) {
      const who = speakerOf(text, p.seconds) ?? p.who;
      if (cut.length && cut.at(-1)!.who === who) cut.at(-1)!.text += text;
      else cut.push({ ...p, text, who });
    }
    return cut.map((c) => ({ ...c, text: c.text.trim() }));
  });
}

/** One person presents the video. A few lines given to someone else are the model's slips, or a clip that is played. */
export function isSolo(pieces: Piece[]): boolean {
  const count = (who: Who) => pieces.reduce((n, p) => n + (p.who === who ? p.text.length : 0), 0);
  const [host, guest] = [count("host"), count("guest")];
  return host + guest > 0 && Math.min(host, guest) < (host + guest) * 0.03;
}

/** The transcript cut where the speaker changes. Nothing is left out or corrected yet. With one speaker, only promotions are marked. */
export function speakerPieces(transcript: string, prep?: Prep): Piece[] {
  const pieces = labelledPieces(transcript, prep);
  return isSolo(pieces) ? pieces.map((p) => ({ ...p, who: p.who === "promo" ? p.who : undefined, recap: undefined })) : pieces;
}

/** What is said within half a minute of a moment, for judging what "it" or "they" means there. */
export function passageAt(transcript: string, prep: Prep | undefined, seconds: number): string {
  return speakerPieces(transcript, prep).filter((p) => p.seconds !== null && Math.abs(p.seconds - seconds) <= 30)
    .map((p, i, all) => (p.who && p.who !== all[i - 1]?.who ? `${p.who.toUpperCase()}: ` : "") + correct(p.text, prep)).join(" ");
}

export function labelledPieces(transcript: string, prep?: Prep): Piece[] {
  const segments = parseTranscript(transcript);
  if (!prep?.turns.length) return segments;
  const pieces: Piece[] = [];
  let who: Who | undefined;
  let next = 0;
  segments.forEach((s, i) => {
    let rest = s.text;
    const until = segments[i + 1]?.seconds ?? Infinity;
    for (; next < prep.turns.length && (s.seconds ?? 0) >= prep.turns[next].seconds - 1 && prep.turns[next].seconds < until; next++) {
      const { words, who: speaker } = prep.turns[next];
      // Words that are not found, or only on the next line, start at this line.
      const at = Math.max(0, rest.toLowerCase().indexOf(words.toLowerCase().trim()));
      if (rest.slice(0, at).trim()) pieces.push({ ...s, text: rest.slice(0, at).trim(), who });
      rest = rest.slice(at);
      who = speaker;
    }
    if (rest.trim()) pieces.push({ ...s, text: rest.trim(), who });
  });
  // "What do you see? I have one regret." [next line, GUEST] The model often marks an answer one line late.
  const answered = pieces.flatMap((p, i): Piece[] => {
    const next = pieces[i + 1];
    const asked = p.text.lastIndexOf("?") + 1;
    if (p.who !== "host" || next?.who !== "guest" || next.seconds === p.seconds || !asked || !p.text.slice(asked).trim()) return [p];
    return [{ ...p, text: p.text.slice(0, asked) }, { ...p, text: p.text.slice(asked).trim(), who: "guest" }];
  });
  // Nobody says "Sebastian said" about themselves.
  const names = prep.guest.split(/\s+/).filter((n) => n.length > 2).map(escaped).join("|");
  const recap = names ? new RegExp(`\\b(?:${names}) (?:just |also |already )?(?:said|says|told|mentioned|explained|shared)\\b`, "i") : null;
  return labelClips(answered).map((p) => (recap?.test(correct(p.text, prep)) ? { ...p, who: p.who === "guest" ? "host" : p.who, recap: true } : p));
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Applies the corrections that are certain, to whole words only. */
export function correct(text: string, prep?: Prep): string {
  return (prep?.fixes ?? []).filter((f) => f.sure && keepsFigures(f)).sort((a, b) => b.wrong.length - a.wrong.length)
    .reduce((s, f) => s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(f.wrong)}(s?)(?![\\p{L}\\p{N}])`, "gu"), (_, s) => f.right + s), text);
}

/** What the writer and the checker read: speakers marked, promotions left out, caption mistakes corrected. */
export function sourceText(transcript: string, prep?: Prep): string {
  const pieces = speakerPieces(transcript, prep).filter((p) => p.who !== "promo");
  if (pieces[0]?.seconds == null) return correct(transcript, prep);
  const label = (who?: Who) => (who ? `${who.toUpperCase()}: ` : "");
  return formatSegments(pieces.map((p) => ({ text: label(p.who) + correct(p.text, prep), offset: p.seconds ?? 0 })));
}

/** Looks a quote up in the captions as they are, then as corrected, ignoring case, punctuation and spacing. */
export function indexTranscript(transcript: string, prep?: Prep) {
  const pieces = speakerPieces(transcript, prep);
  const raw = indexPieces(pieces);
  if (!prep?.fixes.some((f) => f.sure)) return raw;
  const corrected = indexPieces(pieces.map((p) => ({ ...p, text: correct(p.text, prep) })));
  return (quote: string) => {
    const hit = raw(quote);
    return hit.found ? hit : corrected(quote);
  };
}

/** after: the rest of the sentence and the next two, by the same speaker. */
type Hit = { found: boolean; seconds: number | null; who?: Who; reported?: boolean; /** The name in "Anthropic said", when the quote starts that way. */ by?: string; after?: string };
function indexPieces(pieces: Piece[]) {
  let text = "";
  const marks: { at: number; seconds: number | null; who?: Who; recap?: boolean }[] = [];
  const words: { at: number; word: string; who?: Who }[] = [];
  for (const s of pieces) {
    marks.push({ at: text.length, seconds: s.seconds, who: s.who, recap: s.recap });
    for (const word of s.text.split(/\s+/)) {
      words.push({ at: text.length, word, who: s.who });
      text += norm(word);
    }
  }
  const following = (end: number, who?: Who): string => {
    const from = words.findIndex((w) => w.at >= end);
    if (from < 1) return "";
    const ends = (w: string) => /[.!?。！？]["”’)]*$/.test(w);
    let left = ends(words[from - 1].word) ? 2 : 3;
    const out: string[] = [];
    for (let i = from; i < words.length && out.length < 60 && left > 0 && words[i].who === who; i++) {
      out.push(words[i].word);
      if (ends(words[i].word)) left--;
    }
    return decodeEntities(out.join(" "));
  };

  /** Where the pieces begin and end, if all of them are there in this order. Neighbouring pieces are tried together first. */
  const inOrder = (pieces: string[], from: number): [number, number] | null => {
    for (let n = pieces.length; n > 0; n--) {
      const run = pieces.slice(0, n).join("");
      if (run.length < 12) return null; // Too short to prove anything.
      const at = text.indexOf(run, from);
      if (at < 0) continue;
      if (n === pieces.length) return [at, at + run.length];
      const rest = inOrder(pieces.slice(n), at + run.length);
      if (rest) return [at, rest[1]];
    }
    return null;
  };

  return (quote: string): Hit => {
    const said = parseTranscript(quote).map((s) => s.text).join(" ");
    const whole = norm(said);
    const direct = whole.length >= 6 ? text.indexOf(whole) : -1;
    const place = direct >= 0 ? [direct, direct + whole.length] : inOrder(said.split(/\.{3}|[….!?。！？]/).map(norm).filter(Boolean), 0);
    if (!place) return { found: false, seconds: null };
    const [at, end] = place;
    // Right after "he said", it is somebody else repeating the words.
    const mark = marks.findLast((m) => m.at <= at);
    const by = said.match(/^\W*(?:[Aa]nd )?(\p{Lu}\w+) (?:said|says|told (?:me|us))\b/u)?.[1];
    const reported = !!mark?.recap || /(?:he|she|they)(?:said|says|toldme|toldus)$/.test(text.slice(Math.max(0, at - 14), at)) || /^\W*(?:[Aa]nd )?(?:[Hh]e|[Ss]he|[Tt]hey|\p{Lu}\w+) (?:said|says|told (?:me|us))\b/u.test(said);
    const after = following(end, mark?.who);
    return { found: true, seconds: mark?.seconds ?? null, ...(after && { after }), ...(mark?.who && { who: mark.who }), ...(reported && { reported }), ...(by && !mark?.recap && { by }) };
  };
}

/** Looks again at claims judged by an earlier version, which missed quotes and did not tell a real quote from a missing one. */
export function refind(claims: Claim[], transcript: string): Claim[] {
  const old = (c: Claim) => !!c.quote && (c.status === "unverified" || c.status === "unsupported");
  if (!transcript || !claims.some(old)) return claims;
  const find = indexTranscript(transcript);
  return claims.map((c) => {
    const hit = old(c) ? find(c.quote) : null;
    return hit?.found ? { ...c, status: c.status === "unverified" ? "supported" : "mismatch", seconds: hit.seconds } : c;
  });
}

const SAYING = "(?:say|tell|ask|describ|explain|admitt|recall|remind|urg|stress|warn|not|encourag|argu)ing";
const ENDING = new RegExp(`\\b(?:end(?:ed|s)|close[ds]|conclude[ds]|finishe[ds]|wrap(?:ped|s) up)(?: the \\w+)? (?:by ${SAYING}|with (?:a|an|the|his|her|their) (?:\\w+ )?(?:thought|message|advice|reminder|point|note|word))\\b|\\bin closing\\b|\\b(?:leaves|left) (?:us|you|readers|founders) with\\b|\\bconclude[ds] that\\b|(?:最后|结尾|结束时)[^，。]{0,8}(?:说|表示|总结|提到|强调)`, "i");
const OPENING = new RegExp(`\\b(?:began|begins|start(?:ed|s)|open(?:ed|s))(?: the \\w+)? by ${SAYING}\\b|(?:开场|一开始)[^，。]{0,8}(?:说|表示|提到)`, "i");
/** Close in subject, different in meaning. */
const CONTRASTS: [RegExp, RegExp][] = [
  [/(?<!\bco[-\s]?)\bfound(?:ed|er|ers|ing)\b/i, /\bco[-\s]?(?:f?ound)(?:ed|er|ers|ing)\b/i],
  [/\bideas?\b/i, /\bvisions?\b/i],
  [/\balways\b/i, /\b(?:often|sometimes|usually)\b/i],
  [/\bmillions?\b/i, /\bbillions?\b/i],
];
/** Key words the claim swapped for a near neighbour, as "post → transcript". */
export function swapped(claim: string, quote: string): string[] {
  return CONTRASTS.flatMap(([a, b]) => [[a, b], [b, a]]).flatMap(([x, y]) => {
    const [said, heard] = [claim.match(x), quote.match(y)];
    return said && heard && !claim.match(y) && !quote.match(x) ? [`${said[0]} → ${heard[0]}`] : [];
  });
}
const HOST = /\b(?:host|interviewer|ask(?:s|ed))\b|主持人|提问|问道/i;

const units = (s: string) => s.toLowerCase().match(/\p{Script=Han}|[^\P{L}\p{Script=Han}]+|\p{N}+/gu) ?? [];
/** A "quote" made of the claim's own words proves nothing. Only asked about quotes that are not in the transcript. */
export function echoes(claim: string, quote: string): boolean {
  const own = new Set(units(claim));
  const words = units(quote);
  return words.length > 0 && words.filter((w) => own.has(w)).length >= words.length * 0.8;
}

const FIGURE = /[$€£¥]?\d(?:[\d,.]*\d)?%?/g;
const digits = (s: string) => s.replace(/[^\d.]/g, "");

/** The model's word is not enough: its quote has to exist in the transcript, and at a time that fits. */
export function verifyClaims(raw: RawClaim[], transcript: string, prep?: Prep): Claim[] {
  const find = indexTranscript(transcript, prep);
  const segments = parseTranscript(transcript);
  const all = segments.map((s) => correct(s.text, prep)).join(" ");
  const inFigures = toFigures(all);
  const letters = norm(all);
  const figures = new Set([...all.matchAll(FIGURE), ...inFigures.matchAll(FIGURE)].map((m) => digits(m[0])));
  const end = segments.at(-1)?.seconds ?? 0;
  // With one presenter, "Musk said" and "one account said" leave no doubt whose words these are.
  const alone = !!prep?.turns.length && isSolo(labelledPieces(transcript, prep));
  const roles = new Set(raw.map((c) => c.speaker?.toLowerCase()));
  // One presenter has no guest whose words could be mixed up with a host's.
  const two = prep?.turns.length ? !isSolo(labelledPieces(transcript, prep)) : roles.has("host") && roles.has("guest");
  return raw.map(({ section, claim, supported, quote, opinion, skipped, problem, speaker, secondhand, names = [], doubt, omitted }): Claim => {
    if (skipped || opinion) return { section, claim, quote: "", status: skipped ? "unchecked" : "opinion", seconds: null, ...(healthAdvice(claim) && { health: true }) };
    const hit = find(quote);
    if (!hit.found && echoes(claim, quote)) quote = "";
    // One founder cannot be the only one when the video says "co-founded".
    const sole = /\b(?:sole|only|single) founder of ((?:\p{Lu}\w*\s?)+)/u.exec(claim)?.[1].trim();
    const shared = sole && letters.includes(norm(`co-founded ${sole}`)) ? [`sole founder → co-founded ${sole}`] : [];
    const role = claim.match(ROLE)?.[1];
    problem = [problem, role && `“${role}”?`, ...(hit.found ? addedLimits(claim, quote).filter((w) => !problem?.includes(w)).map((w) => `+ “${w}”`) : []), ...shared, ...swapped(claim, quote).filter((w) => !problem?.includes(w))].filter(Boolean).join("; ");
    const agrees = supported && !problem;
    const status = agrees ? (hit.found ? "supported" : "unverified") : hit.found ? "mismatch" : "unsupported";
    const at = hit.seconds;
    const misplaced = at !== null && end > 0 && ((ENDING.test(claim) && at < end * 0.85) || (OPENING.test(claim) && at > end * 0.15));
    // Without labels, which take a request of their own, the checker's word is the next best.
    const who = hit.who ?? speaker?.toLowerCase();
    const byHost = two && who === "host" && reports(claim) && !HOST.test(claim) && !(prep?.host && claim.includes(prep.host.split(" ")[0]));
    const from = hit.who === "promo" ? "promo" as const : byHost ? "host" as const : undefined;
    const said = who === "guest" ? prep?.guest || speaker : who === "host" ? prep?.host || speaker : speaker;
    const known = said && realName(said) ? said : undefined;
    // "Anthropic said" is no secret when the post credits Anthropic too. The guest's name there means the host is talking.
    const passedOn = hit.reported && !(hit.by && claim.includes(hit.by) && !prep?.guest.includes(hit.by));
    // The same video can call somebody both a founder and a co-founder.
    const joint = [...claim.matchAll(/(?<!co[-\s]?)\b(?:founded|founder of) ((?:\p{Lu}\w*\s?)+)/gu)].map((m) => `co-founded ${m[1].trim()}`).find((w) => letters.includes(norm(w)));
    const unsure = (prep?.fixes ?? []).filter((f) => !f.sure && keepsFigures(f) && alike(f.wrong, f.right) && /\p{Lu}/u.test(f.right) && [f.right, f.wrong].some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(w)}(?![\\p{L}\\p{N}])`, "u").test(claim))).map((f) => `${f.wrong} → ${f.right}?`);
    doubt = [doubt, joint && `“${joint}” (${stampOf(find(joint).seconds ?? 0)})`, ...unsure].filter(Boolean).join(" ");
    const listed = [
      ...names.map((n) => n.trim()).filter((n) => n && claim.includes(n)).map((text) => ({ text, written: letters.includes(norm(text)) })),
      ...[...claim.matchAll(FIGURE)].map(([text]) => ({ text, written: figures.has(digits(text)) })),
    ];
    return {
      section, claim, quote, status, seconds: at,
      ...(problem && { problem }), ...(known && { speaker: known }), ...(from && { from }), ...((secondhand || passedOn) && !(alone && creditsSource(claim)) && { secondhand: true }),
      ...(misplaced && { order: end }), ...(listed.length && { names: listed }), ...(doubt && { doubt }), ...(omitted && { omitted }), ...(healthAdvice(claim, quote) && { health: true }),
    };
  });
}
