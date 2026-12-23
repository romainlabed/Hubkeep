// Workspaces end to end: canvas, isolation of AI-made modules, terminal, templates, then a real orchestrator with each agent (uses your own plans).
// Usage, isolated test instance running with --remote-debugging-port=9226: node scripts/workspace-smoke.mjs <project id> [claude,codex,antigravity | none]
const [project, only = "claude,codex,antigravity"] = process.argv.slice(2);
const P = Number(project);
const MODELS = { claude: "haiku", codex: "gpt-5.6-luna", antigravity: "gemini-helium" };
const targets = await (await fetch("http://127.0.0.1:9226/json")).json();
const ws = new WebSocket(targets.find((t) => t.type === "page" && !t.url.endsWith("#widget")).webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let n = 0; const pending = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); pending.delete(d.id); });
const cdp = (method, params = {}) => new Promise((r) => { pending.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expression) => {
  const { result } = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.exception?.value ?? result.exceptionDetails.text);
  return result.result.value;
};
const invoke = (cmd, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await f(); if (v) return v; } throw new Error(`timeout: ${what}`); };
const expect = (what, ok, more = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` ${more}`}`); if (!ok) process.exitCode = 1; };
const mouse = (type, x, y) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
const space = async (id) => (await invoke("list_workspaces", { project: P })).find((w) => w.id === id);

const id = await invoke("create_workspace", { project: P, name: `Smoke ${Date.now() % 10000}`, template: null });
const mod = (module) => invoke("add_module", { workspace: id, module });
const open = async () => {
  await evaluate(`localStorage.setItem("hubkeep.workspace.${P}", "${id}"); localStorage.removeItem("hubkeep.view.${id}"); document.querySelectorAll(".sidebar .nav")[1].click()`);
  await sleep(300);
  await evaluate(`document.querySelectorAll(".sidebar .nav")[2].click()`);
  await until("projects", () => evaluate(`!!document.querySelector(".project-card")`));
  const name = (await invoke("list_projects")).find((p) => p.id === P).name;
  await evaluate(`[...document.querySelectorAll(".project-card")].find((c) => c.textContent.includes(${JSON.stringify(name)})).click()`);
  await until("canvas", () => evaluate(`!!document.querySelector(".canvas")`));
};

try {
  // canvas: a module dragged by its header follows the pointer at any zoom, and stays there
  const note = await mod({ kind: "note", x: 0, y: 0, w: 320, h: 240, config: { text: "secret" } });
  await mod({ kind: "agents", x: 1600, y: 900 });
  await open();
  await sleep(600);
  const at = () => evaluate(`(() => { const m = document.querySelector(".module.kind-note"), r = m.querySelector("header").getBoundingClientRect(), w = new DOMMatrix(getComputedStyle(document.querySelector(".canvas-world")).transform).a; return { x: r.x + 60, y: r.y + r.height / 2, k: w }; })()`);
  const a = await at();
  await mouse("mousePressed", a.x, a.y);
  for (let i = 1; i <= 5; i++) await mouse("mouseMoved", a.x + 30 * i, a.y + 20 * i);
  await mouse("mouseReleased", a.x + 150, a.y + 100);
  await sleep(700);
  const b = await at(), saved = (await space(id)).modules.find((m) => m.id === note);
  expect("a dragged module follows the pointer when zoomed out", a.k < 1 && Math.abs(b.x - a.x - 150) < 9 && Math.abs(b.y - a.y - 100) < 9, JSON.stringify([a, b]));
  expect("its place is saved", Math.abs(saved.x - 150 / a.k) < 9 && Math.abs(saved.y - 100 / a.k) < 9, JSON.stringify(saved));

  // from the left, two together, then a scene that takes them along
  const pull = async (sel, dx, dy, key = 0) => {
    const p = await evaluate(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const send = (type, x, y) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, modifiers: key });
    await send("mousePressed", p.x, p.y);
    for (let i = 1; i <= 5; i++) await send("mouseMoved", p.x + (dx * i) / 5, p.y + (dy * i) / 5);
    await send("mouseReleased", p.x + dx, p.y + dy);
    await sleep(700);
  };
  const all = async () => Object.fromEntries((await space(id)).modules.map((m) => [m.kind, m]));
  const one = await all();
  await pull(`document.querySelector(".module.kind-note > .edge.left")`, -60, 0);
  const two = await all();
  expect("a module is sized from its left", two.note.x < one.note.x && Math.abs(two.note.x + two.note.w - one.note.x - one.note.w) < 2, JSON.stringify([one.note, two.note]));
  for (const k of ["note", "agents"]) await pull(`document.querySelector(".module.kind-${k} > header b")`, 0, 0, 8);
  await pull(`document.querySelector(".picked > .edge.br")`, 60, 40);
  const three = await all();
  expect("two selected modules are sized together", three.note.w > two.note.w && three.agents.w > two.agents.w && three.agents.x > two.agents.x, JSON.stringify([two, three]));
  await evaluate(`dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  const n = three.note;
  await mod({ kind: "scene", title: "Smoke", x: n.x - 24, y: n.y - 60, w: n.w + 48, h: n.h + 84 });
  await until("the scene", () => evaluate(`!!document.querySelector(".scene legend")`));
  await pull(`document.querySelector(".scene legend b")`, 0, 90);
  const four = await all();
  expect("a scene moves with what it holds, and nothing else", Math.abs(four.scene.y - n.y + 60) > 40 && Math.abs(four.note.y - four.scene.y - 60) < 2 && four.agents.y === three.agents.y, JSON.stringify([three, four]));
  // the bar: arrows from one scene to the next, a list that unfolds to choose and to sort
  const now = () => evaluate(`document.querySelector(".scene-now span").textContent`);
  await mod({ kind: "scene", title: "Second", x: 5000, y: 0 });
  await until("both scenes", () => evaluate(`document.querySelectorAll(".scene").length === 2`));
  await evaluate(`document.querySelector(".scene-bar .icon-btn[title*='→']").click()`); await sleep(500);
  const seen1 = await now();
  await evaluate(`document.activeElement.blur(); dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }))`); await sleep(500);
  const seen2 = await now();
  expect("the arrows go from one scene to the next", seen1 !== seen2 && [seen1, seen2].sort().join() === "Second,Smoke", JSON.stringify([seen1, seen2]));
  await evaluate(`document.querySelector(".scene-now").click()`); await sleep(250);
  await pull(`document.querySelectorAll(".grip")[1]`, 0, -34);
  const rows = await evaluate(`[...document.querySelectorAll(".scene-row")].map((r) => r.textContent.trim()).join()`);
  const sorted = (await space(id)).modules.filter((m) => m.kind === "scene").sort((a, b) => a.config.order - b.config.order).map((m) => m.title).join();
  expect("the list is sorted by dragging, and stays so", rows === "Second,Smoke" && sorted === rows, JSON.stringify([rows, sorted]));
  await evaluate(`document.querySelectorAll(".scene-row .menu-item")[1].click()`); await sleep(500);
  expect("choosing a scene goes there and folds the list", (await now()) === "Smoke" && !(await evaluate(`!!document.querySelector(".scene-list")`)));
  await invoke("delete_module", { id: (await space(id)).modules.find((m) => m.title === "Second").id });
  await sleep(300);
  // a new scene goes where it is drawn; the arrow offers one on the zone it drew
  const drawn = async (from) => {
    const p = await evaluate(`(() => { const r = document.querySelector(".canvas").getBoundingClientRect(), m = new DOMMatrix(getComputedStyle(document.querySelector(".canvas-world")).transform); return { left: r.x, top: r.y, x: m.e, y: m.f, k: m.a }; })()`);
    const press = (type, x, y) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const [x, y] = [p.left + from[0], p.top + from[1]];
    await press("mousePressed", x, y);
    for (let i = 1; i <= 4; i++) await press("mouseMoved", x + 75 * i, y + 40 * i);
    await press("mouseReleased", x + 300, y + 160);
    await sleep(400);
    return { x: (from[0] - p.x) / p.k, y: (from[1] - p.y) / p.k, w: 300 / p.k, h: 160 / p.k };
  };
  const named = async (title) => {
    await evaluate(`document.querySelector(".modal input").focus()`);
    await cdp("Input.insertText", { text: title });
    await evaluate(`document.querySelector(".modal .btn.primary").click()`);
    const m = await until("the new scene", async () => (await space(id)).modules.find((m) => m.title === title));
    await invoke("delete_module", { id: m.id });
    return m;
  };
  const close = (m, r) => ["x", "y", "w", "h"].every((k) => Math.abs(m[k] - r[k]) <= 9);
  await evaluate(`document.querySelector(".canvas-zoom .icon-btn:last-child").click()`); // a scene is shown enlarged: what is drawn there would be under the smallest size
  await sleep(500);
  await evaluate(`document.querySelector(".scene-bar button:last-child").click()`);
  await sleep(200);
  await evaluate(`document.querySelectorAll(".menu-item")[1].click()`);
  await sleep(200);
  const r1 = await drawn([60, 60]), s1 = await named("Drawn");
  expect("a new scene goes where it is drawn", close(s1, r1), JSON.stringify([s1, r1]));
  await sleep(700);
  await evaluate(`document.querySelector(".canvas-zoom .icon-btn").click()`);
  const r2 = await drawn([20, 20]);
  const offered = await evaluate(`!!document.querySelector(".picked-bar .btn")`);
  await evaluate(`document.querySelector(".canvas-zoom .icon-btn:nth-child(2)").click(); document.querySelector(".picked-bar .btn").click()`);
  await sleep(300);
  const s2 = await named("Zone");
  // around the modules it met, if any
  expect("the arrow offers a scene on what it selected", offered && s2.w >= 220 && r2.w > 0, JSON.stringify([s2, r2]));
  await sleep(500);
  await evaluate(`document.querySelector(".module.kind-note > header .icon-btn:last-child").click()`);
  await sleep(200);
  expect("removing a written note asks in the app, and cancels", await evaluate(`!!document.querySelector(".asker")`) && !!(await evaluate(`document.querySelector(".asker .btn").click()`), await sleep(300), (await all()).note));

  // a page written by an AI: no app, no network, no way out
  await mod({ kind: "html", x: 400, y: 0, config: { queries: { p: { source: "project" } }, html: `<script>
    const seen = {}, tell = () => parent.postMessage({ smoke: seen }, "*");
    try { parent.document.title; seen.parent = true } catch {}
    fetch("http://127.0.0.1:51234/health", { mode: "no-cors" }).then(() => { seen.network = true }, () => {}).finally(() => { seen.tried = true; tell() });
    try { window.__TAURI_INTERNALS__?.invoke("create_project", { name: "ESCAPED", path: "/tmp/escaped" }).then(() => { seen.app = true; tell() }, () => {}) } catch {}
    hub.onData((d) => { seen.data = d.p[0].name; tell(); setTimeout(() => { location.href = "http://127.0.0.1:51234/health" }, 800) });
  </script>` } });
  await evaluate(`window.__smoke = null; addEventListener("message", (e) => { if (e.data?.smoke) window.__smoke = e.data.smoke })`);
  const seen = await until("the page's report", () => evaluate(`window.__smoke?.data && window.__smoke.tried ? window.__smoke : null`));
  await sleep(2500);
  expect("an AI-made page gets its data", !!seen.data);
  expect("it reaches neither the app nor the network", !seen.parent && !seen.network && !seen.app && !(await invoke("list_projects")).some((p) => p.name === "ESCAPED"), JSON.stringify(seen));

  // terminal: runs, survives the page, and stops with its module
  const term = await mod({ kind: "terminal", x: 0, y: 700, config: { program: "shell" } });
  const screen = async () => Buffer.from((await invoke("open_terminal", { module: term, cols: 90, rows: 24 })).data, "base64").toString();
  await until("the shell", async () => (await screen()).length > 40, 15_000);
  await invoke("write_terminal", { module: term, data: "echo é$((40+2)); sleep 98765\r" });
  expect("a terminal answers", await until("the answer", async () => (await screen()).includes("é42")).catch(() => false));
  await evaluate(`document.querySelectorAll(".sidebar .nav")[0].click()`);
  await sleep(400);
  await open();
  expect("it is still there after leaving the page", await until("the screen", () => evaluate(`document.querySelector(".xterm-rows")?.textContent.includes("é42")`)).catch(() => false));

  // the mouse selects what it points at in a zoomed terminal
  const zoomNow = () => evaluate(`new DOMMatrix(getComputedStyle(document.querySelector(".canvas-world")).transform).a`);
  if (Math.abs((await zoomNow()) - 1) < 0.01) { await evaluate(`document.querySelectorAll(".canvas-zoom .icon-btn")[2].click()`); await sleep(500); }
  const line = await evaluate(`(() => { const row = [...document.querySelectorAll(".xterm-rows > div")].find((d) => d.textContent.startsWith("é42")) ?? [...document.querySelectorAll(".xterm-rows > div")].find((d) => d.textContent.includes("é42")), r = row.getBoundingClientRect(); return { left: r.x, y: r.y + r.height / 2, cell: r.width / 90 }; })()`);
  const [from, to] = [line.left + 1.1 * line.cell, line.left + 30 * line.cell];
  await mouse("mousePressed", from, line.y);
  for (let i = 1; i <= 5; i++) await mouse("mouseMoved", from + ((to - from) * i) / 5, line.y);
  await mouse("mouseReleased", to, line.y);
  await sleep(300);
  const sel = await evaluate(`[...document.querySelectorAll(".xterm-selection > div")].map((d) => d.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => ({ left: r.left, right: r.right }))`);
  expect("a selection follows the pointer when zoomed", Math.abs((await zoomNow()) - 1) > 0.01 && sel.length === 1 && Math.abs(sel[0].left - from) < line.cell && Math.abs(sel[0].right - to) < line.cell, JSON.stringify({ line, from, to, sel }));
  expect("nothing covers a zoomed terminal", await evaluate(`!document.querySelector(".terminal-cover")`));
  await invoke("delete_module", { id: term });

  // right click: the app's menu, on an empty part of the canvas so that the new note is not pushed aside
  await evaluate(`localStorage.setItem("hubkeep.view.${id}", JSON.stringify({ x: -20000, y: -20000, k: 1 }))`);
  await evaluate(`document.querySelectorAll(".sidebar .nav")[0].click()`);
  await sleep(300);
  await evaluate(`document.querySelectorAll(".sidebar .nav")[2].click()`);
  await until("projects", () => evaluate(`!!document.querySelector(".project-card")`));
  const project_ = (await invoke("list_projects")).find((p) => p.id === P).name;
  await evaluate(`[...document.querySelectorAll(".project-card")].find((c) => c.textContent.includes(${JSON.stringify(project_)})).click()`);
  await until("canvas", () => evaluate(`!!document.querySelector(".canvas")`));
  await sleep(500);
  // true when the browser keeps its own menu
  const rightClick = (sel, x = 300, y = 200) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}), r = document.querySelector(".canvas").getBoundingClientRect();
    return el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.x + ${x}, clientY: r.y + ${y} })); })()`);
  const opened = () => evaluate(`[...document.querySelectorAll(".canvas-menu .menu-item")].map((b) => b.textContent.trim())`);
  const escape = () => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  const native = await rightClick(".canvas");
  await sleep(200);
  expect("a right click on the canvas opens the app's menu", !native && (await opened()).includes("Note"), JSON.stringify(await opened()));
  const before = new Set((await space(id)).modules.map((m) => m.id));
  await evaluate(`[...document.querySelectorAll(".canvas-menu .menu-item")].find((b) => b.textContent.trim() === "Note").click()`);
  const added = await until("the new note", async () => (await space(id)).modules.find((m) => !before.has(m.id)));
  expect("its note is centred where the click was", Math.abs(added.x + added.w / 2 - 20300) < 2 && Math.abs(added.y + added.h / 2 - 20200) < 2, JSON.stringify(added));
  await sleep(500);
  await rightClick(`[data-module="${added.id}"] > header`);
  await sleep(200);
  expect("a header has its module's menu", (await opened()).length === 4, JSON.stringify(await opened()));
  await escape();
  await sleep(200);
  expect("Escape closes it", !(await opened()).length);
  const asks = await mod({ kind: "questions", x: 21000, y: 20000, config: { questions: [{ question: "Smoke?" }] } });
  await until("the questions module", () => evaluate(`!!document.querySelector('[data-module="${asks}"]')`));
  await rightClick(`[data-module="${asks}"] > header`);
  await sleep(200);
  expect("a questions module cannot be duplicated", (await opened()).length === 3 && !(await opened()).some((l) => /^(Duplicate|Dupliquer)$/.test(l)), JSON.stringify(await opened()));
  await escape();
  await sleep(200);
  await invoke("delete_module", { id: asks });
  expect("a text field keeps the browser's menu", (await rightClick(".canvas textarea")) && !(await opened()).length);
  await invoke("delete_module", { id: added.id });

  // a floating panel stays open when something else scrolls by itself, as a conversation an agent writes in
  await evaluate(`[...document.querySelectorAll("button.tb-text")].find((b) => b.textContent.includes("Agents")).click()`);
  await sleep(300);
  await evaluate(`(() => { const d = document.body.appendChild(document.createElement("div")); d.style.cssText = "height:20px;overflow:auto"; d.innerHTML = "<p style='height:200px'></p>"; d.scrollTop = 100; setTimeout(() => d.remove(), 100); })()`);
  await sleep(300);
  expect("the agents panel stays open when something else scrolls", await evaluate(`!!document.querySelector(".agents-panel")`));
  await evaluate(`document.querySelector(".canvas").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
  await sleep(200);
  expect("a click elsewhere closes it", !(await evaluate(`!!document.querySelector(".agents-panel")`)));

  // template
  const template = await invoke("save_template", { workspace: id, name: "Smoke" });
  const copy = await invoke("create_workspace", { project: P, name: "Copy", template });
  const kinds = (w) => w.modules.map((m) => m.kind).sort().join();
  const made = await space(copy);
  expect("a template brings the layout, not the notes", kinds(made) === kinds(await space(id)) && !JSON.stringify(made).includes("secret"), JSON.stringify(made));
  await invoke("delete_workspace", { id: copy });
  await invoke("delete_template", { id: template });
} catch (e) { expect(String(e), false); }

