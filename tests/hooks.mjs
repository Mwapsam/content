import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
const root = pathToFileURL(process.cwd() + "/").href;
registerHooks({ resolve(s, c, next) {
  if (s === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
  if (s.startsWith("@/")) s = root + s.slice(2);
  if (s.startsWith(".") || s.startsWith("file:")) {
    const u = new URL(s, c.parentURL).href;
    for (const x of [".ts", "/index.ts"]) if (!/\.\w+$/.test(u) && existsSync(fileURLToPath(u + x))) return next(u + x, c);
  }
  return next(s, c);
}});
