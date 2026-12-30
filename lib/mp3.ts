export type Part = { from: number; to: number; seconds: number };

const RATES = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]];
const V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/** Length and playing time of the MPEG Layer III frame at i, or null when there is none. */
function frameAt(b: Uint8Array, i: number) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[i + 1] >> 3) & 3;
  const layer = (b[i + 1] >> 1) & 3;
  const rate = RATES[version]?.[(b[i + 2] >> 2) & 3];
  const kbps = (version === 3 ? V1 : V2)[b[i + 2] >> 4];
  if (layer !== 1 || !rate || !kbps) return null;
  const samples = version === 3 ? 1152 : 576;
  return { length: Math.floor((samples * kbps * 125) / rate) + ((b[i + 2] >> 1) & 1), seconds: samples / rate };
}

/** Size of the ID3 tag at i. Podcast hosts that insert ads can leave tags in the middle of a file. */
function tagAt(b: Uint8Array, i: number): number {
  if (b[i] !== 0x49 || b[i + 1] !== 0x44 || b[i + 2] !== 0x33 || i + 10 > b.length) return 0;
  const s = b.subarray(i + 6, i + 10);
  if (s.some((x) => x > 127)) return 0;
  return 10 + ((s[0] << 21) | (s[1] << 14) | (s[2] << 7) | s[3]) + (b[i + 5] & 0x10 ? 10 : 0);
}

/**
 * Walks every frame, which proves the file is MP3 and gives its true length, and cuts it between frames.
 * Returns null when the content is not MP3, whatever it is called.
 */
export function readMp3(b: Uint8Array, maxSeconds: number, maxBytes: number): { seconds: number; parts: Part[] } | null {
  const parts: Part[] = [];
  let seconds = 0;
  let frames = 0;
  let audio = 0;
  let tags = 0;
  let inSync = false;
  for (let i = 0; i < b.length; ) {
    const tag = tagAt(b, i);
    if (tag) {
      tags += Math.min(tag, b.length - i);
      i += tag;
      continue;
    }
    const f = frameAt(b, i);
    const end = f ? i + f.length : 0;
    // Two bytes can look like a header by chance, so a first frame has to lead to a second.
    if (!f || end > b.length || (!inSync && !frameAt(b, end))) {
      inSync = false;
      i++;
      continue;
    }
    inSync = true;
    const part = parts.at(-1);
    if (!part || seconds - part.seconds >= maxSeconds || end - part.from > maxBytes) parts.push({ from: i, to: end, seconds });
    else part.to = end;
    seconds += f.seconds;
    audio += f.length;
    frames++;
    i = end;
  }
  return frames >= 20 && audio >= (b.length - tags) * 0.8 ? { seconds, parts } : null;
}
