import { CircleCheck, Copy, Send } from "lucide-react";
import { useRef, useState } from "react";
import { api, type CanvasModule, type Replies } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";
import { AskOptions } from "../pages/Chat";
import { toast } from "./controls";
import { ErrorLine } from "./ui";

/** Questions of the orchestrator, one at a time. The answers stay on this page until the user sends them. */
export function QuestionsModule({ m, project }: { m: CanvasModule; project: number }) {
  const t = useT();
  const lang = useLang();
  const key = `hubkeep.answers.${m.id}`;
  const { questions = [], answers, sent, conversation_id } = m.config;
  const { data } = useLive(() => api.orchestrator(project), [project]);
  const { busy, error, run } = useAction();
  const box = useRef<HTMLFieldSetElement>(null);
  const [draft, setDraft] = useState<Replies>(() => JSON.parse(localStorage.getItem(key) ?? "{}"));
  // only what is asked now: the questions may have changed since
  const replies: Replies = Object.fromEntries(questions.map((q) => {
    const d = draft[q.question];
    const picked = d?.picked.filter((p) => q.options?.some((o) => o.label === p)) ?? [];
    return [q.question, { picked: q.multiSelect ? picked : picked.slice(0, 1), text: d?.text ?? "" }];
  }));
  const done = (i: number) => { const r = replies[questions[i].question]; return r.picked.length > 0 || !!r.text.trim(); };
  const left = questions.findIndex((_, i) => !done(i));
  const last = questions.length - 1;
  const [at, setAt] = useState(left < 0 ? last : left);

  if (sent) {
    return (
      <div className="module-pad">
        <p className="questions-sent" role="status"><CircleCheck size={16} /> <b>{t("qSent")}</b> <time className="muted small">{timeAgo(sent, lang)}</time></p>
        <dl className="questions-recap">
          {questions.map((q) => <div key={q.question}><dt>{q.question}</dt>{[...(answers?.[q.question]?.picked ?? []), answers?.[q.question]?.text.trim()].filter(Boolean).map((a, i) => <dd key={i}>{a}</dd>)}</div>)}
        </dl>
      </div>
    );
  }

  const q = questions[at], now = replies[q.question];
  const gone = error === "asker_gone" || (!!data && data.conversation_id !== conversation_id);
  const write = (r: Partial<Replies[string]>) => {
    const next = { ...replies, [q.question]: { ...now, ...r } };
    setDraft(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  const pick = (label: string) => write({ picked: now.picked.includes(label) ? now.picked.filter((x) => x !== label) : q.multiSelect ? [...now.picked, label] : [label] });
  // the button just used may be disabled on the next question: the keyboard goes on from there
  const go = (i: number) => { setAt(i); box.current?.focus(); };
  const send = () => run(async () => { await api.sendAnswers(m.id, replies); localStorage.removeItem(key); });
  const copy = () => navigator.clipboard.writeText(questions.map((q) => [q.question, ...replies[q.question].picked, replies[q.question].text.trim()].filter(Boolean).join("\n")).join("\n\n")).then(() => toast(t("cCopied")), (e) => toast(String(e), true));
  const step = t("qStep", { n: at + 1, total: questions.length });
  return (
    <div className="module-pad questions">
      <div className="progress">
        <small className="muted" aria-live="polite">{step}</small>
        <div className="progress-track" role="progressbar" aria-label={step} aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={at + 1}><i style={{ width: `${((at + 1) / questions.length) * 100}%` }} /></div>
      </div>
      <fieldset ref={box} tabIndex={-1} className="ask-question">
        <legend>{q.question}</legend>
        <AskOptions options={q.options} picked={now.picked} disabled={busy} onPick={pick} />
        <textarea rows={2} maxLength={4000} value={now.text} disabled={busy} placeholder={t(q.options?.length ? "qMore" : "aAnswer")} aria-label={t(q.options?.length ? "qMore" : "aAnswer")} onChange={(e) => write({ text: e.target.value })} />
      </fieldset>
      {gone ? <p className="error-line" role="alert">{t("qGone")}</p> : <ErrorLine error={error} />}
      <footer className="row gap wrap">
        <button className="btn ghost" disabled={busy || at === 0} onClick={() => go(at - 1)}>{t("qBack")}</button>
        <span className="grow" />
        {gone && <button className="btn" onClick={copy}><Copy size={14} /> {t("qCopy")}</button>}
        {at < last ? <button className="btn primary" disabled={!done(at)} onClick={() => go(at + 1)}>{t("qNext")}</button>
          : <button className="btn primary" disabled={busy || gone || left >= 0} onClick={send}><Send size={14} /> {t("qSend")}</button>}
      </footer>
    </div>
  );
}
