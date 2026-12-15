import { CircleDot, Hourglass, Loader2, Moon, X } from "lucide-react";
import { ReactNode, useEffect } from "react";
import type { SessionState } from "../lib/api";
import { useT } from "../lib/i18n";

export function Modal({ title, onClose, children, wide, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true">
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

/** Status is never color alone: icon + label. */
export function StateBadge({ state }: { state: SessionState }) {
  const t = useT();
  const icon = {
    working: <Loader2 size={13} className="spin" />,
    waiting: <Hourglass size={13} />,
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

/** Stable hue per project name, so a project keeps its color everywhere. */
export function projectHue(name: string): number {
  let h = 2166136261; // FNV-1a, then the golden angle to spread close hashes around the wheel
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return Math.round((h * 137.508) % 360);
}

/** Rounded gradient tile with the project's initials ("Hub Keep"/"HubKeep" → HK, "Lidboard" → L). */
export function ProjectLogo({ name, size = 44 }: { name: string; size?: number }) {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_\-.]+/).filter(Boolean);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : name[0] ?? "?").toUpperCase();
  return (
    <span className="project-logo" style={{ "--h": projectHue(name), width: size, height: size, fontSize: size * 0.38 } as React.CSSProperties} aria-hidden>
      {initials}
    </span>
  );
}
