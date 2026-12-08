import { createContext, useContext } from "react";

// [English, French]
const D = {
  dashboard: ["Dashboard", "Tableau de bord"],
  projects: ["Projects", "Projets"],
  inbox: ["Inbox", "Boîte de réception"],
  assistant: ["Assistant", "Assistant"],
  recaps: ["Recaps", "Récaps"],
  settings: ["Settings", "Paramètres"],
  capture: ["Quick capture", "Capture rapide"],
  activeAgents: ["Active agents", "Agents actifs"],
  waitingForYou: ["Waiting for you", "Attendent ta réponse"],
  openItems: ["Open items", "Tickets ouverts"],
  doneWeek: ["Done this week", "Terminés cette semaine"],
  liveAgents: ["Agents right now", "Agents en ce moment"],
  noAgents: ["No agent is running. Start Claude Code in a project and it shows up here.", "Aucun agent en cours. Lance Claude Code dans un projet et il apparaît ici."],
  recentSessions: ["Recently finished", "Terminées récemment"],
  activity: ["Activity", "Activité"],
  latestRecap: ["Latest recap", "Dernier récap"],
  generate: ["Generate", "Générer"],
  generating: ["Working…", "En cours…"],
  resume: ["Resume", "Reprendre"],
  summarize: ["Summarize", "Résumer"],
  delete: ["Delete", "Supprimer"],
  cancel: ["Cancel", "Annuler"],
  save: ["Save", "Enregistrer"],
  create: ["Create", "Créer"],
  edit: ["Edit", "Modifier"],
  close: ["Close", "Fermer"],
  search: ["Search…", "Rechercher…"],
  working: ["Working", "Travaille"],
  waiting: ["Waiting", "En attente"],
  idle: ["Idle", "Inactif"],
  ended: ["Ended", "Terminée"],
  setupTitle: ["Connect your agents", "Connecte tes agents"],
  setupBody: ["Install the Claude Code hooks and register the MCP server so agents report here.", "Installe les hooks Claude Code et enregistre le serveur MCP pour que les agents remontent ici."],
  openSettings: ["Open settings", "Ouvrir les paramètres"],
  importProjects: ["Import projects", "Importer les projets"],
  newProject: ["New project", "Nouveau projet"],
  refreshHealth: ["Refresh health", "Actualiser l'état"],
  name: ["Name", "Nom"],
  path: ["Path (WSL)", "Chemin (WSL)"],
  lastCommit: ["Last commit", "Dernier commit"],
  uncommitted: ["uncommitted", "non commités"],
  openPrs: ["open PRs", "PR ouvertes"],
  dormant: ["Dormant", "En sommeil"],
  missing: ["Folder missing", "Dossier introuvable"],
  noProjects: ["No project yet. Import them from your project roots or start an agent.", "Aucun projet. Importe-les depuis tes dossiers racines ou lance un agent."],
  overview: ["Overview", "Vue d'ensemble"],
  sessions: ["Sessions", "Sessions"],
  backlog: ["Backlog", "Backlog"],
  status: ["Status", "Statut"],
  active: ["Active", "Actif"],
  paused: ["Paused", "En pause"],
  archived: ["Archived", "Archivé"],
  openFolder: ["Open folder", "Ouvrir le dossier"],
  repository: ["Repository", "Dépôt"],
  lidspace: ["Technical docs", "Doc technique"],
  description: ["Description", "Description"],
  noSessions: ["No session recorded yet.", "Aucune session enregistrée."],
  started: ["Started", "Démarrée"],
  todo: ["To do", "À faire"],
  doing: ["In progress", "En cours"],
  done: ["Done", "Terminé"],
  wontfix: ["Won't do", "Abandonné"],
  addItem: ["Add an item…", "Ajouter un ticket…"],
  idea: ["Idea", "Idée"],
  bug: ["Bug", "Bug"],
  improvement: ["Improvement", "Amélioration"],
  task: ["Task", "Tâche"],
  note: ["Note", "Note"],
  low: ["Low", "Basse"],
  medium: ["Medium", "Moyenne"],
  high: ["High", "Haute"],
  priority: ["Priority", "Priorité"],
  kind: ["Type", "Type"],
  title: ["Title", "Titre"],
  details: ["Details", "Détails"],
  plan: ["Mini-plan", "Mini-plan"],
  noPlan: ["No plan yet.", "Pas encore de plan."],
  generatePlan: ["Plan it with the assistant", "Planifier avec l'assistant"],
  launchAgent: ["Launch an agent", "Lancer un agent"],
  attachments: ["Attachments", "Pièces jointes"],
  addFiles: ["Add files", "Ajouter des fichiers"],
  pasteHint: ["Paste a screenshot (Ctrl+V) or drop files here", "Colle une capture (Ctrl+V) ou dépose des fichiers ici"],
  note_placeholder: ["What's on your mind? A bug, an idea, an improvement…", "Qu'as-tu en tête ? Un bug, une idée, une amélioration…"],
  noProject: ["No project (global inbox)", "Aucun projet (boîte globale)"],
  project: ["Project", "Projet"],
  saved: ["Saved", "Enregistré"],
  triage: ["Triage with the assistant", "Trier avec l'assistant"],
  inboxEmpty: ["Inbox zero. Captures land here until they are triaged.", "Boîte vide. Les captures arrivent ici jusqu'à leur tri."],
  newChat: ["New conversation", "Nouvelle conversation"],
  chatPlaceholder: ["Describe ideas, bugs, screenshots… the assistant turns them into tickets and plans.", "Décris tes idées, bugs, captures… l'assistant en fait des tickets et des plans."],
  send: ["Send", "Envoyer"],
  noKey: ["Add a Claude API key in Settings → Assistant to use the assistant.", "Ajoute une clé API Claude dans Paramètres → Assistant pour utiliser l'assistant."],
  noRecaps: ["No recap yet.", "Aucun récap pour l'instant."],
  daily: ["Daily", "Quotidien"],
  weekly: ["Weekly", "Hebdomadaire"],
  updateAvailable: ["Version {v} is available.", "La version {v} est disponible."],
  installRestart: ["Install and restart", "Installer et redémarrer"],
  later: ["Later", "Plus tard"],
  confirmDelete: ["Delete for good?", "Supprimer définitivement ?"],
  tools: ["tools", "outils"],
  images: ["image(s)", "image(s)"],
  serverError: ["The local server could not start: {e}. Change the port in Settings → Integration.", "Le serveur local n'a pas démarré : {e}. Change le port dans Paramètres → Intégration."],
  all: ["All", "Tous"],
  events: ["Events", "Événements"],
} as const;

export type Key = keyof typeof D;
export type Lang = "fr" | "en";

export function translate(lang: Lang, key: Key, vars?: Record<string, string | number>) {
  let s: string = D[key][lang === "en" ? 0 : 1];
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{${k}}`, String(v));
  return s;
}

export const LangContext = createContext<Lang>("fr");

export function useT() {
  const lang = useContext(LangContext);
  return (key: Key, vars?: Record<string, string | number>) => translate(lang, key, vars);
}

export function useLang() {
  return useContext(LangContext);
}
