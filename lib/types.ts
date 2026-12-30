import { z } from "zod";

export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url.trim());
    const host = u.hostname.replace(/^(www\.|m\.)/, "");
    let id: string | null = null;
    if (host === "youtu.be") id = u.pathname.split("/")[1];
    else if (host === "youtube.com")
      id = u.searchParams.get("v") ?? u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1] ?? null;
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Stands where the client's view belongs when they gave none. The post cannot be copied while it is there. */
export const VIEW_GAP: Record<"en" | "zh", string> = { en: "[Add your own view here]", zh: "[在这里补充你的看法]" };

export const TRANSCRIPT_MIN = 200;
export const TRANSCRIPT_MAX = 300_000;

export const InputSchema = z.object({
  clientId: z.string().max(60),
  videoUrl: z.string().max(500).refine((v) => youtubeId(v) !== null),
  language: z.enum(["en", "zh"]),
  audience: z.string().trim().min(1).max(2000),
  view: z.string().trim().max(3000),
  /** Empty means: fetch the captions from YouTube. */
  transcript: z.string().trim().max(TRANSCRIPT_MAX).refine((v) => !v || v.length >= TRANSCRIPT_MIN),
});
export type Input = z.infer<typeof InputSchema>;
export type Language = Input["language"];

export const DraftSchema = z.object({
  titles: z.array(z.string().trim().min(1)).min(1).max(5),
  description: z.string().trim().min(1),
  intro: z.string().trim().min(1),
  /** The last section is the conclusion. */
  sections: z.preprocess(
    // Models sometimes add a heading with nothing under it.
    (all) => (Array.isArray(all) ? all.filter((s) => typeof s?.body !== "string" || s.body.trim()) : all),
    z.array(z.object({ heading: z.string().trim().min(1), body: z.string().trim().min(1) })).min(3).max(8),
  ),
  tags: z.array(z.string()).max(12).default([]),
});
export type Draft = z.infer<typeof DraftSchema>;

/** Whether one part differs between two versions of a post. Part 0 is the intro. */
export function partChanged(a: Draft, b: Draft, n: number): boolean {
  if (n === 0) return a.intro !== b.intro;
  const [x, y] = [a.sections[n - 1], b.sections[n - 1]];
  return x?.heading !== y?.heading || x?.body !== y?.body;
}

const lines = z.array(z.string()).default([]);
/** What a fair article about the video must keep. */
export const NotesSchema = z.object({ presenter: z.string().default(""), disputed: lines, replies: lines, others: lines, interests: lines, figures: lines });
export type Notes = z.infer<typeof NotesSchema>;

/** A post sent back for another check. People edit posts, so parts may be empty here. */
export const CheckInputSchema = InputSchema.extend({
  /** Posts written before this was required have none. */
  audience: z.string().trim().max(2000),
  model: z.string().max(200),
  /** Checks only these sections, such as one that was just edited. */
  only: z.array(z.number().int().min(0).max(8)).min(1).max(9).optional(),
  source: z.object({ title: z.string().max(500), channel: z.string().max(500), url: z.string().max(500) }),
  draft: z.object({
    intro: z.string().max(50_000),
    sections: z.array(z.object({ heading: z.string().max(1000), body: z.string().max(50_000) })).max(8),
  }),
});
export type CheckInput = z.infer<typeof CheckInputSchema>;

/** Section 0 is the intro, so a draft with 5 sections allows 0 to 5. */
export const claimsSchema = (sections: number) =>
  z.object({
    claims: z
      .array(
        z.object({
          section: z.coerce.number().int().min(0).max(sections),
          claim: z.string().min(1),
          supported: z.boolean(),
          quote: z.string().nullish().transform((q) => q ?? ""),
        }),
      )
      .max(80),
  });
export type RawClaim = z.infer<ReturnType<typeof claimsSchema>>["claims"][number];

/** supported: the model says so AND its quote really is in the transcript. */
export type Claim = {
  section: number;
  claim: string;
  quote: string;
  status: "supported" | "unverified" | "unsupported";
  seconds: number | null;
  /** Set in the browser when a person has looked at a flagged claim. */
  cleared?: boolean;
};

/** Title and channel are empty when YouTube could not be asked. */
export type Heard = { by: "gemini"; until: number };
export type Source = {
  title: string; channel: string; url: string;
  /** Set when an AI made the transcript, with the last second it covers. Its names and numbers need a listen. */
  heard?: Heard;
};

export type Result = {
  model: string;
  language: Language;
  source: Source;
  draft: Draft;
  /** Which of draft.titles heads the post. */
  pick: number;
  claims: Claim[];
  /** False when the check itself failed, so nobody mistakes silence for a pass. */
  checked: boolean;
  /** Set in the browser when a person says they checked the post themselves, because the check did not finish. */
  confirmed?: boolean;
};

/** A stretch of audio, in seconds, that could not be transcribed properly. */
export type Gap = { from: number; to: number };

export type Stage = "fetching" | "listening" | "drafting";

export type Event =
  | { type: "start"; count: number }
  /** Fetched captions, for the browser to keep so a later check does not need YouTube. */
  | { type: "material"; transcript: string; heard?: Heard }
  /** The outcome of a claim check. */
  | { type: "checked"; claims: Claim[] }
  | { type: "stage"; index: number; stage: Stage }
  /** The draft is ready to read. The browser then asks for its check, which gets a request and time limit of its own. */
  | { type: "draft"; index: number; result: Result }
  /** A finished draft that needs no check from here, because n8n wrote it. */
  | { type: "result"; index: number; result: Result }
  | { type: "audio"; stage: "downloading" | "transcribing"; percent?: number }
  | { type: "transcript"; transcript: string; seconds: number; gaps: Gap[] }
  | { type: "failed"; index: number; code: string; seconds?: number }
  | { type: "ping" }
  | { type: "done" };
