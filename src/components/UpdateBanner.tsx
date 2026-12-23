import { Download } from "lucide-react";
import { useEffect } from "react";
import { useT } from "../lib/i18n";
import { checkForUpdate, dismissUpdate, install, useUpdate } from "../lib/updates";
import { Spinner } from "./ui";

export function UpdateBanner({ enabled }: { enabled: boolean }) {
  const t = useT();
  const { update, dismissed, installing, error } = useUpdate();

  useEffect(() => {
    if (!enabled) return;
    const run = () => checkForUpdate().catch(() => {}); // offline or no release yet: stay quiet
    run();
    const id = window.setInterval(run, 6 * 3600_000);
    return () => clearInterval(id);
  }, [enabled]);

  if (!update || dismissed) return null;
  return (
    <div className="banner">
      <Download size={16} />
      <span>{t("updateAvailable", { v: update.version })}</span>
      {error && <span className="error-line">{error}</span>}
      <div className="grow" />
      <button className="btn ghost" onClick={dismissUpdate}>{t("later")}</button>
      <button className="btn primary" disabled={installing} onClick={install}>
        {installing && <Spinner />} {t("installRestart")}
      </button>
    </div>
  );
}
