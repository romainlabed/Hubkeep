import { CircleDot, Hourglass, Loader2, Moon, Terminal, X } from "lucide-react";
import { ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type SessionState } from "../lib/api";
import { useT } from "../lib/i18n";

export function Modal({ title, onClose, children, wide, small, footer, className = "" }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; small?: boolean; className?: string; footer?: ReactNode }) {
  const back = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // the one on top only
    const k = (e: KeyboardEvent) => e.key === "Escape" && [...document.querySelectorAll(".modal-backdrop")].at(-1) === back.current && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  // out of its parents: a zoomed canvas would hold it back
  return createPortal(
    <div ref={back} className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""} ${small ? "small" : ""} ${className}`} role="dialog" aria-modal="true">
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** Status is never color alone: icon + label. */
export function StateBadge({ state }: { state: SessionState }) {
  const t = useT();
  const icon = {
    working: <Loader2 size={13} className="spin" />,
    waiting: <Hourglass size={13} />,
    background: <Terminal size={13} />,
    idle: <Moon size={13} />,
    ended: <CircleDot size={13} />,
  }[state];
  return (
    <span className={`badge state-${state}`}>
      {icon}
      {t(state)}
    </span>
  );
}

export function Empty({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <p>{children}</p>
    </div>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="error-line">{error}</p> : null;
}

export function Spinner() {
  return <Loader2 size={16} className="spin" />;
}

/** Minimal, safe markdown: headings, lists, code blocks, inline code and bold. No HTML injection. */
export function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let list: { ordered: boolean; items: ReactNode[] } | null = null;
  let code: string[] | null = null;
  const flush = () => {
    if (list) {
      const L = list.ordered ? "ol" : "ul";
      out.push(<L key={out.length}>{list.items}</L>);
      list = null;
    }
  };
  lines.forEach((line, i) => {
    if (line.trim().startsWith("```")) {
      if (code) {
        out.push(<pre key={i}><code>{code.join("\n")}</code></pre>);
        code = null;
      } else {
        flush();
        code = [];
      }
      return;
    }
    if (code) return void code.push(line);
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const li = line.match(/^\s*([-*]|\d+\.)\s+(.*)/);
    if (h) {
      flush();
      const H = `h${Math.min(h[1].length + 2, 6)}` as "h3";
      out.push(<H key={i}>{inline(h[2])}</H>);
    } else if (li) {
      const ordered = /\d/.test(li[1]);
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push(<li key={i}>{inline(li[2])}</li>);
    } else if (line.trim() === "") {
      flush();
    } else {
      flush();
      out.push(<p key={i}>{inline(line)}</p>);
    }
  });
  flush();
  if (code) out.push(<pre key="end"><code>{(code as string[]).join("\n")}</code></pre>);
  return <div className="md">{out}</div>;
}

function inline(s: string): ReactNode[] {
  return s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
      <code key={i}>{part.slice(1, -1)}</code>
    ) : part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      part
    ),
  );
}

/** Hue of a #rrggbb color, or null. */
function hexHue(hex: string | null | undefined): number | null {
  const m = hex?.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round((h * 60 + 360) % 360);
}

/** Stable hue per project, so a project keeps its color everywhere: its own color when set, else one derived from its name. */
export function projectHue(name: string, color?: string | null): number {
  const own = hexHue(color);
  if (own !== null) return own;
  let h = 2166136261; // FNV-1a, then the golden angle to spread close hashes around the wheel
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return Math.round((h * 137.508) % 360);
}

/** The project's color in charts: the first one of its logo tile. */
export const projectColor = (name: string, color?: string | null) => `hsl(${projectHue(name, color)} 78% 60%)`;

export function initials(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_\-.]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : name[0] ?? "?").toUpperCase();
}

// logos are read once per file: the path changes whenever the logo does
const logoCache = new Map<string, Promise<string | null>>();

/** The project's logo when it has one, else a rounded tile with its initials ("Hub Keep"/"HubKeep" → HK, "Lidboard" → L) on its color. */
export function ProjectLogo({ name, size = 44, project }: { name: string; size?: number; project?: { id: number; color?: string | null; logo_path?: string | null } }) {
  const [src, setSrc] = useState<string | null>(null);
  const key = project?.logo_path ? `${project.id}:${project.logo_path}` : null;
  useEffect(() => {
    setSrc(null);
    if (!key || !project) return;
    if (!logoCache.has(key)) logoCache.set(key, api.projectLogo(project.id).catch(() => null));
    let live = true;
    logoCache.get(key)!.then((s) => { if (live) setSrc(s); });
    return () => { live = false; };
  }, [key]);
  const box = { width: size, height: size, fontSize: size * 0.38 };
  if (src) return <span className="project-logo has-img" style={box} aria-hidden><img src={src} alt="" /></span>;
  return (
    <span className="project-logo" style={{ "--h": projectHue(name, project?.color), ...box } as React.CSSProperties} aria-hidden>
      {initials(name)}
    </span>
  );
}
