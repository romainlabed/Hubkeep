import { ChevronLeft, ChevronRight, ChevronUp, Frame, GripVertical, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasModule } from "../lib/api";
import { useT } from "../lib/i18n";
import { Popover } from "./controls";

/** Scenes in the order the user gave them, the others after, as they were created. */
export const inOrder = (modules: CanvasModule[]) => modules.filter((m) => m.kind === "scene").sort((a, b) => (a.config.order ?? Infinity) - (b.config.order ?? Infinity) || a.id - b.id);

/** Bottom left of a canvas: one scene to the next with the arrows, all of them in a list that unfolds. */
export function SceneBar({ scenes, on, name, onGo, onOrder, onNew }: {
  scenes: CanvasModule[];
  on: number | undefined; // the one on screen
  name: (m: CanvasModule) => string;
  onGo: (id: number) => void;
  onOrder: (ids: number[]) => void;
  onNew: (at: HTMLElement) => void;
}) {
  const t = useT();
  const bar = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<number[] | null>(null); // while a scene is dragged, and until it is saved
  const last = useRef<number | undefined>(undefined); // where the arrows start from once the user has moved away
  if (on) last.current = on;
  const close = useCallback(() => setOpen(false), []);
  const list = order ? order.flatMap((id) => scenes.find((m) => m.id === id) ?? []) : scenes;
  const step = (by: 1 | -1) => {
    const at = scenes.findIndex((m) => m.id === last.current);
    const to = scenes[at < 0 ? (by > 0 ? 0 : scenes.length - 1) : (at + by + scenes.length) % scenes.length];
    if (to) { last.current = to.id; onGo(to.id); }
  };
  const go = useRef(step);
  go.current = step;
  useEffect(() => {
    // the arrows of the keyboard too, when nothing else has the focus
    const k = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.ctrlKey || e.altKey || e.shiftKey || document.activeElement !== document.body || document.querySelector(".modal-backdrop")) return;
      go.current(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  useEffect(() => setOrder(null), [scenes.map((m) => m.id).join()]);

  const shift = (ids: number[], id: number, to: number) => { const rest = ids.filter((x) => x !== id); rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id); return rest; };
  const drag = (e: React.PointerEvent<HTMLElement>, id: number) => {
    const grip = e.currentTarget, rows = grip.closest(".scene-list")!;
    let ids = list.map((m) => m.id);
    const before = ids.join();
    grip.setPointerCapture(e.pointerId);
    const move = (p: PointerEvent) => {
      const box = rows.getBoundingClientRect();
      ids = shift(ids, id, Math.floor((p.clientY - box.top + rows.scrollTop) / (rows.scrollHeight / ids.length)));
      setOrder(ids);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", () => { grip.removeEventListener("pointermove", move); if (ids.join() !== before) onOrder(ids); }, { once: true });
  };

  const current = scenes.find((m) => m.id === on);
  return (
    <nav ref={bar} className="scene-bar" aria-label={t("scenes")}>
      {scenes.length > 0 && (
        <>
          {/* the arrows first: they stay under the pointer whatever the length of the name */}
          <button className="icon-btn" disabled={scenes.length === 1 && !!on} onClick={() => step(-1)} aria-label={t("sPrevious")} title={t("sPrevious")}><ChevronLeft size={15} /></button>
          <button className="icon-btn" disabled={scenes.length === 1 && !!on} onClick={() => step(1)} aria-label={t("sNext")} title={t("sNext")}><ChevronRight size={15} /></button>
          <button className={`scene-now ${current ? "on" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)} title={t("sAll")}>
            <span>{current ? name(current) : t("scenes")}</span><ChevronUp size={12} className={open ? "flip" : ""} />
          </button>
        </>
      )}
      <button className={scenes.length ? "icon-btn" : "scene-now muted"} onClick={(e) => onNew(e.currentTarget)} aria-label={t("sNew")} title={t("sNew")}><Plus size={15} />{!scenes.length && <span>{t("sNew")}</span>}</button>
      {open && scenes.length > 0 && (
        <Popover anchor={bar.current!} onClose={close} width={230}>
          <div className="scene-list">
            {list.map((m, i) => (
              <div key={m.id} className={`scene-row ${m.id === on ? "on" : ""}`}>
                <button className="grip" aria-label={t("sMove", { s: name(m) })} title={t("sMoveHint")} onPointerDown={(e) => drag(e, m.id)}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    const ids = shift(list.map((x) => x.id), m.id, i + (e.key === "ArrowUp" ? -1 : 1));
                    setOrder(ids);
                    onOrder(ids);
                  }}><GripVertical size={14} /></button>
                <button className="menu-item" aria-current={m.id === on} onClick={() => { close(); onGo(m.id); }}><Frame size={14} /> <span>{name(m)}</span></button>
              </div>
            ))}
          </div>
        </Popover>
      )}
    </nav>
  );
}
