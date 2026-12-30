import { readMp3 } from "./mp3";
import { MAX_BYTES, MAX_SECONDS, PART_SECONDS, PartsError, transcribeParts } from "./parts";
import type { Event } from "./types";

/** Reads the server's events. Returns why it failed, or null when it ran to the end. */
export async function post(url: string, body: unknown, signal: AbortSignal, handle: (ev: Event) => void): Promise<string | null> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    if (!res.ok || !res.body) return (await res.json().catch(() => null))?.code ?? "upstream";
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let finished = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return finished ? null : "upstream";
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const ev: Event = JSON.parse(line);
        if (ev.type === "done") finished = true;
        handle(ev);
      }
    }
  } catch {
    return "upstream";
  }
}

/** Transcribes a file from this computer. It is cut up here, because hosts limit the size and time of one request. */
export async function transcribeFile(file: File, signal: AbortSignal, handle: (ev: Event) => void): Promise<string | null> {
  try {
    if (file.size > MAX_BYTES) return "audiobig";
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mp3 = readMp3(bytes, PART_SECONDS);
    if (!mp3) return "notmp3";
    if (mp3.seconds > MAX_SECONDS) {
      handle({ type: "failed", index: 0, code: "audiolong", seconds: Math.ceil(mp3.seconds) });
      return null;
    }
    // A last part under a second holds no words, and is too short to be recognised as MP3.
    const last = mp3.parts.at(-1)!;
    if (mp3.parts.length > 1 && mp3.seconds - last.seconds < 1) mp3.parts.pop();
    const done = await transcribeParts(mp3, async (from, to, s) => {
      const res = await fetch("/api/transcribe/part", {
        method: "POST", headers: { "Content-Type": "audio/mpeg" }, body: bytes.slice(from, to), signal: AbortSignal.any([s, AbortSignal.timeout(130_000)]),
      });
      const reply = await res.json().catch(() => null);
      if (!res.ok || typeof reply?.text !== "string") throw new PartsError(reply?.code ?? "upstream");
      return reply.text;
    }, signal, (percent) => handle({ type: "audio", stage: "transcribing", percent }));
    handle({ type: "transcript", ...done });
    return null;
  } catch (e) {
    return e instanceof PartsError ? e.code : "upstream";
  }
}
