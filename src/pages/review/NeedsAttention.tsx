import { useState, type FormEvent } from "react";
import { api, formatDate, json } from "../../api";
import { Modal } from "../../components/UI";
import { notify } from "../../groupEditing";
import type { Item } from "../MonthlyReview";
import { reasonText, sortItems, type AttentionData, type AttentionItem, type Flag } from "./attention";
import { toDay } from "./model";
import type { useSavedCopy } from "./useSavedCopy";

export type SaveAttention = ReturnType<typeof useSavedCopy<AttentionData>>[1];
type Draft = { id?: number; flag?: Flag; kind: AttentionItem["kind"]; need: string; project: string; owner: string; due: string };
const base = "/api/staff/monthly-review/attention";
const put = (items: AttentionItem[]) => (data: AttentionData) => ({ ...data, attention: [...data.attention.filter(item => !items.some(next => next.id === item.id)), ...items] });
const drop = (id: number) => (data: AttentionData) => ({ ...data, attention: data.attention.filter(item => item.id !== id) });
let temporary = 0;

/** What the bosses have to decide or unblock: decisions and issues people add, then projects the app flags by itself. */
export function NeedsAttention({ month, day, items, flags, projects, save, onOpen }: { month: string; day: number; items: AttentionItem[]; flags: Flag[]; projects: Item[]; save: SaveAttention; onOpen: (id: number, order: number[]) => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const names = new Map(projects.map(project => [project.id, project.name]));
  const sorted = sortItems(items), order = flags.map(flag => flag.item.id);
  const submit = (next: Draft) => {
    setDraft(null);
    const sent = { need: next.need.trim(), ownerName: next.owner.trim(), dueDate: next.due || null, month };
    const failure = "The change was not saved", retry = () => setDraft(next);
    if (next.flag) {
      const id = next.flag.item.id, before = next.flag.note;
      const write = (note: typeof before) => (data: AttentionData) => ({ ...data, attentionNotes: [...data.attentionNotes.filter(item => item.project_id !== id), ...(note ? [note] : [])] });
      const empty = !sent.need && !sent.ownerName && !sent.dueDate;
      return void save({ apply: write(empty ? null : { project_id: id, need: sent.need, owner_name: sent.ownerName, due_date: sent.dueDate }), undo: write(before), failure, retry, request: () => api(`${base}/projects/${id}`, json("PUT", sent)) });
    }
    const before = items.find(item => item.id === next.id), id = next.id ?? --temporary, projectId = next.project ? Number(next.project) : null;
    const after: AttentionItem = { id, kind: next.kind, need: sent.need, project_id: projectId, owner_name: sent.ownerName, due_date: sent.dueDate, pending: true };
    void save({ apply: put([after]), undo: before ? put([before]) : drop(id), failure, retry, request: () => api(next.id ? `${base}/${next.id}` : base, json(next.id ? "PATCH" : "POST", { ...sent, kind: next.kind, projectId })) });
  };
  const solve = (item: AttentionItem) => {
    setDraft(null);
    const patch = (resolvedMonth: string | null) => () => api(`${base}/${item.id}`, json("PATCH", { resolvedMonth }));
    void save({ apply: drop(item.id), undo: put([item]), request: patch(month), failure: "It could not be marked as solved",
      done: () => notify("success", "Marked as solved", { label: "Undo", run: () => void save({ apply: put([item]), undo: drop(item.id), request: patch(null), failure: "It could not be reopened" }) }) });
  };
  const remove = (item: AttentionItem) => { setDraft(null); void save({ apply: drop(item.id), undo: put([item]), request: () => api(`${base}/${item.id}`, { method: "DELETE" }), failure: "It could not be removed" }); };
  const editItem = (item: AttentionItem) => setDraft({ id: item.id, kind: item.kind, need: item.need, project: item.project_id ? String(item.project_id) : "", owner: item.owner_name, due: item.due_date ?? "" });
  const editFlag = (flag: Flag) => setDraft({ flag, kind: "issue", need: flag.note?.need ?? "", project: "", owner: flag.note?.owner_name ?? "", due: flag.note?.due_date ?? "" });
  const by = (date?: string | null) => date ? <time className={toDay(date) < day ? "is-late" : undefined}>{formatDate(date)}</time> : "—";

  const itemRow = (item: AttentionItem) => <tr key={`i${item.id}`} className={`rv-row${item.pending ? " is-pending" : ""}`} onClick={() => !item.pending && editItem(item)}>
    <th scope="row"><button className="rv-name" disabled={item.pending} onClick={event => { event.stopPropagation(); editItem(item); }}>{item.need}</button></th>
    <td>{item.project_id && names.has(item.project_id) ? <button className="rv-text-button" onClick={event => { event.stopPropagation(); onOpen(item.project_id!, [item.project_id!]); }}>{names.get(item.project_id)}</button> : <span className="rv-quiet">—</span>}</td>
    <td className="rv-owner">{item.owner_name || "—"}</td><td className="rv-by">{by(item.due_date)}</td>
  </tr>;
  const flagRow = (flag: Flag) => <tr key={`p${flag.item.id}`} className="rv-row" onClick={() => onOpen(flag.item.id, order)}>
    <th scope="row"><button className="rv-name" onClick={event => { event.stopPropagation(); onOpen(flag.item.id, order); }}>{flag.item.name}</button>
      <span className={`rv-why is-${flag.level}`}>{reasonText(flag)}</span></th>
    <td><button className={`rv-need${flag.note?.need ? "" : " is-empty"}`} aria-label={`What ${flag.item.name} needs`} onClick={event => { event.stopPropagation(); editFlag(flag); }}>{flag.note?.need || "Add what you need"}</button></td>
    <td className="rv-owner">{flag.note?.owner_name || flag.item.owner_name || "—"}</td><td className="rv-by">{by(flag.note?.due_date)}</td>
  </tr>;
  const table = (title: string, middle: string, rows: React.ReactNode) => <div className="rv-table-wrap rv-attention"><table className="rv-table">
    <colgroup><col className="rv-col-what" /><col /><col className="rv-col-owner" /><col className="rv-col-by" /></colgroup>
    <thead><tr><th scope="col">{title}</th><th scope="col">{middle}</th><th scope="col">Owner</th><th scope="col">By</th></tr></thead><tbody>{rows}</tbody></table></div>;
  const decisions = sorted.filter(item => item.kind === "decision"), issues = sorted.filter(item => item.kind === "issue");

  return <section className="rv-section" aria-label="Needs attention">
    <div className="rv-summary">
      <p><strong>{decisions.length}</strong> {decisions.length === 1 ? "decision" : "decisions"} needed</p>
      <p><strong>{issues.length}</strong> {issues.length === 1 ? "issue" : "issues"}</p>
      <p><strong>{flags.length}</strong> {flags.length === 1 ? "project" : "projects"} flagged</p>
      <div className="rv-summary-tools"><button className="button button-secondary rv-add-attention" onClick={() => setDraft({ kind: "decision", need: "", project: "", owner: "", due: "" })}>Add item</button></div>
    </div>
    {decisions.length > 0 && table("Decision needed", "Project", decisions.map(itemRow))}
    {issues.length > 0 && table("Issue", "Project", issues.map(itemRow))}
    {flags.length > 0 && table("Flagged project", "What we need", flags.map(flagRow))}
    {!sorted.length && !flags.length && <p className="rv-empty">Nothing needs attention this month.</p>}
    <p className="rv-footnote">Projects are flagged when they are on hold, past due, more than 25 points behind plan, without an update for 30 days, or used by under half of their target users.</p>
    {draft && <AttentionEditor key={draft.id ?? draft.flag?.item.id ?? "new"} draft={draft} projects={projects} onSave={submit} onClose={() => setDraft(null)}
      onSolve={() => solve(items.find(item => item.id === draft.id)!)} onRemove={() => remove(items.find(item => item.id === draft.id)!)} />}
  </section>;
}

function AttentionEditor({ draft: start, projects, onSave, onSolve, onRemove, onClose }: { draft: Draft; projects: Item[]; onSave: (draft: Draft) => void; onSolve: () => void; onRemove: () => void; onClose: () => void }) {
  const [draft, setDraft] = useState(start);
  const [confirm, setConfirm] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));
  const live = projects.filter(project => project.status !== "cancelled" || String(project.id) === start.project).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  return <Modal title={draft.flag ? draft.flag.item.name ?? "Project" : draft.id ? "Edit item" : "Add item"} onClose={onClose}>
    <form className="form-stack rv-editor" onSubmit={(event: FormEvent) => { event.preventDefault(); onSave(draft); }}>
      {draft.flag ? <p className="rv-editor-hint">{reasonText(draft.flag)}</p>
        : <label>Type<select value={draft.kind} onChange={event => set({ kind: event.target.value as Draft["kind"] })}><option value="decision">Decision needed</option><option value="issue">Issue</option></select></label>}
      <label>What do you need?<input required={!draft.flag} autoFocus maxLength={300} value={draft.need} onChange={event => set({ need: event.target.value })} placeholder="e.g. Approve 5 tablets for Production 2" /></label>
      {!draft.flag && <label>Project<select value={draft.project} onChange={event => set({ project: event.target.value })}><option value="">None</option>{live.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>}
      <div className="rv-editor-dates">
        <label>Owner<input maxLength={120} value={draft.owner} onChange={event => set({ owner: event.target.value })} placeholder={draft.flag?.item.owner_name || "Who will sort it out"} /></label>
        <label>By<input type="date" value={draft.due} onChange={event => set({ due: event.target.value })} /></label>
      </div>
      <div className="rv-editor-actions">
        <button className="button button-primary" disabled={!draft.flag && !draft.need.trim()}>{draft.id || draft.flag ? "Save changes" : "Add item"}</button>
        {draft.id && <button type="button" className="button button-secondary" onClick={onSolve}>Mark as solved</button>}
        <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
        {draft.id && <button type="button" className={`button button-secondary rv-delete${confirm ? " is-confirming" : ""}`} onClick={() => confirm ? onRemove() : setConfirm(true)}>{confirm ? "Confirm remove" : "Remove"}</button>}
      </div>
    </form>
  </Modal>;
}
