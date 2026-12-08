import { Bot, Image, MessageSquarePlus, Send, Trash2, User, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type ChatMessage, type Upload } from "../lib/api";
import { useAction, useLive } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { FileDropZone } from "./Capture";
import { ErrorLine, Markdown, Spinner } from "./ui";

export function ChatPanel({ projectId }: { projectId: number | null }) {
  const t = useT();
  const chats = useLive(() => api.listChats(projectId), [projectId]);
  const [chatId, setChatId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Upload[]>([]);
  const [hasKey, setHasKey] = useState(true);
  const { busy, error, run } = useAction();
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.hasApiKey().then(setHasKey);
  }, []);
  useEffect(() => {
    if (chatId === null && chats.data?.length) setChatId(chats.data[0].id);
  }, [chats.data, chatId]);
  useEffect(() => {
    if (chatId !== null) api.getChat(chatId).then(setMessages);
    else setMessages([]);
  }, [chatId]);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  const send = () =>
    text.trim() &&
    run(async () => {
      let id = chatId;
      if (id === null) {
        id = await api.createChat(projectId, text.trim().slice(0, 60));
        setChatId(id);
      }
      const sent = text;
      setMessages((m) => [...m, { role: "user", text: sent, tools: [], images: files.length, at: new Date().toISOString() }]);
      setText("");
      const f = files;
      setFiles([]);
      try {
        await api.sendChat(id, sent, f);
      } finally {
        setMessages(await api.getChat(id));
        chats.reload();
      }
    });

  return (
    <div className="chat-layout">
      <aside className="chat-list">
        <button className="btn full" onClick={() => setChatId(null)}>
          <MessageSquarePlus size={15} /> {t("newChat")}
        </button>
        {chats.data?.map((c) => (
          <div key={c.id} className={`chat-entry ${c.id === chatId ? "active" : ""}`} onClick={() => setChatId(c.id)}>
            <span>{c.title}</span>
            <button className="icon-btn" aria-label={t("delete")} onClick={(e) => { e.stopPropagation(); api.deleteChat(c.id).then(() => { if (c.id === chatId) setChatId(null); chats.reload(); }); }}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </aside>
      <section className="chat-main">
        {!hasKey && <p className="notice">{t("noKey")}</p>}
        <div className="messages">
          {messages.length === 0 && !busy && (
            <div className="empty"><Bot size={28} /><p>{t("chatPlaceholder")}</p></div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              <div className="avatar">{m.role === "user" ? <User size={15} /> : <Bot size={15} />}</div>
              <div className="bubble">
                {m.images > 0 && <div className="muted small"><Image size={12} /> {m.images} {t("images")}</div>}
                {m.text && <Markdown text={m.text} />}
                {m.tools.length > 0 && (
                  <div className="tool-chips">
                    {m.tools.map((tool, j) => <span key={j} className="chip"><Wrench size={11} /> {tool}</span>)}
                  </div>
                )}
              </div>
            </div>
          ))}
          {busy && <div className="msg assistant"><div className="avatar"><Bot size={15} /></div><div className="bubble"><Spinner /> {t("generating")}</div></div>}
          <div ref={end} />
        </div>
        <ErrorLine error={error} />
        <div className="composer">
          <textarea
            value={text}
            placeholder={t("chatPlaceholder")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button className="btn primary" disabled={busy || !text.trim()} onClick={send} aria-label={t("send")}>
            <Send size={16} />
          </button>
        </div>
        <FileDropZone files={files} setFiles={setFiles} />
      </section>
    </div>
  );
}
