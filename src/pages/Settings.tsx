import { getVersion } from "@tauri-apps/api/app";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { Bell, Bot, CheckCircle2, ChevronDown, ChevronRight, Copy, Download, GripVertical, Info, LayoutDashboard, MessagesSquare, Monitor, Network, Moon, NotebookText, PanelBottom, PanelTop, Pipette, Palette, Plug, Plus, RotateCcw, Sun, TerminalSquare, X, XCircle, Zap } from "lucide-react";
import { Fragment, ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Select, ShortcutRecorder, Slider, toast } from "../components/controls";
import { RichMarkdown } from "../components/Readme";
import { AgentDots, BAR_STATES, QuotaItem, QuotaTicker } from "../components/TopBar";
import { ErrorLine, Spinner, StateBadge } from "../components/ui";
import { AGENT_IDS, AgentMark, AGENTS, problemKind, refreshAgents, refreshStale, useAgents, UsePill } from "../lib/agents";
import { api, type AgentColors, type ChatBar, type ChatBarId, type ChatBarItem, type Integration, type Session, type Settings, type TopBar } from "../lib/api";
import { useAction } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { checkForUpdate, install, useUpdate } from "../lib/updates";
import { Choices, InfoBar, Problem } from "./Chat";

// Settings carry many labels; they live here as [en, fr] to keep i18n.ts readable.
const L = (en: string, fr: string) => ({ en, fr });
type Txt = { en: string; fr: string };

const SECTIONS: [string, ReactNode, Txt][] = [
  ["appearance", <Palette size={16} />, L("Appearance", "Apparence")],
  ["topbar", <PanelTop size={16} />, L("Top bar", "Barre du haut")],
  ["widget", <PanelBottom size={16} />, L("Widget", "Widget")],
  ["dashboard", <LayoutDashboard size={16} />, L("Dashboard", "Tableau de bord")],
  ["chat", <MessagesSquare size={16} />, L("Chat", "Chat")],
  ["general", <Monitor size={16} />, L("General", "Général")],
  ["capture", <Zap size={16} />, L("Quick capture", "Capture rapide")],
  ["integration", <Plug size={16} />, L("Integration", "Intégration")],
  ["mcp", <Network size={16} />, L("MCP server", "Serveur MCP")],
  ["agents", <TerminalSquare size={16} />, L("Agents & terminal", "Agents et terminal")],
  ["assistant", <Bot size={16} />, L("Assistant", "Assistant")],
  ["notifications", <Bell size={16} />, L("Notifications", "Notifications")],
  ["recaps", <NotebookText size={16} />, L("Recaps & health", "Récaps et santé")],
  ["updates", <Download size={16} />, L("Updates", "Mises à jour")],
  ["about", <Info size={16} />, L("About", "À propos")],
];

const moveTo = <T,>(a: T[], from: number, to: number) => { const b = [...a]; b.splice(to, 0, ...b.splice(from, 1)); return b; };

/** Drag the rows of a `data-rows` list by their grip. Followed with the pointer: the rows move under it as it goes. */
function useReorder<T>(items: T[], save: (items: T[]) => void) {
  const [live, setLive] = useState<{ items: T[]; at: number } | null>(null);
  const start = (e: React.PointerEvent, from: number) => {
    if (e.button) return;
    const rows = e.currentTarget.closest("[data-rows]")!.children;
    let now = { items, at: from };
    const middle = (i: number) => { const b = rows[i].getBoundingClientRect(); return b.top + b.height / 2; };
    const move = (p: PointerEvent) => {
      let to = now.at;
      while (to > 0 && p.clientY < middle(to - 1)) to--;
      while (to < items.length - 1 && p.clientY > middle(to + 1)) to++;
      if (to === now.at) return;
      now = { items: moveTo(now.items, now.at, to), at: to };
      flushSync(() => setLive(now)); // the next move measures the new places
    };
    const end = (p: PointerEvent) => {
      off.abort();
      setLive(null);
      if (p.type === "pointerup" && now.items.some((x, i) => x !== items[i])) save(now.items);
    };
    const off = new AbortController();
    // on the window: a row that changes place in the page would lose a captured pointer
    window.addEventListener("pointermove", move, off);
    window.addEventListener("pointerup", end, off);
    window.addEventListener("pointercancel", end, off);
    setLive(now);
  };
  return { items: live?.items ?? items, at: live?.at, start };
}

const ACCENTS = ["#7c5cff", "#3b82f6", "#0ea5a4", "#16a34a", "#e11d74", "#f97316"];

