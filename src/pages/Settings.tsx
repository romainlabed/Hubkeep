import { getVersion } from "@tauri-apps/api/app";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { check } from "@tauri-apps/plugin-updater";
import { Bell, Bot, CheckCircle2, Copy, Download, Info, Monitor, Network, Moon, NotebookText, Palette, Plug, RotateCcw, Sun, TerminalSquare, XCircle } from "lucide-react";
import { ReactNode, useEffect, useRef, useState } from "react";
import { Select, Slider, toast } from "../components/controls";
import { installUpdate } from "../components/UpdateBanner";
import { ErrorLine, Spinner } from "../components/ui";
import { api, type Integration, type Settings } from "../lib/api";
import { compact } from "../lib/format";
import { useAction } from "../lib/hooks";
import { useLang } from "../lib/i18n";

// Settings carry many labels; they live here as [en, fr] to keep i18n.ts readable.
const L = (en: string, fr: string) => ({ en, fr });
type Txt = { en: string; fr: string };

const SECTIONS: [string, ReactNode, Txt][] = [
  ["appearance", <Palette size={16} />, L("Appearance", "Apparence")],
  ["general", <Monitor size={16} />, L("General", "Général")],
  ["integration", <Plug size={16} />, L("Integration", "Intégration")],
  ["mcp", <Network size={16} />, L("MCP server", "Serveur MCP")],
  ["agents", <TerminalSquare size={16} />, L("Agents & terminal", "Agents et terminal")],
  ["assistant", <Bot size={16} />, L("Assistant", "Assistant")],
  ["notifications", <Bell size={16} />, L("Notifications", "Notifications")],
  ["recaps", <NotebookText size={16} />, L("Recaps & health", "Récaps et santé")],
  ["updates", <Download size={16} />, L("Updates", "Mises à jour")],
  ["about", <Info size={16} />, L("About", "À propos")],
];

