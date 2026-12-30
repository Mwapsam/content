import type { Result } from "./types";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(text: string): string {
  const links: string[] = [];
  // Links are set aside first so that * inside an address is not read as italics.
  const rest = text.replace(/\0/g, "").replace(/(?<!!)\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    links.push(`<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`);
    return `\0${links.length - 1}\0`;
  });
  return escapeHtml(rest)
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(?=[^\s*])(.+?)(?<=[^\s*])\*/g, "<em>$1</em>")
    .replace(/\0(\d+)\0/g, (_, i) => links[Number(i)]);
}

const kinds = [
  { tag: "ul", mark: /^\s*[-*+]\s+/ },
  { tag: "ol", mark: /^\s*\d+[.)]\s+/ },
  { tag: "blockquote", mark: /^\s*>\s?/ },
  { tag: "h3", mark: /^\s*#{1,6}\s+/ },
] as const;

/** Covers only the Markdown the prompt allows. Anything else, HTML included, comes out as plain text. */
export function toHtml(markdown: string): string {
  const blocks: { tag: string; lines: string[] }[] = [];
  let gap = true;
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim()) {
      gap = true;
      continue;
    }
    const kind = kinds.find((k) => k.mark.test(line));
    const tag = kind?.tag ?? "p";
    const text = kind ? line.replace(kind.mark, "") : line.trim();
    const last = blocks.at(-1);
    const isList = tag === "ul" || tag === "ol";
    // Blank lines between items still make one list, so numbering does not restart.
    if (last?.tag === tag && tag !== "h3" && (isList || !gap)) last.lines.push(text);
    else blocks.push({ tag, lines: [text] });
    gap = false;
  }
  return blocks
    .map(({ tag, lines }) => {
      if (tag === "ul" || tag === "ol") return `<${tag}>\n${lines.map((l) => `<li>${inline(l)}</li>`).join("\n")}\n</${tag}>`;
      const body = inline(lines.join("\n"));
      return tag === "blockquote" ? `<blockquote><p>${body}</p></blockquote>` : `<${tag}>${body}</${tag}>`;
    })
    .join("\n");
}

function credit({ source, language }: Result) {
  const zh = language === "zh";
  return {
    before: zh ? "来源：" : "Source: ",
    label: oneLine(source.title) || (zh ? "YouTube 视频" : "YouTube video"),
    after: source.channel ? (zh ? `｜频道：${oneLine(source.channel)}` : `, by ${oneLine(source.channel)}`) : "",
    url: source.url,
  };
}

const titleOf = ({ draft, pick }: Result) => oneLine(draft.titles[pick] ?? draft.titles[0]);

export function postMarkdown(r: Result): string {
  const c = credit(r);
  return [
    `# ${titleOf(r)}`,
    r.draft.intro.trim(),
    ...r.draft.sections.flatMap((s) => [`## ${oneLine(s.heading)}`, s.body.trim()]),
    "---",
    `${c.before}[${c.label.replace(/[\\[\]]/g, "\\$&")}](${c.url})${c.after}`,
  ].join("\n\n") + "\n";
}

export function postHtml(r: Result): string {
  const c = credit(r);
  return [
    `<h1>${escapeHtml(titleOf(r))}</h1>`,
    toHtml(r.draft.intro),
    ...r.draft.sections.flatMap((s) => [`<h2>${escapeHtml(oneLine(s.heading))}</h2>`, toHtml(s.body)]),
    "<hr>",
    `<p>${escapeHtml(c.before)}<a href="${escapeHtml(c.url)}">${escapeHtml(c.label)}</a>${escapeHtml(c.after)}</p>`,
  ].join("\n") + "\n";
}
