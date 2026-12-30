import "server-only";
import {
  fetchTranscript,
  YoutubeTranscriptDisabledError,
  YoutubeTranscriptNotAvailableError,
  YoutubeTranscriptVideoUnavailableError,
  type FetchParams,
} from "youtube-transcript-plus";
import { hasGemini, hearVideo } from "./gemini";
import { WorkflowError } from "./nvidia";
import { fetchRetry } from "./retry";
import { formatSegments } from "./transcript";
export { formatSegments };
import { TRANSCRIPT_MAX, youtubeId, type Input, type Prep, type Source } from "./types";

type Track = { languageCode?: string; kind?: string };
export type Material = { transcript: string; source: Source; prep?: Prep };

const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const base = (code?: string) => code?.split("-")[0];

type AudioTrack = { audioTrackId?: string };
/** The language people really speak in the video. YouTube dubs videos by itself, and marks the original sound with ".4" (a dub ends in ".10"). */
export function spokenLanguage(audio: AudioTrack[] = [], usual?: number): string | undefined {
  const original = audio.find((a) => a.audioTrackId?.endsWith(".4")) ?? (usual === undefined ? undefined : audio[usual]);
  return base(original?.audioTrackId?.split(".")[0]);
}

/**
 * Translated captions can be listed first. Automatic captions show which language is spoken, so start from those.
 * A dubbed video has automatic captions for every dub, so there the original language decides.
 */
export function bestTrack<T extends Track>(tracks: T[], spoken?: string): T | undefined {
  const autos = tracks.filter((t) => t.kind === "asr");
  const auto = autos.find((t) => base(t.languageCode) === spoken) ?? (autos.length > 1 ? autos.find((t) => base(t.languageCode) === "en") : undefined) ?? autos[0];
  if (auto) return tracks.find((t) => t.kind !== "asr" && base(t.languageCode) === base(auto.languageCode)) ?? auto;
  return tracks.find((t) => base(t.languageCode) === "en") ?? tracks[0];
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
      list.captionTracks = [bestTrack(list.captionTracks, spokenLanguage(list.audioTracks, list.defaultAudioTrackIndex))];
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

/** The description often spells the names right. Nice to have, so a failure is not an error. */
export async function describeVideo(url: string, signal: AbortSignal): Promise<string> {
  try {
    const res = await fetch(watchUrl(youtubeId(url)!), { signal: AbortSignal.any([signal, AbortSignal.timeout(6_000)]), headers: { "Accept-Language": "en" } });
    const found = (await res.text()).match(/"shortDescription":("(?:[^"\\]|\\.)*")/);
    return found ? String(JSON.parse(found[1])).slice(0, 3000) : "";
  } catch {
    signal.throwIfAborted();
    return "";
  }
}

/** Problems with reaching YouTube or its captions, which Gemini does not have. */
const GEMINI_CAN_HELP = ["blocked", "nocaptions", "network"];

/** Pasted text always wins. Then YouTube's captions. Then, with a GEMINI_API_KEY and onListen, a transcript by Gemini. */
export async function getMaterial(input: Input, signal: AbortSignal, onListen?: () => void): Promise<Material> {
  const id = youtubeId(input.videoUrl)!;
  if (input.transcript) return { transcript: input.transcript, source: await lookUp(id, signal) };
  const material = await fetchCaptions(id, signal).catch(async (e): Promise<Material> => {
    if (!onListen || !hasGemini() || !(e instanceof WorkflowError) || !GEMINI_CAN_HELP.includes(e.code)) throw e;
    // On a public site, strangers could use up the quota.
    if (process.env.VERCEL && !process.env.SITE_PASSWORD) throw new WorkflowError("noprotect");
    console.warn(`[youtube] ${e.code}, asking Gemini instead`);
    onListen();
    const [source, { transcript, until }] = await Promise.all([lookUp(id, signal), hearVideo(watchUrl(id), signal)]);
    return { transcript, source: { ...source, heard: { by: "gemini", until } } };
  });
  if (material.transcript.length > TRANSCRIPT_MAX) throw new WorkflowError("toolong");
  if (material.transcript.length < 200) throw new WorkflowError("nocaptions", "captions are nearly empty");
  return material;
}
