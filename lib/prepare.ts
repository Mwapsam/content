import "server-only";
import { completeJson } from "./nvidia";
import { fixesPrompt, preparePrompt } from "./prompts";
import { formatSegments, parseTranscript, toSeconds, type Segment } from "./transcript";
import { FixesSchema, PartSchema, type Prep } from "./types";
import type { Material } from "./youtube";

/** Characters per request. Short parts are read more carefully, and at the same time. */
const PART = 15_000;
const LIMIT_MS = 60_000;
/** Corrections use shorter parts and less time, because writing can go ahead without them. */
const FIX_PART = 7_000;
const FIX_LIMIT_MS = 35_000;

const common = (all: string[]) => {
  const count = new Map<string, number>();
  for (const x of all) if (x) count.set(x, (count.get(x) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
};

/** A misheard word sounds like the right one. If it does not, the model is guessing. */
export function alike(a: string, b: string): boolean {
  const [x, y] = [a, b].map((s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) row = row.reduce<number[]>((now, up, k) => [...now, k ? Math.min(up + 1, now[k - 1] + 1, row[k - 1] + (x[i - 1] === y[k - 1] ? 0 : 1)) : i], []);
  return row[y.length] <= Math.max(x.length, y.length) / 2;
}

/**
 * The model tends to correct a word once and overlook it a few lines on. A sure correction of one ordinary word also holds
 * nearby, where the talk is about the same thing. Each place gets an entry with its neighbours, so other uses stay as they are.
 */
export function spread(fixes: Prep["fixes"], segments: (Segment & { seconds: number })[]): Prep["fixes"] {
  return fixes.flatMap((f) => {
    const [a, b] = [f.wrong.split(/\s+/), f.right.split(/\s+/)];
    const differ = a.length === b.length ? a.flatMap((w, i) => (w === b[i] ? [] : [i])) : [];
    if (!f.sure || a.length < 2 || differ.length !== 1) return [f];
    const [bad, good] = [a, b].map((w) => w[differ[0]].replace(/[^\p{L}]/gu, ""));
    const home = segments.find((s) => s.text.includes(f.wrong));
    if (!home || bad.length < 3 || bad !== bad.toLowerCase()) return [f];
    const near = segments.filter((s) => Math.abs(s.seconds - home.seconds) <= 90).flatMap((s) =>
      [...s.text.matchAll(new RegExp(`(?:[\\p{L}']+ )?\\b${bad}(s?)\\b(?:[.,?!]? [\\p{L}']+)?`, "gu"))]
        .filter((m) => m[0].includes(" ")).map((m) => ({ wrong: m[0], right: m[0].replace(new RegExp(`\\b${bad}(?=s?\\b)`), good), sure: true })));
    return [f, ...near];
  });
}

/** Works out who speaks when, which parts are promotion, and which words the captions got wrong. */
export async function prepare(model: string, material: Material, description: string, signal: AbortSignal): Promise<Prep> {
  const segments = parseTranscript(material.transcript).filter((s): s is Segment & { seconds: number } => s.seconds !== null);
  const cut = (size: number) => segments.reduce<string[]>((parts, s) => {
    const line = formatSegments([{ text: s.text, offset: s.seconds }]);
    if (!parts.length || parts.at(-1)!.length + line.length > size) parts.push(line);
    else parts[parts.length - 1] += `\n${line}`;
    return parts;
  }, []);
  const parts = cut(PART);
  const opening = parts[0]?.slice(0, 1500) ?? "";
  // A model that starts to ramble would otherwise use up the time for writing.
  const options = { thinking: false, signal: AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)]), temperature: 0.2, max_tokens: 6000 };
  const [replies, found] = await Promise.all([
    Promise.all(parts.map((part, i) => completeJson(model, preparePrompt(material, description, i ? opening : "", part), PartSchema, options))),
    // Corrections are a help, not a must: a part that fails goes without.
    Promise.all(cut(Math.max(FIX_PART, material.transcript.length / 12)).map((part) => completeJson(model, fixesPrompt(material, description, part), FixesSchema, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(FIX_LIMIT_MS)]), max_tokens: 3000 }).catch((e) => {
      signal.throwIfAborted();
      console.warn(`[prepare] corrections: ${String(e).slice(0, 200)}`);
      return { fixes: [] };
    }))),
  ]);

  const raw = segments.map((s) => s.text).join(" ");
  const fixes = new Map<string, Prep["fixes"][number]>();
  for (const f of spread(found.flatMap((r) => r.fixes).map((f) => ({ ...f, sure: f.sure && alike(f.wrong, f.right) })), segments)) {
    // Only what is really there can be corrected. Two answers that differ mean nobody knows.
    if (!raw.includes(f.wrong) || f.wrong === f.right || f.wrong.length < 3) continue;
    const other = fixes.get(f.wrong);
    fixes.set(f.wrong, other && other.right !== f.right ? { ...other, sure: false } : f);
  }
  return {
    host: common(replies.map((r) => r.host)),
    guest: common(replies.map((r) => r.guest)),
    // Later parts also see how the video begins, and tend to label it again.
    turns: replies.flatMap((r, i) => r.turns.filter((t) => /^(?:\d+:)?\d+:\d{2}$/.test(t.at)).map(({ at, words, who }) => ({ seconds: toSeconds(at), words, who }))
      .filter((t) => t.seconds >= (parseTranscript(parts[i])[0]?.seconds ?? 0))).sort((a, b) => a.seconds - b.seconds),
    fixes: [...fixes.values()].slice(0, 200),
  };
}
