import { Bot, History, Image, Maximize2, Minimize2, Paperclip, Plus, Send, Sparkles, Trash2, User, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, toUploads, type ChatMessage, type Upload } from "../lib/api";
import { useAction, useLive } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useFileDrop } from "./Capture";
import { Select } from "./controls";
import { RichMarkdown } from "./Readme";
import { ErrorLine, ProjectLogo, Spinner } from "./ui";

/** Floating assistant: a button in the bottom-right corner of every page, opening a chat window over the app. */
export function AssistantDock({ currentProject }: { currentProject: number | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [big, setBig] = useState(false);
  const [projectId, setProjectId] = useState<number | null>(currentProject);

  // follow the page the user is on, until they pick a project themselves in the window
  useEffect(() => {
    if (!open) setProjectId(currentProject);
  }, [currentProject, open]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".modal-backdrop") && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);

  return (
    <>
      {open && <ChatWindow projectId={projectId} setProjectId={setProjectId} big={big} setBig={setBig} onClose={() => setOpen(false)} />}
      <button className={`assistant-fab ${open ? "open" : ""}`} onClick={() => setOpen(!open)} aria-label={t("assistant")} aria-expanded={open} title={t("assistant")}>
        {open ? <X size={22} /> : <Sparkles size={22} />}
      </button>
    </>
  );
}

function ChatWindow({ projectId, setProjectId, big, setBig, onClose }: {
  projectId: number | null; setProjectId: (id: number | null) => void; big: boolean; setBig: (b: boolean) => void; onClose: () => void;
}) {
  const t = useT();
  const projects = useLive(api.listProjects);
  const chats = useLive(() => api.listChats(projectId), [projectId]);
  const [chatId, setChatId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Upload[]>([]);
  const [hasKey, setHasKey] = useState(true);
  const { busy, error, run } = useAction();
  const end = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const drop = useFileDrop((f) => setFiles([...filesRef.current, ...f]));

  useEffect(() => {
    api.hasApiKey().then(setHasKey);
  }, []);
  useEffect(() => setChatId(null), [projectId]);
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
      const f = files;
      setMessages((m) => [...m, { role: "user", text: sent, tools: [], images: f.length, at: new Date().toISOString() }]);
      setText("");
      setFiles([]);
      try {
        await api.sendChat(id, sent, f);
      } finally {
        setMessages(await api.getChat(id));
        chats.reload();
      }
    });

  const project = projects.data?.find((p) => p.id === projectId);
  return (
    <div className={`assistant-window ${big ? "big" : ""}`} role="dialog" aria-label={t("assistant")} {...drop}>
      <header className="aw-head">
        <span className="aw-avatar"><Bot size={17} /></span>
        <div className="aw-title">
          <strong>{t("assistant")}</strong>
          <span className="muted small">{project ? project.name : t("allProjects")}</span>
        </div>
        <span className="grow" />
        {!!chats.data?.length && (
          <Select<number | null>
            className="aw-history"
            value={chatId}
            label={t("history")}
            options={[{ value: null, label: <span className="row gap"><History size={14} /> {t("history")}</span> }, ...chats.data.map((c) => ({ value: c.id, label: c.title }))]}
            onChange={setChatId}
          />
        )}
        <button className="icon-btn" onClick={() => setChatId(null)} title={t("newChat")} aria-label={t("newChat")}><Plus size={16} /></button>
        {chatId !== null && (
          <button className="icon-btn" title={t("delete")} aria-label={t("delete")} onClick={() => confirm(t("confirmDelete")) && api.deleteChat(chatId).then(() => { setChatId(null); chats.reload(); })}><Trash2 size={15} /></button>
        )}
        <button className="icon-btn" onClick={() => setBig(!big)} aria-label={big ? t("shrink") : t("expand")}>{big ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button className="icon-btn" onClick={onClose} aria-label={t("close")}><X size={16} /></button>
      </header>

      <div className="aw-messages">
        {!hasKey && <p className="notice">{t("noKey")}</p>}
        {messages.length === 0 && !busy && (
          <div className="aw-empty">
            <span className="aw-hero"><Sparkles size={26} /></span>
            <strong>{project ? t("talkAbout", { p: project.name }) : t("talkAll")}</strong>
            <p className="muted small">{t("chatPlaceholder")}</p>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            <div className="avatar">{m.role === "user" ? <User size={14} /> : <Bot size={14} />}</div>
            <div className="bubble">
              {m.images > 0 && <div className="muted small"><Image size={12} /> {m.images} {t("images")}</div>}
              {m.text && (m.role === "assistant" ? <RichMarkdown text={m.text} projectId={projectId ?? undefined} /> : <p className="user-text">{m.text}</p>)}
              {m.tools.length > 0 && (
                <div className="tool-chips">
                  {m.tools.map((tool, j) => <span key={j} className="chip"><Wrench size={11} /> {tool}</span>)}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && <div className="msg assistant"><div className="avatar"><Bot size={14} /></div><div className="bubble typing"><i /><i /><i /></div></div>}
        <div ref={end} />
      </div>

      <ErrorLine error={error} />
      {files.length > 0 && (
        <div className="aw-files">
          {files.map((f, i) => (
            <span key={i} className="chip">{f.mime.startsWith("image/") ? <Image size={12} /> : <Paperclip size={12} />} {f.name}
              <button className="icon-btn" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={t("delete")}><X size={11} /></button></span>
          ))}
        </div>
      )}
      <div className="aw-composer">
        <input ref={picker} type="file" multiple hidden onChange={async (e) => setFiles([...files, ...(await toUploads(Array.from(e.target.files ?? [])))])} />
        <button className="icon-btn" onClick={() => picker.current?.click()} aria-label={t("attachments")} title={t("pasteHint")}><Paperclip size={16} /></button>
        <textarea
          rows={1}
          value={text}
          placeholder={t("askAssistant")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="btn primary icon" disabled={busy || !text.trim()} onClick={send} aria-label={t("send")}>{busy ? <Spinner /> : <Send size={16} />}</button>
      </div>
      <div className="aw-foot">
        <span className="muted small">{t("talkingAbout")}</span>
        <Select<number | null>
          className="aw-project"
          value={projectId}
          label={t("project")}
          options={[{ value: null, label: <span className="row gap"><Sparkles size={14} /> {t("allProjects")}</span> },
            ...(projects.data ?? []).map((p) => ({ value: p.id, label: <span className="row gap"><ProjectLogo name={p.name} size={18} project={p} /> {p.name}</span> }))]}
          onChange={setProjectId}
        />
      </div>
    </div>
  );
}