export function SettingsPage({ settings, onChange, tab }: { settings: Settings; onChange: (s: Settings) => void; tab?: string }) {
  const lang = useLang();
  const tr = (x: Txt) => x[lang];
  const [section, setSection] = useState(tab ?? "appearance");
  const [s, setS] = useState(settings);
  const [notes, setNotes] = useState<string[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const [defs, setDefs] = useState<Settings | null>(null);
  // the title bar can switch the theme while this page is open: keep the local copy in step
  useEffect(() => {
    setS((x) => ({ ...x, theme: settings.theme }));
  }, [settings.theme]);
  useEffect(() => {
    api.defaultSettings().then(setDefs);
  }, []);

  useEffect(() => {
    setSection(tab ?? "appearance");
  }, [tab]);

  // auto-save, debounced: every change applies without a Save button
  const set: Common["set"] = (k: keyof Settings | Partial<Settings>, v?: unknown) => {
    const next = typeof k === "string" ? { ...s, [k]: v } : { ...s, ...k };
    setS(next);
    onChange(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => api.saveSettings(next).then(setNotes, (e) => setNotes([String(e)])), 400);
  };
  const keys = useReorder(s.capture_keys, (k) => set("capture_keys", k));

  const field = (label: Txt, control: ReactNode, help?: Txt) => (
    <div className="setting">
      <div>
        <div className="setting-label">{tr(label)}</div>
        {help && <div className="muted small">{tr(help)}</div>}
      </div>
      <div className="setting-control">{control}</div>
    </div>
  );
  const toggle = (k: keyof Settings, label: Txt, help?: Txt) =>
    field(label, <input type="checkbox" className="switch" checked={s[k] as boolean} onChange={(e) => set(k, e.target.checked as never)} />, help);
  const text = (k: keyof Settings, label: Txt, help?: Txt, mono = false) =>
    field(label, <input className={mono ? "mono" : ""} value={s[k] as string} onChange={(e) => set(k, e.target.value as never)} />, help);
  type SlideOpts = { min: number; max: number; step?: number; unit?: Txt; format?: (n: number) => string };
  const slide = (k: keyof Settings, label: Txt, o: SlideOpts, help?: Txt) =>
    field(label, (
      <Slider value={s[k] as number} def={(defs?.[k] ?? s[k]) as number} min={o.min} max={o.max} step={o.step} unit={o.unit && tr(o.unit)} format={o.format}
        label={tr(label)} resetLabel={tr(L("Default", "Par défaut"))} onChange={(v) => set(k, v as never)} />
    ), help);
  const select = (k: keyof Settings, label: Txt, options: [string, Txt][], help?: Txt) =>
    field(label, <Select value={s[k] as string} label={tr(label)} options={options.map(([v, l]) => ({ value: v, label: tr(l) }))} onChange={(v) => set(k, v as never)} />, help);
  const recLabels = { assign: tr(L("Assign a shortcut", "Assigner un raccourci")), press: tr(L("Press the keys… (Esc to cancel)", "Appuie sur les touches… (Échap pour annuler)")), win: tr(L("Add the Windows key (Windows keeps some Win combos for itself)", "Ajouter la touche Windows (Windows garde certains combos Win pour lui)")) };
  const shortcut = (k: "capture_shortcut" | "capture_screenshot_shortcut", label: Txt, help: Txt) =>
    field(label, (
      <span className="row gap">
        <ShortcutRecorder value={s[k]} onChange={(v) => set(k, v)} lang={lang} requireModifier labels={recLabels} />
        {s[k] && <button className="icon-btn" onClick={() => set(k, "")} aria-label={tr(L("Clear", "Effacer"))}><X size={14} /></button>}
      </span>
    ), help);
  // the same-shortcut case has its own message next to the fields
  const noteText = (n: string) => !n.startsWith("shortcut:") ? n : s.capture_shortcut === s.capture_screenshot_shortcut ? null
    : `${n.slice(9).replace("CommandOrControl", "Ctrl")} : ${tr(L("already used by another app, pick another shortcut.", "déjà utilisé par une autre application, choisis un autre raccourci."))}`;
  const list = (k: "roots" | "group_folders" | "ignored_folders", label: Txt, help?: Txt) =>
    field(label, <textarea className="mono" rows={3} value={s[k].join("\n")} onChange={(e) => set(k, e.target.value.split("\n").map((x) => x.trim()).filter(Boolean))} />, help);

  return (
    <div className="page settings-page">
      <nav className="settings-nav">
        {SECTIONS.map(([id, icon, label]) => (
          <button key={id} className={section === id ? "on" : ""} onClick={() => setSection(id)}>{icon} {tr(label)}</button>
        ))}
      </nav>
      <div className="settings-body">
        {notes.filter((n) => n !== "restart").map(noteText).filter(Boolean).map((n) => <p key={n} className="notice danger">{n}</p>)}
        {notes.includes("restart") && <p className="notice">{tr(L("Restart Hubkeep to use the new port. The hooks follow on their own; update the MCP command in Claude Code.", "Redémarre Hubkeep pour utiliser le nouveau port. Les hooks suivent tout seuls ; mets à jour la commande MCP dans Claude Code."))}</p>}

        {section === "appearance" && (
          <>
            <h2>{tr(L("Appearance", "Apparence"))}</h2>
            {field(L("Theme", "Thème"), (
              <div className="segmented">
                {([["system", <Monitor size={14} />, L("System", "Système")], ["light", <Sun size={14} />, L("Light", "Clair")], ["dark", <Moon size={14} />, L("Dark", "Sombre")]] as const).map(([v, icon, l]) => (
                  <button key={v} className={s.theme === v ? "on" : ""} onClick={() => set("theme", v)}>{icon} {tr(l)}</button>
                ))}
              </div>
            ))}
            {field(L("Accent color", "Couleur d'accent"), (
              <div className="row gap">
                {ACCENTS.map((c) => <button key={c} className={`swatch ${s.accent === c ? "on" : ""}`} style={{ background: c }} onClick={() => set("accent", c)} aria-label={c} />)}
                <input type="color" value={s.accent} onChange={(e) => set("accent", e.target.value)} aria-label="custom" />
              </div>
            ))}
            {select("language", L("Language", "Langue"), [["fr", L("Français", "Français")], ["en", L("English", "English")]], L("Also used by the assistant, summaries and recaps.", "Utilisée aussi par l'assistant, les résumés et les récaps."))}
            {select("density", L("Density", "Densité"), [["comfortable", L("Comfortable", "Confortable")], ["compact", L("Compact", "Compacte")]])}
            {slide("font_size", L("Text size", "Taille du texte"), { min: 11, max: 20, unit: L("px", "px") })}
            <AgentColorFields s={s} set={set} tr={tr} field={field} def={defs?.agent_colors} />
          </>
        )}

        {section === "topbar" && <TopBarSection s={s} set={set} tr={tr} field={field} def={defs?.top_bar} minutes={defs?.quota_refresh_min} />}
        {section === "widget" && <WidgetSection s={s} set={set} tr={tr} field={field} toggle={toggle} def={defs?.widget_bar} minutes={defs?.quota_refresh_min} />}
        {section === "dashboard" && <DashboardSection s={s} set={set} tr={tr} field={field} def={defs?.dashboard_bar} minutes={defs?.quota_refresh_min} />}

        {section === "chat" && <ChatSection s={s} set={set} tr={tr} field={field} def={defs?.chat_bar} />}

        {section === "general" && (
          <>
            <h2>{tr(L("General", "Général"))}</h2>
            {toggle("autostart", L("Start with Windows", "Lancer au démarrage de Windows"), L("Hubkeep must run to receive agent events.", "Hubkeep doit tourner pour recevoir les événements des agents."))}
            {toggle("start_minimized", L("Start minimized to the tray", "Démarrer réduit dans la zone de notification"))}
            {toggle("close_to_tray", L("Closing the window keeps Hubkeep in the tray", "Fermer la fenêtre garde Hubkeep dans la zone de notification"))}
          </>
        )}

        {section === "capture" && (
          <>
            <h2>{tr(L("Quick capture", "Capture rapide"))}</h2>
            {toggle("capture_floating", L("Floating button at the bottom right", "Bouton flottant en bas à droite"))}
            {toggle("capture_in_bar", L("Button in the top bar", "Bouton dans la barre du haut"), L("The global shortcuts work even with both off.", "Les raccourcis globaux marchent même si les deux sont coupés."))}
            {shortcut("capture_shortcut", L("Shortcut without a screenshot", "Raccourci sans capture d'écran"), L("Works everywhere in Windows. Click the button, then press the keys.", "Fonctionne partout dans Windows. Clique sur le bouton, puis appuie sur les touches."))}
            {shortcut("capture_screenshot_shortcut", L("Shortcut with a screenshot", "Raccourci avec capture d'écran"), L("Opens the Windows snipping tool first; the shot is attached. Escape cancels everything.", "Ouvre d'abord l'outil Capture d'écran de Windows ; l'image est jointe. Échap annule tout."))}
            {s.capture_shortcut && s.capture_shortcut === s.capture_screenshot_shortcut && <p className="notice danger">{tr(L("Both shortcuts are the same: only the one without a screenshot works.", "Les deux raccourcis sont identiques : seul celui sans capture d'écran fonctionne."))}</p>}
            {field(L("Then press these keys", "Puis appuyer sur ces touches"), (
              <div className="key-list" data-rows>
                {keys.items.map((k, i) => (
                  <span key={i} className={`key-row ${keys.at === i ? "dragging" : ""}`}>
                    {s.capture_keys.length > 1 && (
                      <button className="grip" title={tr(L("Drag, or use the arrow keys, to reorder", "Glisse, ou utilise les flèches, pour réordonner"))} aria-label={tr(L("Reorder", "Réordonner"))}
                        onPointerDown={(e) => keys.start(e, i)} onKeyDown={(e) => {
                          const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
                          if (to < 0 || to >= s.capture_keys.length) return;
                          e.preventDefault();
                          set("capture_keys", moveTo(s.capture_keys, i, to));
                        }}><GripVertical size={14} /></button>
                    )}
                    <ShortcutRecorder value={k} onChange={(v) => set("capture_keys", s.capture_keys.map((x, j) => (j === i ? v : x)))} lang={lang} labels={recLabels} />
                    <button className="icon-btn" onClick={() => set("capture_keys", s.capture_keys.filter((_, j) => j !== i))} aria-label={tr(L("Remove", "Retirer"))}><X size={14} /></button>
                  </span>
                ))}
                <button className="btn small ghost" onClick={() => set("capture_keys", [...s.capture_keys, ""])}><Plus size={14} /> {tr(L("Add a key combo", "Ajouter un combo de touches"))}</button>
              </div>
            ), L("Sent in order once the capture window is open, e.g. Win+H to start Windows voice typing.", "Envoyés dans l'ordre une fois la fenêtre de capture ouverte, ex. Win+H pour lancer la saisie vocale de Windows."))}
            {toggle("auto_triage", L("Let the assistant triage each new note", "Faire trier chaque nouvelle note par l'assistant"), L("Picks the project, the kind and a title, and rewrites the note as a prompt an agent can take over through MCP. Your original note is kept. No API key: it runs on the assistant's tool and your own plan, and does not start above the usage limit set in the Assistant section.", "Choisit le projet, le type et un titre, et réécrit la note en prompt qu'un agent peut reprendre via le MCP. Ta note d'origine est gardée. Aucune clé API : il utilise l'outil de l'assistant, sur ton abonnement, et ne démarre pas au-delà de la limite d'utilisation réglée dans la section Assistant."))}
          </>
        )}

        {section === "integration" && <IntegrationSection s={s} set={set} tr={tr} field={field} slide={slide} text={text} list={list} toggle={toggle} />}

        {section === "mcp" && <McpSection s={s} set={set} tr={tr} toggle={toggle} />}

        {section === "agents" && (
          <>
            <h2>{tr(L("Agents & terminal", "Agents et terminal"))}</h2>
            {select("chat_mode", L("What an agent may do in a new conversation", "Ce qu'un agent peut faire dans une nouvelle conversation"), [["ask", L("Ask for everything", "Tout demander")], ["edits", L("Edit files, ask for commands", "Modifier les fichiers, commandes à valider")], ["auto", L("Automatic (the agent decides)", "Automatique (l'agent décide)")], ["bypass", L("Allow everything (never asks)", "Tout autoriser (ne demande jamais)")]], L("Can be changed in each conversation. A file outside the working folder always asks, except in automatic and “Allow everything”. Claude and Codex run plain reading commands (ls, cat…) without asking.", "Modifiable dans chaque conversation. Un fichier hors du dossier de travail demande toujours, sauf en automatique et en « Tout autoriser ». Claude et Codex lancent sans demander les simples commandes de lecture (ls, cat…)."))}
            {toggle("chat_in_app", L("Open agents in Hubkeep", "Ouvrir les agents dans Hubkeep"), L("For “Launch an agent” and “Resume”. Off: Windows Terminal.", "Pour « Lancer un agent » et « Reprendre ». Désactivé : Windows Terminal."))}
            {slide("orchestrator_max_agents", L("Agents at once for the orchestrator", "Agents en même temps pour l'orchestrateur"), { min: 1, max: 10, unit: L("agents", "agents") }, L("In a workspace, how many agents it may keep at work at the same time.", "Dans un espace de travail, combien d'agents il peut faire travailler en même temps."))}
            {text("shell", L("WSL shell", "Shell WSL"), L("Used to run claude (zsh, bash…).", "Sert à lancer claude (zsh, bash…)."), true)}
            {field(L("Resume command", "Commande de reprise"), <textarea className="mono" rows={3} value={s.resume_command} onChange={(e) => set("resume_command", e.target.value)} />, L("Variables: {distro} {cwd} {shell} {session} {title}", "Variables : {distro} {cwd} {shell} {session} {title}"))}
            {field(L("Launch-from-ticket command", "Commande de lancement depuis un ticket"), <textarea className="mono" rows={3} value={s.launch_command} onChange={(e) => set("launch_command", e.target.value)} />, L("Variables: {distro} {cwd} {shell} {prompt_file} {title}", "Variables : {distro} {cwd} {shell} {prompt_file} {title}"))}
            {slide("stale_minutes", L("Inactive after", "Inactive après"), { min: 5, max: 240, step: 5, unit: L("min", "min") }, L("A session that sends nothing for this long counts as inactive.", "Une session silencieuse depuis ce délai est considérée inactive."))}
          </>
        )}

        {section === "assistant" && <AssistantSection s={s} set={set} tr={tr} field={field} slide={slide} toggle={toggle} />}

        {section === "notifications" && (
          <>
            <h2>{tr(L("Notifications", "Notifications"))}</h2>
            {toggle("notify_waiting", L("An agent needs you: question, permission or error", "Un agent a besoin de toi : question, permission ou erreur"))}
            {toggle("notify_done", L("An agent has completely finished (nothing left running in the background)", "Un agent a complètement fini (plus rien ne tourne en arrière-plan)"))}
            {toggle("notify_conflict", L("Several agents work in the same main checkout", "Plusieurs agents travaillent dans le même checkout principal"))}
          </>
        )}

        {section === "recaps" && (
          <>
            <h2>{tr(L("Recaps & health", "Récaps et santé"))}</h2>
            {select("recap", L("Automatic recap", "Récap automatique"), [["off", L("Off", "Désactivé")], ["daily", L("Daily", "Quotidien")], ["weekly", L("Weekly", "Hebdomadaire")]], L("Uses the Claude API.", "Utilise l'API Claude."))}
            {slide("recap_hour", L("Recap time", "Heure du récap"), { min: 0, max: 23, unit: L("h", "h") })}
            {slide("health_interval_min", L("Project health refresh", "Actualisation de l'état des projets"), { min: 0, max: 240, step: 5, unit: L("min", "min") }, L("Runs git and gh in WSL for each project. 0 = off.", "Lance git et gh dans WSL pour chaque projet. 0 = désactivé."))}
            {slide("dormant_days", L("Dormant after", "En sommeil après"), { min: 1, max: 60, unit: L("days", "jours") }, L("Days without a commit before an active project is marked dormant.", "Jours sans commit avant qu'un projet actif soit marqué en sommeil."))}
          </>
        )}

        {section === "updates" && <UpdatesSection s={s} set={set} tr={tr} toggle={toggle} />}

        {section === "about" && <About tr={tr} />}
      </div>
    </div>
  );
}

type Common = {
  s: Settings;
  set: { <K extends keyof Settings>(k: K, v: Settings[K]): void; (p: Partial<Settings>): void };
  tr: (x: Txt) => string;
  field?: (label: Txt, control: ReactNode, help?: Txt) => ReactNode;
  slide?: (k: keyof Settings, label: Txt, o: { min: number; max: number; step?: number; unit?: Txt; format?: (n: number) => string }, help?: Txt) => ReactNode;
  text?: (k: keyof Settings, label: Txt, help?: Txt, mono?: boolean) => ReactNode;
  list?: (k: "roots" | "group_folders" | "ignored_folders", label: Txt, help?: Txt) => ReactNode;
  toggle: (k: keyof Settings, label: Txt, help?: Txt) => ReactNode;
};

const copy = (value: string, done: string) => navigator.clipboard.writeText(value).then(() => toast(done), () => toast(document.documentElement.lang === "en" ? "Could not copy" : "Copie impossible", true));

function Copyable({ value, done }: { value: string; done: string }) {
  return (
    <div className="copyable">
      <code>{value}</code>
      <button className="icon-btn" onClick={() => copy(value, done)} aria-label="copy"><Copy size={14} /></button>
    </div>
  );
}

function IntegrationSection({ s, tr, slide, text, list, toggle }: Common) {
  const [info, setInfo] = useState<Integration | null>(null);
  const a = useAction();
  const refresh = () => api.integration().then(setInfo);
  useEffect(() => {
    refresh();
  }, []);
  // hooks are written in the background after a toggle: read the status again once it is done
  useEffect(() => {
    const id = window.setTimeout(refresh, 800);
    return () => clearTimeout(id);
  }, [s.hooks_enabled]);
  const ok = (b: boolean) => (b ? <CheckCircle2 size={16} className="ok" /> : <XCircle size={16} className="ko" />);

  return (
    <>
      <h2>{tr(L("Integration", "Intégration"))}</h2>
      {info && (
        <div className="panel status-panel">
          <div className="row gap">{ok(!!info.wsl.distro)} WSL : <strong>{info.wsl.distro || info.wsl.error || "—"}</strong> <span className="muted mono small">{info.wsl.home}</span>
            <button className="btn small ghost" disabled={a.busy} onClick={() => a.run(async () => { await api.redetectWsl(); await refresh(); })} aria-label={tr(L("Detect WSL again", "Redétecter WSL"))}><RotateCcw size={13} /></button></div>
          <div className="row gap">{ok(!info.server_error)} <span className="nowrap">{tr(L("Local server", "Serveur local"))} :</span> <span className="mono">127.0.0.1:{info.port}</span> {info.server_error && <span className="ko small">{info.server_error}</span>}</div>
          <div className="row gap">{ok(info.hooks_installed)} {tr(L("Claude Code hooks", "Hooks Claude Code"))} {s.hooks_enabled && !info.hooks_installed && <span className="muted small">{tr(L("installed as soon as WSL is detected", "installés dès que WSL est détecté"))}</span>}</div>
          <ErrorLine error={a.error} />
        </div>
      )}

      <h3>{tr(L("Hooks", "Hooks"))}</h3>
      {toggle("hooks_enabled", L("Track Claude Code sessions (hooks)", "Suivre les sessions Claude Code (hooks)"), L("Hubkeep adds its hooks to ~/.claude/settings.json in WSL (a backup is kept) and removes them when you turn this off. They feed the live dashboard and the notifications.", "Hubkeep ajoute ses hooks dans ~/.claude/settings.json côté WSL (une sauvegarde est gardée) et les retire quand tu désactives. Ils alimentent le tableau de bord en direct et les notifications."))}
      {info && (
        <details>
          <summary>{tr(L("Hook command", "Commande des hooks"))}</summary>
          <p className="muted small">{tr(L("Used for SessionStart, UserPromptSubmit, Notification, Stop and SessionEnd:", "Utilisée pour SessionStart, UserPromptSubmit, Notification, Stop et SessionEnd :"))}</p>
          <Copyable value={info.hook_command} done={tr(L("Hook command copied", "Commande des hooks copiée"))} />
        </details>
      )}

      <h3>{tr(L("Server and projects", "Serveur et projets"))}</h3>
      {slide!("port", L("Local server port", "Port du serveur local"), { min: 1024, max: 65535 }, L("Restart needed after a change. The MCP address follows the port.", "Redémarrage nécessaire après un changement. L'adresse MCP suit le port."))}
      {text!("wsl_distro", L("WSL distribution", "Distribution WSL"), L("Empty = default distribution.", "Vide = distribution par défaut."), true)}
      {list!("roots", L("Project roots (WSL paths, one per line)", "Dossiers racines des projets (chemins WSL, un par ligne)"), L("A session started anywhere under a root is attached to that root's first-level folder. Windows drives are under /mnt/<letter>.", "Une session lancée sous une racine est rattachée au dossier de premier niveau. Les disques Windows sont sous /mnt/<lettre>."))}
      {list!("group_folders", L("Group folders", "Dossiers de regroupement"), L("Folders that contain projects instead of being one (e.g. School).", "Dossiers qui contiennent des projets au lieu d'en être un (ex. Epitech)."))}
      {list!("ignored_folders", L("Ignored folders (import)", "Dossiers ignorés (import)"))}
      {toggle("session_context", L("Tell new sessions about Hubkeep", "Présenter Hubkeep aux nouvelles sessions"), L("Adds a short note with the session id and the MCP tools to each agent's context.", "Ajoute au contexte de chaque agent une courte note avec l'id de session et les outils MCP."))}
    </>
  );
}

// what each MCP tool lets an agent do, shown next to its switch; tools missing here fall back to their English description
const MCP_TOOL_INFO: Record<string, [write: boolean, label: Txt]> = {
  list_projects: [false, L("List projects with their status, open items and active agents", "Lister les projets avec leur état, tickets ouverts et agents actifs")],
  get_project_context: [false, L("Read a project's backlog and recent sessions", "Lire le backlog et les sessions récentes d'un projet")],
  list_items: [false, L("Search tickets across projects", "Chercher dans les tickets de tous les projets")],
  get_item: [false, L("Read a ticket with its plan and screenshots", "Lire un ticket avec son plan et ses captures")],
  list_labels: [false, L("List the labels in use", "Lister les étiquettes utilisées")],
  list_events: [false, L("Read the event log", "Lire le journal des événements")],
  get_inbox: [false, L("Read the inbox notes to triage", "Lire les notes de la boîte de réception à trier")],
  report_task: [true, L("Report a session's current task and time estimate (live dashboard)", "Indiquer la tâche en cours d'une session et sa durée estimée (tableau de bord en direct)")],
  add_item: [true, L("Create tickets", "Créer des tickets")],
  update_item: [true, L("Edit tickets (status, priority, labels, move…)", "Modifier les tickets (statut, priorité, étiquettes, déplacement…)")],
  set_plan: [true, L("Write a ticket's plan", "Écrire le plan d'un ticket")],
  list_sessions: [false, L("See which agents work where, on what, and what they claimed", "Voir quels agents travaillent où, sur quoi, et ce qu'ils ont pris")],
  get_project_health: [false, L("Read a project's git health (branch, changes, PRs)", "Lire l'état git d'un projet (branche, modifs, PR)")],
  list_recaps: [false, L("Read the daily/weekly recaps", "Lire les récaps quotidiens et hebdomadaires")],
  claim_item: [true, L("Claim or release a ticket so other agents see it is taken", "Prendre ou rendre un ticket pour que les autres agents le voient pris")],
  notify_user: [true, L("Send you a message (notification panel)", "T'envoyer un message (panneau de notifications)")],
  add_comment: [true, L("Comment on tickets", "Commenter les tickets")],
  delete_item: [true, L("Delete tickets permanently (off by default)", "Supprimer définitivement des tickets (désactivé par défaut)")],
  update_project: [true, L("Edit a project's name, description, status, links", "Modifier le nom, la description, le statut et les liens d'un projet")],
  register_project: [true, L("Register a new project", "Enregistrer un nouveau projet")],
  set_project_logo: [true, L("Set a project's logo (from its repository) or color", "Définir le logo d'un projet (depuis son dépôt) ou sa couleur")],
};

function McpSection({ s, set, tr, toggle }: Common) {
  const [info, setInfo] = useState<Integration | null>(null);
  const [tools, setTools] = useState<{ name: string; description: string }[]>([]);
  useEffect(() => {
    api.integration().then(setInfo);
    api.mcpTools().then(setTools);
  }, []);
  const off = s.mcp_disabled_tools;
  const allow = (name: string, on: boolean) => set("mcp_disabled_tools", on ? off.filter((x) => x !== name) : [...off, name]);
  const isWrite = (name: string) => MCP_TOOL_INFO[name]?.[0] ?? true;
  const group = (write: boolean, title: Txt) => (
    <>
      <h3>{tr(title)}</h3>
      {tools.filter((t) => isWrite(t.name) === write).map((t) => (
        <div key={t.name} className="setting">
          <div>
            <div className="setting-label mono">{t.name}</div>
            <div className="muted small">{MCP_TOOL_INFO[t.name] ? tr(MCP_TOOL_INFO[t.name][1]) : t.description}</div>
          </div>
          <div className="setting-control">
            <input type="checkbox" className="switch" checked={!off.includes(t.name)} onChange={(e) => allow(t.name, e.target.checked)} aria-label={t.name} />
          </div>
        </div>
      ))}
    </>
  );
  const mcpAdd = info && `claude mcp add --scope user --transport http hubkeep ${info.mcp_url}`;
  const mcpJson = info && JSON.stringify({ mcpServers: { hubkeep: { type: "http", url: info.mcp_url } } }, null, 2);
  return (
    <>
      <h2>{tr(L("MCP server", "Serveur MCP"))}</h2>
      {toggle("mcp_enabled", L("Enable the MCP server", "Activer le serveur MCP"), L("Lets your agents report their task, read the backlog and create tickets. You connect it yourself in Claude Code.", "Permet à tes agents d'indiquer leur tâche, de lire le backlog et de créer des tickets. Tu le connectes toi-même dans Claude Code."))}
      {s.mcp_enabled && info && (
        <div className="panel status-panel">
          <p className="muted small">{tr(L("In a WSL terminal, run once:", "Dans un terminal WSL, lance une fois :"))}</p>
          <Copyable value={mcpAdd!} done={tr(L("Command copied", "Commande copiée"))} />
          <p className="muted small">{tr(L("Or add it to an .mcp.json / MCP config file:", "Ou ajoute-le à un fichier .mcp.json / de config MCP :"))}</p>
          <pre className="output mono">{mcpJson}</pre>
          <div className="row gap"><button className="btn small ghost" onClick={() => copy(mcpJson!, tr(L("JSON copied", "JSON copié")))}><Copy size={13} /> {tr(L("Copy JSON", "Copier le JSON"))}</button></div>
          <p className="muted small">{tr(L("Check it with /mcp inside Claude Code. The address changes if you change the port.", "Vérifie avec /mcp dans Claude Code. L'adresse change si tu changes le port."))}</p>
        </div>
      )}

      {s.mcp_enabled && tools.length > 0 && (
        <>
          <div className="row gap">
            <span className="muted small">{tr(L(`${tools.length - off.filter((x) => tools.some((t) => t.name === x)).length} of ${tools.length} tools allowed. A disabled tool is hidden from agents and refused if called.`, `${tools.length - off.filter((x) => tools.some((t) => t.name === x)).length} outils autorisés sur ${tools.length}. Un outil désactivé est caché aux agents et refusé s'il est appelé.`))}</span>
            <span style={{ flex: 1 }} />
            <button className="btn small ghost" onClick={() => set("mcp_disabled_tools", [])}>{tr(L("Allow all", "Tout autoriser"))}</button>
            <button className="btn small ghost" onClick={() => set("mcp_disabled_tools", tools.filter((t) => isWrite(t.name)).map((t) => t.name))}>{tr(L("Read only", "Lecture seule"))}</button>
          </div>
          {group(false, L("Read tools", "Outils de lecture"))}
          {group(true, L("Write tools", "Outils d'écriture"))}
        </>
      )}
    </>
  );
}

function AssistantSection({ s, set, tr, field, slide, toggle }: Common) {
  const t = useT();
  const agents = useAgents();
  const agent = s.assistant_agent;
  const info = agents[agent];
  const check = useAction();
  useEffect(() => { check.run(refreshStale); }, []);
  return (
    <>
      <h2>{tr(L("Assistant", "Assistant"))}</h2>
      <p className="muted small">{tr(L("The assistant prepares your tickets with one of your own tools, on your own plan: no API key. It reads the project and writes a detailed plan. It may only read: it never changes a file.", "L'assistant prépare tes tickets avec l'un de tes outils, sur ton abonnement : aucune clé API. Il lit le projet et écrit un plan détaillé. Il peut seulement lire : il ne modifie jamais un fichier."))}</p>
      <div className="agent-picks" role="radiogroup" aria-label={t("cAgent")}>
        {AGENT_IDS.map((id) => {
          const a = agents[id];
          return (
            <button key={id} role="radio" aria-checked={id === agent} className={`agent-pick ai-${id} ${id === agent ? "on" : ""}`} onClick={() => id !== agent && set({ assistant_agent: id, assistant_model: "", assistant_effort: "", assistant_summary_model: "" })}>
              <AgentMark agent={id} size={30} />
              <span><b>{AGENTS[id].name}</b><small className={a?.error ? "bad" : ""}>{t(a?.error ? problemKind(a.error) ?? "cProblem" : a?.models.length ? "cReady" : "cChecking")}</small></span>
            </button>
          );
        })}
      </div>
      {info?.error && <div className="notice danger new-problem"><Problem agent={agent} error={info.error} /><button className="btn small" disabled={check.busy} onClick={() => check.run(refreshAgents)}>{check.busy && <Spinner />} {t("cRecheck")}</button></div>}
      {field!(L("For tickets and plans", "Pour les tickets et les plans"), (
        <span className="row gap"><Choices agent={agent} info={info} className="" value={{ model: s.assistant_model, effort: s.assistant_effort }} onChange={(p) => set({ ...(p.model !== undefined && { assistant_model: p.model }), ...(p.effort !== undefined && { assistant_effort: p.effort }) })} /></span>
      ), L("A stronger model reads the code better, and uses more of your plan.", "Un modèle plus fort lit mieux le code, et consomme plus de ton abonnement."))}
      {field!(L("For summaries and recaps", "Pour les résumés et les récaps"), (
        <Select value={s.assistant_summary_model} label={t("cModel")} options={[{ value: "", label: tr(L("The same model", "Le même modèle")) }, ...(info?.models ?? []).map((m) => ({ value: m.value, label: m.name }))]} onChange={(v) => set("assistant_summary_model", v)} />
      ), L("A light model is enough.", "Un modèle léger suffit."))}
      {toggle("auto_summarize", L("Summarize each session when it ends", "Résumer chaque session à sa fin"))}
      {slide!("assistant_max_use", L("Work alone up to", "Travailler seul jusqu'à"), { min: 10, max: 100, step: 5, unit: L("%", "%") }, L("Share of your plan already used. Above it, triage and session summaries no longer start by themselves; what you ask for always runs. 100 = never stops.", "Part de ton abonnement déjà utilisée. Au-delà, le tri et les résumés de session ne démarrent plus tout seuls ; ce que tu demandes se lance toujours. 100 = ne s'arrête jamais."))}
      {field!(L("Custom instructions", "Instructions personnalisées"), <textarea rows={4} value={s.assistant_instructions} onChange={(e) => set("assistant_instructions", e.target.value)} />, L("Added to the assistant's instructions (conventions, ticket style…).", "Ajoutées aux consignes de l'assistant (conventions, style des tickets…)."))}
    </>
  );
}

function UpdatesSection({ tr, toggle }: Common) {
  const t = useT();
  const { update, installing, error } = useUpdate();
  const [version, setVersion] = useState("");
  const [upToDate, setUpToDate] = useState(false);
  const a = useAction();
  useEffect(() => { getVersion().then(setVersion); }, []);
  return (
    <>
      <h2>{tr(L("Updates", "Mises à jour"))}</h2>
      {toggle("auto_update", L("Check for updates automatically", "Vérifier les mises à jour automatiquement"), L("Updates come from GitHub releases and are signed.", "Les mises à jour viennent des releases GitHub et sont signées."))}
      <p className="row muted">{tr(L("Installed version:", "Version installée :"))} {version}</p>
      <div className="row gap">
        <button className="btn" disabled={a.busy || installing} onClick={() => a.run(async () => {
          setUpToDate(false);
          setUpToDate(!(await checkForUpdate()));
        })}>{a.busy && <Spinner />} {tr(L("Check now", "Vérifier maintenant"))}</button>
        {upToDate && !update && <span className="muted">{tr(L("You are up to date.", "Tu es à jour."))}</span>}
      </div>
      <ErrorLine error={a.error} />
      {update && (
        <div className="panel">
          <strong>{t("updateAvailable", { v: update.version })}</strong>
          {update.body && <RichMarkdown text={update.body} />}
          <div className="row gap">
            <button className="btn primary" disabled={installing} onClick={install}>{installing && <Spinner />} {t("installRestart")}</button>
          </div>
          <ErrorLine error={error} />
        </div>
      )}
    </>
  );
}

function About({ tr }: { tr: (x: Txt) => string }) {
  const [version, setVersion] = useState("");
  const [dir, setDir] = useState("");
  useEffect(() => {
    getVersion().then(setVersion);
    api.integration().then((i) => setDir(i.data_dir));
  }, []);
  return (
    <>
      <h2>Hubkeep {version}</h2>
      <p>{tr(L("A hub for your Claude Code agents and projects.", "Un hub pour tes agents Claude Code et tes projets."))}</p>
      <div className="row gap">
        <button className="btn" onClick={() => openUrl("https://github.com/romainlabed/Hubkeep")}>GitHub</button>
        <button className="btn ghost" onClick={() => openPath(dir)}>{tr(L("Open data folder", "Ouvrir le dossier de données"))}</button>
      </div>
      <p className="muted small mono">{dir}</p>
    </>
  );
}

const SAMPLE = ([["waiting", "claude"], ["working", "claude"], ["working", "codex"], ["background", "claude"], ["idle", "antigravity"], ["idle", "claude"]] as const).map(([state, agent]) => ({ state, agent })) satisfies Pick<Session, "state" | "agent">[];

const FEW: typeof SAMPLE = [{ state: "working", agent: "claude" }, { state: "working", agent: "codex" }, { state: "working", agent: "antigravity" }, { state: "idle", agent: "claude" }, { state: "idle", agent: "codex" }];
const STATE_COLORS = ["#f5a524", "#ef4444", "#ec4899", "#a855f7", "#3b82f6", "#14b8a6", "#22b866", "#94a3b8"];

type Field = (label: Txt, control: ReactNode, help?: Txt) => ReactNode;

/** Which AIs, which limits and which look: for the title bar's quotas and for the dashboard's. */
function QuotaFields({ bar, put, tr, field }: { bar: TopBar; put: (p: Partial<TopBar>) => void; tr: (x: Txt) => string; field: Field }) {
  const name = (x: string): Txt => ({ en: x, fr: x });
  const sw = (label: string, checked: boolean, onChange: (on: boolean) => void) => <input type="checkbox" className="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />;
  const toggle = (k: "quota_logo" | "quota_name" | "quota_short" | "quota_long" | "quota_reset", label: Txt) => field(label, sw(tr(label), bar[k], (on) => put({ [k]: on })));
  const styles: [TopBar["quota_style"], Txt][] = [["ring", L("Ring", "Anneau")], ["bar", L("Bar", "Barre")], ["fill", L("Filled bubble", "Bulle remplie")], ["blocks", L("Blocks", "Blocs")], ["text", L("Number", "Chiffre")]];
  return (
    <>
      {AGENT_IDS.map((id) => <Fragment key={id}>{field(name(AGENTS[id].name), <span className="row gap"><AgentMark agent={id} size={24} />{sw(AGENTS[id].name, bar.quota_agents.includes(id), (on) => put({ quota_agents: on ? [...bar.quota_agents, id] : bar.quota_agents.filter((x) => x !== id) }))}</span>)}</Fragment>)}
      {field(L("Percentages", "Pourcentages"), (
        <div className="looks" role="group" aria-label={tr(L("Percentages", "Pourcentages"))}>
          {styles.map(([v, l]) => <button key={v} className={bar.quota_style === v ? "on" : ""} aria-pressed={bar.quota_style === v} onClick={() => put({ quota_style: v })}><span className="look-sample" aria-hidden><span className="tb-quota"><UsePill value={64} look={v}>5 h</UsePill></span></span>{tr(l)}</button>)}
        </div>
      ))}
      {toggle("quota_logo", L("Logo", "Logo"))}
      {toggle("quota_name", L("Name", "Nom"))}
      {toggle("quota_short", L("Short limit (5 h)", "Limite courte (5 h)"))}
      {toggle("quota_long", L("Long limit (7 days, 30 days)", "Limite longue (7 jours, 30 jours)"))}
      {toggle("quota_reset", L("When it starts again", "Moment de la remise à zéro"))}
    </>
  );
}

/** Size of the bubbles of one bar: the title bar and the chat each have their own. */
function BubbleSize({ size, even, def, tr, field, onChange }: { size: number; even: boolean; def?: number; tr: (x: Txt) => string; field: Field; onChange: (size: number, even: boolean) => void }) {
  const height = L("Size of the bubbles", "Taille des bulles");
  const same = L("Same width", "Même largeur");
  return (
    <>
      {field(height, <Slider value={size} def={def ?? 22} min={18} max={30} unit="px" label={tr(height)} resetLabel={tr(L("Default", "Par défaut"))} onChange={(v) => onChange(v, even)} />, L("For this bar only; text and icons follow.", "Pour cette barre seulement ; le texte et les icônes suivent."))}
      {field(same, <input type="checkbox" className="switch" aria-label={tr(same)} checked={even} onChange={(e) => onChange(size, e.target.checked)} />, L("A longer text is cut, hover to read it. Off: each bubble fits its text.", "Un texte trop long est coupé, survole-le pour le lire. Désactivé : chaque bulle s'ajuste à son texte."))}
    </>
  );
}

/** How often the quotas are read: one setting, shown wherever quotas are set up. */
function QuotaRefresh({ s, set, tr, field, def }: { s: Settings; set: Common["set"]; tr: (x: Txt) => string; field: Field; def?: number }) {
  const t = useT();
  const lang = useLang();
  const info = useAgents();
  const now = useAction();
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 10_000); return () => clearInterval(id); }, []);
  const label = L("Read the quotas every", "Lire les quotas toutes les");
  return (
    <>
      {field(label, <Slider value={s.quota_refresh_min} def={def ?? 5} min={1} max={60} unit="min" label={tr(label)} resetLabel={tr(L("Default", "Par défaut"))} onChange={(v) => set("quota_refresh_min", v)} />, L("For the top bar, the dashboard and the widget, while one of them is visible. Costs nothing on your plans.", "Pour la barre du haut, le tableau de bord et le widget, quand l'un d'eux est visible. Ne consomme pas tes abonnements."))}
      {field(L("Last reading", "Dernière lecture"), (
        <span className="row gap">
          {AGENT_IDS.map((id) => <span key={id} className="row gap small muted"><AgentMark agent={id} size={18} /> {info[id]?.limits_at ? timeAgo(info[id].limits_at, lang) : t("quotaNone")}</span>)}
          <button className="btn small" disabled={now.busy} onClick={() => now.run(refreshAgents)}>{now.busy ? <Spinner /> : <RotateCcw size={13} />} {tr(L("Read now", "Lire maintenant"))}</button>
        </span>
      ))}
      <ErrorLine error={now.error} />
    </>
  );
}

