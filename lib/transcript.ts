import type { Claim, RawClaim } from "./types";

const STAMP = /^\s*[[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*/;
// YouTube sometimes copies a spoken form of the timestamp on its own line.
const SPOKEN = /^\s*(?:\d+ hours?,? ?)?(?:\d+ minutes?,? ?)?(?:\d+ seconds?)?\s*$/i;

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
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
    const q = norm(quote);
    const at = q.length >= 6 ? text.indexOf(q) : -1;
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
