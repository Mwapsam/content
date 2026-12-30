"use client";
import { useState } from "react";
import { titleOf, type Post } from "@/lib/storage";
import type { Lang, T } from "@/lib/text";

type Props = { t: T; lang: Lang; posts: Post[]; onOpen: (p: Post) => void; onDelete: (id: string) => void };

export function Saved({ t, lang, posts, onOpen, onDelete }: Props) {
  const [asking, setAsking] = useState<string | null>(null);
  const date = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (
    <section className="saved" aria-labelledby="saved-title">
      <h2 id="saved-title" tabIndex={-1}>{t.saved}</h2>
      <p className="hint">{t.savedNote}</p>
      <ul>
        {posts.map((p) => (
          <li key={p.id}>
            <button type="button" className="open" onClick={() => onOpen(p)}>
              <span lang={p.form.language === "zh" ? "zh-CN" : "en"}>{titleOf(p)}</span>
              <small>{date.format(p.at)}</small>
            </button>
            {/* Two steps, because a deleted post cannot be brought back. */}
            <button
              type="button" className="textlink" aria-label={`${asking === p.id ? t.deleteSure : t.delete}: ${titleOf(p)}`}
              onBlur={() => setAsking(null)}
              onClick={() => {
                if (asking !== p.id) return setAsking(p.id);
                document.getElementById("saved-title")?.focus();
                onDelete(p.id);
              }}
            >
              {asking === p.id ? t.deleteSure : t.delete}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
