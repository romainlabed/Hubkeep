import { ImagePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, toUploads, type Project, type Upload } from "../lib/api";
import { useAction } from "../lib/hooks";
import { useT } from "../lib/i18n";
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
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDrop: async (e: React.DragEvent) => {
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

export function CaptureModal({ onClose, defaultProject }: { onClose: () => void; defaultProject: number | null }) {
  const t = useT();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<number | null>(defaultProject);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<Upload[]>([]);
  const { busy, error, run } = useAction();

  useEffect(() => {
    api.listProjects().then(setProjects);
  }, []);

  const save = async () => {
    if (await run(() => api.capture(projectId, note, files))) onClose();
  };

  return (
    <Modal
      title={t("capture")}
      onClose={onClose}
      footer={
        <>
          <span className="muted small">Ctrl+Enter</span>
          <button className="btn" onClick={onClose}>{t("cancel")}</button>
          <button className="btn primary" disabled={busy || (!note.trim() && !files.length)} onClick={save}>
            {busy && <Spinner />} {t("save")}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{t("project")}</span>
        <select value={projectId ?? ""} onChange={(e) => setProjectId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{t("noProject")}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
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
      <ErrorLine error={error} />
    </Modal>
  );
}
