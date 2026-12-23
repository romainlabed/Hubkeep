import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings } from "./api";

/** Load data and reload it whenever the backend reports a change (hooks, MCP, assistant). */
export function useLive<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(() => {
    loadRef.current().then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  }, []);

  useEffect(() => {
    reload();
    let timer: number | undefined;
    const un = listen("hub://changed", () => {
      clearTimeout(timer);
      timer = window.setTimeout(reload, 250);
    });
    const tick = window.setInterval(reload, 30_000); // keeps "x min ago" fresh
    return () => {
      clearTimeout(timer);
      clearInterval(tick);
      un.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, reload };
}

/** Run an async action with a busy flag and error capture. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

/** The theme of the app: the one chosen, or that of Windows. */
export function useAppTheme(settings: Settings | null): "light" | "dark" {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const [dark, setDark] = useState(mq.matches);
  useEffect(() => {
    const f = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [mq]);
  return !settings || settings.theme === "system" ? (dark ? "dark" : "light") : settings.theme;
}

/** Put the theme, the colors, the sizes and the language of the settings on the page. */
export function useLook(settings: Settings | null, theme: "light" | "dark") {
  useEffect(() => {
    if (!settings) return;
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.density = settings.density;
    root.style.setProperty("--accent", settings.accent);
    for (const [state, color] of Object.entries(settings.agent_colors)) root.style.setProperty(`--st-${state}`, color);
    root.style.fontSize = `${settings.font_size}px`;
    root.lang = settings.language;
  }, [settings, theme]);
}

/** "light" or "dark", as applied to the page. */
export function useTheme() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  useEffect(() => {
    const o = new MutationObserver(() => setTheme(document.documentElement.dataset.theme));
    o.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => o.disconnect();
  }, []);
  return theme;
}