function DashboardSection({ s, set, tr, field, def, minutes }: { minutes?: number; s: Settings; set: Common["set"]; tr: (x: Txt) => string; field: Field; def?: TopBar }) {
  const info = useAgents();
  const linked = s.dashboard_linked;
  const bar = linked ? s.top_bar : s.dashboard_bar;
  const put = (p: Partial<TopBar>) => set({ dashboard_bar: { ...s.dashboard_bar, ...p } });
  const link = L("Same as the top bar", "Lier à la barre du haut");
  const show = L("Show the quotas", "Afficher les quotas");
  return (
    <>
      <h2>{tr(L("Dashboard", "Tableau de bord"))}</h2>
      <h3>{tr(L("AI quotas", "Quotas des IA"))}</h3>
      {bar.quotas && bar.quota_agents.length > 0 && (
        <div className="dash-preview" aria-label={tr(L("Preview", "Aperçu"))}>
          <span className="muted small">{tr(L("Preview", "Aperçu"))}</span>
          <div className="quotas">{AGENT_IDS.filter((id) => bar.quota_agents.includes(id)).map((id) => <QuotaItem key={id} id={id} info={info[id]} bar={bar} card />)}</div>
        </div>
      )}
      {field(link, <input type="checkbox" className="switch" aria-label={tr(link)} checked={linked} onChange={(e) => set({ dashboard_linked: e.target.checked })} />, L("The AIs shown and their look then follow the Top bar section. The size stays.", "Les IA affichées et leur style suivent alors la section Barre du haut. La taille ne change pas."))}
      <QuotaRefresh s={s} set={set} tr={tr} field={field} def={minutes} />
      {!linked && (
        <>
          {field(show, <input type="checkbox" className="switch" aria-label={tr(show)} checked={bar.quotas} onChange={(e) => put({ quotas: e.target.checked })} />)}
          {bar.quotas && <QuotaFields bar={bar} put={put} tr={tr} field={field} />}
          {def && <div className="row"><button className="btn" onClick={() => set({ dashboard_bar: def })}><RotateCcw size={14} /> {tr(L("Back to defaults", "Rétablir les valeurs par défaut"))}</button></div>}
        </>
      )}
    </>
  );
}

