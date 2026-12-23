import { ToolGrid } from "../components/ToolGrid";
import type { Settings } from "../lib/api";
import { useT } from "../lib/i18n";

export function ToolsPage({ settings }: { settings: Settings }) {
  const t = useT();
  return (
    <div className="page tools-page">
      <header className="page-head"><h1>{t("tools")}</h1></header>
      <ToolGrid settings={settings} />
    </div>
  );
}
