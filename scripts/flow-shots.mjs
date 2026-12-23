// Interactive walkthrough screenshots (workspace, project overview, tickets, editor, events) through the DevTools port 9224.
// Usage, test instance running (see dev-shots.ps1 env vars): node scripts/flow-shots.mjs <outDir> <dark|light>
import { writeFileSync } from "node:fs";
const [out, theme = "dark"] = process.argv.slice(2);
const targets = await (await fetch("http://127.0.0.1:9224/json")).json();
const ws = new WebSocket(targets.find((t) => t.type === "page" && !t.url.endsWith("#widget")).webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pending = new Map();
ws.addEventListener("message", (m) => { const msg = JSON.parse(m.data); if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) console.log("EXC", e, r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { const s = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${out}/${theme}-${name}.png`, Buffer.from(s.result.data, "base64")); console.log(name); };
const click = (sel, text) => ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => ${text ? `(e.innerText + e.textContent).includes(${JSON.stringify(text)})` : "true"}); if (!el) return "MISSING ${sel} ${text ?? ""}"; el.click(); return "ok"; })()`);
const log = async (p) => console.log(await p);

await ev(`document.documentElement.dataset.theme = '${theme}'`);
await log(click(".side-modes button", "Hub")); await sleep(300);
await log(click(".sidebar .nav", "Projets")); await sleep(800);
await log(click(".project-card", "Hubkeep")); await sleep(2500);
await shot("p-workspace");
await log(click(".tabs button", "Vue d'ensemble")); await sleep(1500); await shot("p-overview");
await ev("document.querySelector('.main').scrollTo(0, 900)"); await sleep(400); await shot("p-overview-2"); await ev("document.querySelector('.main').scrollTo(0, 0)");
await log(click(".tabs button", "Backlog")); await sleep(1000); await shot("p-issues");
await log(click(".issue-row")); await sleep(1200); await shot("p-issue-edit");
await log(click(".md-tabs button", "Écrire")); await sleep(300); await shot("p-issue-write");
await ev("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'})); window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))"); await sleep(400);
await log(click(".btn.primary", "Nouveau ticket")); await sleep(700);
await log(click(".pick", "Bug")); await sleep(200);
await log(click(".btn", "Utiliser le modèle")); await sleep(300);
await shot("p-issue-new");
await ev("window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))"); await sleep(400);
await log(click(".segmented button[aria-label='Tableau']")); await sleep(900); await shot("p-board");
await log(click(".tabs button", "Sessions")); await sleep(900); await shot("p-sessions");
await log(click(".tabs button", "Événements")); await sleep(1500); await shot("p-events");
await log(click(".segmented button", "Tous")); await sleep(1500); await shot("p-events-all");
await log(click(".sidebar .nav", "Tableau de bord")); await sleep(1500); await shot("dashboard");
console.log("errors:", await ev("JSON.stringify(window.__errors ?? [])"));
ws.close();
