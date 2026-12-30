// Edits an intro in a real browser, reloads, and checks that the whole paragraph is still there.
// Needs Chrome or Edge, and a finished "npm run build". Uses its own browser profile, so saved posts are not touched.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const exe = [
  process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium",
].find((p) => p && existsSync(p));
if (!exe) throw new Error("Chrome not found. Set CHROME_PATH.");

const SITE = 3399, DEBUG = 9399, url = `http://localhost:${SITE}/`;
const profile = mkdtempSync(join(tmpdir(), "intro-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retry = async (f) => { for (let i = 0; ; i++) try { return await f(); } catch (e) { if (i === 80) throw e; await sleep(250); } };

const INTRO = "Sebastian Thrun founded Google X, co-founded Udacity, and helped start the self-driving car project that became Waymo.\n\nThis post walks through his three business opportunities.";
const EDITED = INTRO.replace("three business opportunities", "three opportunities, in healthcare, transportation and AI");
const flat = (s) => s.replace(/\s+/g, " ").trim();
const draft = { titles: ["Title"], description: "Description", intro: INTRO, sections: [1, 2, 3].map((n) => ({ heading: `Heading ${n}`, body: `Body ${n}.` })), tags: [] };
const post = {
  id: "t", at: 1, form: { videoUrl: "https://youtu.be/9jyAYHFLEd0", language: "en", audience: "x", view: "", transcript: "" },
  // Not checked yet, so closing the editor does not start a check and no AI is needed.
  slots: [{ videoId: "9jyAYHFLEd0", original: draft, result: { model: "m", language: "en", source: { title: "", channel: "", url: "" }, draft, pick: 0, claims: [], checked: false } }],
};

const programs = [
  spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(SITE)], { stdio: "ignore" }),
  spawn(exe, ["--headless=new", `--remote-debugging-port=${DEBUG}`, "--no-first-run", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" }),
];
try {
  await retry(() => fetch(url));
  const page = await retry(async () => { const p = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find((x) => x.type === "page"); assert(p); return p; });
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (socket.onopen = r));
  let n = 0;
  const waiting = new Map();
  socket.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); waiting.delete(d.id); };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++n, r); socket.send(JSON.stringify({ id: n, method, params })); });
  const run = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const open = async () => { await send("Page.navigate", { url }); await sleep(300); await retry(async () => assert(await run(`!!document.querySelector(".app[data-loaded]")`))); };
  const shown = async () => flat(await run(`[...document.querySelector(".prose").querySelectorAll("p")].map((p) => p.textContent).join(" ")`));
  const saved = async () => JSON.parse(await run(`localStorage["studio-post:t"]`)).slots[0];

  await open();
  await run(`localStorage.clear(); localStorage["studio-post:t"] = ${JSON.stringify(JSON.stringify(post))}; localStorage["studio-v2"] = '{"lang":"en","current":"t"}'`);
  for (const width of [1360, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 600 });
    await open();
    const before = width === 1360 ? INTRO : EDITED;
    assert.equal(await shown(), flat(before), "the whole intro shows before editing");

    // Edit, as a person would: open, change the text, close.
    await run(`document.querySelector(".pen").click()`);
    await sleep(100);
    assert.equal(await run(`document.querySelector("[data-editing] textarea").value`), before, "the editor holds the whole intro");
    await run(`(() => { const e = document.querySelector("[data-editing] textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(e, ${JSON.stringify(EDITED)}); e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await run(`document.querySelector(".pen").click()`);
    await sleep(100);
    assert.equal(await shown(), flat(EDITED), "the whole intro shows after editing");
    assert.equal((await saved()).result.draft.intro, EDITED, "the whole intro is saved");

    await open();
    assert.equal(await shown(), flat(EDITED), "the whole intro shows after a reload");
    assert.equal((await saved()).result.draft.intro, EDITED, "a reload does not change what is saved");
    assert.deepEqual((await saved()).result.draft.sections, draft.sections, "the other paragraphs are unchanged");
    console.log(`ok: ${width} px wide`);
  }
} finally {
  programs.forEach((p) => p.kill());
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(0);
