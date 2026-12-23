import { AlertCircle, Check, ChevronDown, Minus, Plus, RotateCcw } from "lucide-react";
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../lib/i18n";
import { Modal } from "./ui";

export type Option<T> = { value: T; label: ReactNode; hint?: string }; // hint: a line under the label, in the list only

/** Floating panel under its anchor (an element, or a point of the window for a context menu), in a portal so modals and scroll areas never clip it. */
export function Popover({ anchor, onClose, children, width }: { anchor: HTMLElement | { x: number; y: number }; onClose: () => void; children: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const r = "contains" in anchor ? anchor.getBoundingClientRect() : new DOMRect(anchor.x, anchor.y, 0, 0);
    const h = ref.current?.offsetHeight ?? 0;
    const w = Math.max(width ?? 0, r.width, ref.current?.offsetWidth ?? 0); // its own width too: squeezed by the edge, a label would wrap and grow it
    const below = r.bottom + 6 + h <= window.innerHeight;
    setPos({ top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - h), left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), width: w });
  }, [anchor, width]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !("contains" in anchor && anchor.contains(e.target as Node))) onClose();
    };
    // Under an element, only a scroll that moves it: an agent writing elsewhere scrolls its own log. At a point, any wheel outside the menu.
    const away = (e: Event) => {
      const t = e.target as Node;
      if ("contains" in anchor ? t.contains(anchor) : !ref.current?.contains(t)) onClose();
    };
    // At a point: the canvas cancels the mousedown of its middle button.
    const point = !("contains" in anchor);
    const [press, roll] = point ? ["pointerdown", "wheel"] as const : ["mousedown", "scroll"] as const;
    window.addEventListener(press, down, point);
    window.addEventListener(roll, away, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener(press, down, point);
      window.removeEventListener(roll, away, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} className="popover" style={pos ? { top: pos.top, left: pos.left, minWidth: pos.width } : { opacity: 0, top: 0, left: 0 } /* not visibility: what is inside takes the focus before it is placed */}>
      {children}
    </div>,
    document.body,
  );
}

