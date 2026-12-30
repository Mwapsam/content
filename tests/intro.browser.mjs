// Edits an intro in a real browser, reloads, and checks that the whole paragraph is still there.
// Also checks what the page shows for each kind of claim, and that copying gives the saved text even after the page was rewritten.
// Needs Chrome or Edge, and a finished "npm run build". Uses its own browser profile, so saved posts are not touched.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { postHtml, postMarkdown } from "../lib/markdown.ts";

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
  const claim = (o) => ({ section: 1, claim: "A claim", quote: "a quote", status: "supported", seconds: 5, ...o });
  const checked = { ...post, id: "c", slots: [{ ...post.slots[0], result: { ...post.slots[0].result, checked: true, claims: [
    claim({ claim: "Fine" }), claim({ claim: "San Jose", doubt: "Another name elsewhere" }), claim({ claim: "Host advice", secondhand: true }),
    claim({ claim: "Problem", status: "mismatch", problem: "He says the opposite" }), claim({ claim: "Old", problem: "Saved by an older version" }),
    claim({ claim: "Washington", omitted: "It didn't work out either." }), claim({ claim: "Advice", status: "opinion", quote: "", seconds: null }),
  ] } }] };
  const show = (id, p) => run(`localStorage["studio-post:${id}"] = ${JSON.stringify(JSON.stringify(p))}; localStorage["studio-v2"] = '{"lang":"en","current":"${id}"}'`);
  for (const language of ["en", "zh"]) {
    await show("c", { ...checked, slots: checked.slots.map((s) => ({ ...s, result: { ...s.result, language } })) });
    await open();
    const page = await run(`({
      count: document.querySelector(".button.flag").textContent, notes: [...document.querySelectorAll(".note")].map((n) => n.textContent),
      opinions: [...document.querySelectorAll("details.found")].filter((d) => d.textContent.includes("Advice")).map((d) => d.open),
      meta: document.querySelector('meta[name="google"]')?.content, lang: document.querySelector("article").lang,
      guarded: ["article", ".notes"].every((s) => { const e = document.querySelector(s); return e.getAttribute("translate") === "no" && e.classList.contains("notranslate"); }),
    })`);
    assert.equal(page.count, "5 to check", "doubtful claims count, the opinion does not");
    assert.equal(page.notes.length, 5);
    for (const text of ["Another name elsewhere", "Second-hand quote", "He says the opposite", "Saved by an older version", "It didn't work out either."]) assert(page.notes.some((n) => n.includes(text)), text);
    assert.deepEqual(page.opinions, [false], "opinions are in a closed list of their own");
    assert.deepEqual([page.meta, page.lang, page.guarded], ["notranslate", language === "zh" ? "zh-CN" : "en", true]);

    // What Google Translate does to a page, forced past the notranslate marks.
    await run(`(() => {
      window.copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s) => void window.copied.push(s), write: async (items) => { for (const i of items) for (const t of i.types) window.copied.push(await (await i.getType(t)).text()); } } });
      document.documentElement.classList.add("translated-ltr");
      const walk = document.createTreeWalker(document.querySelector("article"), NodeFilter.SHOW_TEXT), all = [];
      while (walk.nextNode()) if (walk.currentNode.data.trim()) all.push(walk.currentNode);
      for (const t of all) { const f = document.createElement("font"); f.textContent = "TRANSLATED"; t.replaceWith(f); }
      document.querySelectorAll(".copies button").forEach((b) => b.click());
    })()`);
    await sleep(200);
    const { result } = JSON.parse(await run(`localStorage["studio-post:c"]`)).slots[0];
    const copied = await run("window.copied");
    assert(copied.includes(postHtml(result)), "Copy HTML gives the saved text");
    assert(copied.includes(postMarkdown(result)), "Copy Markdown gives the saved text");
    assert(!copied.join().includes("TRANSLATED") && postMarkdown(result).includes(INTRO));
  }
  const named = structuredClone(checked);
  named.slots[0].result.draft.sections[0].body = "GUEST says so.";
  await show("c", named);
  await open();
  assert.deepEqual(await run(`[[...document.querySelectorAll(".copies button")].every((b) => b.disabled), document.querySelector("#copy-blocked")?.textContent.includes("GUEST")]`), [true, true], "a role instead of a name blocks copying");
  console.log("ok: claims, translation guard and copying");
  await show("t", post);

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
