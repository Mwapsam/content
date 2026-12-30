import "server-only";
import {
  fetchTranscript,
  YoutubeTranscriptDisabledError,
  YoutubeTranscriptNotAvailableError,
  YoutubeTranscriptVideoUnavailableError,
  type FetchParams,
  type TranscriptSegment,
} from "youtube-transcript-plus";
import { WorkflowError } from "./nvidia";
import { fetchRetry } from "./retry";
import { decodeEntities } from "./transcript";
import { TRANSCRIPT_MAX, youtubeId, type Input, type Source } from "./types";

type Track = { languageCode?: string; kind?: string };
export type Material = { transcript: string; source: Source };

const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const base = (code?: string) => code?.split("-")[0];

/** Translated captions can be listed first. Automatic captions show which language is spoken, so start from those. */
export function bestTrack<T extends Track>(tracks: T[]): T | undefined {
  const auto = tracks.find((t) => t.kind === "asr");
  if (auto) return tracks.find((t) => t.kind !== "asr" && base(t.languageCode) === base(auto.languageCode)) ?? auto;
  return tracks.find((t) => base(t.languageCode) === "en") ?? tracks[0];
}

/** One "[m:ss] text" line per caption, which is what indexTranscript() reads. */
export function formatSegments(segments: Pick<TranscriptSegment, "text" | "offset">[]): string {
  return segments
    .map(({ text, offset }) => {
      const s = Math.floor(offset);
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
      return { stamp: `${h ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`, text: decodeEntities(text).replace(/\s+/g, " ").trim() };
    })
    .filter((l) => l.text)
    .map((l) => `[${l.stamp}] ${l.text}`)
    .join("\n");
}

async function fetchCaptions(id: string, signal: AbortSignal): Promise<Material> {
  // The library reports several different problems as "not available", so note what YouTube really said.
  let refused = false;
  let hasTracks = false;
  let playability: string | undefined;

  const limited = AbortSignal.any([signal, AbortSignal.timeout(75_000)]);
  const get = async ({ url, lang, userAgent, method, body, headers }: FetchParams) => {
    const res = await fetchRetry(url, {
      method, body, signal: limited,
      headers: { ...(userAgent && { "User-Agent": userAgent }), ...(lang && { "Accept-Language": lang }), ...headers },
    });
    refused = !res.ok && res.status !== 404;
    return res;
  };
  const player = async (params: FetchParams) => {
    const res = await get(params);
    if (!res.ok) return res;
    const data = await res.json();
    playability = data?.playabilityStatus?.status;
    const list = data?.captions?.playerCaptionsTracklistRenderer;
    if (Array.isArray(list?.captionTracks) && list.captionTracks.length) {
      hasTracks = true;
      list.captionTracks = [bestTrack(list.captionTracks)];
    }
    return Response.json(data);
  };

  try {
    const { segments, videoDetails } = await fetchTranscript(id, {
      videoDetails: true, retries: 1, signal: limited,
      videoFetch: get, playerFetch: player, transcriptFetch: get,
    });
    return {
      transcript: formatSegments(segments),
      source: { title: videoDetails.title, channel: videoDetails.author, url: watchUrl(id) },
    };
  } catch (e) {
    signal.throwIfAborted();
    const detail = e instanceof Error ? e.message : String(e);
    // fetch throws a TypeError when it cannot connect or the connection drops.
    if (e instanceof TypeError || limited.aborted) throw new WorkflowError("network", detail);
    const missing = e instanceof YoutubeTranscriptDisabledError || e instanceof YoutubeTranscriptNotAvailableError;
    // Captions are listed but came back empty: YouTube is withholding them from this server.
    if (refused || (missing && hasTracks)) throw new WorkflowError("blocked", detail);
    if (e instanceof YoutubeTranscriptVideoUnavailableError) throw new WorkflowError("unavailable", detail);
    if (missing) throw new WorkflowError(playability && playability !== "OK" ? "unavailable" : "nocaptions", detail);
    throw new WorkflowError("blocked", detail);
  }
}

/** Title and channel for a pasted transcript. Nice to have, so a failure is not an error. */
async function lookUp(id: string, signal: AbortSignal): Promise<Source> {
  const source: Source = { title: "", channel: "", url: watchUrl(id) };
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(source.url)}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    if (!res.ok) return source;
    const data = await res.json();
    return { ...source, title: String(data.title ?? ""), channel: String(data.author_name ?? "") };
  } catch {
    signal.throwIfAborted();
    return source;
  }
}

/** Pasted text always wins. Otherwise the captions come from YouTube. */
export async function getMaterial(input: Input, signal: AbortSignal): Promise<Material> {
  const id = youtubeId(input.videoUrl)!;
  if (input.transcript) return { transcript: input.transcript, source: await lookUp(id, signal) };
  const material = await fetchCaptions(id, signal);
  if (material.transcript.length > TRANSCRIPT_MAX) throw new WorkflowError("toolong");
  if (material.transcript.length < 200) throw new WorkflowError("nocaptions", "captions are nearly empty");
  return material;
}
