import "server-only";
import { z } from "zod";
import { getClient, type Client } from "@/clients";
import { completeJson, WorkflowError } from "./nvidia";
import { wait } from "./retry";
import { hidesFailure, leftOut, reports, sentencesOf, suggestion, TURNS, whichOne, type Sentence } from "./sentences";
import { toFigures } from "./numbers";
import { nameRoles } from "./roles";
import { alonePrompt, checkPrompt, draftPrompt, meaningPrompt, namesPrompt, notesPrompt, peopleOf, reviewPrompt } from "./prompts";
import { echoes, indexTranscript, passageAt, verifyClaims } from "./transcript";
import { AloneSchema, CheckSchema, claimsSchema, DoubtsSchema, DraftSchema, MeaningSchema, NotesSchema, ReviewSchema, VIEW_GAP, type CheckInput, type Draft, type Event, type Input, type RawClaim, type Result } from "./types";
import { alike, betterName } from "./alike";
import { prepare } from "./prepare";
import { describeVideo, getMaterial, type Material } from "./youtube";

type Emit = (event: Event) => void;

/**
 * When NVIDIA is slow or busy, second looks stop here, so that the first look still reaches the page before the request ends at 285 seconds.
 * Flags that nobody reviewed stay, but a wrong "it" may go unnoticed. That is better than no check at all.
 */
const EXTRAS_MS = 190_000;

/** Sections per check request. */
const GROUP = 2;

const codeOf = (e: unknown) => (e instanceof WorkflowError ? e.code : "upstream");

/** What the writer was asked for and may still have missed: no "GUEST" for a name, and numbers as figures. */
function tidy(draft: Draft, input: Input, material: Material): Draft {
  const named = nameRoles(draft, peopleOf(material), input.language);
  if (input.language !== "en") return named;
  return {
    ...named, titles: named.titles.map(toFigures), description: toFigures(named.description), intro: toFigures(named.intro),
    sections: named.sections.map((s) => ({ heading: toFigures(s.heading), body: toFigures(s.body) })),
  };
}

