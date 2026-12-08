import { getVersion } from "@tauri-apps/api/app";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { check } from "@tauri-apps/plugin-updater";
import { Bell, Bot, CheckCircle2, Copy, Download, Info, Monitor, Moon, NotebookText, Palette, Plug, RotateCcw, Sun, TerminalSquare, XCircle } from "lucide-react";
import { ReactNode, useEffect, useRef, useState } from "react";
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
  const num = (k: keyof Settings, label: Txt, help?: Txt, min = 0, max = 100000000) =>
    field(label, <input type="number" min={min} max={max} value={s[k] as number} onChange={(e) => set(k, Math.max(min, Math.min(max, Number(e.target.value) || 0)) as never)} />, help);
  const select = (k: keyof Settings, label: Txt, options: [string, Txt][], help?: Txt) =>
    field(label, <select value={s[k] as string} onChange={(e) => set(k, e.target.value as never)}>{options.map(([v, l]) => <option key={v} value={v}>{tr(l)}</option>)}</select>, help);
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
        {notes.includes("restart") && <p className="notice">{tr(L("Restart Hubkeep to use the new port, then reinstall the hooks and the MCP server.", "Redémarre Hubkeep pour utiliser le nouveau port, puis réinstalle les hooks et le serveur MCP."))}</p>}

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
            {num("font_size", L("Text size (px)", "Taille du texte (px)"), undefined, 11, 20)}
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

        {section === "integration" && <IntegrationSection s={s} set={set} tr={tr} field={field} num={num} text={text} list={list} toggle={toggle} />}

        {section === "agents" && (
          <>
            <h2>{tr(L("Agents & terminal", "Agents et terminal"))}</h2>
            {text("shell", L("WSL shell", "Shell WSL"), L("Used to run claude (zsh, bash…).", "Sert à lancer claude (zsh, bash…)."), true)}
            {field(L("Resume command", "Commande de reprise"), <textarea className="mono" rows={3} value={s.resume_command} onChange={(e) => set("resume_command", e.target.value)} />, L("Variables: {distro} {cwd} {shell} {session} {title}", "Variables : {distro} {cwd} {shell} {session} {title}"))}
            {field(L("Launch-from-ticket command", "Commande de lancement depuis un ticket"), <textarea className="mono" rows={3} value={s.launch_command} onChange={(e) => set("launch_command", e.target.value)} />, L("Variables: {distro} {cwd} {shell} {prompt_file} {title}", "Variables : {distro} {cwd} {shell} {prompt_file} {title}"))}
            {num("stale_minutes", L("Minutes before a silent session counts as inactive", "Minutes avant qu'une session silencieuse soit considérée inactive"), undefined, 1, 1440)}
          </>
        )}

        {section === "assistant" && <AssistantSection s={s} set={set} tr={tr} field={field} num={num} toggle={toggle} />}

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
            {num("recap_hour", L("Recap time (hour)", "Heure du récap"), undefined, 0, 23)}
            {num("health_interval_min", L("Project health refresh (minutes, 0 = off)", "Actualisation de l'état des projets (minutes, 0 = désactivé)"), L("Runs git and gh in WSL for each project.", "Lance git et gh dans WSL pour chaque projet."), 0, 1440)}
            {num("dormant_days", L("Days without commit before a project is dormant", "Jours sans commit avant qu'un projet soit en sommeil"), undefined, 1, 365)}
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
  num?: (k: keyof Settings, label: Txt, help?: Txt, min?: number, max?: number) => ReactNode;
  text?: (k: keyof Settings, label: Txt, help?: Txt, mono?: boolean) => ReactNode;
  list?: (k: "roots" | "group_folders" | "ignored_folders", label: Txt, help?: Txt) => ReactNode;
  toggle: (k: keyof Settings, label: Txt, help?: Txt) => ReactNode;
};

function Copyable({ value }: { value: string }) {
  return (
    <div className="copyable">
      <code>{value}</code>
      <button className="icon-btn" onClick={() => navigator.clipboard.writeText(value)} aria-label="copy"><Copy size={14} /></button>
    </div>
  );
}

