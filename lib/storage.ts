import { refind } from "./transcript";
import type { Draft, Input, Prep, Result } from "./types";

export type Form = Omit<Input, "clientId"> & {
  /** The podcast link as typed. */
  audioUrl: string;
  /** Whose clock the transcript's timestamps follow: the video's, or that of the audio at heardUrl. */
  origin: "video" | "audio";
  heardUrl: string;
};
/** audio is set when the post was written from podcast audio, so its timestamps belong to that file. */
export type Ready = {
  result: Result;
  /** The text that was last checked. */
  original: Draft;
  /** The text as it was first written, for undoing edits. Older posts have none. */
  written?: Draft;
  videoId: string; audio?: string; checking?: boolean;
};
export type Post = { id: string; at: number; form: Form; slots: Ready[]; /** Captions fetched for this post. Pasted text is in form. */ transcript?: string; prep?: Prep };
type Settings = { lang?: string; form?: Partial<Form>; current?: string | null; slots?: Ready[] };

export const blank: Form = { videoUrl: "", language: "en", audience: "", view: "", transcript: "", audioUrl: "", origin: "video", heardUrl: "" };

const SETTINGS = "studio-v2"; // v1 held Rednote slides, which this app cannot show.
// One key per post: saving an edit rewrites one post, and two open windows do not undo each other's posts.
const POST = "studio-post:";

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
export const titleOf = ({ slots: [s] }: Post) => s.result.draft.titles[s.result.pick] ?? s.result.draft.titles[0];

function read<V>(key: string): V | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** False when the browser refuses, which usually means its storage is full. */
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const saveSettings = (s: { lang: string; form: Form; current: string | null }) => write(SETTINGS, s);
export const savePost = (p: Post) => write(POST + p.id, p);
export function deletePost(id: string) {
  try {
    localStorage.removeItem(POST + id);
  } catch {}
}

/** Everything saved in this browser, newest post first. */
export function loadAll(): { lang?: string; form: Form; current: string | null; posts: Post[] } {
  const settings = read<Settings>(SETTINGS) ?? {};
  const form = { ...blank, ...settings.form };
  let current = settings.current ?? null;

  // Before there was a list, the one post was kept with the settings.
  if (settings.slots?.length) {
    const post: Post = { id: newId(), at: Date.now(), form, slots: settings.slots };
    if (savePost(post)) {
      current = post.id;
      write(SETTINGS, { lang: settings.lang, form, current });
    }
  }

  const posts: Post[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      const post = key.startsWith(POST) ? read<Post>(key) : null;
      // A check that was running when the page closed is not running now.
      if (!post?.slots?.[0]?.result?.draft?.titles) continue;
      const transcript = post.form?.transcript || post.transcript || "";
      posts.push({ ...post, slots: post.slots.map((s) => ({ ...s, checking: false, result: { ...s.result, claims: refind(s.result.claims, transcript) } })) });
    }
  } catch {}
  posts.sort((a, b) => b.at - a.at);
  return { lang: settings.lang, form, posts, current: posts.some((p) => p.id === current) ? current : null };
}