/** Dropdown replacing the native <select>: same keyboard model (arrows, Home/End, Enter, Escape, type to jump). */
export function Select<T extends string | number | null>({ value, options, onChange, label, className, trigger }: {
  value: T;
  options: Option<T>[];
  onChange: (v: T) => void;
  label?: string;
  className?: string;
  /** shown in the button instead of the current value and chevron */
  trigger?: ReactNode;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const current = options.findIndex((o) => o.value === value);

  const show = () => {
    setActive(Math.max(0, current));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  const pick = (i: number) => {
    if (options[i].value !== value) onChange(options[i].value);
    close();
  };
  useEffect(() => {
    if (open) list.current?.focus();
  }, [open]);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    let next = active;
    if (k === "ArrowDown") next = Math.min(options.length - 1, active + 1);
    else if (k === "ArrowUp") next = Math.max(0, active - 1);
    else if (k === "Home") next = 0;
    else if (k === "End") next = options.length - 1;
    else if (k === "Enter" || k === " ") return e.preventDefault(), pick(active);
    else if (k === "Escape") return e.preventDefault(), e.stopPropagation(), close();
    else if (k === "Tab") return setOpen(false);
    else if (k.length === 1) {
      const i = options.findIndex((o, j) => j > active && text(o.label).toLowerCase().startsWith(k.toLowerCase()));
      const first = options.findIndex((o) => text(o.label).toLowerCase().startsWith(k.toLowerCase()));
      next = i >= 0 ? i : first >= 0 ? first : active;
    } else return;
    e.preventDefault();
    setActive(next);
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`select-btn ${open ? "open" : ""} ${className ?? ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
            e.preventDefault();
            show();
          }
        }}
      >
        {trigger ?? (
          <>
            <span className="select-value">{current >= 0 ? options[current].label : "—"}</span>
            <ChevronDown size={15} className="select-chevron" />
          </>
        )}
      </button>
      {open && btn.current && (
        <Popover anchor={btn.current} onClose={() => setOpen(false)}>
          <div ref={list} className="select-list" role="listbox" tabIndex={-1} aria-label={label} aria-activedescendant={`opt-${active}`} onKeyDown={onKey}>
            {options.map((o, i) => (
              <div
                key={String(o.value)}
                id={`opt-${i}`}
                data-i={i}
                role="option"
                aria-selected={i === current}
                className={`select-option ${i === active ? "active" : ""} ${i === current ? "selected" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <span>{o.label}{o.hint && <small>{o.hint}</small>}</span>
                {i === current && <Check size={14} />}
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

const text = (n: ReactNode): string => (typeof n === "string" || typeof n === "number" ? String(n) : "");

const ROW = 34; // wheel row height, kept in sync with .wheel-item in styles.css
const MAX_WHEEL = 2000; // above this a wheel is useless (ports, token caps): stepper and typing only

/** Number field: − / + buttons, mouse wheel and arrows to step, and a scroll wheel picker for bounded ranges. */
export function NumberField({ value, onChange, min, max, step = 1, label }: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  label?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const bump = (d: number) => onChange(clamp(value + d * step));
  const wheel = (max - min) / step + 1 <= MAX_WHEEL;

  // React's onWheel is passive: preventDefault needs a native listener
  const latest = useRef(bump);
  latest.current = bump;
  useEffect(() => {
    const el = input.current!;
    const h = (e: WheelEvent) => {
      if (document.activeElement !== el) return;
      e.preventDefault();
      latest.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  const commit = () => {
    if (draft !== null && draft.trim() !== "" && !Number.isNaN(Number(draft))) onChange(clamp(Math.round(Number(draft))));
    setDraft(null);
  };

  return (
    <div ref={box} className={`number-field ${open ? "open" : ""}`}>
      <button type="button" className="nf-btn" onClick={() => bump(-1)} disabled={value <= min} aria-label="−" tabIndex={-1}><Minus size={14} /></button>
      <input
        ref={input}
        inputMode="numeric"
        aria-label={label}
        role="spinbutton"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d-]/g, ""))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            bump(e.key === "ArrowUp" ? 1 : -1);
          } else if (e.key === "Enter") {
            commit();
            if (wheel && draft === null) setOpen(true);
          }
        }}
      />
      {wheel && <button type="button" className="nf-btn nf-open" onClick={() => setOpen(!open)} aria-label="choose" aria-expanded={open}><ChevronDown size={14} /></button>}
      <button type="button" className="nf-btn" onClick={() => bump(1)} disabled={value >= max} aria-label="+" tabIndex={-1}><Plus size={14} /></button>
      {open && box.current && (
        <Popover anchor={box.current} onClose={() => setOpen(false)}>
          <Wheel value={value} min={min} max={max} step={step} onChange={onChange} onDone={() => { setOpen(false); input.current?.focus(); }} label={label} />
        </Popover>
      )}
    </div>
  );
}

/** Picker wheel: scroll snaps to a value, the centered one is chosen; click or Enter closes it. */
function Wheel({ value, min, max, step, onChange, onDone, label }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; onDone: () => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const count = Math.floor((max - min) / step) + 1;
  const [center, setCenter] = useState(Math.round((value - min) / step));
  const timer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    ref.current!.scrollTop = center * ROW;
    ref.current!.focus();
    // only on open: later value changes come from this wheel itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const settle = () => {
    const i = Math.max(0, Math.min(count - 1, Math.round(ref.current!.scrollTop / ROW)));
    setCenter(i);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const v = min + i * step;
      if (v !== value) onChange(v);
    }, 120);
  };
  const go = (i: number) => ref.current!.scrollTo({ top: Math.max(0, Math.min(count - 1, i)) * ROW, behavior: "smooth" });

  return (
    <div className="wheel">
      <div className="wheel-band" aria-hidden />
      <div
        ref={ref}
        className="wheel-scroll"
        role="listbox"
        tabIndex={0}
        aria-label={label}
        aria-activedescendant={`wheel-${center}`}
        onScroll={settle}
        onKeyDown={(e) => {
          const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 };
          if (e.key in moves) {
            e.preventDefault();
            go(center + moves[e.key]);
          } else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            go(e.key === "Home" ? 0 : count - 1);
          } else if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onChange(min + center * step);
            onDone();
          }
        }}
      >
        <div style={{ height: ROW * 2 }} />
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            id={`wheel-${i}`}
            role="option"
            aria-selected={i === center}
            className={`wheel-item ${i === center ? "on" : ""} ${Math.abs(i - center) === 1 ? "near" : ""}`}
            onClick={() => {
              onChange(min + i * step);
              onDone();
            }}
          >
            {min + i * step}
          </div>
        ))}
        <div style={{ height: ROW * 2 }} />
      </div>
    </div>
  );
}

