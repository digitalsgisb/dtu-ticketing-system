import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "../../components/UI";
import type { Item } from "../MonthlyReview";
import type { ProjectGroup } from "../MonthlyReviewPortfolio";
import { fromDay, isDone, phaseDates, phaseNames, portfolioPlan, statusLabel, statusTone, todayDay } from "./model";

export type ProjectDate = { projectId: number; startDate: string | null; dueDate: string | null; actualStart: string | null; actualEnd: string | null };
export type PhaseDates = { groupId: number; dates: (string | null)[] };
export type DateChanges = { dates: ProjectDate[]; phases: PhaseDates[] };

const short = (value?: string | null) => value?.slice(0, 10) ?? "";
/** Planned start and end, then actual start and end. */
const fields = [["Start", "startDate"], ["End", "dueDate"], ["Actual start", "actualStart"], ["Actual end", "actualEnd"]] as const;
const saved = (project: Item) => [short(project.start_date), short(project.due_date), short(project.actual_start), short(project.actual_end)];
const backwards = (start: string, end: string) => Boolean(start && end && end < start);

/** Every portfolio with the starts of its phases and its projects' planned and actual dates, to fill in at one go. */
export function ProjectDates({ projects, groups, draft, focusId, onSave, onClose }: { projects: Item[]; groups: ProjectGroup[]; draft?: DateChanges; focusId?: string; onSave: (changed: DateChanges) => void; onClose: () => void }) {
  // The list keeps the order it opened with, so rows don't jump while dates are typed. In each portfolio, projects without a plan come first.
  const [sections] = useState(() => {
    const missing = (project: Item) => !project.start_date || !project.due_date, live = projects.filter(project => project.status !== "cancelled")
      .sort((a, b) => Number(missing(b)) - Number(missing(a)) || (a.name ?? "").localeCompare(b.name ?? ""));
    return [...groups.map(group => ({ group, members: live.filter(project => project.group_id === group.id) })),
      { group: null, members: live.filter(project => !groups.some(group => group.id === project.group_id)) }].filter(section => section.members.length);
  });
  const rows = sections.flatMap(section => section.members), shownGroups = sections.flatMap(section => section.group ?? []);
  const [dates, setDates] = useState(() => new Map(rows.map(project => { const kept = draft?.dates.find(entry => entry.projectId === project.id);
    return [project.id, kept ? fields.map(([, key]) => kept[key] ?? "") : saved(project)]; })));
  // Phases open with the dates the Roadmap shows, saved or estimated; only a change is saved.
  const [shownPhases] = useState(() => new Map(shownGroups.map(group => [group.id, portfolioPlan(group, projects).phases.slice(1).map(phase => fromDay(phase.start))])));
  const phasesOf = (group: ProjectGroup) => shownPhases.get(group.id)!.length ? shownPhases.get(group.id)! : phaseDates(group).map(short);
  const [phases, setPhases] = useState(() => new Map(shownGroups.map(group => [group.id, (draft?.phases.find(entry => entry.groupId === group.id)?.dates ?? phasesOf(group)).map(short)])));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const input = list.current?.querySelector<HTMLInputElement>(focusId ? `[data-id="${focusId}"] input` : "[data-id] input"); input?.focus(); input?.closest("section")?.scrollIntoView?.({ block: "nearest" }); }, []);
  const put = (map: Map<number, string[]>, id: number, index: number, value: string) => new Map(map).set(id, map.get(id)!.map((old, at) => at === index ? value : old));

  const wrong = (id: number) => { const [start, end, actualStart, actualEnd] = dates.get(id)!; return backwards(start, end) || backwards(actualStart, actualEnd); };
  const outOfOrder = (id: number) => { const set = phases.get(id)!.filter(Boolean); return set.some((date, index) => index > 0 && date < set[index - 1]); };
  const changed: DateChanges = {
    dates: rows.flatMap(project => { const now = dates.get(project.id)!; if (now.join() === saved(project).join()) return [];
      const [startDate, dueDate, actualStart, actualEnd] = now.map(value => value || null); return [{ projectId: project.id, startDate, dueDate, actualStart, actualEnd }]; }),
    phases: shownGroups.flatMap(group => { const now = phases.get(group.id)!; return now.join() === phasesOf(group).join() ? [] : [{ groupId: group.id, dates: now.map(value => value || null) }]; })
  };
  const count = changed.dates.length + changed.phases.length, bad = rows.some(project => wrong(project.id)) || shownGroups.some(group => outOfOrder(group.id));
  /** For work that went to plan: empty actual dates take the planned ones, never later than today. Nothing is saved until Save. */
  const copyPlan = () => { const today = fromDay(todayDay()); setDates(current => new Map(rows.map(project => {
    const [start, end, actualStart, actualEnd] = current.get(project.id)!, done = isDone(statusTone(project.status)), started = done || project.status === "in_progress" || project.status === "on_hold";
    const past = (date: string) => date && date <= today ? date : "";
    return [project.id, [start, end, actualStart || (started ? past(start) : ""), actualEnd || (done ? past(end) : "")]];
  }))); };
  const submit = (event: FormEvent) => { event.preventDefault(); if (!bad && count) onSave(changed); };
  return <Modal title="Roadmap dates" wide onClose={onClose}>
    <form className="form-stack rv-dates" onSubmit={submit}>
      <div className="rv-dates-help"><p>Leave the actual end empty while a project is still going. Research starts with the first project, and Handover takes two weeks.</p><button type="button" className="rv-text-button" onClick={copyPlan}>Copy planned dates into empty actual dates</button></div>
      <div className="rv-dates-list" ref={list}>{sections.map(({ group, members }) => <section key={group?.id ?? 0} aria-label={group?.name ?? "Individual projects"}>
        <h3>{group?.name ?? "Individual projects"}</h3>
        {group && <div className="rv-dates-row is-phases" data-id={`g-${group.id}`}><div><strong>Phases</strong><small>{phaseDates(group).some(Boolean) ? "When each one starts. Clear all three to estimate them again." : "Estimated from the projects until you change them."}</small></div>
          {phaseNames.slice(1).map((name, index) => <label key={name}>{index + 2} {name} starts<input type="date" aria-label={`Start of phase ${index + 2} of ${group.name}`} aria-invalid={outOfOrder(group.id)} value={phases.get(group.id)![index]} onChange={event => setPhases(current => put(current, group.id, index, event.target.value))} /></label>)}
          {outOfOrder(group.id) && <p role="alert">The phases must start in order.</p>}</div>}
        {members.map(project => <div key={project.id} className="rv-dates-row" data-id={`p-${project.id}`}>
          <div><strong>{project.name}</strong><small className={`is-${statusTone(project.status)}`}>{statusLabel(project.status)}</small></div>
          {fields.map(([label], index) => <label key={label} className={index < 2 ? "is-plan" : "is-actual"}>{index < 2 ? `Planned ${label.toLowerCase()}` : label}<input type="date" aria-label={`${label} of ${project.name}`} value={dates.get(project.id)![index]} aria-invalid={index % 2 === 1 && backwards(dates.get(project.id)![index - 1], dates.get(project.id)![index])} onChange={event => setDates(current => put(current, project.id, index, event.target.value))} /></label>)}
          {wrong(project.id) && <p role="alert">The end must be on or after the start.</p>}
        </div>)}
      </section>)}</div>
      <div className="rv-editor-actions">
        <button className="button button-primary" disabled={bad || !count}>{count ? `Save ${count} ${count === 1 ? "change" : "changes"}` : "Save"}</button>
        <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
      </div>
    </form>
  </Modal>;
}