const BAR_ITEMS: Record<ChatBarId, Txt> = {
  agent: L("Agent and model", "IA et modèle"), branch: L("Branch", "Branche"), context: L("Context", "Contexte"), time: L("Work time", "Temps de travail"),
  tokens: L("Tokens", "Tokens"), cost: L("API cost", "Coût API"), quotas: L("Quotas", "Quotas"),
};
type BarLook = Omit<ChatBarItem, "id" | "side">;
const PLAIN: Partial<BarLook> = { bubble: "soft", color: "", icon: true, join: false };
const usualWords = (id: ChatBarId) => !["branch", "time", "cost"].includes(id);
/** A look for all of them at once; each can then be changed alone. */
const PRESETS: [Txt, (id: ChatBarId) => Partial<BarLook>][] = [
  [L("Bubbles", "Bulles"), (id) => ({ ...PLAIN, words: usualWords(id) })],
  [L("One color each", "Une couleur chacune"), (id) => ({ ...PLAIN, words: usualWords(id), color: { branch: "#ec4899", time: "#3b82f6", tokens: "#a855f7", cost: "#22b866" }[id as string] ?? "" })],
  [L("With words", "Avec les mots"), () => ({ ...PLAIN, icon: false, words: true })],
  [L("Joined", "Accolées"), (id) => ({ ...PLAIN, words: usualWords(id), join: true })],
  [L("No bubble", "Sans bulle"), (id) => ({ ...PLAIN, words: usualWords(id), bubble: "none" })],
];

