import "server-only";
import { z } from "zod";
import { download, type Get } from "./download";
import { readMp3 } from "./mp3";
import { WorkflowError } from "./nvidia";
import { fetchRetry } from "./retry";
import type { Event, Gap } from "./types";
import { formatSegments } from "./youtube";

const MODEL = "nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B";
const MAX_SECONDS = 3600;
/** An hour at 320 kbps, the highest MP3 rate, is 144 MB. */
const MAX_BYTES = 150_000_000;
// DeepInfra does not document a file size limit, so long recordings go up in modest parts.
const PART_SECONDS = 15 * 60;
const PART_BYTES = 20_000_000;

const Reply = z.object({
  segments: z.array(z.object({ start: z.number(), text: z.string() })),
  incomplete_ranges: z.array(z.object({ start: z.number(), end: z.number() })).nullish(),
});

async function transcribePart(audio: Uint8Array, signal: AbortSignal) {
  const key = process.env.DEEPINFRA_API_KEY;
  if (!key) throw new WorkflowError("audiokey", "DEEPINFRA_API_KEY is not set");
  const base = (process.env.DEEPINFRA_BASE_URL || "https://api.deepinfra.com/v1").replace(/\/$/, "");
  const body = new FormData();
  body.set("audio", new Blob([audio as Uint8Array<ArrayBuffer>], { type: "audio/mpeg" }), "audio.mp3");
  body.set("chunk_level", "segment");
  try {
    const res = await fetchRetry(`${base}/inference/${MODEL}`, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body, signal });
    if (!res.ok) {
      const detail = `${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`;
      if (res.status === 429) throw new WorkflowError("audiobusy", detail);
      if ([401, 402, 403].includes(res.status)) throw new WorkflowError("audiokey", detail);
      throw new WorkflowError("audiofailed", detail);
    }
    return Reply.parse(await res.json());
  } catch (e) {
    signal.throwIfAborted();
    throw e instanceof WorkflowError ? e : new WorkflowError("audiofailed", String(e).slice(0, 500));
  }
}

export async function transcribe(url: string, emit: (event: Event) => void, outer: AbortSignal, fetchOne?: Get) {
  if (!process.env.DEEPINFRA_API_KEY) throw new WorkflowError("audiokey", "DEEPINFRA_API_KEY is not set");
  // One failed part ends the run, and the others should not go on costing money.
  const stop = new AbortController();
  const signal = AbortSignal.any([outer, stop.signal]);
  emit({ type: "audio", stage: "downloading" });
  const file = await download(url, MAX_BYTES, signal, fetchOne);
  const mp3 = readMp3(file, PART_SECONDS, PART_BYTES);
  if (!mp3) throw new WorkflowError("notmp3");
  if (mp3.seconds > MAX_SECONDS) throw new WorkflowError("audiolong", undefined, Math.ceil(mp3.seconds));

  emit({ type: "audio", stage: "transcribing" });
  let replies;
  try {
    replies = await Promise.all(mp3.parts.map((p) => transcribePart(file.subarray(p.from, p.to), signal)));
  } catch (e) {
    stop.abort();
    throw e;
  }
  const segments = replies.flatMap((r, i) => r.segments.map((s) => ({ text: s.text, offset: s.start + mp3.parts[i].seconds })));
  const gaps: Gap[] = replies.flatMap((r, i) =>
    (r.incomplete_ranges ?? []).map((g) => ({ from: Math.floor(g.start + mp3.parts[i].seconds), to: Math.ceil(g.end + mp3.parts[i].seconds) })),
  );
  const transcript = formatSegments(segments);
  if (!transcript) throw new WorkflowError("nospeech");
  emit({ type: "transcript", transcript, seconds: Math.round(mp3.seconds), gaps });
}
