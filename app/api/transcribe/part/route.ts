import { hear } from "@/lib/audio";
import { hasPassword } from "@/lib/auth";
import { readMp3 } from "@/lib/mp3";
import { WorkflowError } from "@/lib/nvidia";
import { PART_SECONDS } from "@/lib/parts";

export const maxDuration = 120;

/** A part at 320 kbps is 1.4 MB. Vercel refuses bodies over 4.5 MB. */
const MAX_PART = 2_000_000;
const fail = (code: string, status: number) => Response.json({ code }, { status });

/** Reads the body, but no further than the limit, whatever its headers say. */
async function readBody(req: Request) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_PART) return null;
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

/** Transcribes one short part of an uploaded MP3. The browser cuts the file, so its size does not matter here. */
export async function POST(req: Request) {
  // The same guards as for links: see ../route.ts.
  if (process.env.VERCEL && !process.env.SITE_PASSWORD) return fail("noprotect", 403);
  if (!hasPassword(req.headers)) return fail("noprotect", 401);
  // Other sites cannot send this type without permission, so they cannot use the quota through a visitor's browser.
  if (req.headers.get("content-type") !== "audio/mpeg") return fail("notmp3", 415);
  const audio = await readBody(req);
  if (!audio) return fail("audiobig", 413);
  const mp3 = readMp3(audio, PART_SECONDS);
  if (!mp3 || mp3.seconds > PART_SECONDS + 1) return fail("notmp3", 415);
  try {
    const text = await hear(audio, AbortSignal.any([req.signal, AbortSignal.timeout(110_000)]));
    return Response.json({ text });
  } catch (e) {
    console.error("[part]", String(e).slice(0, 300));
    const code = e instanceof WorkflowError ? e.code : "upstream";
    return fail(code, code === "busy" ? 429 : 502);
  }
}
