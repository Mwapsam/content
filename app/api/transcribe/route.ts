import { z } from "zod";
import { transcribe } from "@/lib/audio";
import { hasPassword } from "@/lib/auth";
import { streamEvents } from "@/lib/stream";

export const maxDuration = 300; // The most Vercel's Hobby plan allows. Keep the limit in lib/stream.ts below it.

const Body = z.object({ url: z.string().trim().min(1).max(3000) });

/** Turns a public MP3 link into a transcript. One call uses up to about 160 requests of the NVIDIA quota, so it is guarded more tightly than the rest. */
export async function POST(req: Request) {
  // proxy.ts asks for the password too. On Vercel this route stays shut until there is one.
  if (process.env.VERCEL && !process.env.SITE_PASSWORD) return Response.json({ code: "noprotect" }, { status: 403 });
  if (!hasPassword(req.headers)) return Response.json({ code: "noprotect" }, { status: 401 });
  // Other sites cannot send this type without permission, so they cannot use the quota through a visitor's browser.
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ code: "input" }, { status: 415 });
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ code: "badlink" }, { status: 400 });
  return streamEvents(req, (emit, signal) => transcribe(body.data.url, emit, signal));
}
