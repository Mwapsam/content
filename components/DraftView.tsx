"use client";
import { useEffect, useRef, useState } from "react";
import { postHtml, postMarkdown, toHtml } from "@/lib/markdown";
import { hasRole } from "@/lib/roles";
import type { Lang, T } from "@/lib/text";
import { partChanged, VIEW_GAP, type Claim, type Draft, type Prep, type Result } from "@/lib/types";
import { clock, Copy, Elapsed } from "./ui";

type Props = {
  t: T; lang: Lang; result: Result; original: Draft; written: Draft; videoId: string;
  /** Words the captions got wrong. */
  fixes: Prep["fixes"];
  /** The podcast file whose clock the timestamps follow. Without it they are the video's. */
  audio?: string;
  /** When the check began, or null when none is running. */
  checkingSince: number | null;
  tabs: React.ReactNode;
  /** Why the last repeated check failed. */
  checkError: string | null;
  onCheck: () => void;
  onStop: () => void;
  /** One part, 0 for the intro, was changed and its editor closed. */
  onEdited: (part: number) => void;
  onChange: (update: (r: Result) => Result) => void;
};

/** What a person has to look at. A supported claim still counts when anything about it is in doubt. */
const flagged = (c: Claim) => (c.status !== "supported" && c.status !== "opinion") || !!c.secondhand || !!c.order || !!c.doubt || !!c.from || !!c.omitted || !!c.health || (c.status !== "opinion" && !!c.problem);
/** Browsers without field-sizing need a sensible height to start from. */
const rowsFor = (s: string) => s.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 75)), 1);

