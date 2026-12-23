// Records README clips (CDP screencast frames) and stills from a Hubkeep debug instance on DevTools port 9224.
// usage: node record.mjs <out dir> <demo path prefix to hide>
// ONLY=tour,workspace records just those clips and stills.
// Each clip goes to <out>/<name>/NNNN.jpg + frames.txt (ffmpeg concat list); stills go to <out>/<name>.png. make-gifs.sh turns them into GIFs.
import { mkdirSync, writeFileSync } from "node:fs";
const [out, hidePrefix = "/nothing"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const targets = await (await fetch("http://127.0.0.1:9224/json")).json();
const ws = new WebSocket(targets.find((t) => t.type === "page" && !t.url.endsWith("#widget")).webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pending = new Map(); let onFrame = null;
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === "Page.screencastFrame") { onFrame?.(msg.params); send("Page.screencastFrameAck", { sessionId: msg.params.sessionId }); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(e + "\n" + r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Emulation.setFocusEmulationEnabled", { enabled: true });
// stage setup: fake cursor, hide the "connect your agents" callout (hooks are off in the demo), rewrite the demo folder path
await ev(`(() => {
  const st = document.createElement('style');
  st.textContent = '.callout{display:none!important} #demo-cursor{position:fixed;z-index:99999;left:0;top:0;width:22px;height:22px;pointer-events:none;transition:transform .55s cubic-bezier(.4,0,.2,1);transform:translate(720px,450px)} #demo-cursor svg{filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))} .demo-ripple{position:fixed;z-index:99998;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(124,92,255,.35);pointer-events:none;animation:demo-rip .5s ease-out forwards}@keyframes demo-rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}';
  document.head.appendChild(st);
  const c = document.createElement('div'); c.id = 'demo-cursor';
  c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.appendChild(c);
  const fix = (n) => { if (n.nodeType === 3 && n.data.includes(${JSON.stringify(hidePrefix)})) n.data = n.data.split(${JSON.stringify(hidePrefix)}).join('~/ProjectDev'); else n.childNodes?.forEach(fix); };
  fix(document.body);
  new MutationObserver((ms) => ms.forEach((m) => { m.addedNodes.forEach(fix); if (m.type === 'characterData') fix(m.target); })).observe(document.body, { childList: true, subtree: true, characterData: true });
  window.__cursor = { x: 720, y: 450 };
})()`);

// move the fake cursor onto the element found by a JS expression, then click it
async function click(expr, { pause = 650, real = true } = {}) {
  const off = await ev(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); const out = r.top < 60 || r.bottom > innerHeight - 130; if (out) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); return out; })()`);
  if (off === null) throw new Error("not found: " + expr);
  if (off) await sleep(700);
  const pos = await ev(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 }; })()`);
  await ev(`document.getElementById('demo-cursor').style.transform = 'translate(${pos.x - 4}px, ${pos.y - 3}px)'`);
  await sleep(600);
  await ev(`(() => { const d = document.createElement('div'); d.className = 'demo-ripple'; d.style.left = '${pos.x}px'; d.style.top = '${pos.y}px'; document.body.appendChild(d); setTimeout(() => d.remove(), 600); })()`);
  if (real) await ev(`(() => { const el = ${expr}; el.click(); if (el.matches('input:not([type=checkbox]), textarea')) el.focus(); })()`);
  await sleep(pause);
}
async function hover(expr, ms = 700) {
  const pos = await ev(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await ev(`document.getElementById('demo-cursor').style.transform = 'translate(${pos.x - 4}px, ${pos.y - 3}px)'`);
  await sleep(450);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
  await sleep(ms);
}
async function type(text, delay = 45) { for (const ch of text) { await send("Input.insertText", { text: ch }); await sleep(delay); } }
const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.innerText.includes(${JSON.stringify(text)}))`;
// textContent: the labels are hidden while a workspace is open
const nav = (label) => click(byText(".sidebar button, .sidebar .nav", label).replace("innerText", "textContent"), { pause: 900 });
const theme = (t) => ev(`document.documentElement.dataset.theme = '${t}'`);

const only = process.env.ONLY?.split(",");
async function clip(name, fn) {
  if (only && !only.includes(name)) return;
  const dir = `${out}/${name}`; mkdirSync(dir, { recursive: true });
  const frames = [];
  onFrame = (p) => { const f = `${String(frames.length).padStart(4, "0")}.jpg`; writeFileSync(`${dir}/${f}`, Buffer.from(p.data, "base64")); frames.push({ f, t: p.metadata.timestamp }); };
  await send("Page.startScreencast", { format: "jpeg", quality: 88, maxWidth: 1440, maxHeight: 900 });
  await sleep(400);
  await fn();
  await sleep(900);
  await send("Page.stopScreencast"); onFrame = null;
  const list = frames.map((fr, i) => `file '${fr.f}'\nduration ${Math.max(0.02, ((frames[i + 1]?.t ?? fr.t + 1.2) - fr.t)).toFixed(3)}`).join("\n") + `\nfile '${frames.at(-1).f}'\n`;
  writeFileSync(`${dir}/frames.txt`, list);
  console.log(name, frames.length, "frames");
}
async function still(name) { if (only && !only.includes(name)) return; await ev(`document.getElementById('demo-cursor').style.opacity = 0`); await sleep(500); const s = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${out}/${name}.png`, Buffer.from(s.result.data, "base64")); await ev(`document.getElementById('demo-cursor').style.opacity = 1`); console.log(name); }

