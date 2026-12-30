"use client";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { text, type Lang, type T } from "@/lib/text";
import { blank, deletePost, loadAll, newId, savePost, saveSettings, type Form, type Post, type Ready } from "@/lib/storage";
import { TRANSCRIPT_MAX, TRANSCRIPT_MIN, youtubeId, type Claim, type Event, type Stage } from "@/lib/types";
import { Composer, type Errors } from "./Composer";
import { DraftView } from "./DraftView";
import { Progress } from "./Progress";
import { Saved } from "./Saved";

type Slot = { stage: Stage } | { failed: string } | Ready;

const needsPaste = ["nocaptions", "unavailable", "blocked", "network", "toolong"];
const isReady = (s: Slot | undefined): s is Ready => !!s && "result" in s;

/** Reads the server's events. Returns why it failed, or null when it ran to the end. */
async function post(url: string, body: unknown, signal: AbortSignal, handle: (ev: Event) => void): Promise<string | null> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    if (!res.ok || !res.body) return (await res.json().catch(() => null))?.code ?? "upstream";
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let finished = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return finished ? null : "upstream";
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const ev: Event = JSON.parse(line);
        if (ev.type === "done") finished = true;
        handle(ev);
      }
    }
  } catch {
    return "upstream";
  }
}

function problems(f: Form, t: T) {
  const e: Errors = {};
  if (!youtubeId(f.videoUrl)) e.videoUrl = t.e_videoUrl;
  const length = f.transcript.trim().length;
  if (length > 0 && length < TRANSCRIPT_MIN) e.transcript = t.e_short;
  if (length > TRANSCRIPT_MAX) e.transcript = t.e_long;
  return e;
}