function IntegrationSection({ tr, num, text, list, toggle }: Common) {
  const [info, setInfo] = useState<Integration | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const a = useAction();
  const refresh = () => api.integration().then(setInfo);
  useEffect(() => {
    refresh();
  }, []);
  const act = (fn: () => Promise<string | number | void>) => a.run(async () => { const r = await fn(); setMsg(r === undefined ? "OK" : String(r)); await refresh(); });
  const ok = (b: boolean) => (b ? <CheckCircle2 size={16} className="ok" /> : <XCircle size={16} className="ko" />);

  return (
    <>
      <h2>{tr(L("Integration", "Intégration"))}</h2>
      {info && (
        <div className="panel status-panel">
          <div className="row gap">{ok(!!info.wsl.distro)} WSL : <strong>{info.wsl.distro || info.wsl.error || "—"}</strong> <span className="muted mono small">{info.wsl.home}</span>
            <button className="btn small ghost" onClick={() => act(api.redetectWsl)}><RotateCcw size={13} /></button></div>
          <div className="row gap">{ok(!info.server_error)} {tr(L("Local server", "Serveur local"))} : <span className="mono">127.0.0.1:{info.port}</span> {info.server_error && <span className="ko small">{info.server_error}</span>}</div>
          <div className="row gap">{ok(info.hooks_installed)} {tr(L("Claude Code hooks", "Hooks Claude Code"))}</div>
          <div className="row gap wrap">
            <button className="btn primary" disabled={a.busy} onClick={() => act(api.installHooks)}>{tr(L("Install hooks", "Installer les hooks"))}</button>
            <button className="btn" disabled={a.busy} onClick={() => act(api.registerMcp)}>{a.busy && <Spinner />} {tr(L("Register MCP server", "Enregistrer le serveur MCP"))}</button>
            <button className="btn" disabled={a.busy} onClick={() => act(api.importProjects)}>{tr(L("Import projects", "Importer les projets"))}</button>
            <button className="btn ghost danger" disabled={a.busy || !info.hooks_installed} onClick={() => act(api.uninstallHooks)}>{tr(L("Remove hooks", "Retirer les hooks"))}</button>
          </div>
          {msg && <pre className="output">{msg}</pre>}
          <ErrorLine error={a.error} />
          <details>
            <summary>{tr(L("Manual setup", "Installation manuelle"))}</summary>
            <p className="muted small">{tr(L("MCP server URL (HTTP transport):", "URL du serveur MCP (transport HTTP) :"))}</p>
            <Copyable value={info.mcp_url} />
            <p className="muted small">{tr(L("Hook command for SessionStart, UserPromptSubmit, Notification, Stop and SessionEnd:", "Commande de hook pour SessionStart, UserPromptSubmit, Notification, Stop et SessionEnd :"))}</p>
            <Copyable value={info.hook_command} />
          </details>
        </div>
      )}
      {num!("port", L("Local server port", "Port du serveur local"), L("Restart needed after a change.", "Redémarrage nécessaire après un changement."), 1024, 65535)}
      {text!("wsl_distro", L("WSL distribution", "Distribution WSL"), L("Empty = default distribution.", "Vide = distribution par défaut."), true)}
      {list!("roots", L("Project roots (WSL paths, one per line)", "Dossiers racines des projets (chemins WSL, un par ligne)"), L("A session started anywhere under a root is attached to that root's first-level folder. Windows drives are under /mnt/<letter>.", "Une session lancée sous une racine est rattachée au dossier de premier niveau. Les disques Windows sont sous /mnt/<lettre>."))}
      {list!("group_folders", L("Group folders", "Dossiers de regroupement"), L("Folders that contain projects instead of being one (e.g. School).", "Dossiers qui contiennent des projets au lieu d'en être un (ex. Epitech)."))}
      {list!("ignored_folders", L("Ignored folders (import)", "Dossiers ignorés (import)"))}
      {toggle("session_context", L("Tell new sessions about Hubkeep", "Présenter Hubkeep aux nouvelles sessions"), L("Adds a short note with the session id and the MCP tools to each agent's context.", "Ajoute au contexte de chaque agent une courte note avec l'id de session et les outils MCP."))}
    </>
  );
}

function AssistantSection({ s, set, tr, field, num, toggle }: Common) {
  const lang = useLang();
  const [hasKey, setHasKey] = useState(false);
  const [key, setKey] = useState("");
  const [usage, setUsage] = useState<{ day: string; input_tokens: number; output_tokens: number }[]>([]);
  const a = useAction();
  useEffect(() => {
    api.hasApiKey().then(setHasKey);
    api.usage().then(setUsage);
  }, []);
  const modelSelect = (k: "model" | "summary_model") => (
    <>
      <input className="mono" list="models" value={s[k]} onChange={(e) => set(k, e.target.value)} />
      <datalist id="models">{MODELS.map((m) => <option key={m} value={m} />)}</datalist>
    </>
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
        <select value={s.effort} onChange={(e) => set("effort", e.target.value)}>
          {["low", "medium", "high", "xhigh", "max"].map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      ), L("Higher effort thinks more and costs more.", "Plus d'effort réfléchit davantage et coûte plus."))}
      {toggle("auto_summarize", L("Summarize each session when it ends", "Résumer chaque session à sa fin"))}
      {num!("daily_token_cap", L("Daily token cap (0 = unlimited)", "Plafond quotidien de tokens (0 = illimité)"), undefined, 0)}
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
