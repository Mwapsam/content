import { streamEvents } from "@/lib/stream";
import { CheckInputSchema } from "@/lib/types";
import { runCheck } from "@/lib/workflow";

export const maxDuration = 300; // The most Vercel's Hobby plan allows. Keep the limit in lib/stream.ts below it.

/** Checks the claims of a post that already exists, edits included. */
export async function POST(req: Request) {
  const input = CheckInputSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) return Response.json({ code: "input" }, { status: 400 });
  return streamEvents(req, (emit, signal) => runCheck(input.data, emit, signal));
}
