import { Hand, Maximize, Minus, MousePointer2, Plus, X } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { CanvasModule } from "../lib/api";
import { around, fit, GAP, GRID, inside, MIN_SIZE, snap, stretch, touches, zoomAt, type Guide, type Rect, type Side, type View } from "../lib/canvas";
import { useT } from "../lib/i18n";

export type CanvasHandle = { focus: (id: number) => void; fitAll: () => void; middle: () => { x: number; y: number }; selection: () => Rect | null; draw: (size: { w: number; h: number }) => Promise<Rect | null>; zoomReset: () => void; tool: (arrow: boolean) => void; arrow: () => boolean };
/** A right click: where in the window and on the canvas, the module or scene aimed at, and the selection. */
export type CanvasMenuAt = { x: number; y: number; world: { x: number; y: number }; module?: number; selected: number[] };

const TOOL = "hubkeep.canvas.tool";
const BAR = 172; // pixels under the modules left to the orchestrator's bar
const rectOf = (m: Rect): Rect => ({ x: m.x, y: m.y, w: m.w, h: m.h });
const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const SIDES: [string, Side][] = [["left", { x: -1, y: 0 }], ["right", { x: 1, y: 0 }], ["top", { x: 0, y: -1 }], ["bottom", { x: 0, y: 1 }],
  ["tl", { x: -1, y: -1 }], ["tr", { x: 1, y: -1 }], ["bl", { x: -1, y: 1 }], ["br", { x: 1, y: 1 }]];
const Edges = ({ onDown }: { onDown: (e: React.PointerEvent, side: Side) => void }) => SIDES.map(([name, side]) => <i key={name} className={`edge ${name}`} onPointerDown={(e) => onDown(e, side)} />);

/** Infinite canvas: drag its background to move (or, with the arrow, to select), wheel to move, Ctrl + wheel to zoom. Modules are dragged by their header
 *  and sized from their edges; arrows do the same from the keyboard (with Shift: size). Several can be selected to go together.
 *  A scene is a frame behind the modules: it takes along those it holds. */
