// A stand-in for NVIDIA's API so you can try the app without a key. The replies are canned.
import http from "node:http";
const en = {
  titles: ["Sample title one", "Sample title two", "Sample title three"],
  description: "A sample search description.",
  intro: "This is sample text, so you can see the layout.\n\nAlex says **a small team** can build a great product.",
  sections: [1, 2, 3, 4].map((n) => ({ heading: `Sample heading ${n}`, body: `This is sample section ${n}, not a real draft.\n\n- First point\n- Second point` })),
  tags: ["sample", "#small teams"],
};
const zh = {
  titles: ["示例标题一", "示例标题二", "示例标题三"],
  description: "这是示例摘要。",
  intro: "这是示例文字，用来查看版面效果。\n\nAlex 说，**小团队**也能做出好产品。",
  sections: [1, 2, 3, 4].map((n) => ({ heading: `示例小标题 ${n}`, body: `这是第 ${n} 段示例内容，不是真实草稿。\n\n- 第一点\n- 第二点` })),
  tags: ["示例", "#AI 创业"],
};
const claims = { claims: [
  { section: 0, claim: "Alex: a small team can build a great product", supported: true, quote: "a small team can build a great product" },
  { section: 2, claim: "An example of an invented quote", supported: true, quote: "this sentence was never said by anyone" },
  { section: 4, claim: "Revenue grew 90%", supported: false, quote: "" },
] };
http.createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  if (body.model === "limited") { res.writeHead(429); return res.end("rate limited"); }
  const first = body.messages.length === 1;
  const content = body.messages[0].content;
  const audio = Array.isArray(content);
  const check = !audio && content.startsWith("You check");
  const draft = content.includes("LANGUAGE: English") ? en : zh;
  const notes = !audio && content.startsWith("Read this video transcript");
  let out = notes ? "{}" : check ? "<think>{ hmm }</think>\n" + JSON.stringify(claims) : "```json\n" + JSON.stringify(draft) + "\n```";
  if (audio) out = "Alex says a small team can build a great product today." + " More talk about products and teams.".repeat(6);
  if (body.model === "flaky" && first && !check && !notes) out = '{"titles": ["cut o';
  if (body.model === "nocheck" && check) out = "sorry";
  await new Promise((r) => setTimeout(r, check ? 4000 : 1500)); // Long enough to see each stage.
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const bytes = [...out];
  for (let i = 0; i < bytes.length; i += 40) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: bytes.slice(i, i + 40).join("") } }] })}\n\n`);
    await new Promise((r) => setTimeout(r, 25));
  }
  res.end("data: [DONE]\n\n");
}).listen(4010, () => console.log("Mock NVIDIA on http://localhost:4010/v1"));
