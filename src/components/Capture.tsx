import { ImagePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, toUploads, type Project, type Upload } from "../lib/api";
import { useAction } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { Select } from "./controls";
import { ErrorLine, Modal, Spinner } from "./ui";

/** Collects pasted, dropped or picked files. Shared by the capture modal and the item editor. */
const pasteStack: symbol[] = []; // only the most recently mounted zone (e.g. the open modal) takes a paste

export function useFileDrop(onFiles: (files: Upload[]) => void) {
  const cb = useRef(onFiles);
  cb.current = onFiles;
  useEffect(() => {
    const me = Symbol();
    pasteStack.push(me);
    const paste = async (e: ClipboardEvent) => {
      if (pasteStack[pasteStack.length - 1] !== me) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        cb.current(await toUploads(files));
      }
    };
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("paste", paste);
      pasteStack.splice(pasteStack.indexOf(me), 1);
    };
  }, []);
  return {
    // files only: text dragged into a field of the zone stays the browser's business
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); },
    onDrop: async (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      cb.current(await toUploads(Array.from(e.dataTransfer.files)));
    },
  };
}

export function FileDropZone({ files, setFiles }: { files: Upload[]; setFiles: (f: Upload[]) => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const drop = useFileDrop((f) => setFiles([...filesRef.current, ...f]));
  return (
    <div className="dropzone" {...drop} onClick={() => input.current?.click()}>
      <input ref={input} type="file" multiple hidden onChange={async (e) => setFiles([...files, ...(await toUploads(Array.from(e.target.files ?? [])))])} />
      {files.length === 0 ? (
        <span className="muted"><ImagePlus size={16} /> {t("pasteHint")}</span>
      ) : (
        <div className="thumbs" onClick={(e) => e.stopPropagation()}>
          {files.map((f, i) => (
            <figure key={i} className="thumb">
              {f.mime.startsWith("image/") ? <img src={`data:${f.mime};base64,${f.data}`} alt={f.name} /> : <span>{f.name}</span>}
              <button className="icon-btn danger" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={t("delete")}>
                <Trash2 size={14} />
              </button>
            </figure>
          ))}
          <button className="thumb add" onClick={() => input.current?.click()} aria-label={t("addFiles")}>
            <ImagePlus size={18} />
          </button>
        </div>
      )}
    </div>
  );
}

// an unsaved capture survives closing the window (and restarts): only Cancel throws it away
const DRAFT_KEY = "hubkeep.captureDraft";
type CaptureDraft = { projectId: number | null; note: string; files: Upload[] };

function loadDraft(): CaptureDraft | null {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null");
  } catch {
    return null;
  }
}

/** Returns false when the images did not fit in storage (the text is kept anyway). */
function storeDraft(d: CaptureDraft): boolean {
  if (!d.note.trim() && !d.files.length) {
    localStorage.removeItem(DRAFT_KEY);
    return true;
  }
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    return true;
  } catch {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...d, files: [] }));
    return false;
  }
}

export function CaptureModal({ onClose, defaultProject, initialFiles = [], autoTriage }: { onClose: () => void; defaultProject: number | null; initialFiles?: Upload[]; autoTriage: boolean }) {
  const t = useT();
  const [restored] = useState(loadDraft);
  const [projects, setProjects] = useState<Project[]>([]);
  // with triage on, the assistant picks the project unless the user does
  const [projectId, setProjectId] = useState<number | null>(restored ? restored.projectId : autoTriage ? null : defaultProject);
  const [note, setNote] = useState(restored?.note ?? "");
  const [files, setFiles] = useState<Upload[]>([...(restored?.files ?? []), ...initialFiles]);
  const [imagesKept, setImagesKept] = useState(true);
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    api.listProjects().then(setProjects);
  }, []);
  useEffect(() => {
    setImagesKept(storeDraft({ projectId, note, files }));
  }, [projectId, note, files]);

  const save = async () => {
    if (await run(() => api.capture(projectId, note, files))) {
      localStorage.removeItem(DRAFT_KEY);
      onClose();
    }
  };
  const discard = () => {
    localStorage.removeItem(DRAFT_KEY);
    onClose();
  };
  // X, Escape, backdrop and Cancel all land here: an empty capture just closes, otherwise ask
  const leave = () => {
    if (asking) return; // Escape reaches this modal too while the question is open
    if (note.trim() || files.length) setAsking(true);
    else discard();
  };

  return (
    <Modal
      title={t("capture")}
      onClose={leave}
      footer={
        <>
          <span className="muted small">Ctrl+Enter</span>
          <button className="btn" onClick={leave}>{t("cancel")}</button>
          <button className="btn primary" disabled={busy || (!note.trim() && !files.length)} onClick={save}>
            {busy && <Spinner />} {t("save")}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{t("project")}</span>
        <Select<number | null> value={projectId ?? null} options={[{ value: null, label: autoTriage ? t("autoProject") : t("noProject") }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} onChange={setProjectId} />
      </label>
      <textarea
        autoFocus
        className="capture-note"
        placeholder={t("note_placeholder")}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.ctrlKey && save()}
      />
      <FileDropZone files={files} setFiles={setFiles} />
      {restored && (restored.note.trim() || restored.files.length > 0) && <p className="muted small">{t("draftRestored")}</p>}
      {!imagesKept && <p className="muted small">{t("draftImagesTooBig")}</p>}
      <ErrorLine error={error} />
      {asking && (
        <Modal small title={t("discardDraft")} onClose={() => setAsking(false)} footer={
          <>
            <button className="btn ghost danger" onClick={discard}><Trash2 size={15} /> {t("deleteCapture")}</button>
            <div className="grow" />
            <button className="btn" onClick={onClose}>{t("keepDraft")}</button>
            <button className="btn primary" autoFocus onClick={() => setAsking(false)}>{t("keepEditing")}</button>
          </>
        }>
          <p>{t("discardDraftHint")}</p>
        </Modal>
      )}
    </Modal>
  );
}