export function Canvas({ ref, viewKey, modules, onRect, onFront, onMenu, header, body, empty, picked, scenes, children }: {
  ref?: Ref<CanvasHandle>;
  viewKey: string; // where the view is remembered
  modules: CanvasModule[];
  onRect: (id: number, r: Rect) => Promise<void>;
  onFront: (id: number) => void;
  onMenu: (at: CanvasMenuAt) => void;
  header: (m: CanvasModule) => { className?: string; label: string; content: ReactNode };
  body: (m: CanvasModule, zoomed: boolean) => ReactNode;
  empty: ReactNode;
  picked: (ids: number[], clear: () => void) => ReactNode; // what to do with the selected modules
  scenes: (current: number | undefined) => ReactNode; // bottom left; the scene on screen
  children?: ReactNode;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);
  const [smooth, setSmooth] = useState(false);
  const [moved, setMoved] = useState<Record<number, Rect>>({}); // ahead of the database: being dragged, or saved a moment ago
  const [guides, setGuides] = useState<Guide[]>([]);
  const pending = useRef(new Map<number, number>()); // drags and saves under way, by module
  const [marked, setMarked] = useState<Set<number>>(new Set());
  const [arrow, setArrow] = useState(() => localStorage.getItem(TOOL) === "arrow"); // dragging the background selects instead of moving
  const [lasso, setLasso] = useState<Rect | null>(null);
  const [zone, setZone] = useState<Rect | null>(null); // drawn with the arrow where there is no module
  const [drawing, setDrawing] = useState<{ w: number; h: number; done: (r: Rect | null) => void } | null>(null); // the place of a new scene is being asked
  const tool = (a: boolean) => { setArrow(a); localStorage.setItem(TOOL, a ? "arrow" : "hand"); };
  const clear = useCallback(() => { setMarked(new Set()); setZone(null); }, []);
  const chosen = modules.filter((m) => marked.has(m.id));
  const now = useRef({ view, modules, moved, chosen, zone, drawing });
  now.current = { view, modules, moved, chosen, zone, drawing };

  const rect = (m: CanvasModule) => moved[m.id] ?? rectOf(m);
  const go = useCallback((v: View) => { setSmooth(true); setView(v); }, []);
  const size = () => ({ w: root.current!.clientWidth, h: root.current!.clientHeight });
  const fitAll = useCallback(() => {
    const { modules, moved } = now.current;
    go(fit(modules.map((m) => moved[m.id] ?? rectOf(m)), size().w, size().h, BAR));
  }, [go]);
  const focus = useCallback((id: number) => {
    const { modules, moved } = now.current;
    const m = modules.find((x) => x.id === id);
    // a scene fills the screen, its bottom going a little behind the bar
    if (m) go(m.kind === "scene" ? fit([moved[id] ?? rectOf(m)], size().w, size().h, 52, 20, 1.5) : fit([moved[id] ?? rectOf(m)], size().w, size().h, BAR, 12));
  }, [go]);
  useImperativeHandle(ref, () => ({
    focus, fitAll,
    middle: () => { const v = now.current.view!; return { x: (size().w / 2 - v.x) / v.k, y: ((size().h - BAR) / 2 - v.y) / v.k }; },
    // the frame of a scene for what is selected: around the modules, or the zone drawn
    selection: () => {
      const { chosen, moved, zone } = now.current;
      if (!chosen.length) return zone;
      return around(chosen.map((m) => moved[m.id] ?? rectOf(m)), GAP);
    },
    draw: (size) => new Promise((done) => { now.current.drawing?.done(null); clear(); setDrawing({ ...size, done }); }),
    zoomReset: () => zoom(0), tool, arrow: () => localStorage.getItem(TOOL) === "arrow",
  }), [focus, fitAll, clear]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".modal-backdrop")) { clear(); now.current.drawing?.done(null); setDrawing(null); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [clear]);

  useLayoutEffect(() => {
    const kept = localStorage.getItem(viewKey);
    setSmooth(false);
    setView(kept ? JSON.parse(kept) : fit(now.current.modules.map(rectOf), size().w, size().h, BAR));
  }, [viewKey]);
  useEffect(() => { if (view) localStorage.setItem(viewKey, JSON.stringify(view)); }, [view, viewKey]);

  // the database has caught up (or someone else moved it since)
  useEffect(() => {
    setMoved((all) => {
      const left = Object.entries(all).filter(([id]) => pending.current.has(Number(id)));
      return left.length === Object.keys(all).length ? all : Object.fromEntries(left);
    });
  }, [modules]);

  useEffect(() => {
    const el = root.current!;
    const wheel = (e: WheelEvent) => {
      const v = now.current.view;
      if (!v || (e.target as Element).closest(".orchestrator")) return;
      if (e.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        const r = el.getBoundingClientRect();
        setSmooth(false);
        setView(zoomAt(v, v.k * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top));
      } else if (!(e.target as Element).closest(".module-body")) {
        e.preventDefault();
        setSmooth(false);
        const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
        setView({ ...v, x: v.x - dx, y: v.y - dy });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false, capture: true });
    return () => el.removeEventListener("wheel", wheel, { capture: true });
  }, []);

  /** Follow the pointer from here until it is released. */
  const follow = (e: React.PointerEvent, move: (dx: number, dy: number) => void, end?: () => void) => {
    const el = e.currentTarget as HTMLElement;
    const [x, y] = [e.clientX, e.clientY];
    el.setPointerCapture(e.pointerId);
    const onMove = (p: PointerEvent) => move(p.clientX - x, p.clientY - y);
    const onEnd = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("lostpointercapture", onEnd);
      end?.();
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("lostpointercapture", onEnd);
  };
  const pan = (e: React.PointerEvent) => {
    const from = now.current.view!;
    setSmooth(false);
    follow(e, (dx, dy) => setView({ ...from, x: from.x + dx, y: from.y + dy }));
  };
  const hold = (id: number, by: 1 | -1) => {
    const n = (pending.current.get(id) ?? 0) + by;
    if (n > 0) pending.current.set(id, n);
    else pending.current.delete(id);
  };
  const save = (id: number, r: Rect) => {
    setMoved((all) => ({ ...all, [id]: r }));
    hold(id, 1);
    // on failure the module goes back where the database has it
    onRect(id, r).catch(() => setMoved(({ [id]: _, ...all }) => all)).finally(() => hold(id, -1));
  };
  /** What goes along with a module: the rest of the selection, or what the scene holds. */
  const along = (m: CanvasModule) => (m.kind === "scene" ? [m, ...modules.filter((o) => o.kind !== "scene" && inside(rect(o), rect(m)))] : marked.has(m.id) ? chosen : [m]);
  const drag = (e: React.PointerEvent, group: CanvasModule[], side?: Side) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const { k } = now.current.view!;
    const from = group.map(rect);
    // a scene lines up with the other scenes, modules with modules
    const scene = group[0].kind === "scene";
    const box = scene ? from[0] : around(from);
    const others = modules.filter((o) => (o.kind === "scene") === scene && !group.includes(o)).map(rect);
    let last = from;
    group.forEach((m) => hold(m.id, 1));
    follow(e, (dx, dy) => {
      const [x, y] = [dx / k, dy / k];
      const r = !side ? { ...box, x: box.x + x, y: box.y + y } : {
        x: box.x + (side.x === -1 ? x : 0), w: box.w + side.x * x,
        y: box.y + (side.y === -1 ? y : 0), h: box.h + side.y * y,
      };
      const to = snap(r, others, 8 / k, side);
      last = !side ? from.map((f) => ({ ...f, x: f.x + to.rect.x - box.x, y: f.y + to.rect.y - box.y })) : group.length > 1 ? stretch(from, box, to.rect, side) : [to.rect];
      setGuides(to.guides);
      setMoved((all) => ({ ...all, ...Object.fromEntries(group.map((m, i) => [m.id, last[i]])) }));
    }, () => {
      setGuides([]);
      group.forEach((m, i) => {
        if (!same(last[i], from[i])) save(m.id, last[i]);
        hold(m.id, -1);
      });
    });
  };
  /** Follow a rectangle drawn from here; `end` gets it on the grid, null when it was a mere click. */
  const outline = (e: React.PointerEvent, each: (r: Rect) => void, end: (r: Rect | null, x: number, y: number) => void) => {
    const v = now.current.view!, r = root.current!.getBoundingClientRect();
    const [x, y] = [(e.clientX - r.left - v.x) / v.k, (e.clientY - r.top - v.y) / v.k];
    let area: Rect | null = null;
    follow(e, (dx, dy) => {
      area = { x: Math.min(x, x + dx / v.k), y: Math.min(y, y + dy / v.k), w: Math.abs(dx / v.k), h: Math.abs(dy / v.k) };
      setLasso(area);
      each(area);
    }, () => {
      setLasso(null);
      const g = (n: number) => Math.round(n / GRID) * GRID;
      const big = area && Math.max(area.w, area.h) * v.k > 24;
      end(big ? { x: g(area!.x), y: g(area!.y), w: Math.max(MIN_SIZE.w, g(area!.w)), h: Math.max(MIN_SIZE.h, g(area!.h)) } : null, g(x), g(y));
    });
  };
  const select = (e: React.PointerEvent) => {
    const before = e.shiftKey ? marked : new Set<number>();
    let found = before;
    setZone(null);
    if (!e.shiftKey) setMarked(before);
    outline(e, (area) => {
      found = new Set([...before, ...modules.filter((m) => m.kind !== "scene" && touches(rect(m), area)).map((m) => m.id)]);
      setMarked(found);
    }, (area) => { if (!found.size) setZone(area); });
  };
  /** The place of a new scene: the rectangle drawn, or its usual size from where the user clicked. */
  const place = (e: React.PointerEvent) => {
    if (e.button !== 0 || !drawing) return;
    outline(e, () => {}, (r, x, y) => {
      setDrawing(null);
      drawing.done(r ?? { x, y, w: drawing.w, h: drawing.h });
    });
  };
  const mark = (id: number) => setMarked((all) => { const next = new Set(all); if (!next.delete(id)) next.add(id); return next; });
  const keys = (e: React.KeyboardEvent, m: CanvasModule) => {
    if (e.target !== e.currentTarget) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (e.key === "Enter") return focus(m.id);
    if (e.key === " " && m.kind !== "scene") { e.preventDefault(); return mark(m.id); }
    if (!step) return;
    e.preventDefault();
    const [dx, dy] = step.map((s) => s * GRID * 2);
    if (e.shiftKey) { const r = rect(m); save(m.id, { ...r, w: Math.max(MIN_SIZE.w, r.w + dx), h: Math.max(MIN_SIZE.h, r.h + dy) }); }
    else along(m).forEach((o) => { const r = rect(o); save(o.id, { ...r, x: r.x + dx, y: r.y + dy }); });
  };
  const zoom = (by: number) => { const v = now.current.view!; go(zoomAt(v, by ? v.k * by : 1, size().w / 2, (size().h - BAR) / 2)); };

  /** The app's menu instead of the browser's, except where the latter serves to copy and paste. */
  const menu = (e: React.MouseEvent) => {
    const target = e.target as Element;
    if (!root.current!.contains(target)) return; // from a portal: React lets it bubble here
    if (target.closest("input, textarea, [contenteditable], a, img, .terminal, .orchestrator")) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && [...sel.getRangeAt(0).getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) return;
    e.preventDefault();
    if (drawing) { drawing.done(null); setDrawing(null); return; }
    if (target.closest(".scene-bar, .canvas-zoom, .picked-bar")) return;
    const v = now.current.view!, r = root.current!.getBoundingClientRect(), id = target.closest<HTMLElement>("[data-module]")?.dataset.module;
    onMenu({ x: e.clientX, y: e.clientY, world: { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k }, module: id ? Number(id) : undefined, selected: chosen.map((m) => m.id) });
  };

  const v = view ?? { x: 0, y: 0, k: 1 };
  const box = chosen.length > 1 ? around(chosen.map(rect)) : null;
  const bar = chosen.length ? around(chosen.map(rect)) : zone;
  const frames = modules.filter((m) => m.kind === "scene");
  // the scene in the middle of the screen, when it fills a good part of it
  const el = root.current;
  const current = el && frames.find((m) => { const r = rect(m); return inside({ x: (el.clientWidth / 2 - v.x) / v.k, y: ((el.clientHeight - BAR) / 2 - v.y) / v.k, w: 0, h: 0 }, r) && Math.max((r.w * v.k) / el.clientWidth, (r.h * v.k) / (el.clientHeight - BAR), v.k) > 0.6; });
  return (
    <div ref={root} className={`canvas ${arrow ? "arrow" : ""}`} style={{ backgroundPosition: `${v.x}px ${v.y}px`, backgroundSize: `${GRID * 3 * v.k}px ${GRID * 3 * v.k}px` }}
      onPointerDown={(e) => { if (e.button === 0 && e.target === e.currentTarget) { (document.activeElement as HTMLElement | null)?.blur(); if (e.shiftKey || arrow) select(e); else { clear(); pan(e); } } }}
      onPointerDownCapture={(e) => { if (e.button === 1) { e.preventDefault(); e.stopPropagation(); pan(e); } }} onContextMenu={menu}>
      <div className={`canvas-world ${smooth ? "smooth" : ""}`} style={{ transform: `translate(${v.x}px, ${v.y}px) scale(${v.k})`, visibility: view ? undefined : "hidden" }}>
        {frames.map((m) => {
          const r = rect(m), h = header(m);
          return (
            <section key={m.id} data-module={m.id} className="scene" aria-label={h.label} style={{ left: r.x, top: r.y, width: r.w, height: r.h, "--px": `${1 / v.k}px` } as React.CSSProperties}>
              {/* the name is written in the line of the frame, the same size at any zoom: it takes no room in the scene */}
              <fieldset>
                <legend tabIndex={0} title={t("wHeadHint")} onPointerDown={(e) => !(e.target as Element).closest("button") && drag(e, along(m))} onKeyDown={(e) => keys(e, m)}
                  onDoubleClick={(e) => !(e.target as Element).closest("button") && focus(m.id)}>{h.content}</legend>
              </fieldset>
              <Edges onDown={(e, side) => drag(e, [m], side)} />
            </section>
          );
        })}
        {modules.filter((m) => m.kind !== "scene").map((m) => {
          const r = rect(m), h = header(m);
          return (
            <section key={m.id} data-module={m.id} className={`module kind-${m.kind} ${h.className ?? ""} ${marked.has(m.id) ? "marked" : ""}`} aria-label={h.label} style={{ left: r.x, top: r.y, width: r.w, height: r.h, zIndex: m.z }}
              onPointerDownCapture={() => { if (modules.some((o) => o.kind !== "scene" && o.z > m.z)) onFront(m.id); }}>
              <header tabIndex={0} title={t("wHeadHint")} onPointerDown={(e) => {
                if ((e.target as Element).closest("button, input") || !e.currentTarget.contains(e.target as Node)) return;
                if (e.shiftKey && e.button === 0) mark(m.id);
                else drag(e, along(m));
              }} onKeyDown={(e) => keys(e, m)}
                onDoubleClick={(e) => !e.shiftKey && !(e.target as Element).closest("button, input") && focus(m.id)}>
                {h.content}
              </header>
              <div className="module-body">{body(m, v.k !== 1)}</div>
              <Edges onDown={(e, side) => drag(e, marked.has(m.id) ? chosen : [m], side)} />
            </section>
          );
        })}
        {box && <div className="picked" style={{ left: box.x, top: box.y, width: box.w, height: box.h, outlineWidth: 2 / v.k }}><Edges onDown={(e, side) => drag(e, chosen, side)} /></div>}
        {zone && !lasso && <div className="lasso" style={{ left: zone.x, top: zone.y, width: zone.w, height: zone.h, borderWidth: 1 / v.k }} />}
        {lasso && <div className="lasso" style={{ left: lasso.x, top: lasso.y, width: lasso.w, height: lasso.h, borderWidth: 1 / v.k }} />}
      </div>
      {guides.map((g) => <i key={g.axis} className={`guide ${g.axis}`} style={g.axis === "x" ? { left: g.at * v.k + v.x } : { top: g.at * v.k + v.y }} />)}
      {bar && !lasso && <div className="picked-bar" style={{ left: Math.max(8, bar.x * v.k + v.x), top: Math.max(8, bar.y * v.k + v.y - 48) }}>{picked(chosen.map((m) => m.id), clear)}</div>}
      {drawing && (
        <>
          <div className="draw-over" onPointerDown={place} />
          {!lasso && <div className="picked-bar draw-hint" role="status"><span>{t("sDraw")}</span><button className="icon-btn" aria-label={t("cancel")} title={t("cancel")} onClick={() => { drawing.done(null); setDrawing(null); }}><X size={15} /></button></div>}
        </>
      )}
      {scenes(current?.id)}
      {modules.length === 0 && <div className="canvas-empty">{empty}</div>}
      <div className="canvas-zoom" role="group" aria-label="Zoom">
        <button className={`icon-btn ${arrow ? "on" : ""}`} aria-pressed={arrow} onClick={() => tool(true)} aria-label={t("arrowHint")} title={t("arrowHint")}><MousePointer2 size={15} /></button>
        <button className={`icon-btn ${arrow ? "" : "on"}`} aria-pressed={!arrow} onClick={() => tool(false)} aria-label={t("handHint")} title={t("handHint")}><Hand size={15} /></button>
        <i className="sep" />
        <button className="icon-btn" onClick={() => zoom(1 / 1.25)} aria-label={t("wZoomOut")} title={t("wZoomOut")}><Minus size={15} /></button>
        <button className="zoom-now" onClick={() => zoom(0)} title={t("wZoom100")}>{Math.round(v.k * 100)} %</button>
        <button className="icon-btn" onClick={() => zoom(1.25)} aria-label={t("wZoomIn")} title={t("wZoomIn")}><Plus size={15} /></button>
        <button className="icon-btn" onClick={fitAll} aria-label={t("wFit")} title={t("wFit")}><Maximize size={15} /></button>
      </div>
      {children}
    </div>
  );
}