await ev(`Object.keys(localStorage).filter((k) => k.startsWith('hubkeep.view.')).forEach((k) => localStorage.removeItem(k))`); // views of an earlier recording
// the app reopens on its last mode and conversation: start from a new conversation, then the hub
await ev(`document.querySelector('.side-modes button').click()`); await sleep(600);
await ev(`localStorage.setItem('hubkeep.chat', '')`);
await ev(`document.querySelector('.side-modes button:last-child').click()`); await sleep(600);
await ev(`document.querySelector('.side-modes button').click()`); await sleep(600);

// ---------- stills ----------
for (const t of ["dark", "light"]) {
  await theme(t);
  await nav("Dashboard"); await sleep(600); await still(`dashboard-${t}`);
}
await theme("dark");
await nav("Projects"); await still("projects");
await click(byText(".project-card", "Orbitly"), { pause: 2500 }); await still("workspace");
await click(byText(".tabs button", "Overview"), { pause: 1200 }); await still("project-overview");
await click(byText(".tabs button", "Backlog"), { pause: 900 });
await still("backlog");
await click(byText(".tabs button", "Events"), { pause: 1000 }); await still("events");

// ---------- clips ----------
await nav("Dashboard");
await clip("tour", async () => {
  await hover(`document.querySelectorAll('.tile.metric')[1]`, 900);
  await nav("Projects");
  await hover(byText(".project-card", "Ledgerline"), 600);
  await click(byText(".project-card", "Orbitly"), { pause: 2600 });
  await click(byText(".tabs button", "Overview"), { pause: 1400 });
  await ev(`document.querySelector('.main').scrollBy({ top: 260, behavior: 'smooth' })`); await sleep(1000);
  await ev(`document.querySelector('.main').scrollTo({ top: 0, behavior: 'smooth' })`); await sleep(700);
  await click(byText(".tabs button", "Backlog"), { pause: 1000 });
  await click(byText(".group-title", "Offline queue"), { pause: 1300 });
  await ev(`document.querySelector('.modal-body').scrollTo({ top: 1e5, behavior: 'smooth' })`); await sleep(1600);
  await click(`document.querySelector('.modal-head .icon-btn')`, { pause: 700 });
});

const drag = async (expr, dx, dy) => { // a real one, with the fake cursor over it
  const p = await ev(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const at = async (type, x, y) => { await ev(`(() => { const c = document.getElementById('demo-cursor'); c.style.transition = 'none'; c.style.transform = 'translate(${x - 4}px, ${y - 3}px)'; })()`); await send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }); };
  await hover(expr, 200);
  await at("mousePressed", p.x, p.y);
  for (let i = 1; i <= 24; i++) { await at("mouseMoved", p.x + (dx * i) / 24, p.y + (dy * i) / 24); await sleep(28); }
  await at("mouseReleased", p.x + dx, p.y + dy);
  await ev(`document.getElementById('demo-cursor').style.transition = ''`);
};
await nav("Projects"); await click(byText(".project-card", "Orbitly"), { pause: 2000 });
await clip("workspace", async () => {
  await drag(`document.querySelector('.module.kind-note > header')`, 60, 45); await sleep(500);
  await drag(`document.querySelector('.module.kind-note > header')`, -60, -45); await sleep(500);
  await click(`document.querySelector('.orch-title')`, { pause: 1900 });
  await click(`document.querySelector('.orch-title')`, { pause: 500 });
  await hover(`document.querySelector('.module.kind-blocks > header')`, 100);
  await ev(`document.querySelector('.module.kind-blocks > header').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`); await sleep(1700);
  await click(`document.querySelector('.scene-bar .icon-btn:nth-child(2)')`, { pause: 1500 });
  await click(`document.querySelector('.scene-bar .icon-btn:nth-child(2)')`, { pause: 1500 });
  await click(`document.querySelector('.canvas-zoom button:last-child')`, { pause: 900 });
  await click(`document.querySelector('.workspace-head > .btn')`, { pause: 1200 });
  await ev(`window.dispatchEvent(new Event('resize'))`);
});
await nav("Dashboard");

