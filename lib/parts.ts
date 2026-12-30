import type { readMp3 } from "./mp3";
import { wait } from "./retry";
import { formatSegments } from "./transcript";
import type { Gap } from "./types";

// Used by the server for podcast links and by the browser for uploaded files.

export const MAX_SECONDS = 3600;
/** An hour at 320 kbps, the highest MP3 rate, is 144 MB. */
export const MAX_BYTES = 150_000_000;
// The model invents timestamps, so it is never asked for them. Each short part is sent alone, and its true start is the time.
export const PART_SECONDS = 35;
const AT_ONCE = 12;
// The free service allows about 40 requests a minute. Refused requests count too, so stay under it from the start.
const SPACING_MS = 1600;
const REFUSED_MS = 15_000;
/** Another try will not help with these. */
const FATAL = ["key", "model", "config", "noprotect"];

export class PartsError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

type Mp3 = NonNullable<ReturnType<typeof readMp3>>;
/** Hears one part. Throws an error with a code when it cannot. */
type Hear = (from: number, to: number, signal: AbortSignal) => Promise<string>;

export async function transcribeParts({ parts, seconds }: Mp3, hear: Hear, outer: AbortSignal, onProgress: (percent: number) => void) {
  // One fatal error ends the run, and the other requests should not go on using the quota.
  const stop = new AbortController();
  const signal = AbortSignal.any([outer, stop.signal]);
  // Requests start evenly spaced. A refusal holds back every request that has not started.
  let free = 0;
  const turn = () => {
    const at = Math.max(Date.now(), free);
    free = at + SPACING_MS;
    return wait(at - Date.now(), signal);
  };

  /** null means it failed. "" means there was no English speech. */
  const part = async (i: number): Promise<string | null> => {
    for (let n = 1; ; n++) {
      try {
        await turn();
        return await hear(parts[i].from, parts[i].to, signal);
      } catch (e) {
        signal.throwIfAborted();
        const code = (e as { code?: unknown }).code;
        if (typeof code === "string" && FATAL.includes(code)) throw e;
        if (code === "busy") {
          if (n === 6) throw e;
          free = Math.max(free, Date.now() + REFUSED_MS);
        } else if (n === 3 || code === "audiofailed") {
          // audiofailed is a reply that repeats itself. The same audio would give the same reply.
          console.warn(`[audio] part failed: ${String(e).slice(0, 300)}`);
          return null;
        }
      }
    }
  };

  const heard: (string | null)[] = [];
  let next = 0;
  let finished = 0;
  const worker = async () => {
    while (next < parts.length) {
      const i = next++;
      heard[i] = await part(i);
      onProgress(Math.floor((++finished / parts.length) * 100));
    }
  };
  onProgress(0);
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  } catch (e) {
    stop.abort();
    throw e;
  }
  if (heard.filter((h) => h === null).length > parts.length / 10) throw new PartsError("audiofailed");

  const transcript = formatSegments(heard.map((h, i) => ({ text: h ?? "", offset: parts[i].seconds })));
  if (!transcript) throw new PartsError("nospeech");
  const gaps: Gap[] = [];
  heard.forEach((h, i) => {
    if (h) return;
    const from = Math.floor(parts[i].seconds);
    const to = Math.ceil(parts[i + 1]?.seconds ?? seconds);
    const last = gaps.at(-1);
    if (last && last.to >= from) last.to = to;
    else gaps.push({ from, to });
  });
  return { transcript, seconds: Math.round(seconds), gaps };
}
