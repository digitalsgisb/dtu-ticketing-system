import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "../../components/UI";
import type { Item } from "../MonthlyReview";
import type { ProjectGroup } from "../MonthlyReviewPortfolio";
import { statusLabel, statusTone } from "./model";

export type ProjectDate = { projectId: number; startDate: string | null; dueDate: string | null };

/** Every project's start and end in one list, those missing a date first, so they can be filled in at one go. */
export function ProjectDates({ projects, groups, draft, focusId, onSave, onClose }: { projects: Item[]; groups: ProjectGroup[]; draft?: ProjectDate[]; focusId?: number; onSave: (changed: ProjectDate[]) => void; onClose: () => void }) {
  // The list keeps the order it opened with, so rows don't jump while dates are typed.
  const [rows] = useState(() => {
    const groupName = (project: Item) => groups.find(group => group.id === project.group_id)?.name ?? "";
    const missing = (project: Item) => !project.start_date || !project.due_date;
    return projects.filter(project => project.status !== "cancelled").map(project => ({ project, portfolio: groupName(project) }))
      .sort((a, b) => Number(missing(b.project)) - Number(missing(a.project)) || a.portfolio.localeCompare(b.portfolio) || (a.project.name ?? "").localeCompare(b.project.name ?? ""));
  });
  const [dates, setDates] = useState(() => new Map(rows.map(({ project }) => { const kept = draft?.find(entry => entry.projectId === project.id);
    return [project.id, kept ? { start: kept.startDate ?? "", end: kept.dueDate ?? "" } : { start: project.start_date?.slice(0, 10) ?? "", end: project.due_date?.slice(0, 10) ?? "" }]; })));
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector<HTMLInputElement>(focusId ? `[data-id="${focusId}"] input` : "input")?.focus(); }, []);
  const set = (id: number, patch: Partial<{ start: string; end: string }>) => setDates(current => new Map(current).set(id, { ...current.get(id)!, ...patch }));
  const wrong = (id: number) => { const { start, end } = dates.get(id)!; return Boolean(start && end && end < start); };
  const changed = rows.flatMap(({ project }) => { const { start, end } = dates.get(project.id)!;
    return start === (project.start_date?.slice(0, 10) ?? "") && end === (project.due_date?.slice(0, 10) ?? "") ? [] : [{ projectId: project.id, startDate: start || null, dueDate: end || null }]; });
  const bad = rows.some(({ project }) => wrong(project.id));
  const submit = (event: FormEvent) => { event.preventDefault(); if (!bad && changed.length) onSave(changed); };
  return <Modal title="Project dates" onClose={onClose}>
    <form className="form-stack rv-dates" onSubmit={submit}>
      <ul ref={list}>{rows.map(({ project, portfolio }) => <li key={project.id} data-id={project.id}>
        <div><strong>{project.name}</strong><small className={`is-${statusTone(project.status)}`}>{statusLabel(project.status)}{portfolio && `, ${portfolio}`}</small></div>
        <label>Start<input type="date" aria-label={`Start of ${project.name}`} value={dates.get(project.id)!.start} onChange={event => set(project.id, { start: event.target.value })} /></label>
        <label>End<input type="date" aria-label={`End of ${project.name}`} value={dates.get(project.id)!.end} aria-invalid={wrong(project.id)} onChange={event => set(project.id, { end: event.target.value })} /></label>
        {wrong(project.id) && <p role="alert">The end must be on or after the start.</p>}
      </li>)}</ul>
      <div className="rv-editor-actions">
        <button className="button button-primary" disabled={bad || !changed.length}>{changed.length ? `Save ${changed.length} ${changed.length === 1 ? "project" : "projects"}` : "Save"}</button>
        <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
      </div>
    </form>
  </Modal>;
}
