import { toFigures } from "./numbers";

/** A misheard word sounds like the right one. If it does not, the model is guessing. share: how much of the longer word may differ. */
export function alike(a: string, b: string, share = 0.5): boolean {
  const [x, y] = [a, b].map((s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) row = row.reduce<number[]>((now, up, k) => [...now, k ? Math.min(up + 1, now[k - 1] + 1, row[k - 1] + (x[i - 1] === y[k - 1] ? 0 : 1)) : i], []);
  return row[y.length] <= Math.max(x.length, y.length) * share;
}

/**
 * Whether a better name may be shown as a doubt. It has to come from the transcript, or be the full or correct form of the same name.
 * Names with a version number are left alone: models know old versions, and "correct" new ones back to them.
 */
export function betterName(name: string, likely: string, basis: string, transcript: string): boolean {
  if (!sameScript({ wrong: name, right: likely })) return false;
  if (basis === "transcript") return transcript.toLowerCase().includes(likely.toLowerCase());
  if (/\d/.test(name + likely)) return false;
  const words = new Set(likely.toLowerCase().split(/\s+/));
  return name.toLowerCase().split(/\s+/).every((w) => words.has(w)) || alike(name, likely, 0.25);
}

const figures = (s: string) => (toFigures(s).match(/\d+(?:\.\d+)*/g) ?? []).join(" ");
/** A correction may repair a word, never a number. Models "correct" product versions newer than they are back to the ones they know. */
export const keepsFigures = (f: { wrong: string; right: string }) => figures(f.wrong) === figures(f.right);

const latin = (s: string) => /\p{Script=Latin}/u.test(s);
/** "وايمو" to "Waymo" is a translation, not something the captions misheard. */
export const sameScript = (f: { wrong: string; right: string }) => latin(f.wrong) === latin(f.right);

const FACT = /\bco[-\s]?(?=f?ounded|founder)|\b(?:not|never|no)\b|n['’]t\b/gi;
/** Repairs what was misheard and nothing else: no number, no "co-" or "not" added or dropped, no words put in, no translation. */
export function onlyHearing(f: { wrong: string; right: string }): boolean {
  const count = (s: string) => s.trim().split(/\s+/).length;
  return keepsFigures(f) && sameScript(f) && (f.wrong.match(FACT) ?? []).length === (f.right.match(FACT) ?? []).length && Math.abs(count(f.wrong) - count(f.right)) <= 1;
}