const ACCENTS = ["#7c5cff", "#3b82f6", "#0ea5a4", "#16a34a", "#e11d74", "#f97316"];
const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"];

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
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    const next = { ...s, [k]: v };
    setS(next);
    onChange(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => api.saveSettings(next).then(setNotes, (e) => setNotes([String(e)])), 400);
  };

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
        {notes.filter((n) => n !== "restart").map((n) => <p key={n} className="notice danger">{n}</p>)}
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
          </>
        )}

        {section === "general" && (
          <>
            <h2>{tr(L("General", "Général"))}</h2>
            {toggle("autostart", L("Start with Windows", "Lancer au démarrage de Windows"), L("Hubkeep must run to receive agent events.", "Hubkeep doit tourner pour recevoir les événements des agents."))}
            {toggle("start_minimized", L("Start minimized to the tray", "Démarrer réduit dans la zone de notification"))}
            {toggle("close_to_tray", L("Closing the window keeps Hubkeep in the tray", "Fermer la fenêtre garde Hubkeep dans la zone de notification"))}
            {text("capture_shortcut", L("Quick capture shortcut", "Raccourci de capture rapide"), L("Global, e.g. CommandOrControl+Shift+H. Take a screenshot with Win+Shift+S, press the shortcut, paste.", "Global, ex. CommandOrControl+Shift+H. Fais une capture avec Win+Maj+S, appuie sur le raccourci, colle."), true)}
          </>
        )}

        {section === "integration" && <IntegrationSection s={s} set={set} tr={tr} field={field} slide={slide} text={text} list={list} toggle={toggle} />}

        {section === "mcp" && <McpSection s={s} set={set} tr={tr} toggle={toggle} />}

        {section === "agents" && (
          <>
            <h2>{tr(L("Agents & terminal", "Agents et terminal"))}</h2>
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
            {toggle("notify_waiting", L("An agent waits for an answer or a permission", "Un agent attend une réponse ou une permission"))}
            {toggle("notify_done", L("An agent finished its turn", "Un agent a terminé son tour"))}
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
  set: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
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
  report_task: [true, L("Report the current task of a session (live dashboard)", "Indiquer la tâche en cours d'une session (tableau de bord en direct)")],
  add_item: [true, L("Create tickets", "Créer des tickets")],
  update_item: [true, L("Edit tickets (status, priority, labels, move…)", "Modifier les tickets (statut, priorité, étiquettes, déplacement…)")],
  set_plan: [true, L("Write a ticket's plan", "Écrire le plan d'un ticket")],
  list_sessions: [false, L("See which agents work where, on what, and what they claimed", "Voir quels agents travaillent où, sur quoi, et ce qu'ils ont pris")],
  get_project_health: [false, L("Read a project's git health (branch, changes, PRs)", "Lire l'état git d'un projet (branche, modifs, PR)")],
  list_recaps: [false, L("Read the daily/weekly recaps", "Lire les récaps quotidiens et hebdomadaires")],
  claim_item: [true, L("Claim or release a ticket so other agents see it is taken", "Prendre ou rendre un ticket pour que les autres agents le voient pris")],
  notify_user: [true, L("Send you a message (notification panel and Windows notification)", "T'envoyer un message (panneau de notifications et notification Windows)")],
  add_comment: [true, L("Comment on tickets", "Commenter les tickets")],
  delete_item: [true, L("Delete tickets permanently (off by default)", "Supprimer définitivement des tickets (désactivé par défaut)")],
  update_project: [true, L("Edit a project's name, description, status, links", "Modifier le nom, la description, le statut et les liens d'un projet")],
  register_project: [true, L("Register a new project", "Enregistrer un nouveau projet")],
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
  const lang = useLang();
  const [hasKey, setHasKey] = useState(false);
  const [key, setKey] = useState("");
  const [usage, setUsage] = useState<{ day: string; input_tokens: number; output_tokens: number }[]>([]);
  const a = useAction();
  useEffect(() => {
    api.hasApiKey().then(setHasKey);
    api.usage().then(setUsage);
  }, []);
  // keep a model typed in an older version selectable
  const modelSelect = (k: "model" | "summary_model") => (
    <Select value={s[k]} options={[...new Set([...MODELS, s[k]])].map((m) => ({ value: m, label: <span className="mono">{m}</span> }))} onChange={(v) => set(k, v)} />
  );
  const days = [...usage].reverse();
  const max = Math.max(1, ...days.map((d) => d.input_tokens + d.output_tokens));

  return (
    <>
      <h2>{tr(L("Assistant", "Assistant"))}</h2>
      {field!(L("Claude API key", "Clé API Claude"), (
        <div className="row gap">
          {hasKey ? <span className="badge ok-badge"><CheckCircle2 size={12} /> {tr(L("Saved in Windows Credential Manager", "Enregistrée dans le Gestionnaire d'identifiants Windows"))}</span> : null}
          <input type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} />
          <button className="btn primary" disabled={!key.trim()} onClick={() => a.run(async () => { await api.setApiKey(key); setKey(""); setHasKey(true); })}>{tr(L("Save", "Enregistrer"))}</button>
          {hasKey && <button className="btn ghost danger" onClick={() => a.run(async () => { await api.deleteApiKey(); setHasKey(false); })}>{tr(L("Remove", "Retirer"))}</button>}
        </div>
      ), L("Create one at platform.claude.com → API keys. Never stored in plain text.", "À créer sur platform.claude.com → API keys. Jamais stockée en clair."))}
      <ErrorLine error={a.error} />
      {field!(L("Assistant model", "Modèle de l'assistant"), modelSelect("model"))}
      {field!(L("Model for summaries and recaps", "Modèle des résumés et récaps"), modelSelect("summary_model"))}
      {field!(L("Effort", "Effort"), (
        <Select value={s.effort} label="effort" options={["low", "medium", "high", "xhigh", "max"].map((v) => ({ value: v, label: v }))} onChange={(v) => set("effort", v)} />
      ), L("Higher effort thinks more and costs more.", "Plus d'effort réfléchit davantage et coûte plus."))}
      {toggle("auto_summarize", L("Summarize each session when it ends", "Résumer chaque session à sa fin"))}
      {slide!("daily_token_cap", L("Daily token cap", "Plafond quotidien de tokens"), { min: 0, max: 10_000_000, step: 100_000, unit: L("tokens", "tokens"), format: (n) => compact(n, lang) }, L("0 = unlimited.", "0 = illimité."))}
      {field!(L("Custom instructions", "Instructions personnalisées"), <textarea rows={4} value={s.assistant_instructions} onChange={(e) => set("assistant_instructions", e.target.value)} />, L("Added to the assistant's instructions (conventions, ticket style…).", "Ajoutées aux consignes de l'assistant (conventions, style des tickets…)."))}
      <h3>{tr(L("Token usage, last 30 days", "Tokens consommés, 30 derniers jours"))}</h3>
      {days.length === 0 ? <p className="muted">—</p> : (
        <>
          <div className="usage-chart" role="img" aria-label="usage">
            {days.map((d) => {
              const total = d.input_tokens + d.output_tokens;
              return (
                <div key={d.day} className="usage-col" title={`${d.day} : ${compact(total, lang)} tokens (${compact(d.input_tokens, lang)} in / ${compact(d.output_tokens, lang)} out)`}>
                  <div className="usage-bar" style={{ height: `${(total / max) * 100}%` }} />
                </div>
              );
            })}
          </div>
          <details>
            <summary>{tr(L("Table", "Tableau"))}</summary>
            <table className="table"><tbody>{usage.map((d) => <tr key={d.day}><td>{d.day}</td><td>{compact(d.input_tokens, lang)} in</td><td>{compact(d.output_tokens, lang)} out</td></tr>)}</tbody></table>
          </details>
        </>
      )}
    </>
  );
}

function UpdatesSection({ tr, toggle }: Common) {
  const [state, setState] = useState<string | null>(null);
  const a = useAction();
  return (
    <>
      <h2>{tr(L("Updates", "Mises à jour"))}</h2>
      {toggle("auto_update", L("Check for updates automatically", "Vérifier les mises à jour automatiquement"), L("Updates come from GitHub releases and are signed.", "Les mises à jour viennent des releases GitHub et sont signées."))}
      <div className="row gap">
        <button className="btn" disabled={a.busy} onClick={() => a.run(async () => {
          const u = await check();
          if (!u) return setState(tr(L("You are up to date.", "Tu es à jour.")));
          setState(tr(L(`Installing ${u.version}…`, `Installation de ${u.version}…`)));
          await installUpdate(u);
        })}>{a.busy && <Spinner />} {tr(L("Check now", "Vérifier maintenant"))}</button>
        {state && <span className="muted">{state}</span>}
      </div>
      <ErrorLine error={a.error} />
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
