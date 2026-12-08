import { Inbox as InboxIcon, Sparkles } from "lucide-react";
import { Board } from "../components/Backlog";
import { ChatPanel } from "../components/Chat";
import { Empty, ErrorLine, Markdown, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { dateTime } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";

export function InboxPage() {
  const t = useT();
  const triage = useAction();
  const { data } = useLive(() => api.listItems(null, "inbox"));
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("inbox")}</h1>
        <button className="btn primary" disabled={triage.busy || !data?.length} onClick={() => triage.run(() => api.triageInbox(null))}>
          {triage.busy ? <Spinner /> : <Sparkles size={15} />} {t("triage")}
        </button>
      </header>
      <ErrorLine error={triage.error} />
      {triage.busy || data?.length ? <Board projectId={null} columns={["inbox"]} /> : <Empty icon={<InboxIcon size={28} />}>{t("inboxEmpty")}</Empty>}
    </div>
  );
}

export function AssistantPage() {
  const t = useT();
  return (
    <div className="page fill">
      <header className="page-head"><h1>{t("assistant")}</h1></header>
      <ChatPanel projectId={null} />
    </div>
  );
}

export function RecapsPage() {
  const t = useT();
  const lang = useLang();
  const { data } = useLive(api.listRecaps);
  const gen = useAction();
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("recaps")}</h1>
        <div className="row gap">
          {(["daily", "weekly"] as const).map((p) => (
            <button key={p} className="btn" disabled={gen.busy} onClick={() => gen.run(() => api.generateRecap(p))}>
              {gen.busy ? <Spinner /> : <Sparkles size={15} />} {t(p)}
            </button>
          ))}
        </div>
      </header>
      <ErrorLine error={gen.error} />
      {!data?.length ? <Empty>{t("noRecaps")}</Empty> : data.map((r) => (
        <section key={r.id} className="panel recap">
          <div className="row between"><strong>{t(r.period === "weekly" ? "weekly" : "daily")}</strong><span className="muted small">{dateTime(r.at, lang)}</span></div>
          <Markdown text={r.content} />
        </section>
      ))}
    </div>
  );
}
