// Real conversation with each agent: file, approved command, refused command, interruption, resume. Uses your own plans.
// Usage, isolated test instance running with --remote-debugging-port=9226: node scripts/chat-smoke.mjs <project id> [agent,agent]
const [project, only = "claude,codex,antigravity"] = process.argv.slice(2);
const MODELS = { claude: "haiku", codex: "gpt-5.6-luna", antigravity: "gemini-helium" };
const targets = await (await fetch("http://127.0.0.1:9226/json")).json();
const ws = new WebSocket(targets.find((t) => t.type === "page" && !t.url.endsWith("#widget")).webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let n = 0; const pending = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); pending.delete(d.id); });
const invoke = async (cmd, args) => {
  const expression = `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`;
  const { result } = await new Promise((r) => { pending.set(++n, r); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.value ?? result.exceptionDetails.text);
  return result.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function check(agent) {
  const seen = [];
  const expect = (what, ok) => { seen.push(`${ok ? "ok  " : "FAIL"} ${agent}: ${what}`); if (!ok) process.exitCode = 1; };
  const get = () => invoke("get_conversation", { id });
  const settled = async () => { await sleep(500); for (let i = 0; i < 300; i++) { const d = await get(); if (d.conversation.state !== "working") return d; await sleep(300); } throw new Error("still working after 90 s"); };
  const say = (text) => invoke("send_message", { id, text, files: [] });
  const reply = (d, allow) => invoke("answer_ask", { id, ask: d.asks[0].id, answer: { allow } });
  const id = await invoke("create_conversation", { new: { project_id: Number(project), agent, model: MODELS[agent], effort: "low", mode: "edits", branch: null, files: [], text: `Do exactly this, one step at a time. 1) Create the file ${agent}.txt containing the single line: hello. 2) Run the shell command: touch ${agent}_cmd.txt . 3) Reply with the single word FINISHED.` } });
  try {
    let d = await settled();
    expect("the file is written without asking", d.entries.some((e) => e.data.act === "edit" && e.data.status === "done"));
    expect("the command asks first", d.asks[0]?.act === "command");
    await reply(d, true); d = await settled();
    expect("the turn ends", d.conversation.state === "idle" && d.entries.findLast((e) => e.kind === "text")?.data.text?.includes("FINISHED"));
    await say(`Run the shell command: touch ${agent}_refused.txt`); d = await settled();
    await reply(d, false); d = await settled();
    expect("a refused command does not run", d.entries.some((e) => e.data.title?.includes("_refused") && e.data.status === "failed"));
    const before = d.entries.length;
    await say("Without any tool, write a 900 word story about a lighthouse.");
    for (let i = 0; i < 150 && !(await get()).entries.slice(before + 1).some((e) => e.kind === "text"); i++) await sleep(200);
    await invoke("interrupt_conversation", { id }); d = await settled();
    expect("it can be interrupted", d.conversation.state === "idle" && d.entries.some((e) => e.data.code === "interrupted"));
    await invoke("update_conversation", { id, patch: { effort: "medium" } }); await sleep(2500); // restarts the process
    await say("What file did you create first? Answer with its name only."); d = await settled();
    expect("it remembers after a restart", d.entries.findLast((e) => e.kind === "text")?.data.text?.includes(`${agent}.txt`));
  } catch (e) { expect(String(e), false); }
  return seen;
}
for (const lines of await Promise.all(only.split(",").map(check))) console.log(lines.join("\n"));
ws.close();
