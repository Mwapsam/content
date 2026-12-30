"use client";
import { useEffect, useState } from "react";
import type { T } from "@/lib/text";

export const clock = (s: number) => {
  const p = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${p(m)}` : m}:${p(s % 60)}`;
};

/** blocked is the id of the text that says why copying is off. */
export function Copy({ value, label, t, primary, blocked }: { value: string; label: string; t: T; primary?: boolean; blocked?: string }) {
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note) return;
    const id = setTimeout(() => setNote(""), 1800);
    return () => clearTimeout(id);
  }, [note]);
  return (
    <button
      type="button" className={`button ${primary ? "solid" : "plain"} copy`} data-done={note === t.copied || undefined}
      disabled={!!blocked} aria-describedby={blocked}
      onClick={() => navigator.clipboard.writeText(value).then(() => setNote(t.copied), () => setNote(t.copyFailed))}
    >
      {/* Both labels share one cell, so the button keeps its width. */}
      <span aria-hidden={!!note}>{label}</span>
      <span role="status">{note}</span>
    </button>
  );
}

/** Time since the run began. Hidden from screen readers, which would read out every second. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [since]);
  return <span className="elapsed" aria-hidden>{clock(Math.max(0, Math.floor((now - since) / 1000)))}</span>;
}

export function Thumb({ id }: { id: string }) {
  const [ok, setOk] = useState(false);
  return (
    // YouTube answers with a 120px grey placeholder when there is no such video.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="thumb" src={`https://i.ytimg.com/vi/${id}/mqdefault.jpg`} alt="" width={320} height={180} data-ok={ok}
      ref={(el) => { if (el?.complete && el.naturalWidth > 120) setOk(true); }}
      onLoad={(e) => setOk(e.currentTarget.naturalWidth > 120)} onError={() => setOk(false)}
    />
  );
}