function toResult(model: string, written: Draft, claims: RawClaim[] | undefined, input: Input, material: Material): Result {
  const draft = tidy(written, input, material);
  // The conclusion is where a personal view fits best. The page will not copy the post while this line is there.
  const sections = input.view ? draft.sections : draft.sections.map((s, i, all) => (i === all.length - 1 ? { ...s, body: `${VIEW_GAP[input.language]}\n\n${s.body}` } : s));
  return {
    model,
    language: input.language,
    source: material.source,
    draft: { ...draft, sections, tags: draft.tags.map((t) => t.replace(/#/g, "").trim()).filter(Boolean) },
    pick: 0,
    claims: verifyClaims(claims ?? [], material.transcript, material.prep),
    checked: !!claims,
  };
}

const configuredModels = () =>
  (process.env.NVIDIA_MODELS || "nvidia/nemotron-3.5-super-vl-120b-a12b").split(",").map((m) => m.trim()).filter(Boolean);

async function checkClaims(
  model: string, draft: Pick<Draft, "intro" | "sections">, input: Pick<Input, "language" | "view">, material: Material, signal: AbortSignal, only?: number[],
  late = AbortSignal.timeout(EXTRAS_MS),
): Promise<RawClaim[]> {
  const checker = process.env.NVIDIA_CHECK_MODEL || model;
  // Thinking mode is off: it can spend minutes on two sections. The prompt asks for a reason with each claim instead.
  // Short replies finish sooner and are less likely to be cut off than one long one, so check a few sections at a time.
  const numbers = Array.from({ length: draft.sections.length + 1 }, (_, n) => n).filter((n) => !only || only.includes(n));
  const groups = Array.from({ length: Math.ceil(numbers.length / GROUP) }, (_, g) => numbers.slice(g * GROUP, (g + 1) * GROUP));
  const stop = new AbortController();
  const either = AbortSignal.any([signal, stop.signal]);
  const extra = AbortSignal.any([either, late]);

  const find = indexTranscript(material.transcript, material.prep);

  const ask = async (sentences: Sentence[], missed?: Map<string, string[]>) => {
    const within = missed ? extra : either;
    for (let n = 1; ; n++) {
      try {
        const { claims } = await completeJson(checker, checkPrompt(draft, input, material, sentences, missed), CheckSchema, { thinking: false, signal: within, temperature: 0.2 });
        return new Map(sentences.map((s) => [s.id, claims.filter((c) => c.at.replace(/[[\]\s]/g, "") === s.id).map(
          ({ at: _, kind, changed, ...c }): RawClaim => ({
            ...c, section: s.section, opinion: kind === "none" || suggestion(c.claim),
            // A host who states a fact about the guest is not passing on anybody's words.
            secondhand: c.secondhand && reports(c.claim),
            problem: c.problem || changed.join("; "),
          }))]));
      } catch (e) {
        within.throwIfAborted();
        const lasting = e instanceof WorkflowError && e.code !== "busy" && e.code !== "upstream";
        if (lasting || n === 3) throw e;
        console.warn(`[check] ${sentences[0].id} to ${sentences.at(-1)!.id}: attempt ${n} of 3 failed: ${String(e).slice(0, 200)}`);
        await wait(n * 10_000, within);
      }
    }
  };
  const checkGroup = async (sections: number[]) => {
    const sentences = sentencesOf(draft, sections);
    if (!sentences.length) return [];
    const found = await ask(sentences);
    // The model sometimes drops a sentence, or only its "he admitted". Ask for those again, then say what is still missing.
    const gaps = () => new Map(sentences.map((s) => [s.id, suggestion(s.text) && found.get(s.id)!.length ? [] : leftOut(s, found.get(s.id)!)] as const).filter(([, words]) => words.length));
    const missed = gaps();
    if (missed.size) {
      const again = await ask(sentences.filter((s) => missed.has(s.id)), missed).catch((e) => {
        either.throwIfAborted();
        console.warn(`[check] could not ask again: ${String(e).slice(0, 200)}`);
        return new Map<string, RawClaim[]>();
      });
      for (const s of sentences) {
        const claims = again.get(s.id);
        if (claims?.length && leftOut(s, claims).length <= missed.get(s.id)!.length) found.set(s.id, claims);
      }
    }
    // The post's own words are no evidence. The reviewer looks for a real passage instead.
    for (const c of [...found.values()].flat()) if (c.quote && !find(c.quote).found && echoes(c.claim, c.quote)) Object.assign(c, { quote: "", supported: false });
    // A true quote can still mislead when the next sentence takes it back.
    const cutShort = new Map<RawClaim, { after: string; post: string }>();
    sentences.forEach((s, i) => {
      const post = sentences.slice(i, i + 3).filter((x) => x.section === s.section).map((x) => x.text).join(" ");
      for (const c of found.get(s.id)!) {
        const { after } = find(c.quote);
        if (c.opinion || !after || !TURNS.test(after)) continue;
        if (hidesFailure(after, post)) c.omitted = after;
        if (c.supported && !c.problem) cutShort.set(c, { after, post });
      }
    });
    // Which claims rest on a real quote but on the wrong "it"? Asked at the same time as the review, about other claims.
    const near = sentences.flatMap((s, i) => {
      const post = sentences.slice(Math.max(0, i - 2), i + 1).filter((x) => x.section === s.section).map((x) => x.text).join(" ");
      return found.get(s.id)!.flatMap((c) => {
        const { seconds } = find(c.quote);
        return c.opinion || !c.supported || c.problem || seconds === null ? [] : [{ c, post, passage: passageAt(material.transcript, material.prep, seconds) }];
      });
    });
    const options = { thinking: false, signal: extra, temperature: 0.2, max_tokens: 6000 };
    const meaning = near.length ? (async () => {
      const { lines } = await completeJson(checker, alonePrompt(near.map(({ c, passage }) => ({ quote: c.quote, passage })), material), AloneSchema, options);
      const items = near.flatMap((x, i) => { const alone = lines.find((l) => l.n === i + 1)?.alone; return alone ? [{ ...x, alone }] : []; });
      if (!items.length) return [];
      const { entries } = await completeJson(checker, meaningPrompt(items.map(({ c, ...x }) => ({ ...x, claim: c.claim })), input, material), MeaningSchema, options);
      return entries.flatMap((e) => { const item = items[e.n - 1]; return item ? [{ ...e, ...item }] : []; });
    })().catch((e) => {
      either.throwIfAborted();
      console.warn(`[check] meaning: ${String(e).slice(0, 200)}`);
      return [];
    }) : null;
    const flagged = [...found.values()].flat().filter((c) => !c.opinion && (!c.supported || c.problem || cutShort.has(c)));
    if (flagged.length) {
      // Without a second look, every flag stays.
      const { verdicts } = await completeJson(checker, reviewPrompt(flagged.map((c) => ({ ...c, ...cutShort.get(c) })), input, material), ReviewSchema, { thinking: false, signal: extra, temperature: 0.2, max_tokens: 6000 }).catch((e) => {
        either.throwIfAborted();
        console.warn(`[check] review: ${String(e).slice(0, 200)}`);
        return { verdicts: [] };
      });
      for (const { n, misleads, why, quote } of verdicts) {
        const c = flagged[n - 1];
        if (!c) continue;
        if (!c.quote && quote && find(quote).found) c.quote = quote;
        if (misleads && cutShort.has(c)) c.omitted = cutShort.get(c)!.after;
        Object.assign(c, misleads ? { supported: false, problem: why || c.problem } : { supported: true, problem: "" });
      }
    }
    for (const { c, alone, video, post, source, credited, same, why } of (await meaning) ?? []) {
      const named = (source.match(/\p{Lu}[\p{L}\d]+/gu) ?? []).some((w) => c.claim.includes(w));
      const which = whichOne(c.claim, alone);
      // A difference has to be one between two names. If the video's line has the post's name too, only the wording differs.
      const differs = !same && why && post && !/^(?:the )?presenter$/i.test(video) && ![video, alone].some((s) => s.toLowerCase().includes(post.toLowerCase().replace(/^the /, "")));
      if (differs) Object.assign(c, { supported: false, problem: [c.problem, why].filter(Boolean).join("; ") });
      // Passing on somebody's words is fine when the post says whose they are.
      else if (credited || named) c.secondhand = false;
      if (which && c.supported) Object.assign(c, { supported: false, problem: `“${which}”?` });
    }
    const still = gaps();
    return sentences.flatMap((s): RawClaim[] => [
      ...found.get(s.id)!,
      ...(still.has(s.id) ? [{ section: s.section, claim: s.text, supported: false, quote: "", skipped: true }] : []),
    ]);
  };
  try {
    const claims = (await Promise.all(groups.map(checkGroup))).flat();
    // The video's own title and channel settle how a name is spelt.
    const known = `${material.source.title} ${material.source.channel}`;
    const names = [...new Set(claims.flatMap((c) => c.names ?? []))].filter((n) => n.length > 1 && !known.includes(n));
    if (!names.length) return claims;
    const { doubts } = await completeJson(checker, namesPrompt(names, input, material), DoubtsSchema, { thinking: false, signal: extra, temperature: 0.2 }).catch((e) => {
      either.throwIfAborted();
      // The page still lists every name to check, so the rest of the check is worth keeping.
      console.warn(`[check] names: ${String(e).slice(0, 200)}`);
      return { doubts: [] };
    });
    // Each doubt is shown once, where the post first uses the name.
    const same = (a: string, b: string) => a.toLowerCase().replace(/\W/g, "") === b.toLowerCase().replace(/\W/g, "");
    for (const { name, wrong, basis, likely, why } of doubts) {
      // A name that was just corrected in the captions is right, whatever the captions say.
      const settled = material.prep?.fixes.some((f) => f.sure && name.includes(f.right));
      const misheard = alike(name, likely) && !material.transcript.includes(name) && material.transcript.includes(likely);
      if (!wrong || !likely || !betterName(name, likely, basis, material.transcript) || settled || misheard || same(name, likely) || likely.includes(name)) continue;
      const first = claims.find((c) => c.names?.includes(name) && c.claim.includes(name));
      if (first) first.doubt = [first.doubt, `${name} → ${likely}? ${why}`].filter(Boolean).join(" ");
    }
    return claims;
  } catch (e) {
    stop.abort(); // Without every section there is no check, so the rest need not go on.
    throw e;
  }
}

/** Without this the post can still be written and checked, only with less to go on. */
async function withPrep(material: Material, url: string, model: string, emit: Emit, signal: AbortSignal): Promise<Material> {
  try {
    const prep = await prepare(model, material, await describeVideo(url, signal), signal);
    emit({ type: "prep", prep });
    return { ...material, prep };
  } catch (e) {
    signal.throwIfAborted();
    console.warn(`[prepare] ${String(e).slice(0, 200)}`);
    return material;
  }
}

export async function runCheck(input: CheckInput, emit: Emit, signal: AbortSignal) {
  const late = AbortSignal.timeout(EXTRAS_MS);
  // Posts saved before transcripts were kept have none, so ask YouTube again.
  let material: Material = input.transcript ? { transcript: input.transcript, source: input.source } : await getMaterial(input, signal);
  if (!input.transcript) emit({ type: "material", transcript: material.transcript });
  // The browser names the model that wrote the post. Only a configured one may be used.
  const models = configuredModels();
  const model = models.includes(input.model) ? input.model : models[0];
  material = input.prep ? { ...material, prep: input.prep } : await withPrep(material, input.videoUrl, process.env.NVIDIA_CHECK_MODEL || model, emit, signal);
  const claims = await checkClaims(model, input.draft, input, material, signal, input.only, late);
  emit({ type: "checked", claims: verifyClaims(claims, material.transcript, material.prep) });
}

export async function runWorkflow(input: Input, emit: Emit, signal: AbortSignal) {
  const client = getClient(input.clientId);
  if (!client) throw new WorkflowError("config", "unknown client");

  if (!input.transcript) emit({ type: "stage", index: 0, stage: "fetching" });
  let material = await getMaterial(input, signal, () => emit({ type: "stage", index: 0, stage: "listening" }));
  if (!input.transcript) emit({ type: "material", transcript: material.transcript, heard: material.source.heard });
  const models = configuredModels();
  if (!input.transcript) emit({ type: "stage", index: 0, stage: "drafting" });
  if (process.env.NVIDIA_API_KEY) material = await withPrep(material, input.videoUrl, models[0], emit, signal);
  if (process.env.N8N_WEBHOOK_URL) return runN8n(client, input, material, emit, signal);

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
