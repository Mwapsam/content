import "server-only";
import type { z } from "zod";
import { fetchRetry, wait } from "./retry";

export class WorkflowError extends Error {
  constructor(
    public code:
      | "busy" | "key" | "model" | "format" | "upstream" | "config"
      | "nocaptions" | "unavailable" | "blocked" | "network" | "toolong"
      | "badlink" | "audiofetch" | "audiobig" | "notmp3" | "audiolong" | "audiofailed" | "nospeech"
      | "geminikey" | "geminibusy" | "geminifailed" | "geminislow" | "noprotect",
    detail?: string,
    /** How long the recording is, when that is the problem. */
    public seconds?: number,
  ) {
    super(detail ?? code);
  }
}

type Content = string | ({ type: "text"; text: string } | { type: "audio_url"; audio_url: { url: string } })[];
type Message = { role: "user" | "assistant"; content: Content };
type Sampling = { temperature: number; top_p: number; max_tokens: number; response_format?: { type: "json_object" } };
const WRITING: Sampling = { temperature: 1.0, top_p: 0.95, max_tokens: 16_000, response_format: { type: "json_object" } };
/** The model sends something every second or two. Silence this long means the connection is dead. */
const SILENCE_MS = 60_000;
/** The free limit counts requests per minute, and preparing a long video uses many at once. A short wait usually clears it. */
const busyWait = () => Number(process.env.NVIDIA_BUSY_WAIT_MS || 20_000);

/** A reply that is cut off part way cannot be resumed, so ask again from the start. */
export async function complete(model: string, messages: Message[], thinking: boolean, signal: AbortSignal, sampling: Sampling = WRITING) {
  for (let n = 1; ; n++) {
    const silent = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => silent.abort(new TypeError("no data")), SILENCE_MS);
    };
    try {
      alive();
      const body = await request(model, messages, thinking, AbortSignal.any([signal, silent.signal]), sampling);
      return await readStream(body, alive);
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof WorkflowError && e.code === "busy" && n < 3) {
        clearTimeout(timer);
        console.warn(`[nvidia] request limit reached, attempt ${n} of 3`);
        // Spread out, so that requests refused together do not all come back together.
        await wait(busyWait() * (1 + Math.random() / 2), signal);
        continue;
      }
      // A dropped or silent connection is a TypeError. Anything else is an answer, not a network fault.
      if (!(e instanceof TypeError) || n === 3) throw e;
      console.warn(`[network] ${model}: reply cut off, attempt ${n} of 3`);
    } finally {
      clearTimeout(timer);
    }
  }
}

async function request(model: string, messages: Message[], thinking: boolean, signal: AbortSignal, sampling: Sampling) {
  const key = process.env.NVIDIA_API_KEY;
  if (!key) throw new WorkflowError("config", "NVIDIA_API_KEY is not set");
  const base = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/$/, "");

  const res = await fetchRetry(`${base}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      ...sampling,
      chat_template_kwargs: { enable_thinking: thinking },
    }),
    signal,
  }, 6); // About 25 seconds in all, enough to outlast a short network drop.
  if (!res.ok || !res.body) {
    const detail = `${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`;
    if (res.status === 429) throw new WorkflowError("busy", detail);
    if (res.status === 401 || res.status === 403) throw new WorkflowError("key", detail);
    if (res.status === 404) throw new WorkflowError("model", detail);
    throw new WorkflowError("upstream", detail);
  }
  return res.body;
}

/** Streaming keeps long drafts from hitting a gateway timeout. Returns the full text. */
async function readStream(body: ReadableStream<Uint8Array>, alive: () => void) {
  let text = "";
  let buffer = "";
  const take = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    const chunk = JSON.parse(data);
    if (chunk.error) throw new WorkflowError("upstream", JSON.stringify(chunk.error).slice(0, 300));
    text += chunk.choices?.[0]?.delta?.content ?? "";
  };
  const decoder = new TextDecoder();
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    alive();
    buffer += decoder.decode(part, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    lines.forEach(take);
  }
  take(buffer);
  return text;
}

function parse<S extends z.ZodType>(text: string, schema: S): z.infer<S> {
  const body = text.replace(/^[\s\S]*<\/think>/, "");
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no JSON object in the reply");
  return schema.parse(JSON.parse(body.slice(start, end + 1)));
}

export async function completeJson<S extends z.ZodType>(
  model: string,
  prompt: string,
  schema: S,
  opts: { thinking: boolean; signal: AbortSignal; temperature?: number; max_tokens?: number },
): Promise<z.infer<S>> {
  const messages: Message[] = [{ role: "user", content: prompt }];
  for (let attempt = 0; ; attempt++) {
    const text = await complete(model, messages, opts.thinking, opts.signal, { ...WRITING, temperature: opts.temperature ?? WRITING.temperature, max_tokens: opts.max_tokens ?? WRITING.max_tokens });
    try {
      return parse(text, schema);
    } catch (e) {
      const why = e instanceof Error ? e.message.slice(0, 500) : "invalid";
      if (attempt === 1) throw new WorkflowError("format", why);
      messages.push(
        { role: "assistant", content: text || "(empty)" },
        { role: "user", content: `That was not valid. Problem: ${why}\nSend the complete corrected JSON only.` },
      );
    }
  }
}
