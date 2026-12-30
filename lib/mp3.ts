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

/** A silent frame that states the length of the whole file. Left on a part, it makes the part look as long as the file. */
function isInfoFrame(b: Uint8Array, i: number) {
  const v1 = ((b[i + 1] >> 3) & 3) === 3;
  const mono = b[i + 3] >> 6 === 3;
  const word = (at: number) => String.fromCharCode(...b.subarray(at, at + 4));
  return ["Xing", "Info"].includes(word(i + 4 + (v1 ? (mono ? 17 : 32) : mono ? 9 : 17))) || word(i + 36) === "VBRI";
}

/** How loud a frame is, from the gain in its header. Only good for finding the quietest frame nearby. */
function loudness(b: Uint8Array, i: number) {
  const v1 = ((b[i + 1] >> 3) & 3) === 3;
  const mono = b[i + 3] >> 6 === 3;
  const start = (i + 4 + (b[i + 1] & 1 ? 0 : 2)) * 8 + (v1 ? (mono ? 18 : 20) : mono ? 9 : 10);
  const bits = (at: number, n: number) => {
    let x = 0;
    for (let k = at; k < at + n; k++) x = (x << 1) | ((b[k >> 3] >> (7 - (k & 7))) & 1);
    return x;
  };
  return bits(start, 12) ? bits(start + 21, 8) : 0;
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
 * Parts last at most maxSeconds, and end at the quietest moment near that point so that few words are split.
 * Returns null when the content is not MP3, whatever it is called.
 */
export function readMp3(b: Uint8Array, maxSeconds: number): { seconds: number; parts: Part[] } | null {
  const frames: { from: number; to: number; seconds: number; loud: number }[] = [];
  let seconds = 0;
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
    audio += f.length;
    if (!isInfoFrame(b, i)) {
      frames.push({ from: i, to: end, seconds, loud: loudness(b, i) });
      seconds += f.seconds;
    }
    i = end;
  }
  if (frames.length < 20 || audio < (b.length - tags) * 0.8) return null;

  const parts: Part[] = [];
  for (let first = 0; first < frames.length; ) {
    const start = frames[first].seconds;
    let next = frames.length;
    if (seconds - start > maxSeconds) {
      let quietest = Infinity;
      for (let k = first + 4; k < frames.length && frames[k].seconds - start <= maxSeconds; k++) {
        if (frames[k].seconds - start < maxSeconds * 0.85) continue;
        // A few frames together, because a pause between words lasts longer than one.
        let loud = 0;
        for (let n = k - 3; n <= k + 3; n++) loud += frames[Math.min(n, frames.length - 1)].loud;
        if (loud <= quietest) [quietest, next] = [loud, k];
      }
    }
    parts.push({ from: frames[first].from, to: frames[next - 1].to, seconds: start });
    first = next;
  }
  return { seconds, parts };
}
