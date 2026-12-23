import { AlertTriangle, AppWindow, Bot, Wand2, Hand, MessageSquare, MessageSquareText, Trash2, Undo2, FolderCog, Camera, CircleStop, FilePlus2, FileText, FolderPlus, Hourglass, ListChecks, Pencil, Play, RotateCcw, SkipForward, Sparkles } from "lucide-react";
import type { ReactElement } from "react";

export type Tone = "info" | "warn" | "waiting" | "bad" | "good" | "accent" | "muted";

/** Per event kind: [en, fr] label, icon, color tone. Unknown kinds fall back to a neutral style. */
export const EVENT_META: Record<string, { label: [string, string]; icon: ReactElement; tone: Tone }> = {
  session_start: { label: ["started a session", "a démarré une session"], icon: <Play size={14} />, tone: "info" },
  session_end: { label: ["ended a session", "a terminé une session"], icon: <CircleStop size={14} />, tone: "muted" },
  task: { label: ["task", "tâche"], icon: <ListChecks size={14} />, tone: "info" },
  waiting: { label: ["is waiting", "attend une réponse"], icon: <Hourglass size={14} />, tone: "waiting" },
  agent_error: { label: ["stopped on an error", "s'est arrêté sur une erreur"], icon: <AlertTriangle size={14} />, tone: "bad" },
  item_added: { label: ["new item", "nouveau ticket"], icon: <FilePlus2 size={14} />, tone: "accent" },
  item_updated: { label: ["item updated", "ticket mis à jour"], icon: <Pencil size={14} />, tone: "accent" },
  captured: { label: ["captured", "capture"], icon: <Camera size={14} />, tone: "accent" },
  summary: { label: ["session summarized", "session résumée"], icon: <Sparkles size={14} />, tone: "good" },
  conflict: { label: ["conflict risk", "risque de conflit"], icon: <AlertTriangle size={14} />, tone: "bad" },
  project_registered: { label: ["project registered", "projet enregistré"], icon: <FolderPlus size={14} />, tone: "good" },
  agent_launched: { label: ["agent launched", "agent lancé"], icon: <Bot size={14} />, tone: "info" },
  resumed: { label: ["session resumed", "session reprise"], icon: <RotateCcw size={14} />, tone: "info" },
  summary_skipped: { label: ["summary skipped", "résumé ignoré"], icon: <SkipForward size={14} />, tone: "muted" },
  agent_message: { label: ["message from an agent", "message d'un agent"], icon: <MessageSquareText size={14} />, tone: "accent" },
  item_claimed: { label: ["item claimed", "ticket pris"], icon: <Hand size={14} />, tone: "info" },
  item_released: { label: ["item released", "ticket rendu"], icon: <Undo2 size={14} />, tone: "muted" },
  item_commented: { label: ["new comment", "nouveau commentaire"], icon: <MessageSquare size={14} />, tone: "accent" },
  item_deleted: { label: ["item deleted", "ticket supprimé"], icon: <Trash2 size={14} />, tone: "bad" },
  project_updated: { label: ["project updated", "projet modifié"], icon: <FolderCog size={14} />, tone: "info" },
  recap_skipped: { label: ["recap skipped", "récap ignoré"], icon: <SkipForward size={14} />, tone: "muted" },
  triaged: { label: ["capture triaged", "capture triée"], icon: <Wand2 size={14} />, tone: "good" },
  triage_failed: { label: ["capture triage failed", "échec du tri d'une capture"], icon: <AlertTriangle size={14} />, tone: "bad" },
  item_revised: { label: ["ticket corrected by the assistant", "ticket corrigé par l'assistant"], icon: <Wand2 size={14} />, tone: "good" },
  orchestrator: { label: ["orchestrator", "orchestrateur"], icon: <Bot size={14} />, tone: "accent" },
  focused: { label: ["terminal tab opened", "onglet du terminal ouvert"], icon: <AppWindow size={14} />, tone: "info" },
};

export function eventMeta(kind: string) {
  return EVENT_META[kind] ?? { label: [kind, kind] as [string, string], icon: <FileText size={14} />, tone: "muted" as Tone };
}
