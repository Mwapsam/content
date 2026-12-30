import type { Claim, RawClaim } from "./types";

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

/** One "[m:ss] text" line per caption, which is what indexTranscript() reads. */
export function formatSegments(segments: { text: string; offset: number }[]): string {
  return segments
    .map(({ text, offset }) => {
      const s = Math.floor(offset);
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
      return { stamp: `${h ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`, text: decodeEntities(text).replace(/\s+/g, " ").trim() };
    })
    .filter((l) => l.text)
    .map((l) => `[${l.stamp}] ${l.text}`)
    .join("\n");
}

const norm = (s: string) => decodeEntities(s).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const toSeconds = (t: string) => t.split(":").reduce((a, n) => a * 60 + Number(n), 0);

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

/** Lets us look a quote up in the transcript, ignoring case, punctuation and spacing. */
export function indexTranscript(transcript: string) {
  let text = "";
  const marks: { at: number; seconds: number | null }[] = [];
  for (const s of parseTranscript(transcript)) {
    marks.push({ at: text.length, seconds: s.seconds });
    text += norm(s.text);
  }

  /** Where the pieces begin, if all of them are there in this order. Neighbouring pieces are tried together first. */
  const inOrder = (pieces: string[], from: number): number => {
    for (let n = pieces.length; n > 0; n--) {
      const run = pieces.slice(0, n).join("");
      if (run.length < 12) return -1; // Too short to prove anything.
      const at = text.indexOf(run, from);
      if (at >= 0 && (n === pieces.length || inOrder(pieces.slice(n), at + run.length) >= 0)) return at;
    }
    return -1;
  };

  return (quote: string): { found: boolean; seconds: number | null } => {
    const said = parseTranscript(quote).map((s) => s.text).join(" ");
    const whole = norm(said);
    let at = whole.length >= 6 ? text.indexOf(whole) : -1;
    if (at < 0) at = inOrder(said.split(/\.{3}|[….!?。！？]/).map(norm).filter(Boolean), 0);
    if (at < 0) return { found: false, seconds: null };
    return { found: true, seconds: marks.findLast((m) => m.at <= at)?.seconds ?? null };
  };
}

/** Looks again for quotes that an earlier version of the search missed. */
export function refind(claims: Claim[], transcript: string): Claim[] {
  if (!transcript || claims.every((c) => c.status !== "unverified")) return claims;
  const find = indexTranscript(transcript);
  return claims.map((c) => {
    const hit = c.status === "unverified" ? find(c.quote) : null;
    return hit?.found ? { ...c, status: "supported", seconds: hit.seconds } : c;
  });
}

/** The model's word is not enough: its quote has to exist in the transcript. */
export function verifyClaims(raw: RawClaim[], transcript: string): Claim[] {
  const find = indexTranscript(transcript);
  return raw.map(({ section, claim, supported, quote }) => {
    const hit = find(quote);
    const status = !supported ? "unsupported" : hit.found ? "supported" : "unverified";
    return { section, claim, quote, status, seconds: hit.seconds };
  });
}
