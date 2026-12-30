"use client";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { T } from "@/lib/text";
import type { Form } from "@/lib/storage";
import { youtubeId, type Language } from "@/lib/types";
import { PodcastAudio } from "./PodcastAudio";
import { Thumb } from "./ui";

export type Errors = Partial<Record<keyof Form, string>>;

type Props = {
  t: T; form: Form; errors: Errors; failure: string | null; canGoBack: boolean;
  saved: React.ReactNode;
  pasting: boolean; onPasting: (open: boolean) => void;
  onChange: Dispatch<SetStateAction<Form>>; onSubmit: () => void; onBack: () => void;
};

export function Composer({ t, form, errors, failure, canGoBack, saved, pasting, onPasting, onChange, onSubmit, onBack }: Props) {
  const ref = useRef<HTMLFormElement>(null);
  const [listening, setListening] = useState(false);
  const videoId = youtubeId(form.videoUrl);
  const set = (d: Partial<Form>) => onChange((f) => ({ ...f, ...d }));

  // Coming here from a finished post, the link is what people want to type first.
  useEffect(() => {
    if (canGoBack && !failure) ref.current?.querySelector<HTMLInputElement>("#videoUrl")?.select();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const props = (name: "videoUrl" | "audience" | "view" | "transcript", hint?: boolean) => ({
    id: name, name, value: form[name],
    "aria-invalid": !!errors[name],
    "aria-describedby": [hint && `${name}-hint`, errors[name] && `${name}-error`].filter(Boolean).join(" ") || undefined,
    onChange: (e: { target: { value: string } }) => set({ [name]: e.target.value }),
  });
  const error = (name: keyof Form) => errors[name] && <p id={`${name}-error`} className="error">{errors[name]}</p>;

  return (
    <main className="composer">
      <form
        ref={ref} noValidate
        onSubmit={(e) => { e.preventDefault(); if (!listening) onSubmit(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!listening) onSubmit(); } }}
      >
        <h1>{t.title}</h1>
        <p className="lede">{t.intro}</p>

        {failure && <p role="alert" className="alert">{t[`f_${failure}` as keyof T] ?? t.f_upstream}</p>}

        <div className="field">
          <label htmlFor="videoUrl">{t.videoUrl}</label>
          <div className="link">
            <input type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://www.youtube.com/watch?v=" {...props("videoUrl")} />
            {videoId && <Thumb key={videoId} id={videoId} />}
          </div>
          {error("videoUrl")}
          <span className="sr" role="status">{videoId ? t.videoFound : ""}</span>
        </div>

        <fieldset className="switch">
          <legend>{t.language}</legend>
          <div>
            {([["en", "English"], ["zh", "简体中文"]] as [Language, string][]).map(([value, label]) => (
              <label key={value} lang={value === "zh" ? "zh-CN" : "en"}>
                <input type="radio" name="language" value={value} checked={form.language === value} onChange={() => set({ language: value })} />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="extras">
          <details>
            <summary>{t.more}<small>{form.audience.trim() || form.view.trim() ? t.filled : t.optional}</small></summary>
            <div className="inside">
              <div className="field">
                <label htmlFor="audience">{t.audience}</label>
                <p id="audience-hint" className="hint">{t.audienceHint}</p>
                <textarea rows={2} maxLength={2000} {...props("audience", true)} />
              </div>
              <div className="field">
                <label htmlFor="view">{t.view}</label>
                <p id="view-hint" className="hint">{t.viewHint}</p>
                <textarea rows={3} maxLength={3000} {...props("view", true)} />
              </div>
            </div>
          </details>
          <details open={pasting} onToggle={(e) => onPasting(e.currentTarget.open)}>
            <summary>{t.paste}<small>{form.transcript.trim() ? t.filled : t.optional}</small></summary>
            <div className="inside">
              <PodcastAudio t={t} form={form} onChange={onChange} onBusy={setListening} />
              <div className="field">
                <label htmlFor="transcript">{t.transcript}</label>
                <p id="transcript-hint" className="hint">{t.transcriptHint}</p>
                <textarea
                  rows={7} {...props("transcript", true)} readOnly={listening}
                  onChange={(e) => set(e.target.value.trim() ? { transcript: e.target.value } : { transcript: "", origin: "video", heardUrl: "" })}
                  onPaste={(e) => {
                    // Pasting over everything brings in a different transcript, so its times are the video's again.
                    const box = e.currentTarget;
                    if (box.selectionStart === 0 && box.selectionEnd === box.value.length) set({ origin: "video", heardUrl: "" });
                  }}
                />
                {error("transcript")}
              </div>
            </div>
          </details>
        </div>
        {form.transcript.trim() && (
          <p className="using">{form.origin === "audio" ? t.audioUsed : t.transcriptUsed} <button type="button" className="textlink" onClick={() => set({ transcript: "", origin: "video", heardUrl: "" })}>{t.clear}</button></p>
        )}

        <div className="submit">
          <button type="submit" className="button mark" disabled={listening}>{t.write}</button>
          {canGoBack && <button type="button" className="button plain" onClick={onBack}>{t.back}</button>}
          <p className="hint keys">{t.shortcut}</p>
        </div>
      </form>

      {saved || <figure className="sample">
        <p className="said"><mark>{t.sampleText}</mark></p>
        <blockquote lang="en"><span className="time">3:40</span>{t.sampleQuote}</blockquote>
        <figcaption>{t.sampleNote}</figcaption>
      </figure>}
    </main>
  );
}
