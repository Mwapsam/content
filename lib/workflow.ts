import "server-only";
import { z } from "zod";
import { getClient, type Client } from "@/clients";
import { completeJson, WorkflowError } from "./nvidia";
import { checkPrompt, draftPrompt } from "./prompts";
import { verifyClaims } from "./transcript";
import { claimsSchema, DraftSchema, type CheckInput, type Draft, type Event, type Input, type RawClaim, type Result } from "./types";
import { getMaterial, type Material } from "./youtube";

type Emit = (event: Event) => void;

const codeOf = (e: unknown) => (e instanceof WorkflowError ? e.code : "upstream");

function toResult(model: string, draft: Draft, claims: RawClaim[] | undefined, input: Input, material: Material): Result {
  return {
    model,
    language: input.language,
    source: material.source,
    draft: { ...draft, tags: draft.tags.map((t) => t.replace(/#/g, "").trim()).filter(Boolean) },
    pick: 0,
    claims: verifyClaims(claims ?? [], material.transcript),
    checked: !!claims,
  };
}

const configuredModels = () =>
  (process.env.NVIDIA_MODELS || "nvidia/nemotron-3.5-super-vl-120b-a12b").split(",").map((m) => m.trim()).filter(Boolean);

async function checkClaims(
  model: string, draft: Pick<Draft, "intro" | "sections">, input: Pick<Input, "language" | "view">, material: Material, signal: AbortSignal,
): Promise<RawClaim[]> {
  const schema = claimsSchema(draft.sections.length);
  const checker = process.env.NVIDIA_CHECK_MODEL || model;
  return (await completeJson(checker, checkPrompt(draft, input, material), schema, { thinking: true, signal })).claims;
}

export async function runCheck(input: CheckInput, emit: Emit, signal: AbortSignal) {
  // Posts saved before transcripts were kept have none, so ask YouTube again.
  const material = input.transcript ? { transcript: input.transcript, source: input.source } : await getMaterial(input, signal);
  if (!input.transcript) emit({ type: "material", transcript: material.transcript });
  // The browser names the model that wrote the post. Only a configured one may be used.
  const models = configuredModels();
  const model = models.includes(input.model) ? input.model : models[0];
  const claims = await checkClaims(model, input.draft, input, material, signal);
  emit({ type: "checked", claims: verifyClaims(claims, material.transcript) });
}

export async function runWorkflow(input: Input, emit: Emit, signal: AbortSignal) {
  const client = getClient(input.clientId);
  if (!client) throw new WorkflowError("config", "unknown client");

  if (!input.transcript) emit({ type: "stage", index: 0, stage: "fetching" });
  const material = await getMaterial(input, signal);
  if (!input.transcript) emit({ type: "material", transcript: material.transcript });
  if (process.env.N8N_WEBHOOK_URL) return runN8n(client, input, material, emit, signal);

  const models = configuredModels();
  emit({ type: "start", count: models.length });

  await Promise.all(
    models.map(async (model, index) => {
      try {
        emit({ type: "stage", index, stage: "drafting" });
        const draft = await completeJson(model, draftPrompt(client, input, material), DraftSchema, { thinking: false, signal });

        emit({ type: "draft", index, result: toResult(model, draft, undefined, input, material) });
        let claims: RawClaim[] | undefined;
        try {
          claims = await checkClaims(model, draft, input, material, signal);
        } catch (e) {
          console.error(`[check] ${model}:`, e); // Keep the draft; the page says it was not checked.
        }
        emit({ type: "result", index, result: toResult(model, draft, claims, input, material) });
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
