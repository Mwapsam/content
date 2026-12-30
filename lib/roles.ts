import type { Draft, Language, Prep } from "./types";

/** The marks the app puts in a transcript. They are never anybody's name. */
export const ROLE = /(?<![\p{L}\p{N}])\[?(HOST|GUEST|PRESENTER|SPEAKER(?: ?\d+)?)\]?(?![\p{L}\p{N}])/u;

const EMPTY = /^\W*(?:the )?(?:host|guest|presenter|speaker|narrator|unknown|none|n\/a|not (?:given|known|stated|named))\W*\d*\W*$/i;
/** A name, or "" when the model only wrote a role. */
export const realName = (s: string) => (EMPTY.test(s) ? "" : s.trim());

/** Who the post may name. solo: one person presents the video, so there is no host and no guest. */
export type People = { solo: boolean; host: string; guest: string };

const NEUTRAL = { en: { solo: "the presenter", host: "the host", guest: "the guest" }, zh: { solo: "主讲人", host: "主持人", guest: "嘉宾" } };

export function peopleIn(prep: Prep | undefined, solo: boolean): People {
  const [host, guest] = [realName(prep?.host ?? ""), realName(prep?.guest ?? "")];
  return { solo, host: solo ? "" : host, guest: guest || (solo ? host : "") };
}

/** Puts a name, or plain words such as "the presenter", where the writer copied a mark. */
export function nameRoles(draft: Draft, people: People, language: Language): Draft {
  const plain = NEUTRAL[language];
  const fix = (text: string) =>
    text.replace(new RegExp(ROLE.source, "gu"), (_, role: string, at: number) => {
      const name = role === "HOST" ? people.host || (people.solo ? people.guest : "") : people.guest;
      if (name) return name;
      const words = people.solo || !/HOST|GUEST/.test(role) ? plain.solo : role === "HOST" ? plain.host : plain.guest;
      const starts = /(?:^|[.!?:\n]["”*]*\s*|[-*+>#]\s+)["“*]*$/.test(text.slice(0, at));
      return starts ? words[0].toUpperCase() + words.slice(1) : words;
    }).replace(/\b(the) the (?=presenter|host|guest)/gi, "$1 ");
  return {
    ...draft, titles: draft.titles.map(fix), description: fix(draft.description), intro: fix(draft.intro),
    sections: draft.sections.map((s) => ({ heading: fix(s.heading), body: fix(s.body) })), tags: draft.tags.filter((t) => !ROLE.test(t)),
  };
}

export const hasRole = (d: Draft, pick: number) => [d.titles[pick] ?? "", d.description, d.intro, ...d.sections.flatMap((s) => [s.heading, s.body])].some((s) => ROLE.test(s));