export function DraftView({ t, lang, result, original, written, fixes, videoId, audio, checkingSince, tabs, checkError, onCheck, onStop, onEdited, onChange }: Props) {
  const { draft, claims, checked, source, pick } = result;
  const [editing, setEditing] = useState<number | null>(null);
  const [playing, setPlaying] = useState<{ at: number; from: HTMLElement } | null>(null);
  const last = useRef(-1);
  const dock = useRef<HTMLDivElement>(null);

  const edit = (f: (d: Draft) => Partial<Draft>) => onChange((r) => ({ ...r, draft: { ...r.draft, ...f(r.draft) } }));
  const parts = [{ heading: null as string | null, body: draft.intro }, ...draft.sections];
  const editPart = (n: number, d: { heading?: string; body?: string }) =>
    edit((x) => (n === 0 ? { intro: d.body ?? x.intro } : { sections: x.sections.map((s, j) => (j === n - 1 ? { ...s, ...d } : s)) }));
  const changed = (n: number) => partChanged(draft, original, n);
  const openPart = (n: number | null) => {
    if (editing !== null && editing !== n && changed(editing)) onEdited(editing);
    setEditing(n);
  };
  const undo = (n: number) => {
    editPart(n, n === 0 ? { body: written.intro } : written.sections[n - 1]);
    setEditing(null);
    if (partChanged(written, original, n)) onEdited(n);
  };

  const postLang = result.language === "zh" ? "zh-CN" : "en";
  const tags = draft.tags.join(", ");
  const whole = parts.map((p) => `${p.heading ?? ""} ${p.body}`).join(" ");
  const length = result.language === "zh" ? (whole.match(/\p{Script=Han}/gu) ?? []).length : whole.split(/\s+/).filter((w) => /\w/.test(w)).length;

  const gap = Object.values(VIEW_GAP).some((g) => whole.includes(g));
  const role = hasRole(draft, pick);
  const blocked = (!checked && !result.confirmed) || gap || role ? "copy-blocked" : undefined;

  // In reading order, so the button walks down the page.
  const open = claims.map((c, i) => ({ c, i })).filter(({ c }) => flagged(c) && !c.cleared).sort((a, b) => a.c.section - b.c.section || a.i - b.i);
  const next = () => {
    const at = open.findIndex(({ i }) => i === last.current);
    const { i } = open[(at + 1) % open.length];
    last.current = i;
    const note = document.getElementById(`note-${i}`);
    note?.scrollIntoView({ block: "center" });
    note?.focus({ preventScroll: true });
  };

  const stopVideo = () => {
    playing?.from.focus({ preventScroll: true });
    setPlaying(null);
  };
  useEffect(() => {
    if (playing) dock.current?.focus({ preventScroll: true });
  }, [playing]);

  /** A claim whose only trouble is a warning is not called unsupported. */
  const labels = (c: Claim) => [
    c.status !== "supported" && t[c.status],
    c.from && (c.from === "host" ? t.fromHost : t.fromPromo),
    c.health && t.health,
    c.omitted && t.omitted,
    c.secondhand && t.secondhand,
    c.order && t.order.replace("{at}", clock(c.seconds ?? 0)).replace("{end}", clock(c.order)),
    c.doubt && t.doubt,
  ].filter((x) => typeof x === "string");
  const time = (c: Claim) =>
    c.seconds !== null && (
      <button type="button" className="time" aria-label={`${t.play} ${clock(c.seconds)}`} onClick={(e) => setPlaying({ at: c.seconds!, from: e.currentTarget })}>
        {clock(c.seconds)}
      </button>
    );

  const firstUse = new Map<string, number>();
  claims.map((c, i) => ({ c, i })).sort((a, b) => a.c.section - b.c.section || a.i - b.i)
    .forEach(({ c, i }) => c.names?.forEach((x) => { if (!firstUse.has(x.text)) firstUse.set(x.text, i); }));

  const notes = (n: number) => {
    const here = claims.map((c, i) => ({ c, i })).filter(({ c }) => c.section === n);
    const bad = here.filter(({ c }) => flagged(c));
    const good = here.filter(({ c }) => !flagged(c) && c.status !== "opinion");
    const opinions = here.filter(({ c }) => c.status === "opinion" && !flagged(c));
    // Each name or figure is listed once, where the post first uses it.
    const names = here.flatMap(({ c, i }) => (c.names ?? []).filter((x, j, all) => all.findIndex((y) => y.text === x.text) === j && firstUse.get(x.text) === i).map((x) => ({ ...x, c })));
    if (!here.length) return null;
    return (
      <aside className="notes notranslate" translate="no" lang={lang === "zh" ? "zh-CN" : "en"}>
        {changed(n) && <p className="hint">{t.edited}</p>}
        {bad.map(({ c, i }) => (
          <div key={i} id={`note-${i}`} tabIndex={-1} className="note" data-cleared={c.cleared || undefined}>
            {labels(c).map((label, k) => <p key={label} className="verdict"><strong>{label}</strong>{k === 0 && time(c)}</p>)}
            <p lang={postLang}>{c.claim}</p>
            {[c.problem, c.doubt].filter(Boolean).map((why) => <p key={why} lang={postLang} className="why">{why}</p>)}
            {c.quote && <blockquote>{c.quote}</blockquote>}
            {c.omitted && <><p className="hint">{t.goesOn}</p><blockquote>{c.omitted}</blockquote></>}
            {c.quote && c.speaker && <p className="hint">{t.speaker} {c.speaker}</p>}
            <button
              type="button" className="textlink" aria-pressed={!!c.cleared}
              onClick={() => onChange((r) => ({ ...r, claims: r.claims.map((x, j) => (j === i ? { ...x, cleared: !x.cleared } : x)) }))}
            >
              {c.cleared ? t.markedChecked : t.markChecked}
            </button>
          </div>
        ))}
        {good.length > 0 && (
          <details className="found">
            <summary>{good.length} {t.foundCount}</summary>
            <ul>
              {good.map(({ c, i }) => (
                <li key={i}>
                  <p lang={postLang}>{c.claim}</p>
                  <blockquote>{time(c)}{c.quote}</blockquote>
                </li>
              ))}
            </ul>
          </details>
        )}
        {names.length > 0 && (
          <details className="found names">
            <summary>{names.length} {t.namesCount}</summary>
            <p className="hint">{t.namesNote}</p>
            <ul>{names.map((x) => <li key={x.text}><span lang={postLang}>{x.text}</span> {time(x.c)}{!x.written && <span className="hint"> {t.notWritten}</span>}</li>)}</ul>
          </details>
        )}
        {opinions.length > 0 && (
          <details className="found">
            <summary>{opinions.length} {t.opinionCount}</summary>
            <ul>{opinions.map(({ c, i }) => <li key={i} lang={postLang}>{c.claim}{c.problem && <p className="why">{c.problem}</p>}</li>)}</ul>
          </details>
        )}
      </aside>
    );
  };

  return (
    <>
      <div className="toolbar">
        {tabs}
        <div className="verification" role="status">
          {checkingSince !== null ? (
            <><span className="pulse" aria-hidden /><span>{t.checking}</span><Elapsed since={checkingSince} /></>
          ) : checked && open.length > 0 ? (
            <button type="button" className="button flag" onClick={next}>{open.length} {t.toCheck}</button>
          ) : checked && claims.length > 0 ? (
            <span className="clear">{t.allClear}</span>
          ) : null}
        </div>
        {checkingSince !== null && <button type="button" className="textlink" onClick={onStop}>{t.stop}</button>}
        {/* An edited post has outgrown its check. An unchecked one gets the button in the banner. */}
        {checkingSince === null && checked && !checkError && parts.some((_, n) => changed(n)) && <button type="button" className="textlink" onClick={onCheck}>{t.checkAgain}</button>}
        <div className="copies">
          <Copy value={postHtml(result)} label={t.copyHtml} t={t} blocked={blocked} />
          <Copy primary value={postMarkdown(result)} label={t.copyMarkdown} t={t} blocked={blocked} />
        </div>
      </div>

      {/* Google Translate rewrites the page: it cut paragraphs short, and React cannot update text it has replaced. */}
      <main className="workspace notranslate" translate="no">
        {blocked && <p id="copy-blocked" className="banner">{role ? t.roleNote : gap ? t.gapNote : t.copyBlocked}</p>}
        {checkingSince !== null && <p className="banner">{t.checkingNote}</p>}
        {checkingSince === null && (!checked || checkError) && (
          <div className="banner warn recheck">
            <p role="status">{[!checked && t.notChecked, checkError].filter(Boolean).join(" ")}</p>
            <button type="button" className="button plain" onClick={onCheck}>{t.checkAgain}</button>
            {!checked && (
              <label className="confirm">
                <input type="checkbox" checked={!!result.confirmed} onChange={(e) => { const confirmed = e.target.checked; onChange((r) => ({ ...r, confirmed })); }} />
                <span>{t.confirm}</span>
              </label>
            )}
          </div>
        )}
        {source.heard && <p className="banner warn">{t.heardNote.replace("{until}", clock(source.heard.until))}</p>}
        {checked && !claims.length && <p className="banner warn">{t.noClaims}</p>}

        <article className="sheet notranslate" translate="no" lang={postLang}>
          <div className="part">
            <div className="copyblock">
              <h1 className="sr">{draft.titles[pick]}</h1>
              <textarea
                className="title" rows={rowsFor(draft.titles[pick]) - 1} aria-label={t.titleLabel} value={draft.titles[pick]}
                onChange={(e) => edit((d) => ({ titles: d.titles.map((x, j) => (j === pick ? e.target.value.replace(/\n/g, " ") : x)) }))}
              />
              {draft.titles.length > 1 && (
                <div className="alternatives">
                  <p lang={lang === "zh" ? "zh-CN" : "en"}>{t.otherTitles}</p>
                  {draft.titles.map((title, i) => i !== pick && (
                    <button key={i} type="button" title={t.useTitle} onClick={() => onChange((r) => ({ ...r, pick: i }))}>{title}</button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {parts.map((p, n) => (
            <section key={n} className="part" data-editing={editing === n || undefined} aria-label={p.heading ?? t.introLabel}>
              <div className="copyblock">
                {editing === n ? (
                  <div
                    className="editor"
                    onKeyDown={(e) => { if (e.key === "Escape") { openPart(null); (e.currentTarget.parentElement?.querySelector(".pen") as HTMLElement | null)?.focus(); } }}
                  >
                    {p.heading !== null && <input type="text" className="h2" aria-label={t.heading} value={p.heading} onChange={(e) => editPart(n, { heading: e.target.value })} />}
                    <textarea autoFocus aria-label={p.heading ?? t.introLabel} rows={rowsFor(p.body)} value={p.body} onChange={(e) => editPart(n, { body: e.target.value })} />
                  </div>
                ) : (
                  // Clicking the text is a shortcut for the Edit button, which is what keyboards use.
                  <div
                    className="prose"
                    onClick={(e) => { if (!(e.target as HTMLElement).closest("a") && getSelection()?.isCollapsed !== false) openPart(n); }}
                  >
                    {p.heading !== null && <h2>{p.heading}</h2>}
                    {/* toHtml escapes everything except the few tags it writes itself. */}
                    <div dangerouslySetInnerHTML={{ __html: toHtml(p.body) }} />
                  </div>
                )}
                <button
                  type="button" className="pen" lang={lang === "zh" ? "zh-CN" : "en"}
                  aria-label={`${editing === n ? t.done : t.edit}: ${p.heading ?? t.introLabel}`}
                  onClick={() => openPart(editing === n ? null : n)}
                >
                  {editing === n ? t.done : t.edit}
                </button>
                {partChanged(draft, written, n) && <button type="button" className="textlink" lang={lang === "zh" ? "zh-CN" : "en"} onClick={() => undo(n)}>{t.undo}</button>}
              </div>
              {notes(n)}
            </section>
          ))}

          <div className="part">
            <p className="credit copyblock">
              <span lang={lang === "zh" ? "zh-CN" : "en"}>{t.source}</span>
              <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}</a>
              {source.channel && <span>{source.channel}</span>}
            </p>
          </div>
        </article>

        <div className="extrasheet">
          <div className="row">
            <h2>{t.description}</h2>
            <span className="hint">{draft.description.length} {t.characters}</span>
            <Copy value={draft.description} label={t.copy} t={t} blocked={blocked} />
          </div>
          <textarea lang={postLang} aria-label={t.description} rows={rowsFor(draft.description)} value={draft.description} onChange={(e) => edit(() => ({ description: e.target.value }))} />
          {tags && <div className="row"><h2>{t.tags}</h2><Copy value={tags} label={t.copy} t={t} /></div>}
          {tags && <p lang={postLang}>{tags}</p>}
          {fixes.length > 0 && (
            <details className="found">
              <summary>{fixes.length} {t.fixes}</summary>
              <ul>{fixes.map((f) => <li key={f.wrong}>{f.wrong} → {f.right}{!f.sure && <strong className="why"> {t.unsure}</strong>}</li>)}</ul>
            </details>
          )}
          {audio && <p className="hint">{t.audioPost}</p>}
          <p className="hint">{length.toLocaleString()} {t.words}. {t.showModel} {result.model}</p>
        </div>
      </main>

      {playing && (
        <div ref={dock} className="dock" role="region" aria-label={`${t.play} ${clock(playing.at)}`} tabIndex={-1} onKeyDown={(e) => { if (e.key === "Escape") stopVideo(); }}>
          {audio ? (
            <audio
              key={playing.at} controls autoPlay src={`${audio.split("#")[0]}#t=${playing.at}`}
              onLoadedMetadata={(e) => { if (Math.abs(e.currentTarget.currentTime - playing.at) > 1) e.currentTarget.currentTime = playing.at; }}
            />
          ) : (
          <iframe
            key={playing.at} title={source.title || "YouTube"} allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            referrerPolicy="strict-origin-when-cross-origin"
            src={`https://www.youtube-nocookie.com/embed/${videoId}?start=${playing.at}&autoplay=1&playsinline=1`}
          />
          )}
          <div>
            <a href={audio ? `${audio.split("#")[0]}#t=${playing.at}` : `https://www.youtube.com/watch?v=${videoId}&t=${playing.at}s`} target="_blank" rel="noreferrer">{audio ? t.openAudio : t.openYouTube}</a>
            <button type="button" className="textlink" onClick={stopVideo}>{audio ? t.closeAudio : t.close}</button>
          </div>
        </div>
      )}
    </>
  );
}