// the orchestrator builds modules and runs an agent; one after the other, a project has one
for (const agent of only === "none" ? [] : only.split(",")) {
  let c;
  try {
    const own = await invoke("create_workspace", { project: P, name: agent, template: null });
    await invoke("show_workspace", { project: P, id: own });
    c = await invoke("start_orchestrator", { project: P, agent, model: MODELS[agent], effort: "low", mcp: {}, files: [],
      text: `Do exactly this with your tools, then answer DONE. 1) add_module of kind blocks titled "Tickets" with one donut block bound to the query {"source":"items","group_by":"status"}. 2) add_module of kind html titled "Hello" whose html shows the project name read from a query on the source "project". 3) start_agent on branch smoke/${agent}-${Date.now() % 100000} with agent "${agent}", model "${MODELS[agent]}" and the task: "Create the file hello.txt containing hello. Nothing else."` });
    let asked = 0;
    const d = await until("the orchestrator's turn", async () => {
      const d = await invoke("get_conversation", { id: c });
      if (d.asks.length) { asked++; console.log("     asked:", agent, JSON.stringify(d.asks[0]).slice(0, 300)); await invoke("answer_ask", { id: c, ask: d.asks[0].id, answer: { allow: true } }); await sleep(500); }
      return !["working", "waiting"].includes(d.conversation.state) && d;
    }, 150_000);
    const modules = (await space(own)).modules;
    expect(`${agent}: builds the modules`, modules.some((m) => m.kind === "blocks" && m.config.blocks?.[0]?.query) && modules.some((m) => m.kind === "html" && m.config.queries), JSON.stringify([modules, d.entries.slice(-3)]).slice(0, 900));
    expect(`${agent}: its tools do not ask first`, asked === 0);
    const chat = modules.find((m) => m.kind === "chat")?.config.conversation_id;
    expect(`${agent}: starts an agent in its own worktree`, !!chat && (await invoke("get_conversation", { id: chat })).conversation.cwd.includes(".worktrees/smoke-"));
    if (chat) {
      const w = await until("the agent's turn", async () => { const w = await invoke("get_conversation", { id: chat }); return !["working"].includes(w.conversation.state) && w; }, 90_000);
      expect(`${agent}: the agent does its task`, w.entries.some((e) => e.data.act === "edit" && e.data.status === "done"), JSON.stringify(w.entries.slice(-2)).slice(0, 500));
      const told = await until("the report", async () => {
        const d = await invoke("get_conversation", { id: c });
        const i = d.entries.findIndex((e) => e.data.auto);
        return i >= 0 && !["working", "waiting"].includes(d.conversation.state) && d.entries.slice(i + 1).some((e) => e.kind === "text") && d;
      }, 120_000);
      expect(`${agent}: is told its agent has finished, once, and reports`, told.entries.filter((e) => e.data.auto).length === 1);
    }
    await invoke("stop_orchestrator", { project: P });
  } catch (e) { expect(`${agent}: ${e}`, false, c ? JSON.stringify((await invoke("get_conversation", { id: c })).entries.slice(-2)).slice(0, 600) : ""); }
}
await invoke("delete_workspace", { id });
ws.close();
