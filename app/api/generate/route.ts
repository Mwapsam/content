import { streamEvents } from "@/lib/stream";
import { InputSchema } from "@/lib/types";
import { runWorkflow } from "@/lib/workflow";

export const maxDuration = 300; // The most Vercel's Hobby plan allows. Keep the limit in lib/stream.ts below it.

/** Writes a post and checks its claims. */
export async function POST(req: Request) {
  const input = InputSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) return Response.json({ code: "input" }, { status: 400 });
  return streamEvents(req, (emit, signal) => runWorkflow(input.data, emit, signal));
}
