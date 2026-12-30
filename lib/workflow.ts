import "server-only";
import { z } from "zod";
import { getClient, type Client } from "@/clients";
import { completeJson, WorkflowError } from "./nvidia";
import { wait } from "./retry";
import { checkPrompt, draftPrompt, notesPrompt } from "./prompts";
import { verifyClaims } from "./transcript";
import { claimsSchema, DraftSchema, NotesSchema, VIEW_GAP, type CheckInput, type Draft, type Event, type Input, type RawClaim, type Result } from "./types";
import { getMaterial, type Material } from "./youtube";

type Emit = (event: Event) => void;

/** Sections per check request. */
const GROUP = 2;

const codeOf = (e: unknown) => (e instanceof WorkflowError ? e.code : "upstream");

function toResult(model: string, draft: Draft, claims: RawClaim[] | undefined, input: Input, material: Material): Result {
  // The conclusion is where a personal view fits best. The page will not copy the post while this line is there.
  const sections = input.view ? draft.sections : draft.sections.map((s, i, all) => (i === all.length - 1 ? { ...s, body: `${VIEW_GAP[input.language]}\n\n${s.body}` } : s));
  return {
    model,
    language: input.language,
    source: material.source,
    draft: { ...draft, sections, tags: draft.tags.map((t) => t.replace(/#/g, "").trim()).filter(Boolean) },
    pick: 0,
    claims: verifyClaims(claims ?? [], material.transcript),
    checked: !!claims,
  };
}

const configuredModels = () =>
  (process.env.NVIDIA_MODELS || "nvidia/nemotron-3.5-super-vl-120b-a12b").split(",").map((m) => m.trim()).filter(Boolean);

async function checkClaims(
  model: string, draft: Pick<Draft, "intro" | "sections">, input: Pick<Input, "language" | "view">, material: Material, signal: AbortSignal, only?: number[],
): Promise<RawClaim[]> {
  const schema = claimsSchema(draft.sections.length);
  const checker = process.env.NVIDIA_CHECK_MODEL || model;
  // Thinking mode is off: it can spend minutes on two sections. The prompt asks for a reason with each claim instead.
  // Short replies finish sooner and are less likely to be cut off than one long one, so check a few sections at a time.
  const numbers = Array.from({ length: draft.sections.length + 1 }, (_, n) => n).filter((n) => !only || only.includes(n));
  const groups = Array.from({ length: Math.ceil(numbers.length / GROUP) }, (_, g) => numbers.slice(g * GROUP, (g + 1) * GROUP));
  const stop = new AbortController();
  const either = AbortSignal.any([signal, stop.signal]);

  const checkGroup = async (sections: number[]) => {
    for (let n = 1; ; n++) {
      try {
        const { claims } = await completeJson(checker, checkPrompt(draft, input, material, sections), schema, { thinking: false, signal: either });
        return claims.filter((c) => sections.includes(c.section));
      } catch (e) {
        either.throwIfAborted();
        const lasting = e instanceof WorkflowError && e.code !== "busy" && e.code !== "upstream";
        if (lasting || n === 3) throw e;
        console.warn(`[check] sections ${sections.join()}: attempt ${n} of 3 failed: ${String(e).slice(0, 200)}`);
        await wait(n * 10_000, either);
      }
    }
  };
  try {
    return (await Promise.all(groups.map(checkGroup))).flat();
  } catch (e) {
    stop.abort(); // Without every section there is no check, so the rest need not go on.
    throw e;
  }
}

export async function runCheck(input: CheckInput, emit: Emit, signal: AbortSignal) {
  // Posts saved before transcripts were kept have none, so ask YouTube again.
  const material = input.transcript ? { transcript: input.transcript, source: input.source } : await getMaterial(input, signal);
  if (!input.transcript) emit({ type: "material", transcript: material.transcript });
  // The browser names the model that wrote the post. Only a configured one may be used.
  const models = configuredModels();
  const model = models.includes(input.model) ? input.model : models[0];
  const claims = await checkClaims(model, input.draft, input, material, signal, input.only);
  emit({ type: "checked", claims: verifyClaims(claims, material.transcript) });
}

export async function runWorkflow(input: Input, emit: Emit, signal: AbortSignal) {
  const client = getClient(input.clientId);
  if (!client) throw new WorkflowError("config", "unknown client");

  if (!input.transcript) emit({ type: "stage", index: 0, stage: "fetching" });
  const material = await getMaterial(input, signal, () => emit({ type: "stage", index: 0, stage: "listening" }));
  if (!input.transcript) emit({ type: "material", transcript: material.transcript, heard: material.source.heard });
  if (process.env.N8N_WEBHOOK_URL) return runN8n(client, input, material, emit, signal);

  const models = configuredModels();
  emit({ type: "start", count: models.length });

  await Promise.all(
    models.map(async (model, index) => {
      try {
        emit({ type: "stage", index, stage: "drafting" });
        const notes = await completeJson(model, notesPrompt(material), NotesSchema, { thinking: false, signal }).catch((e) => {
          signal.throwIfAborted();
          // Drafting would fail the same way, so say so now. Notes that are only malformed can be done without.
          if (!(e instanceof WorkflowError) || e.code !== "format") throw e;
          return undefined;
        });
        const draft = await completeJson(model, draftPrompt(client, input, material, notes), DraftSchema, { thinking: false, signal });

        emit({ type: "draft", index, result: toResult(model, draft, undefined, input, material) });
      } catch (e) {
        console.error(`[draft] ${model}:`, e);
        emit({ type: "failed", index, code: codeOf(e) });
      }
    }),
  );
}

const N8nReply = z.object({
  drafts: z
    .array(
      z
        .object({ model: z.string(), draft: DraftSchema, claims: claimsSchema(8).shape.claims.optional() })
        .refine((d) => (d.claims ?? []).every((c) => c.section <= d.draft.sections.length), "claim for a missing section"),
    )
    .min(1).max(4),
});

/** n8n gets the input, the transcript and the finished drafting prompt, and replies with the drafts. */
async function runN8n(client: Client, input: Input, material: Material, emit: Emit, signal: AbortSignal) {
  emit({ type: "start", count: 1 });
  emit({ type: "stage", index: 0, stage: "drafting" });
  const res = await fetch(process.env.N8N_WEBHOOK_URL!, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Webhook-Secret": process.env.N8N_WEBHOOK_SECRET ?? "" },
    body: JSON.stringify({
      input: { ...input, transcript: material.transcript },
      source: material.source,
      prompt: draftPrompt(client, input, material),
    }),
    signal,
  });
  if (!res.ok) throw new WorkflowError("upstream", `n8n ${res.status}`);
  const reply = N8nReply.safeParse(await res.json().catch(() => null));
  if (!reply.success) throw new WorkflowError("format", reply.error.message);
  emit({ type: "start", count: reply.data.drafts.length });
  reply.data.drafts.forEach(({ model, draft, claims }, index) =>
    emit({ type: "result", index, result: toResult(model, draft, claims, input, material) }),
  );
}
