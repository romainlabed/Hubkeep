import { useState } from "react";
import type { Settings } from "../lib/api";
import { useAgents } from "../lib/agents";
import { useT } from "../lib/i18n";
import { ConversationView, NewConversation } from "../pages/Chat";
import type { Page } from "./Shell";
import { Modal } from "./ui";

/** A chat in a window over the current page. With a project it goes on in the Chat, without one it stays here. */
export function QuickChat({ projectId, settings, go, onClose }: { projectId?: number; settings: Settings; go: (p: Page) => void; onClose: () => void }) {
  const t = useT();
  const agents = useAgents();
  const [id, setId] = useState<number | null>(null);
  return (
    <Modal className="quick-chat" onClose={onClose} title={<span className="row gap">{t("newChat")}{id !== null && <button className="btn small" onClick={() => go({ name: "chat", chatId: id })}>{t("openInChat")}</button>}</span>}>
      {id === null
        ? <NewConversation draftKey="quick" page={{ name: "chat", projectId }} agents={agents} settings={settings} go={(p) => (p.chatId && !p.projectId ? setId(p.chatId) : go(p))} />
        : <ConversationView key={id} id={id} agents={agents} go={go} onReset={() => setId(null)} />}
    </Modal>
  );
}
