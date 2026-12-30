"use client";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { post } from "@/lib/client";
import type { Form } from "@/lib/storage";
import type { T } from "@/lib/text";
import type { Gap } from "@/lib/types";
import { clock, Elapsed } from "./ui";

type Props = { t: T; form: Form; onChange: Dispatch<SetStateAction<Form>>; onBusy: (busy: boolean) => void };
type State =
  | { is: "idle" }
  | { is: "running"; stage: "downloading" | "transcribing"; percent?: number; since: number }
  | { is: "failed"; message: string }
  | { is: "done"; seconds: number; gaps: Gap[] };

/** Fills the transcript box from a podcast's MP3 link. */
export function PodcastAudio({ t, form, onChange, onBusy }: Props) {
  const [state, setState] = useState<State>({ is: "idle" });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  async function run() {
    const url = form.audioUrl.trim();
    if (!/^https:\/\/\S+$/i.test(url)) {
      setState({ is: "failed", message: t.a_badlink });
      return document.getElementById("audioUrl")?.focus();
    }
    const control = new AbortController();
    abort.current = control;
    const since = Date.now();
    let code: string | null = null;
    let length = 0;
    let done: State | null = null;
    onBusy(true);
    setState({ is: "running", stage: "downloading", since });
    const failed = await post("/api/transcribe", { url }, control.signal, (ev) => {
      if (ev.type === "audio") setState({ is: "running", stage: ev.stage, percent: ev.percent, since });
      if (ev.type === "failed") [code, length] = [ev.code, ev.seconds ?? 0];
      if (ev.type === "transcript") {
        done = { is: "done", seconds: ev.seconds, gaps: ev.gaps };
        onChange((f) => ({ ...f, transcript: ev.transcript, origin: "audio", heardUrl: url }));
      }
    });
    onBusy(false);
    code = failed ?? code;
    if (control.signal.aborted) return setState({ is: "idle" });
    if (done && !code) return setState(done);
    const message = (t[`a_${code}` as keyof T] ?? t.a_upstream).replace("{length}", clock(length));
    setState({ is: "failed", message });
  }

  return (
    <div className="field">
      <label htmlFor="audioUrl">{t.audioUrl}</label>
      <p id="audioUrl-hint" className="hint">{t.audioHint}</p>
      <div className="audiorow">
        <input
          id="audioUrl" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://…/episode.mp3" value={form.audioUrl}
          disabled={state.is === "running"} aria-invalid={state.is === "failed"} aria-describedby="audioUrl-hint audioUrl-status"
          onChange={(e) => { const audioUrl = e.target.value; onChange((f) => ({ ...f, audioUrl })); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (state.is !== "running") run(); } }}
        />
        {state.is === "running"
          ? <button type="button" className="button plain" onClick={() => abort.current?.abort()}>{t.stop}</button>
          : <button type="button" className="button plain" onClick={run}>{form.transcript.trim() ? t.transcribeReplace : t.transcribe}</button>}
      </div>
      <div id="audioUrl-status" role="status">
        {state.is === "running" && <p>{state.stage === "downloading" ? t.audioDownloading : `${t.audioTranscribing} ${state.percent ?? 0}%`} <Elapsed since={state.since} /></p>}
        {state.is === "failed" && <p className="error">{state.message}</p>}
        {state.is === "done" && <p>{t.audioDone.replace("{length}", clock(state.seconds))}</p>}
        {state.is === "done" && state.gaps.length > 0 && (
          <p className="error">{t.audioGaps} {state.gaps.map((g) => `${clock(g.from)}–${clock(g.to)}`).join(", ")}</p>
        )}
      </div>
    </div>
  );
}
