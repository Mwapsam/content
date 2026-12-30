import "server-only";
import { WorkflowError } from "./nvidia";
import type { Event } from "./types";

type Emit = (event: Event) => void;

/** Replies with one JSON event per line. Pings keep Cloudflare and nginx from closing the connection. */
export function streamEvents(req: Request, work: (emit: Emit, signal: AbortSignal) => Promise<void>): Response {
  const stop = new AbortController();
  const signal = AbortSignal.any([req.signal, stop.signal, AbortSignal.timeout(570_000)]);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const emit: Emit = (event) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          open = false;
        }
      };
      const ping = setInterval(() => emit({ type: "ping" }), 15_000);
      try {
        await work(emit, signal);
      } catch (e) {
        console.error("[workflow]", e);
        emit({ type: "failed", index: 0, code: e instanceof WorkflowError ? e.code : "upstream" });
      } finally {
        clearInterval(ping);
        emit({ type: "done" });
        if (open) controller.close();
        open = false;
      }
    },
    cancel: () => stop.abort(),
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