/** The bar under a conversation: each element has its place and its own look. */
function ChatSection({ s, set, tr, field, def }: { s: Settings; set: Common["set"]; tr: (x: Txt) => string; field: Field; def?: ChatBar }) {
  const t = useT();
  const bar = s.chat_bar;
  const claude = useAgents().claude;
  const [open, setOpen] = useState<ChatBarId | null>(null);
  const put = (items: ChatBarItem[], p: Partial<ChatBar> = {}) => set("chat_bar", { ...bar, ...p, items });
  const sample = (items: ChatBarItem[]) => <InfoBar bar={{ ...bar, items }} info={claude} c={{ agent: "claude", model: "", branch: "feat/chat", context: 64_000, context_window: 200_000 }} total={{ ms: 134_000, tokens: 119_300, cost: 0.32 }} />;
  const alone = (x: ChatBarItem, p: Partial<BarLook> = {}) => sample([{ ...x, side: "left", ...p }]);
  const move = (from: number, to: number) => to >= 0 && to < bar.items.length && put(moveTo(bar.items, from, to));
  const rows = useReorder(bar.items, put);
  const sure = (items: ChatBarItem[], msg: Txt, p?: Partial<ChatBar>) => { put(items, p); toast(tr(msg), false, { label: t("undo"), run: () => put(bar.items) }); };
  const more = (x: ChatBarItem) => {
    const change = (p: Partial<ChatBarItem>) => put(bar.items.map((y) => (y.id === x.id ? { ...y, ...p } : y)));
    const gauge = x.id === "context" || x.id === "quotas";
    const looks = <K extends "bubble" | "gauge">(k: K, label: Txt, options: [ChatBarItem[K], Txt][]) => field(label, (
      <div className="looks" role="group" aria-label={tr(label)}>
        {options.map(([v, l]) => <button key={v} className={x[k] === v ? "on" : ""} aria-pressed={x[k] === v} onClick={() => change({ [k]: v })}><span className="look-sample" aria-hidden>{alone(x, { [k]: v })}</span>{tr(l)}</button>)}
      </div>
    ));
    const toggle = (k: "icon" | "words" | "join" | "reset", label: Txt, help?: Txt) => field(label, <input type="checkbox" className="switch" aria-label={tr(label)} checked={x[k]} onChange={(e) => change({ [k]: e.target.checked })} />, help);
    return (
      <div className="bar-more">
        {gauge && looks("gauge", L("Gauge", "Jauge"), [["ring", L("Ring", "Anneau")], ["bar", L("Bar", "Barre")], ["fill", L("Filled bubble", "Bulle remplie")], ["blocks", L("Blocks", "Blocs")], ["text", L("Number", "Chiffre")]])}
        {!(gauge && x.gauge === "fill") && looks("bubble", L("Bubble", "Bulle"), [["soft", L("Soft", "Douce")], ["full", L("Solid", "Pleine")], ["outline", L("Outline", "Contour")], ["none", L("None", "Sans bulle")]])}
        {field(L("Color", "Couleur"), (
          <span className="row gap">
            <button className={`btn small ${x.color ? "ghost" : ""}`} aria-pressed={!x.color} onClick={() => change({ color: "" })}>{tr(L("Automatic", "Automatique"))}</button>
            <ColorRow label={tr(BAR_ITEMS[x.id])} value={x.color} onPick={(color) => change({ color })} tr={tr} />
          </span>
        ), gauge ? L("Orange from 60% and red from 85% stay, as a warning.", "L'orange dès 60 % et le rouge dès 85 % restent, comme alerte.") : L("Automatic: the color of the AI you talk to.", "Automatique : la couleur de l'IA à qui tu parles."))}
        {!gauge && toggle("icon", x.id === "agent" ? L("Logo", "Logo") : L("Icon", "Icône"))}
        {toggle("words", x.id === "agent" ? L("Name of the model", "Nom du modèle") : x.id === "quotas" ? L("Length (5 h, 7 d)", "Durée (5 h, 7 j)") : L("In words", "Avec le mot"))}
        {x.id === "quotas" && toggle("reset", L("When it starts again", "Moment de la remise à zéro"))}
        {toggle("join", L("Joined to the next one", "Accolé au suivant"), L("They then make one bubble in several parts.", "Ils forment alors une seule bulle en plusieurs parties."))}
      </div>
    );
  };
  return (
    <>
      <h2>{tr(L("Chat", "Chat"))}</h2>
      <h3>{tr(L("Bar under the conversation", "Barre sous la conversation"))}</h3>
      <div className="dash-preview" aria-label={tr(L("Preview", "Aperçu"))}>
        <span className="muted small">{tr(L("Preview", "Aperçu"))}</span>
        {sample(rows.items)}
      </div>
      <BubbleSize size={bar.size} even={bar.even} def={def?.size} tr={tr} field={field} onChange={(size, even) => put(bar.items, { size, even })} />
      {field(L("Each element", "Chaque élément"), (
        <div className="bar-items" data-rows>
          {rows.items.map((x, i) => (
            <div key={x.id} className={`bar-item ${x.side} ${open === x.id ? "open" : ""} ${rows.at === i ? "dragging" : ""}`}>
              <div className="bar-head">
                <button className="grip" title={tr(L("Drag, or use the arrow keys, to reorder", "Glisse, ou utilise les flèches, pour réordonner"))} aria-label={`${tr(BAR_ITEMS[x.id])} : ${tr(L("reorder", "réordonner"))}`}
                  onPointerDown={(e) => rows.start(e, i)} onKeyDown={(e) => { const step = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (step) { e.preventDefault(); move(i, i + step); } }}><GripVertical size={14} /></button>
                <button className="bar-open" aria-expanded={open === x.id} aria-label={`${tr(BAR_ITEMS[x.id])} : ${tr(L("customize", "personnaliser"))}`} onClick={() => setOpen(open === x.id ? null : x.id)}>
                  {open === x.id ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<b>{tr(BAR_ITEMS[x.id])}</b>{alone(x)}
                </button>
                <div className="segmented" role="group" aria-label={tr(BAR_ITEMS[x.id])}>
                  {([["left", L("Left", "Gauche")], ["right", L("Right", "Droite")], ["off", L("Hidden", "Masqué")]] as const).map(([v, l]) => (
                    <button key={v} className={x.side === v ? "on" : ""} aria-pressed={x.side === v} onClick={() => put(bar.items.map((y) => (y.id === x.id ? { ...y, side: v } : y)))}>{tr(l)}</button>
                  ))}
                </div>
              </div>
              {open === x.id && more(x)}
            </div>
          ))}
        </div>
      ), L("Click one to change its look, drag its handle to move it. It only shows when the agent tells it: no cost for Codex, only the time for Antigravity.", "Clique sur un élément pour changer son style, glisse sa poignée pour le déplacer. Il n'apparaît que si l'agent le donne : pas de coût pour Codex, seulement le temps pour Antigravity."))}
      <div className="presets">
        {field(L("All at once", "Tout d'un coup"), (
          <div className="looks" role="group" aria-label={tr(L("All at once", "Tout d'un coup"))}>
            {PRESETS.map(([l, look]) => {
              const next = bar.items.map((x) => ({ ...x, ...look(x.id) }));
              return <button key={l.en} onClick={() => sure(next, L("Look given to every element", "Style donné à tous les éléments"))}><span className="look-sample" aria-hidden>{sample(next.filter((x) => ["time", "tokens", "cost"].includes(x.id)).map((x) => ({ ...x, side: "left" })))}</span>{tr(l)}</button>;
            })}
          </div>
        ), L("Gives the same look to every element, whatever you had chosen. Places do not change.", "Donne le même style à tous les éléments, à la place de tes choix. Leur position ne change pas."))}
      </div>
      {def && <div className="row"><button className="btn" onClick={() => sure(def.items, L("Back to defaults", "Valeurs par défaut rétablies"), def)}><RotateCcw size={14} /> {tr(L("Back to defaults", "Rétablir les valeurs par défaut"))}</button></div>}
    </>
  );
}

/** Colors to click, then a picker for any other. */
function ColorRow({ label, value, onPick, tr }: { label: string; value: string; onPick: (c: string) => void; tr: (x: Txt) => string }) {
  const own = !!value && !STATE_COLORS.includes(value);
  return (
    <span className="color-row" role="group" aria-label={`${label} : ${tr(L("color", "couleur"))}`}>
      {STATE_COLORS.map((c) => <button key={c} className={`swatch ${value === c ? "on" : ""}`} style={{ background: c }} aria-label={c} aria-pressed={value === c} onClick={() => onPick(c)} />)}
      <label className={`swatch custom ${own ? "on" : ""}`} style={own ? { background: value } : undefined} title={tr(L("Another color", "Autre couleur"))}>
        <Pipette size={12} /><input type="color" value={value || "#000000"} aria-label={`${label} : ${tr(L("another color", "autre couleur"))}`} onChange={(e) => onPick(e.target.value)} />
      </label>
    </span>
  );
}

/** The color of each state, the same wherever an agent is shown. */
function AgentColorFields({ s, set, tr, field, def }: { s: Settings; set: Common["set"]; tr: (x: Txt) => string; field: Field; def?: AgentColors }) {
  const t = useT();
  const pick = (state: keyof AgentColors, c: string) => set("agent_colors", { ...s.agent_colors, [state]: c });
  return (
    <>
      <h3>{tr(L("Agent colors", "Couleurs des agents"))}</h3>
      <p className="muted small">{tr(L("The same everywhere: top bar, list of agents, sessions, chat and notifications.", "Les mêmes partout : barre du haut, liste des agents, sessions, chat et notifications."))}</p>
      {BAR_STATES.map(([state, key]) => {
        const color = s.agent_colors[state];
        return <Fragment key={state}>{field({ en: t(key), fr: t(key) }, (
          <span className="row gap">
            <StateBadge state={state} />
            <ColorRow label={t(key)} value={color} onPick={(c) => pick(state, c)} tr={tr} />
          </span>
        ))}</Fragment>;
      })}
      {def && <div className="row"><button className="btn" onClick={() => set("agent_colors", def)}><RotateCcw size={14} /> {tr(L("Back to default colors", "Rétablir les couleurs par défaut"))}</button></div>}
    </>
  );
}

/** Whether and how the running agents show: for the title bar and for the widget. */
function AgentFields({ bar, put, tr, field, help }: { bar: TopBar; put: (p: Partial<TopBar>) => void; tr: (x: Txt) => string; field: Field; help: Txt }) {
  const t = useT();
  const flip = (list: string[], x: string, on: boolean) => (on ? [...list, x] : list.filter((y) => y !== x));
  const name = (x: string): Txt => ({ en: x, fr: x });
  const sw = (label: string, checked: boolean, onChange: (on: boolean) => void) => <input type="checkbox" className="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />;
  const toggle = (k: "agents" | "overlap", label: Txt, help?: Txt) => field(label, sw(tr(label), bar[k], (on) => put({ [k]: on })), help);
  // each choice shows what it gives in the bar
  const looks = <K extends "display" | "shape" | "motion">(k: K, label: Txt, options: [TopBar[K], Txt][], sample: (b: TopBar) => ReactNode) => field(label, (
    <div className="looks" role="group" aria-label={tr(label)}>
      {options.map(([v, l]) => <button key={v} className={bar[k] === v ? "on" : ""} aria-pressed={bar[k] === v} onClick={() => put({ [k]: v })}><span className="look-sample" aria-hidden>{sample({ ...bar, [k]: v })}</span>{tr(l)}</button>)}
    </div>
  ));
  const dots = (b: TopBar) => <AgentDots sessions={FEW} bar={{ ...b, states: ["working", "idle"] }} />;
  return (
    <>
      <h3>{tr(L("Agents", "Agents"))}</h3>
      {toggle("agents", L("Show the agents", "Afficher les agents"), help)}
      {bar.agents && (
        <>
          {looks("display", L("Display", "Affichage"), [["each", L("One per agent", "Un par agent")], ["both", L("With the number", "Avec le nombre")], ["count", L("Number only", "Nombre seul")], ["meter", L("Single bar", "Barre unique")]], dots)}
          {bar.display !== "meter" && looks("shape", L("Shape", "Forme"), [["dot", L("Dot", "Rond")], ["square", L("Square", "Carré")], ["bar", L("Bar", "Barre")], ["diamond", L("Diamond", "Losange")], ["logo", L("Logo, state color", "Logo, couleur de l'état")], ["color", L("Logo, own colors", "Logo, ses couleurs")]], (b) => dots({ ...b, display: "each" }))}
          {(bar.display === "each" || bar.display === "both") && toggle("overlap", L("Overlap", "Superposer"), L("Agents in the same state overlap a little.", "Les agents dans le même état se chevauchent un peu."))}
          {looks("motion", L("Agents at work", "Agents qui travaillent"), [["halo", L("Halo", "Halo")], ["pulse", L("Pulse", "Pulsation")], ["wave", L("Wave", "Vague")], ["none", L("Still", "Fixe")]], dots)}
          {BAR_STATES.map(([state, key]) => <Fragment key={state}>{field(name(t(key)), (
            <span className="row gap"><StateBadge state={state} />{sw(t(key), bar.states.includes(state), (on) => put({ states: flip(bar.states, state, on) }))}</span>
          ))}</Fragment>)}
        </>
      )}
    </>
  );
}

/** One AI at a time or all of them: for the title bar and for the widget. */
function QuotaTurns({ bar, put, tr, field, def }: { bar: TopBar; put: (p: Partial<TopBar>) => void; tr: (x: Txt) => string; field: Field; def?: TopBar }) {
  const one = L("One AI at a time", "Une IA à la fois");
  const every = L("Change every", "Changer toutes les");
  return (
    <>
      {field(one, <input type="checkbox" className="switch" aria-label={tr(one)} checked={bar.quota_rotate} onChange={(e) => put({ quota_rotate: e.target.checked })} />, L("They take turns; hovering pauses. Off: all side by side; when room is short, the names go first, then the dates.", "Elles s'affichent à tour de rôle, en pause au survol. Désactivé : toutes côte à côte, et si la place manque les noms disparaissent, puis les dates."))}
      {bar.quota_rotate && field(every, <Slider value={bar.quota_seconds} def={def?.quota_seconds ?? 10} min={2} max={60} unit="s" label={tr(every)} resetLabel={tr(L("Default", "Par défaut"))} onChange={(quota_seconds) => put({ quota_seconds })} />)}
    </>
  );
}

/** What the title bar or the widget shows, with sample agents. */
function BarPreview({ bar, tr }: { bar: TopBar; tr: (x: Txt) => string }) {
  return (
    <div className="bar-preview" aria-label={tr(L("Preview", "Aperçu"))}>
      <span className="muted small">{tr(L("Preview", "Aperçu"))}</span>
      {bar.quotas && <QuotaTicker bar={bar} />}
      {bar.agents && <span className="tb-text"><AgentDots sessions={SAMPLE} bar={bar} /></span>}
    </div>
  );
}

function TopBarSection({ s, set, tr, field, def, minutes }: { minutes?: number; s: Settings; set: Common["set"]; tr: (x: Txt) => string; field: Field; def?: TopBar }) {
  const bar = s.top_bar;
  const put = (p: Partial<TopBar>) => set("top_bar", { ...bar, ...p });
  const show = L("Show the quotas", "Afficher les quotas");
  return (
    <>
      <h2>{tr(L("Top bar", "Barre du haut"))}</h2>
      <BarPreview bar={bar} tr={tr} />
      <AgentFields bar={bar} put={put} tr={tr} field={field} help={L("One color per state, chosen in Appearance. Click them for the list.", "Une couleur par état, à choisir dans Apparence. Un clic ouvre la liste.")} />

      <h3>{tr(L("AI quotas", "Quotas des IA"))}</h3>
      {field(show, <input type="checkbox" className="switch" aria-label={tr(show)} checked={bar.quotas} onChange={(e) => put({ quotas: e.target.checked })} />)}
      {bar.quotas && (
        <>
          <QuotaRefresh s={s} set={set} tr={tr} field={field} def={minutes} />
          <BubbleSize size={bar.quota_size} even={bar.quota_even} def={def?.quota_size} tr={tr} field={field} onChange={(quota_size, quota_even) => put({ quota_size, quota_even })} />
          <QuotaTurns bar={bar} put={put} tr={tr} field={field} def={def} />
          <QuotaFields bar={bar} put={put} tr={tr} field={field} />
        </>
      )}
      {def && <div className="row"><button className="btn" onClick={() => set("top_bar", def)}><RotateCcw size={14} /> {tr(L("Back to defaults", "Rétablir les valeurs par défaut"))}</button></div>}
    </>
  );
}

function WidgetSection({ s, set, tr, field, toggle, def, minutes }: { minutes?: number; s: Settings; set: Common["set"]; tr: (x: Txt) => string; field: Field; toggle: Common["toggle"]; def?: TopBar }) {
  const bar = s.widget_linked ? s.top_bar : s.widget_bar;
  const put = (p: Partial<TopBar>) => set({ widget_bar: { ...s.widget_bar, ...p } });
  const show = L("Show the quotas", "Afficher les quotas");
  return (
    <>
      <h2>{tr(L("Widget", "Widget"))}</h2>
      <BarPreview bar={bar} tr={tr} />
      {toggle("widget", L("Show on the taskbar", "Afficher sur la barre des tâches"), L("The quotas and the agents stay in view over the Windows taskbar, even with Hubkeep closed to the tray. Drag it by its left edge.", "Les quotas et les agents restent visibles sur la barre des tâches Windows, même quand Hubkeep est rangé dans la zone de notification. Déplace-le par son bord gauche."))}
      {s.widget && (
        <>
          {toggle("widget_linked", L("Same as the top bar", "Lier à la barre du haut"), L("What it shows and its look then follow the Top bar section.", "Son contenu et son style suivent alors la section Barre du haut."))}
          <QuotaRefresh s={s} set={set} tr={tr} field={field} def={minutes} />
          {!s.widget_linked && (
            <>
              <AgentFields bar={bar} put={put} tr={tr} field={field} help={L("Click them for the dashboard.", "Un clic ouvre le tableau de bord.")} />
              <h3>{tr(L("AI quotas", "Quotas des IA"))}</h3>
              {field(show, <input type="checkbox" className="switch" aria-label={tr(show)} checked={bar.quotas} onChange={(e) => put({ quotas: e.target.checked })} />)}
              {bar.quotas && (
                <>
                  <BubbleSize size={bar.quota_size} even={bar.quota_even} def={def?.quota_size} tr={tr} field={field} onChange={(quota_size, quota_even) => put({ quota_size, quota_even })} />
                  <QuotaTurns bar={bar} put={put} tr={tr} field={field} def={def} />
                  <QuotaFields bar={bar} put={put} tr={tr} field={field} />
                </>
              )}
              {def && <div className="row"><button className="btn" onClick={() => set({ widget_bar: def })}><RotateCcw size={14} /> {tr(L("Back to defaults", "Rétablir les valeurs par défaut"))}</button></div>}
            </>
          )}
        </>
      )}
    </>
  );
}
