import "server-only";
import { WorkflowError } from "./nvidia";
import { fetchRetry, wait } from "./retry";
import { formatSegments } from "./transcript";

// The backup for when YouTube will not give this server a video's captions. Google opens the video itself.
// Only the link is sent: never the reader, the client's view or the draft.

const SECTION = 600;
const AT_ONCE = 3;
/** Three hours. */
const MAX_SECTIONS = 18;
/** Leaves time to write the post before the host ends the request. */
const LIMIT_MS = 200_000;

const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

const prompt = (from: number) => `Transcribe the speech in this part of the video word for word, in the language spoken. The part starts at ${clock(from)} of the full video.

- Start a new line every sentence or two, about every 10 seconds, and begin each line with its time in the full video as [MM:SS]. After an hour, keep counting minutes, such as [75:30].
- Write only what is said. Do not summarise, translate, correct or add anything. Do not describe pictures or music.
- If a name or word is unclear, write what you hear.
- If nobody speaks, reply only NO_SPEECH.`;

type Line = { text: string; offset: number };

/** Times should count from the start of the video. If a reply counts from the start of its part, shift it. */
export function readLines(reply: string, from: number, to: number): Line[] {
  const lines: Line[] = [];
  for (const raw of reply.split(/\r?\n/)) {
    const m = raw.match(/^\s*\[?((?:\d{1,2}:)?\d{1,3}:\d{2})\]?\s*(.*)$/);
    if (m) lines.push({ offset: m[1].split(":").reduce((a, n) => a * 60 + Number(n), 0), text: m[2] });
    else if (raw.trim() && lines.length) lines.at(-1)!.text += ` ${raw.trim()}`;
  }
  const relative = lines.length > 0 && lines[0].offset < from - 5;
  // A time outside its part is wrong, so use the nearest one that is possible, and never go backwards.
  let last = from;
  return lines.map((l) => {
    last = Math.min(to, Math.max(last, relative ? l.offset + from : l.offset));
    return { text: l.text, offset: last };
  });
}

/** One part's reply, or null when it starts after the end of the video. */
async function hearSection(url: string, from: number, signal: AbortSignal): Promise<Line[] | null> {
  const base = (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  for (let n = 1; ; n++) {
    const res = await fetchRetry(`${base}/interactions`, {
      method: "POST", signal,
      headers: { "x-goog-api-key": process.env.GEMINI_API_KEY!, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.GEMINI_MODEL || "gemini-helium",
        store: false,
        input: [
          { type: "video", uri: url, processing: { type: "static", start_offset: `${from}s`, end_offset: `${from + SECTION}s`, content_layers: ["audio", "transcript"] } },
          { type: "text", text: prompt(from) },
        ],
        generation_config: { thinking_level: "low" },
      }),
    });
    const body = await res.json().catch(() => null);
    signal.throwIfAborted();
    if (res.ok) {
      const text: string = (body?.steps ?? [])
        .filter((s: { type?: string }) => s.type === "model_output")
        .flatMap((s: { content?: { type?: string; text?: string }[] }) => s.content ?? [])
        .map((c: { type?: string; text?: string }) => (c.type === "text" ? c.text ?? "" : ""))
        .join("");
      if (body?.status !== "completed") throw new WorkflowError("geminifailed", `status ${body?.status}`);
      if (/^\s*NO_SPEECH\s*$/.test(text)) return [];
      const lines = readLines(text, from, from + SECTION);
      if (!lines.length) throw new WorkflowError("geminifailed", "no timed lines in the reply");
      return lines;
    }
    const code: string = body?.error?.code ?? "";
    const detail = `${res.status} ${code} ${String(body?.error?.message ?? "").slice(0, 300)}`;
    if (from > 0 && (res.status === 416 || (res.status === 400 && /^(invalid_request|invalid_argument|out_of_range)$/i.test(code)))) return null;
    if (/api key/i.test(detail) || [401, 402, 403].includes(res.status)) throw new WorkflowError("geminikey", detail);
    const passing = (res.status === 429 && code !== "quota_exceeded") || res.status >= 500;
    if (!passing || n === 4) throw new WorkflowError(res.status === 429 ? "geminibusy" : "geminifailed", detail);
    await wait(n * 8000, signal);
  }
}

export const hasGemini = () => !!process.env.GEMINI_API_KEY;

/** Transcribes a public YouTube video. until is the last moment anything was heard, so the page can show how far it got. */
export async function hearVideo(url: string, outer: AbortSignal): Promise<{ transcript: string; until: number }> {
  const stop = new AbortController();
  const signal = AbortSignal.any([outer, stop.signal, AbortSignal.timeout(LIMIT_MS)]);
  const lines: Line[] = [];
  try {
    for (let n = 0; n < MAX_SECTIONS; n += AT_ONCE) {
      const found = await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => hearSection(url, (n + i) * SECTION, signal)));
      const end = found.indexOf(null);
      // A refused part with a good one after it is a fault, not the end of the video.
      if (end >= 0 && found.slice(end).some((f) => f !== null)) throw new WorkflowError("geminifailed", `part ${n + end} was refused`);
      lines.push(...found.flatMap((f) => f ?? []));
      if (end >= 0) {
        const transcript = formatSegments(lines);
        if (!transcript) throw new WorkflowError("nocaptions", "no speech");
        return { transcript, until: Math.round(lines.at(-1)!.offset) };
      }
    }
    throw new WorkflowError("toolong", "over three hours");
  } catch (e) {
    outer.throwIfAborted();
    stop.abort();
    if ((e as Error)?.name === "TimeoutError") throw new WorkflowError("geminislow");
    throw e instanceof WorkflowError ? e : new WorkflowError("geminifailed", String(e).slice(0, 300));
  }
}
