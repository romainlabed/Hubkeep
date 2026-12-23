import { Check, Copy, Focus, Frame, Hand, LayoutDashboard, LayoutTemplate, Maximize, MousePointer2, Pencil, Plus, Search, Terminal, Trash2 } from "lucide-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { AGENT_IDS, AgentMark, AGENTS } from "../lib/agents";
import type { CanvasModule, ModuleConfig, ModuleKind } from "../lib/api";
import { useT, type Key } from "../lib/i18n";
import type { CanvasHandle, CanvasMenuAt } from "./Canvas";
import { Popover } from "./controls";
import { MODULE_ICON } from "./Modules";

/** Those a copy of which shares nothing: a chat or a terminal holds a conversation or a session. */
const COPIABLE: string[] = ["agents", "backlog", "chart", "info", "note", "blocks", "html"];

/** The right click menu of the canvas: what it offers depends on what was aimed at. */
export function CanvasMenu({ at, modules, kinds, canvas, onClose, add, duplicate, rename, remove, frame, dashboard, blank, renameSpace, saveTemplate, newSpace }: {
  at: CanvasMenuAt; modules: CanvasModule[]; kinds: ModuleKind[]; canvas: RefObject<CanvasHandle | null>; onClose: () => void;
  add: (kind: ModuleKind, config?: ModuleConfig) => void; duplicate: (m: CanvasModule) => void; rename: (m: CanvasModule) => void;
  remove: (list: CanvasModule[]) => void; frame: () => void; dashboard: () => void; blank: () => void;
  renameSpace: () => void; saveTemplate: () => void; newSpace: () => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const items = () => [...box.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    items()[0]?.focus();
    // in the capture phase: Escape must not also clear the selection, nor the arrows change scene
    const keys = (e: KeyboardEvent) => {
      const step = ({ ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 } as Record<string, number>)[e.key];
      if (!step && e.key !== "Escape" && e.key !== "Tab") return;
      e.preventDefault();
      e.stopPropagation();
      if (step) {
        const all = items();
        all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
      } else {
        onClose();
        from?.focus();
      }
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [onClose]);

  const item = (icon: ReactNode, label: string, run: () => void, more: { danger?: boolean; disabled?: boolean; checked?: boolean } = {}) => (
    <button className={`menu-item ${more.danger ? "danger" : ""}`} role={more.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={more.checked} disabled={more.disabled}
      onClick={() => { onClose(); run(); }}>
      {icon} {label}{more.checked && <><span className="grow" /><Check size={14} /></>}
    </button>
  );
  const title = (label: Key) => <p className="menu-title" role="presentation">{t(label)}</p>;
  const terminal = (program: NonNullable<ModuleConfig["program"]>, name: string, icon: ReactNode) => (
    <button key={program} className="icon-btn" role="menuitem" title={name} aria-label={name} onClick={() => { onClose(); add("terminal", { program }); }}>{icon}</button>
  );

  const m = modules.find((x) => x.id === at.module);
  const many = m && at.selected.length > 1 && at.selected.includes(m.id) ? modules.filter((x) => at.selected.includes(x.id)) : null;
  const arrow = !!canvas.current?.arrow();
  return (
    <Popover anchor={at} onClose={onClose} width={240}>
      <div ref={box} className="canvas-menu" role="menu" onContextMenu={(e) => e.preventDefault()}>
        {many ? (
          <>
            {item(<Frame size={15} />, t("sMake"), frame)}
            {item(<Trash2 size={14} />, t("wRemoveN", { n: many.length }), () => remove(many), { danger: true })}
          </>
        ) : m ? (
          <>
            {item(<Focus size={15} />, t(m.kind === "scene" ? "wGoScene" : "wApproach"), () => canvas.current?.focus(m.id))}
            {item(<Pencil size={14} />, t("wRename"), () => rename(m))}
            {COPIABLE.includes(m.kind) && item(<Copy size={14} />, t("wDuplicate"), () => duplicate(m))}
            {item(<Trash2 size={14} />, t("wRemove"), () => remove([m]), { danger: true })}
          </>
        ) : (
          <>
            {title("wAddHere")}
            {kinds.map((k) => <div key={k}>{item(MODULE_ICON[k], t(`w_${k}` as Key), () => add(k))}</div>)}
            {title("w_terminal")}
            <div className="canvas-menu-agents">
              {AGENT_IDS.map((a) => terminal(a, AGENTS[a].name, <AgentMark agent={a} size={16} />))}
              {terminal("shell", t("wShell"), <Terminal size={16} />)}
            </div>
            {title("w_scene")}
            {item(<LayoutDashboard size={15} />, t("sDashboard"), dashboard)}
            {item(<Frame size={15} />, t("sBlank"), blank)}
            {item(<Copy size={15} />, t("sFromSelection"), frame, { disabled: !canvas.current?.selection() })}
            {title("wView")}
            {item(<Maximize size={15} />, t("wFit"), () => canvas.current?.fitAll())}
            {item(<Search size={15} />, t("wZoom100"), () => canvas.current?.zoomReset())}
            {item(<MousePointer2 size={15} />, t("wArrow"), () => canvas.current?.tool(true), { checked: arrow })}
            {item(<Hand size={15} />, t("wHand"), () => canvas.current?.tool(false), { checked: !arrow })}
            {title("wSpace")}
            {item(<Pencil size={14} />, t("wRename"), renameSpace)}
            {item(<LayoutTemplate size={15} />, t("wSaveTemplate"), saveTemplate)}
            {item(<Plus size={15} />, t("wNewSpace"), newSpace)}
          </>
        )}
      </div>
    </Popover>
  );
}
