"use client";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { post } from "@/lib/client";
import { text, type Lang, type T } from "@/lib/text";
import { blank, deletePost, loadAll, newId, savePost, saveSettings, type Form, type Post, type Ready } from "@/lib/storage";
import { partChanged, TRANSCRIPT_MAX, TRANSCRIPT_MIN, youtubeId, type Claim, type Draft, type Event, type Heard, type Prep, type Result, type Stage } from "@/lib/types";
import { Composer, type Errors } from "./Composer";
import { DraftView } from "./DraftView";
import { Progress } from "./Progress";
import { Saved } from "./Saved";

type Slot = { stage: Stage } | { failed: string } | Ready;

const needsPaste = ["nocaptions", "unavailable", "blocked", "network", "toolong", "geminikey", "geminibusy", "geminifailed", "geminislow", "noprotect"];
/** Takes the listed parts from one version of a post and the rest from another. */
const mergeParts = (into: Draft, from: Draft, parts: number[]): Draft => ({
  ...into,
  intro: parts.includes(0) ? from.intro : into.intro,
  sections: into.sections.map((s, i) => (parts.includes(i + 1) ? from.sections[i] : s)),
});
const isReady = (s: Slot | undefined): s is Ready => !!s && "result" in s;

function problems(f: Form, t: T) {
  const e: Errors = {};
  if (!youtubeId(f.videoUrl)) e.videoUrl = t.e_videoUrl;
  if (!f.audience.trim()) e.audience = t.e_audience;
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
  /** Edited parts waiting for a check of their own. */
  const [queue, setQueue] = useState<{ tab: number; part: number }[]>([]);
  const abort = useRef<AbortController | null>(null);
  /** Gemini's last transcript. Trying again, or writing in the other language, need not spend its limit twice. */
  const listened = useRef<{ videoId: string; transcript: string; heard: Heard } | null>(null);
  const t = text[lang];
  const errors = tried ? problems(form, t) : {};
  const hasPost = slots.some(isReady);
  const busy = run !== null;
  const stop = () => abort.current?.abort();

  // Posts and the form survive a refresh, in this browser only.
  useEffect(() => {
    const all = loadAll();
    const last = all.posts.find((p) => p.id === all.current);
    setPosts(all.posts);
    setForm(all.form);
    setPasting(!!all.form.transcript);
    if (last) {
      setSlots(last.slots);
      setCurrent(last);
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
    const saved: Post = { id: current.id, at: current.at, form: current.form, slots: ready, transcript: current.transcript, prep: current.prep };
    setFull(!savePost(saved));
    setPosts((all) => (all.some((p) => p.id === saved.id) ? all.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...all]));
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
    const kept = !form.transcript.trim() && listened.current?.videoId === videoId ? listened.current : null;
    const pasted = !!form.transcript.trim() || !!kept;
    const audio = pasted && !kept && form.origin === "audio" ? form.heardUrl : undefined;
    const put = (i: number, f: (s: Slot | undefined) => Slot) => setSlots((all) => Object.assign([...all], { [i]: f(all[i]) }));
    let got = false;
    let transcript = kept?.transcript;
    let prep: Prep | undefined;
    let code = "upstream";
    const checks: Promise<void>[] = [];
    setRun({ since: Date.now(), videoId, pasted });
    setFailure(null);
    setCheckFailure(null);
    setTab(0);
    setSlots([{ stage: pasted ? "drafting" : "fetching" }]);
    window.scrollTo(0, 0);

    const handle = (ev: Event) => {
      if (ev.type === "start") setSlots(Array.from({ length: ev.count }, () => ({ stage: "drafting" as const })));
      if (ev.type === "material") {
        transcript = ev.transcript;
        if (ev.heard) listened.current = { videoId, transcript, heard: ev.heard };
      }
      if (ev.type === "prep") prep = ev.prep;
      if (ev.type === "stage") put(ev.index, () => ({ stage: ev.stage }));
      if (ev.type === "failed") {
        code = ev.code;
        put(ev.index, () => ({ failed: ev.code }));
      }
      if (ev.type === "draft" || ev.type === "result") {
        const result = kept ? { ...ev.result, source: { ...ev.result.source, heard: kept.heard } } : ev.result;
        if (!got) {
          got = true;
          setTab(ev.index);
          setCheckSince(Date.now());
          setComposing(false);
          setCurrent({ id: newId(), at: Date.now(), form, transcript, prep });
        }
        put(ev.index, () => ({ result, original: result.draft, written: result.draft, videoId, audio, checking: ev.type === "draft" }));
        if (ev.type === "draft") checks.push(check(ev.index, result, form, transcript, prep, control.signal));
      }
    };

    code = (await post("/api/generate", { ...form, transcript: form.transcript || kept?.transcript || "", clientId: "cheng" }, control.signal, handle)) ?? code;

    // Each draft is checked in a request of its own, so writing does not use up the time for checking.
    if (got) setSlots((all) => all.map((s) => ("stage" in s ? { failed: control.signal.aborted ? "stopped" : code } : s)));
    await Promise.all(checks);
    const stopped = control.signal.aborted;
    // Keep whatever was written. With nothing written, go back to the post that was there before.
    if (!got) {
      setSlots(previous);
      setComposing(true);
      if (!stopped) setFailure(code);
    }
    flushSync(() => setRun(null));
    if (!got && !stopped && needsPaste.includes(code)) openPaste();
  }

  const slot = slots[tab];

  /** Checks one draft's claims, or only those in some parts, and leaves its text alone. */
  async function check(index: number, { draft, model, source }: Result, details: Form, transcript: string | undefined, prep: Prep | undefined, signal: AbortSignal, only?: number[]) {
    const update = (d: Partial<Ready>, claims?: Claim[]) =>
      setSlots((all) => all.map((s, i) => (i === index && isReady(s) ? { ...s, ...d, ...(claims && {
        original: only ? mergeParts(s.original, draft, only) : draft,
        result: { ...s.result, claims: only ? [...s.result.claims.filter((c) => !only.includes(c.section)), ...claims] : claims, checked: true },
      }) } : s)));
    let code: string | null = null;
    let done = false;
    const body = {
      ...details, clientId: "cheng", transcript: details.transcript || transcript || "",
      model, source, only, prep, draft: { intro: draft.intro, sections: draft.sections },
    };
    const failed = await post("/api/check", body, signal, (ev) => {
      if (ev.type === "material") setCurrent((c) => c && { ...c, transcript: ev.transcript });
      if (ev.type === "prep") setCurrent((c) => c && { ...c, prep: ev.prep });
      if (ev.type === "failed") code = ev.code;
      // From here on, "edited" means edited since this check.
      if (ev.type === "checked") {
        done = true;
        update({}, ev.claims);
      }
    });
    update({ checking: false });
    code = failed ?? code ?? (done ? null : "upstream");
    if (code && !signal.aborted) setCheckFailure({ tab: index, code });
  }

  /** Checks the post as it reads now, or only some parts of it. */
  async function recheck(index = tab, only?: number[]) {
    const slot = slots[index];
    if (busy || !current || !isReady(slot)) return;
    const control = new AbortController();
    abort.current = control;
    setCheckFailure(null);
    setCheckSince(Date.now());
    setRun({ since: Date.now(), videoId: slot.videoId, pasted: true });
    setSlots((all) => all.map((s, i) => (i === index && isReady(s) ? { ...s, checking: true } : s)));
    await check(index, slot.result, current.form, current.transcript, current.prep, control.signal, only);
    setRun(null);
  }
  // An edited part is checked by itself once its editor closes. If a check is running, it waits for that.
  useEffect(() => {
    if (busy || !queue.length) return;
    const index = queue[0].tab;
    const s = slots[index];
    setQueue(queue.filter((q) => q.tab !== index));
    if (!isReady(s) || !s.result.checked) return;
    const parts = [...new Set(queue.filter((q) => q.tab === index).map((q) => q.part))].filter((n) => partChanged(s.result.draft, s.original, n));
    if (parts.length) void recheck(index, parts);
  });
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
              onClick={() => { setForm({ ...form, videoUrl: "", transcript: "", audioUrl: "", origin: "video", heardUrl: "" }); setPasting(false); setFailure(null); setTried(false); setComposing(true); }}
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
        <Progress t={t} stage={slots.flatMap((s) => ("stage" in s ? [s.stage] : []))[0] ?? "drafting"} pasted={run.pasted} since={run.since} videoId={run.videoId} onStop={stop} />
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
          key={tab} t={t} lang={lang} result={slot.result} original={slot.original} written={slot.written ?? slot.original} fixes={current?.prep?.fixes ?? []} videoId={slot.videoId} audio={slot.audio}
          checkingSince={busy && slot.checking ? checkSince : null} tabs={tabs} onStop={stop}
          checkError={checkFailure?.tab === tab ? checkError(checkFailure.code) : null} onCheck={() => recheck()} onEdited={(part) => setQueue((q) => [...q, { tab, part }])}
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
