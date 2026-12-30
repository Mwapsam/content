import type { Claim, RawClaim } from "./types";

const STAMP = /^\s*[[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*/;
// YouTube sometimes copies a spoken form of the timestamp on its own line.
const SPOKEN = /^\s*(?:\d+ hours?,? ?)?(?:\d+ minutes?,? ?)?(?:\d+ seconds?)?\s*$/i;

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

/** Lets us look a quote up in the transcript, ignoring timestamps, case and punctuation. */
export function indexTranscript(transcript: string) {
  let text = "";
  let current: number | null = null;
  const marks: { at: number; seconds: number }[] = [];
  for (let line of transcript.split(/\r?\n/)) {
    const m = line.match(STAMP);
    if (m) {
      current = toSeconds(m[1]);
      marks.push({ at: text.length, seconds: current });
      line = line.slice(m[0].length);
    }
    if (SPOKEN.test(line)) continue;
    text += norm(line);
  }
  return (quote: string): { found: boolean; seconds: number | null } => {
    const whole = norm(quote);
    let at = whole.length >= 6 ? text.indexOf(whole) : -1;
    if (at < 0) {
      // The checker sometimes joins sentences from different places. Then every one of them has to be there.
      const pieces = quote.split(/\.{3}|[….!?。！？]/).map(norm).filter(Boolean);
      if (pieces.length > 1 && pieces.every((p) => p.length >= 12 && text.includes(p))) at = text.indexOf(pieces[0]);
    }
    if (at < 0) return { found: false, seconds: null };
    let seconds: number | null = null;
    for (const mark of marks) {
      if (mark.at > at) break;
      seconds = mark.seconds;
    }
    return { found: true, seconds };
  };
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
