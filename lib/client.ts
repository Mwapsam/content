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
