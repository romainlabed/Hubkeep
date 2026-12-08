import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { Spinner } from "./ui";

export async function installUpdate(update: Update) {
  await update.downloadAndInstall();
  await relaunch();
}

export function UpdateBanner({ enabled }: { enabled: boolean }) {
  const t = useT();
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const run = () => check().then(setUpdate).catch(() => {}); // offline or no release yet: stay quiet
    run();
    const id = window.setInterval(run, 6 * 3600_000);
    return () => clearInterval(id);
  }, [enabled]);

  if (!update) return null;
  return (
    <div className="banner">
      <Download size={16} />
      <span>{t("updateAvailable", { v: update.version })}</span>
      {error && <span className="error-line">{error}</span>}
      <div className="grow" />
      <button className="btn ghost" onClick={() => setUpdate(null)}>{t("later")}</button>
      <button
        className="btn primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await installUpdate(update);
          } catch (e) {
            setError(String(e));
            setBusy(false);
          }
        }}
      >
        {busy && <Spinner />} {t("installRestart")}
      </button>
    </div>
  );
}
