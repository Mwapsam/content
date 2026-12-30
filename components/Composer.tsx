"use client";
import { useEffect, useRef } from "react";
import type { T } from "@/lib/text";
import type { Form } from "@/lib/storage";
import { youtubeId, type Language } from "@/lib/types";
import { Thumb } from "./ui";

export type Errors = Partial<Record<keyof Form, string>>;

type Props = {
  t: T; form: Form; errors: Errors; failure: string | null; canGoBack: boolean;
  saved: React.ReactNode;
  pasting: boolean; onPasting: (open: boolean) => void;
  onChange: (f: Form) => void; onSubmit: () => void; onBack: () => void;
};

export function Composer({ t, form, errors, failure, canGoBack, saved, pasting, onPasting, onChange, onSubmit, onBack }: Props) {
  const ref = useRef<HTMLFormElement>(null);
  const videoId = youtubeId(form.videoUrl);
  const set = (d: Partial<Form>) => onChange({ ...form, ...d });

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
        onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSubmit(); } }}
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
              <div className="field">
                <label htmlFor="transcript">{t.transcript}</label>
                <p id="transcript-hint" className="hint">{t.transcriptHint}</p>
                <textarea rows={7} {...props("transcript", true)} />
                {error("transcript")}
              </div>
            </div>
          </details>
        </div>
        {form.transcript.trim() && (
          <p className="using">{t.transcriptUsed} <button type="button" className="textlink" onClick={() => set({ transcript: "" })}>{t.clear}</button></p>
        )}

        <div className="submit">
          <button type="submit" className="button mark">{t.write}</button>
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