await clip("chat", async () => {
  await click(byText(".side-modes button", "Chat").replace("innerText", "textContent"), { pause: 1200 });
  await click(byText(".agent-pick", "Codex"), { pause: 700 });
  await click(byText(".agent-pick", "Claude"), { pause: 700 });
  await click(byText(".sidebar button", "Retry failed check-ins"), { pause: 1800 });
  await ev(`document.querySelector('.convo-scroll').scrollTo({ top: 0, behavior: 'smooth' })`); await sleep(1500);
  await click(`document.querySelector('.composer-text textarea')`, { pause: 200 });
  await type("Great. Now open a pull request.", 45);
  await sleep(900);
});
await ev(`document.querySelector('.side-modes button').click()`); await sleep(500);
await nav("Projects"); await click(byText(".project-card", "Orbitly"), { pause: 1200 }); await click(byText(".tabs button", "Backlog"), { pause: 900 });

await clip("new-ticket", async () => {
  await click(byText("button", "New ticket"), { pause: 900 });
  await type("Crash when importing a 50 MB GIF");
  await click(byText(".pick", "Bug"), { pause: 400 });
  await click(byText(".seg-pick button", "High"), { pause: 400 });
  await click(`document.querySelector('.issue-side input[placeholder]')`, { pause: 200 });
  await type("import", 60); await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(300);
  await click(byText("button", "Use template"), { pause: 900 });
  await click(byText(".md-tabs button", "Preview"), { pause: 1400 });
  await click(`document.querySelector('.modal-head .icon-btn')`, { pause: 600 });
});

await clip("notifications", async () => {
  await click(`document.querySelector('.tb-icon[aria-label="Notifications"]')`, { pause: 2200 });
  await click(`document.querySelector('.tb-icon[aria-label="Notifications"]')`, { pause: 500 });
  await click(`document.querySelector('.tb-icon:has(.lucide-sun, .lucide-moon)')`, { pause: 1300 });
  await click(`document.querySelector('.tb-icon:has(.lucide-sun, .lucide-moon)')`, { pause: 700 });
});

await clip("assistant", async () => {
  await nav("Assistant"); await sleep(1300);
  await click(byText(".page button", "Reminder fires twice"), { pause: 1300 });
  await ev(`document.querySelector('.modal-body').scrollTo({ top: 420, behavior: 'smooth' })`); await sleep(1800);
  await ev(`document.querySelector('.modal-body').scrollTo({ top: 1e5, behavior: 'smooth' })`); await sleep(1600);
  await click(`document.querySelector('.modal-head .icon-btn')`, { pause: 600 });
});

await clip("customize", async () => {
  await click(`document.querySelector('.tb-icon[aria-label="Settings"]')`, { pause: 900 });
  await click(byText(".settings-nav button", "Top bar"), { pause: 1000 });
  await click(byText(".looks button", "Single bar"), { pause: 1100 });
  await click(byText(".looks button", "One per agent"), { pause: 800 });
  await click(byText(".looks button", "Square"), { pause: 900 });
  await click(byText(".looks button", "Logo, state color"), { pause: 1000 });
  await click(byText(".settings-nav button", "Dashboard"), { pause: 900 });
  await click(byText(".looks button", "Blocks"), { pause: 1100 });
  await click(byText(".looks button", "Filled bubble"), { pause: 900 });
  await click(`document.querySelector('.modal-head .icon-btn')`, { pause: 700 });
});

await clip("mcp", async () => {
  await click(`document.querySelector('.tb-icon[aria-label="Settings"]')`, { pause: 900 });
  await click(byText(".settings-nav button", "MCP server"), { pause: 900 });
  await click(`document.querySelector('.copyable button')`, { pause: 1300 });
  await click(`[...document.querySelectorAll('.settings-body input.switch')].find((s) => s.getAttribute('aria-label') === 'claim_item')`, { pause: 800 });
  await click(`[...document.querySelectorAll('.settings-body input.switch')].find((s) => s.getAttribute('aria-label') === 'claim_item')`, { pause: 800 });
});
ws.close();