export function Studio() {
  const [lang, setLang] = useState<Lang>("zh");
  const [form, setForm] = useState<Form>(blank);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  /** The saved post that slots belongs to. */
  const [current, setCurrent] = useState<Omit<Post, "slots"> | null>(null);
  const [full, setFull] = useState(false);
  const [tab, setTab] = useState(0);
  const [tried, setTried] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [composing, setComposing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [run, setRun] = useState<{ since: number; videoId: string; pasted: boolean } | null>(null);
  const [checkSince, setCheckSince] = useState(0);
  const [checkFailure, setCheckFailure] = useState<{ tab: number; code: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const t = text[lang];
  const errors = tried ? problems(form, t) : {};
  const hasPost = slots.some(isReady);
  const busy = run !== null;
  const stop = () => abort.current?.abort();

  // Posts and the form survive a refresh, in this browser only.
  useEffect(() => {
    const all = loadAll();
    const post = all.posts.find((p) => p.id === all.current);
    setPosts(all.posts);
    setForm(all.form);
    setPasting(!!all.form.transcript);
    if (post) {
      setSlots(post.slots);
      setCurrent(post);
    }
    setLang(all.lang && all.lang in text ? (all.lang as Lang) : navigator.language.startsWith("zh") ? "zh" : "en");
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) saveSettings({ lang, form, current: current?.id ?? null });
  }, [loaded, lang, form, current]);
  useEffect(() => {
    const ready = slots.filter(isReady);
    if (!loaded || !current || !ready.length) return;
    const post: Post = { id: current.id, at: current.at, form: current.form, slots: ready, transcript: current.transcript };
    setFull(!savePost(post));
    setPosts((all) => (all.some((p) => p.id === post.id) ? all.map((p) => (p.id === post.id ? post : p)) : [post, ...all]));
  }, [loaded, current, slots]);

  const openPost = (p: Post) => {
    setSlots(p.slots);
    setCurrent(p);
    setForm({ ...blank, ...p.form });
    setPasting(!!p.form.transcript);
    setTab(0);
    setCheckFailure(null);
    setFailure(null);
    setTried(false);
    setComposing(false);
    window.scrollTo(0, 0);
  };
  const removePost = (id: string) => {
    deletePost(id);
    setFull(false);
    setPosts((all) => all.filter((p) => p.id !== id));
    if (id === current?.id) {
      setCurrent(null);
      setSlots([]);
    }
  };

  // The tab title says when it is worth coming back.
  useEffect(() => {
    if (!loaded) return;
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    const state = !busy ? (hasPost ? t.ready : "") : hasPost ? t.checking : t.drafting;
    document.title = state ? `${state} | ${t.name}` : t.name;
  }, [loaded, lang, t, busy, hasPost]);

  // The box has to be open before it can take the focus.
  const openPaste = () => {
    flushSync(() => setPasting(true));
    document.getElementById("transcript")?.focus();
  };

  async function write() {
    if (busy) return;
    flushSync(() => setTried(true));
    const bad = Object.keys(problems(form, t))[0];
    if (bad === "transcript") return openPaste();
    if (bad) return document.getElementById(bad)?.focus();

    const control = new AbortController();
    abort.current = control;
    const previous = slots;
    const videoId = youtubeId(form.videoUrl)!;
    const pasted = !!form.transcript.trim();
    const put = (i: number, f: (s: Slot | undefined) => Slot) => setSlots((all) => Object.assign([...all], { [i]: f(all[i]) }));
    let got = false;
    let transcript: string | undefined;
    let code = "upstream";
    setRun({ since: Date.now(), videoId, pasted });
    setFailure(null);
    setCheckFailure(null);
    setTab(0);
    setSlots([{ stage: pasted ? "drafting" : "fetching" }]);
    window.scrollTo(0, 0);

    const handle = (ev: Event) => {
      if (ev.type === "start") setSlots(Array.from({ length: ev.count }, () => ({ stage: "drafting" as const })));
      if (ev.type === "material") transcript = ev.transcript;
      if (ev.type === "stage") put(ev.index, () => ({ stage: ev.stage }));
      if (ev.type === "failed") {
        code = ev.code;
        put(ev.index, () => ({ failed: ev.code }));
      }
      if (ev.type === "draft" || ev.type === "result") {
        const { result } = ev;
        if (!got) {
          got = true;
          setTab(ev.index);
          setCheckSince(Date.now());
          setComposing(false);
          setCurrent({ id: newId(), at: Date.now(), form, transcript });
        }
        // The check arrives minutes after the draft, so it must not undo edits made meanwhile.
        put(ev.index, (s) =>
          isReady(s)
            ? { ...s, checking: false, result: { ...result, draft: s.result.draft, pick: s.result.pick } }
            : { result, original: result.draft, videoId, checking: ev.type === "draft" },
        );
      }
    };

    code = (await post("/api/generate", { ...form, clientId: "cheng" }, control.signal, handle)) ?? code;

    const stopped = control.signal.aborted;
    // Keep whatever was written. With nothing written, go back to the post that was there before.
    if (got) setSlots((all) => all.map((s) => ("stage" in s ? { failed: stopped ? "stopped" : code } : isReady(s) ? { ...s, checking: false } : s)));
    else {
      setSlots(previous);
      setComposing(true);
      if (!stopped) setFailure(code);
    }
    flushSync(() => setRun(null));
    if (!got && !stopped && needsPaste.includes(code)) openPaste();
  }

  const slot = slots[tab];

  /** Checks the post as it reads now, and leaves the text alone. */
  async function recheck() {
    if (busy || !current || !isReady(slot)) return;
    const control = new AbortController();
    abort.current = control;
    const index = tab;
    const { draft, model, source } = slot.result;
    const update = (d: Partial<Ready>, claims?: Claim[]) =>
      setSlots((all) => all.map((s, i) => (i === index && isReady(s) ? { ...s, ...d, ...(claims && { result: { ...s.result, claims, checked: true } }) } : s)));
    setCheckFailure(null);
    setCheckSince(Date.now());
    setRun({ since: Date.now(), videoId: slot.videoId, pasted: true });
    update({ checking: true });

    let code: string | null = null;
    const { form: details } = current;
    const body = {
      ...details, clientId: "cheng", transcript: details.transcript || current.transcript || "",
      model, source, draft: { intro: draft.intro, sections: draft.sections },
    };
    const failed = await post("/api/check", body, control.signal, (ev) => {
      if (ev.type === "material") setCurrent((c) => c && { ...c, transcript: ev.transcript });
      if (ev.type === "failed") code = ev.code;
      // From here on, "edited" means edited since this check.
      if (ev.type === "checked") update({ original: draft }, ev.claims);
    });
    update({ checking: false });
    code = failed ?? code;
    if (code && !control.signal.aborted) setCheckFailure({ tab: index, code });
    setRun(null);
  }
  const checkError = (code: string) =>
    needsPaste.includes(code) ? t.c_transcript : t[`c_${code}` as keyof T] ?? (code === "upstream" ? t.c_upstream : t[`f_${code}` as keyof T] ?? t.c_upstream);
  const view = busy && !hasPost ? "progress" : composing || !hasPost ? "composer" : "post";
  const tabs = slots.length > 1 && (
    <div className="tabs">
      {slots.map((s, i) => (
        <button key={i} type="button" aria-pressed={i === tab} onClick={() => setTab(i)}>{t.draft} {String.fromCharCode(65 + i)}{"stage" in s && <span className="pulse" aria-hidden />}</button>
      ))}
    </div>
  );

  return (
    <div className="app" data-view={view} data-loaded={loaded || undefined}>
      <header className="top">
        <p className="name">{t.name}</p>
        {view === "post" && !busy && (
          <>
            <button type="button" className="button plain" onClick={() => { setFailure(null); setTried(false); setComposing(true); }}>{t.change}</button>
            <button
              type="button" className="button plain"
              onClick={() => { setForm({ ...form, videoUrl: "", transcript: "" }); setPasting(false); setFailure(null); setTried(false); setComposing(true); }}
            >
              {t.newPost}
            </button>
          </>
        )}
        <button type="button" className="textlink" lang={lang === "zh" ? "en" : "zh-CN"} onClick={() => setLang(lang === "zh" ? "en" : "zh")}>
          {lang === "zh" ? "English" : "中文"}
        </button>
      </header>

      {full && <p role="alert" className="full">{t.storageFull}</p>}
      {view === "progress" && run && (
        <Progress t={t} stage={slots.some((s) => "stage" in s && s.stage === "fetching") ? "fetching" : "drafting"} pasted={run.pasted} since={run.since} videoId={run.videoId} onStop={stop} />
      )}
      {view === "composer" && (
        <Composer
          t={t} form={form} errors={errors} failure={failure} canGoBack={hasPost} pasting={pasting} onPasting={setPasting}
          onChange={setForm} onSubmit={write} onBack={() => setComposing(false)}
          saved={posts.length > 0 && <Saved t={t} lang={lang} posts={posts} onOpen={openPost} onDelete={removePost} />}
        />
      )}
      {view === "post" && (isReady(slot) ? (
        <DraftView
          key={tab} t={t} lang={lang} result={slot.result} original={slot.original} videoId={slot.videoId}
          checkingSince={busy && slot.checking ? checkSince : null} tabs={tabs} onStop={stop}
          checkError={checkFailure?.tab === tab ? checkError(checkFailure.code) : null} onCheck={recheck}
          onChange={(update) => setSlots((all) => all.map((s, i) => (i === tab && isReady(s) ? { ...s, result: update(s.result) } : s)))}
        />
      ) : (
        <>
          <div className="toolbar">{tabs}</div>
          <main className="workspace">
            <p role="status" className="banner warn">{slot && "failed" in slot ? t[`f_${slot.failed}` as keyof T] ?? t.f_upstream : t.drafting}</p>
          </main>
        </>
      ))}
    </div>
  );
}
