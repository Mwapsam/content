import "server-only";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { WorkflowError } from "./nvidia";

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, which includes the cloud metadata address
  ["168.63.129.16", 32], // Azure's own metadata address
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as [string, number][]) blocked.addSubnet(net, bits, "ipv4");
// Parts of the public IPv6 range that are reserved or can carry a private IPv4 address inside.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as [string, number][]) blocked.addSubnet(net, bits, "ipv6");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  // Everything outside 2000::/3 is local, mapped, translated or reserved.
  return family === 6 && publicV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

/** The link rules. Names are checked again when they are resolved, in safeLookup. */
export function checkUrl(link: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(link, base);
  } catch {
    throw new WorkflowError("badlink", "not a URL");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.port || url.username || url.password) throw new WorkflowError("badlink", "only plain https links");
  if (isIP(host) && !isPublicAddress(host)) throw new WorkflowError("badlink", "not a public address");
  return url;
}

/** Runs as part of connecting, so the address that is checked is the address that is used. */
export const safeLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (err, found) => {
    const list = found as LookupAddress[] | undefined;
    if (err || !list?.length) return done(err ?? new Error("no address"), "", 4);
    if (!list.every((a) => isPublicAddress(a.address))) return done(new WorkflowError("badlink", "not a public address"), "", 4);
    if (options.all) (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    else done(null, list[0].address, list[0].family);
  });
};

export type Get = (url: URL, signal: AbortSignal) => Promise<IncomingMessage>;

// A slow connection needs longer than the default quarter second per address.
const connection = { lookup: safeLookup, agent: false as const, autoSelectFamilyAttemptTimeout: 2_500 };

const get: Get = (url, signal) =>
  new Promise((resolve, reject) => {
    const req = request(url, {
      ...connection, signal,
      headers: { Accept: "audio/mpeg, */*;q=0.1", "Accept-Encoding": "identity", "User-Agent": "Mozilla/5.0 (compatible; audio download)" },
    }, resolve);
    req.setTimeout(30_000, () => req.destroy(new Error("no data for 30 seconds")));
    req.on("error", reject);
    req.end();
  });

async function once(link: string, maxBytes: number, signal: AbortSignal, fetchOne: Get): Promise<Uint8Array> {
  let url = checkUrl(link);
  for (let hop = 0; hop <= 10; hop++) {
    const res = await fetchOne(url, signal);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      url = checkUrl(res.headers.location, url.href); // Every redirect faces the same rules as the first link.
      continue;
    }
    if (status !== 200) {
      res.destroy();
      throw new WorkflowError("audiofetch", `status ${status}`);
    }
    if (Number(res.headers["content-length"]) > maxBytes) {
      res.destroy();
      throw new WorkflowError("audiobig");
    }
    // The header can be missing or wrong, so count what really arrives.
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > maxBytes) {
        res.destroy();
        throw new WorkflowError("audiobig");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }
  throw new WorkflowError("audiofetch", "too many redirects");
}

/** Downloads a public https link, trying again when the connection drops. */
export async function download(link: string, maxBytes: number, signal: AbortSignal, fetchOne: Get = get): Promise<Uint8Array> {
  for (let n = 1; ; n++) {
    try {
      return await once(link, maxBytes, signal, fetchOne);
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof WorkflowError) throw e;
      console.warn(`[network] audio download: ${(e as { code?: string }).code ?? e}, attempt ${n} of 3`);
      if (n === 3) throw new WorkflowError("audiofetch", String(e));
    }
  }
}
