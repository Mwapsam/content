import "server-only";
import { download, type Get } from "./download";
import { readMp3 } from "./mp3";
import { complete, WorkflowError } from "./nvidia";
import type { Event, Gap } from "./types";
import { formatSegments } from "./youtube";

const MODEL = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning";
const MAX_SECONDS = 3600;
/** An hour at 320 kbps, the highest MP3 rate, is 144 MB. */
const MAX_BYTES = 150_000_000;
// The model invents timestamps, so it is never asked for them. Each short part is sent alone, and its true start is the time.
const PART_SECONDS = 35;
const AT_ONCE = 12;
// The free service allows about 40 requests a minute. Refused requests count too, so stay under it from the start.
const SPACING_MS = 1600;
const REFUSED_MS = 15_000;
/** Far more than anyone says in one part. Longer means the model is repeating itself. */
const MAX_CHARS = 1200;
const PROMPT =
  "Write down exactly what is said in this English recording. Output only the spoken words, with normal punctuation. " +
  "If there is no speech, output only NO_SPEECH. If the speech is in another language, output only NOT_ENGLISH.";

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

/** Hands out start times for requests, evenly spaced. A refusal holds back every request that has not started. */
function pacer(signal: AbortSignal) {
  let next = 0;
  return {
    turn: () => {
      const at = Math.max(Date.now(), next);
      next = at + SPACING_MS;
      return wait(at - Date.now(), signal);
    },
    refused: () => { next = Math.max(next, Date.now() + REFUSED_MS); },
  };
}

/** The words in one part, or "" when there is no English speech or it could not be transcribed. */
async function hear(audio: Uint8Array, pace: ReturnType<typeof pacer>, signal: AbortSignal): Promise<{ text: string; failed: boolean }> {
  const url = `data:audio/mpeg;base64,${Buffer.from(audio).toString("base64")}`;
  const content = [{ type: "audio_url" as const, audio_url: { url } }, { type: "text" as const, text: PROMPT }];
  for (let n = 1; ; n++) {
    try {
      await pace.turn();
      const reply = await complete(MODEL, [{ role: "user", content }], false, signal, { temperature: 0, top_p: 1, max_tokens: 500 });
      const text = reply.trim();
      if (text.length > MAX_CHARS) return { text: "", failed: true };
      return { text: /\b(NO_SPEECH|NOT_ENGLISH)\b/.test(text) || text === "null" ? "" : text, failed: false };
    } catch (e) {
      signal.throwIfAborted();
      const code = e instanceof WorkflowError ? e.code : "network";
      if (code === "key" || code === "model" || code === "config") throw e;
      if (code === "busy" ? n === 6 : n === 3) {
        if (code === "busy") throw e;
        console.warn(`[audio] part failed: ${String(e).slice(0, 300)}`);
        return { text: "", failed: true };
      }
      if (code === "busy") pace.refused();
    }
  }
}

export async function transcribe(url: string, emit: (event: Event) => void, outer: AbortSignal, fetchOne?: Get) {
  if (!process.env.NVIDIA_API_KEY) throw new WorkflowError("config", "NVIDIA_API_KEY is not set");
  // One fatal error ends the run, and the other requests should not go on using the quota.
  const stop = new AbortController();
  const signal = AbortSignal.any([outer, stop.signal]);
  emit({ type: "audio", stage: "downloading" });
  const file = await download(url, MAX_BYTES, signal, fetchOne);
  const mp3 = readMp3(file, PART_SECONDS);
  if (!mp3) throw new WorkflowError("notmp3");
  if (mp3.seconds > MAX_SECONDS) throw new WorkflowError("audiolong", undefined, Math.ceil(mp3.seconds));

  const { parts } = mp3;
  const heard: { text: string; failed: boolean }[] = [];
  const pace = pacer(signal);
  let next = 0;
  let finished = 0;
  const progress = () => emit({ type: "audio", stage: "transcribing", percent: Math.floor((finished / parts.length) * 100) });
  progress();
  const worker = async () => {
    while (next < parts.length) {
      const i = next++;
      heard[i] = await hear(file.subarray(parts[i].from, parts[i].to), pace, signal);
      finished++;
      progress();
    }
  };
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  } catch (e) {
    stop.abort();
    throw e;
  }
  if (heard.filter((h) => h.failed).length > parts.length / 10) throw new WorkflowError("audiofailed");

  const transcript = formatSegments(heard.map((h, i) => ({ text: h.text, offset: parts[i].seconds })));
  if (!transcript) throw new WorkflowError("nospeech");
  const gaps: Gap[] = [];
  heard.forEach((h, i) => {
    if (h.text) return;
    const from = Math.floor(parts[i].seconds);
    const to = Math.ceil(parts[i + 1]?.seconds ?? mp3.seconds);
    const last = gaps.at(-1);
    if (last && last.to >= from) last.to = to;
    else gaps.push({ from, to });
  });
  emit({ type: "transcript", transcript, seconds: Math.round(mp3.seconds), gaps });
}
