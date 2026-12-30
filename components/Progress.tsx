import type { T } from "@/lib/text";
import type { Stage } from "@/lib/types";
import { Elapsed, Thumb } from "./ui";

type Props = { t: T; stage: Stage; pasted: boolean; since: number; videoId: string; onStop: () => void };

export function Progress({ t, stage, pasted, since, videoId, onStop }: Props) {
  const steps = [...(pasted ? [] : [stage === "listening" ? { id: "listening", label: t.listening } : { id: "fetching", label: t.fetching }]), { id: "drafting", label: t.drafting }, { id: "checking", label: t.stepCheck }];
  const at = steps.findIndex((s) => s.id === stage);
  return (
    <main className="progress">
      <Thumb id={videoId} />
      <h1 role="status">{t[stage]}</h1>
      <Elapsed since={since} />
      <ol>
        {steps.map((s, i) => (
          <li key={s.id} data-state={i < at ? "done" : i === at ? "now" : "next"} aria-current={i === at ? "step" : undefined}>{s.label}</li>
        ))}
      </ol>
      <p className="hint">{stage === "listening" ? t.listenNote : t.waitNote}</p>
      <button type="button" className="button plain" onClick={onStop}>{t.stop}</button>
    </main>
  );
}