/** Slider with a "default" reset chip, min/max under the track and a value box you can type in. */
export function Slider({ value, onChange, min, max, step = 1, def, unit, label, resetLabel, format = String }: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  def: number;
  unit?: string;
  label?: string;
  resetLabel: string;
  format?: (n: number) => string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const hi = Math.max(max, value); // never clip a value saved outside the usual range
  const p = ((Math.min(value, hi) - min) / (hi - min)) * 100;
  const commit = () => {
    if (draft !== null && draft.trim() !== "" && !Number.isNaN(Number(draft))) onChange(Math.max(min, Math.round(Number(draft))));
    setDraft(null);
  };
  return (
    <div className="slider-field">
      <button type="button" className="reset-chip" disabled={value === def} onClick={() => onChange(def)} title={format(def)}><RotateCcw size={13} /> {resetLabel}</button>
      <div className="range-wrap">
        <input type="range" min={min} max={hi} step={step} value={value} aria-label={label} style={{ "--p": `${p}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
        <div className="range-ends"><span>{format(min)} {unit}</span><span>{format(hi)} {unit}</span></div>
      </div>
      <label className="range-val">
        <input inputMode="numeric" aria-label={label} value={draft ?? format(value)} onFocus={() => setDraft(String(value))} onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ""))} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} style={{ width: `${Math.max(2, (draft ?? format(value)).length) + 0.5}ch` }} />
        {unit && <small>{unit}</small>}
      </label>
    </div>
  );
}

// one toast at a time, shown bottom-right: enough for "copied" style confirmations
type ToastAction = { label: string; run: () => void };
let pushToast: ((msg: string, bad: boolean, action?: ToastAction) => void) | null = null;
export const toast = (msg: string, bad = false, action?: ToastAction) => pushToast?.(msg, bad, action);

export function Toaster() {
  const [msg, setMsg] = useState<{ text: string; bad: boolean; id: number; action?: ToastAction } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    pushToast = (text, bad, action) => {
      setMsg({ text, bad, id: Date.now(), action });
      clearTimeout(timer);
      timer = window.setTimeout(() => setMsg(null), bad || action ? 6000 : 2500);
    };
    return () => { pushToast = null; clearTimeout(timer); };
  }, []);
  return msg ? createPortal(<div key={msg.id} className={`toast ${msg.bad ? "bad" : ""}`} role="status">{msg.bad ? <AlertCircle size={15} /> : <Check size={15} />} {msg.text}{msg.action && <button onClick={() => { setMsg(null); msg.action!.run(); }}>{msg.action.label}</button>}</div>, document.body) : null;
}

// a yes or no question in the app's own style, instead of the browser's confirm()
let pushAsk: ((a: { text: string; yes?: string; done: (ok: boolean) => void }) => void) | null = null;
/** Resolves to true when the user goes ahead. `yes`: the label of the button, "Delete" by default. */
export const ask = (text: string, yes?: string) => new Promise<boolean>((done) => (pushAsk ? pushAsk({ text, yes, done }) : done(false)));

export function Asker() {
  const t = useT();
  const [q, setQ] = useState<{ text: string; yes?: string; done: (ok: boolean) => void } | null>(null);
  useEffect(() => { pushAsk = setQ; return () => { pushAsk = null; }; }, []);
  if (!q) return null;
  const end = (ok: boolean) => { q.done(ok); setQ(null); };
  return (
    <Modal small title={q.text} onClose={() => end(false)} className="asker"
      footer={<><button className="btn" onClick={() => end(false)}>{t("cancel")}</button><button className="btn danger" autoFocus onClick={() => end(true)}>{q.yes ?? t("delete")}</button></>}>{null}</Modal>
  );
}

const IS_MAC = navigator.userAgent.includes("Mac");

/** How one key of a Tauri accelerator looks on this OS ("CommandOrControl" → Ctrl on Windows, ⌘ on macOS). */
function keyLabel(k: string, lang: string): string {
  switch (k.toLowerCase()) {
    case "commandorcontrol": case "cmdorctrl": case "cmdorcontrol": case "commandorctrl": return IS_MAC ? "⌘" : "Ctrl";
    case "control": case "ctrl": return IS_MAC ? "⌃" : "Ctrl";
    case "command": case "cmd": case "super": case "meta": case "win": return IS_MAC ? "⌘" : "Win";
    case "alt": case "option": return IS_MAC ? "⌥" : "Alt";
    case "shift": return IS_MAC ? "⇧" : lang === "fr" ? "Maj" : "Shift";
    case "space": return lang === "fr" ? "Espace" : "Space";
    case "enter": case "return": return lang === "fr" ? "Entrée" : "Enter";
  }
  const m = k.match(/^(?:Key|Digit)(.)$/);
  return (m ? m[1] : k).replace(/^./, (c) => c.toUpperCase());
}

/** A shortcut drawn as keyboard keys. */
export function Keys({ combo, lang = "en" }: { combo: string; lang?: string }) {
  const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
  return <span className="keys">{parts.map((p, i) => <kbd key={i}>{keyLabel(p, lang)}</kbd>)}</span>;
}

/** Turn a keydown into a Tauri accelerator, or null while only modifiers are held. */
export function comboFromEvent(e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; code: string }, win = false): string | null {
  if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(e.code) || !e.code) return null;
  const mods = [e.ctrlKey && "CommandOrControl", (e.metaKey || win) && "Super", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
  const key = e.code.replace(/^Key(.)$/, "$1").replace(/^Digit(.)$/, "$1");
  return [...mods, key].join("+");
}

/** Click, press the keys, done. Escape cancels. Windows grabs some Win combos itself: the Win chip adds that modifier. */
export function ShortcutRecorder({ value, onChange, lang = "en", requireModifier = false, labels }: {
  value: string; onChange: (v: string) => void; lang?: string; requireModifier?: boolean;
  labels: { assign: string; press: string; win: string };
}) {
  const [recording, setRecording] = useState(false);
  const [win, setWin] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const stop = () => { setRecording(false); setWin(false); };
  return (
    <span className="shortcut-rec">
      <button ref={btn} type="button" className={`btn shortcut-btn ${recording ? "recording" : ""}`}
        onClick={() => { setRecording(true); btn.current?.focus(); }}
        onBlur={(e) => { if (!e.relatedTarget?.closest(".shortcut-rec")) stop(); }}
        onKeyDown={(e) => {
          if (!recording) return;
          e.preventDefault();
          e.stopPropagation(); // keep Escape from closing a surrounding modal
          if (e.code === "Escape") return stop();
          const combo = comboFromEvent(e, win);
          if (!combo || (requireModifier && !combo.includes("+"))) return; // a global shortcut needs a modifier
          onChange(combo);
          stop();
        }}>
        {recording ? <span className="muted">{labels.press}</span> : value ? <Keys combo={value} lang={lang} /> : <span className="muted">{labels.assign}</span>}
      </button>
      {recording && <button type="button" className={`btn small ghost ${win ? "on" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { setWin(!win); btn.current?.focus(); }} title={labels.win}><kbd>Win</kbd> +</button>}
    </span>
  );
}
