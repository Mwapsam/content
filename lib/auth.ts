import { createHash, timingSafeEqual } from "node:crypto";

const hash = (s: string) => createHash("sha256").update(s).digest();

/** True when no SITE_PASSWORD is set, or the browser sent it. Any user name is accepted. */
export function hasPassword(headers: Headers): boolean {
  const password = process.env.SITE_PASSWORD;
  if (!password) return true;
  const [scheme, value = ""] = (headers.get("authorization") ?? "").split(" ");
  if (scheme.toLowerCase() !== "basic") return false;
  const pair = Buffer.from(value, "base64").toString("utf8");
  return pair.includes(":") && timingSafeEqual(hash(pair.slice(pair.indexOf(":") + 1)), hash(password));
}
