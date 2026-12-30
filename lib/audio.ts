import "server-only";
import { download, type Get } from "./download";
import { readMp3 } from "./mp3";
import { complete, WorkflowError } from "./nvidia";
import { MAX_BYTES, MAX_SECONDS, PART_SECONDS, PartsError, transcribeParts } from "./parts";
import type { Event } from "./types";

const MODEL = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning";
/** Far more than anyone says in one part. Longer means the model is repeating itself. */
const MAX_CHARS = 1200;
const PROMPT =
  "Write down exactly what is said in this English recording. Output only the spoken words, with normal punctuation. " +
  "If there is no speech, output only NO_SPEECH. If the speech is in another language, output only NOT_ENGLISH.";

/** The words in one part, or "" when there is no English speech. */
export async function hear(audio: Uint8Array, signal: AbortSignal): Promise<string> {
  const url = `data:audio/mpeg;base64,${Buffer.from(audio).toString("base64")}`;
  const content = [{ type: "audio_url" as const, audio_url: { url } }, { type: "text" as const, text: PROMPT }];
  const text = (await complete(MODEL, [{ role: "user", content }], false, signal, { temperature: 0, top_p: 1, max_tokens: 500 })).trim();
  if (text.length > MAX_CHARS) throw new WorkflowError("audiofailed", "the reply repeats itself");
  return /\b(NO_SPEECH|NOT_ENGLISH)\b/.test(text) || text === "null" ? "" : text;
}

export async function transcribe(url: string, emit: (event: Event) => void, signal: AbortSignal, fetchOne?: Get) {
  if (!process.env.NVIDIA_API_KEY) throw new WorkflowError("config", "NVIDIA_API_KEY is not set");
  emit({ type: "audio", stage: "downloading" });
  const file = await download(url, MAX_BYTES, signal, fetchOne);
  const mp3 = readMp3(file, PART_SECONDS);
  if (!mp3) throw new WorkflowError("notmp3");
  if (mp3.seconds > MAX_SECONDS) throw new WorkflowError("audiolong", undefined, Math.ceil(mp3.seconds));
  try {
    const done = await transcribeParts(
      mp3, (from, to, s) => hear(file.subarray(from, to), s), signal,
      (percent) => emit({ type: "audio", stage: "transcribing", percent }),
    );
    emit({ type: "transcript", ...done });
  } catch (e) {
    throw e instanceof PartsError ? new WorkflowError(e.code as WorkflowError["code"]) : e;
  }
}
