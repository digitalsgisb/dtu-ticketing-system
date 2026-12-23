import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "../../components/UI";
import type { Item } from "../MonthlyReview";
import type { ProjectGroup } from "../MonthlyReviewPortfolio";
import { fromDay, isDone, phaseDates, phaseNames, portfolioPlan, projectPhases, statusLabel, statusTone, toDay, todayDay } from "./model";

export type ProjectDate = { projectId: number; startDate: string | null; dueDate: string | null; actualStart: string | null; actualEnd: string | null };
export type PhaseDates = { groupId: number; dates: (string | null)[]; dueDate: string | null };
export type ProjectPhaseDates = { projectId: number; dates: (string | null)[] };
export type DateChanges = { dates: ProjectDate[]; phases: PhaseDates[]; projectPhases: ProjectPhaseDates[] };

const short = (value?: string | null) => value?.slice(0, 10) ?? "";
/** Planned start and end, then actual start and end. */
const fields = [["Start", "startDate"], ["End", "dueDate"], ["Actual start", "actualStart"], ["Actual end", "actualEnd"]] as const;
const saved = (project: Item) => [short(project.start_date), short(project.due_date), short(project.actual_start), short(project.actual_end)];
const backwards = (start: string, end: string) => Boolean(start && end && end < start);

/** Every portfolio with the starts of its phases, its due date and its projects' planned and actual dates, to fill in at one go. */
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
  // The starts of phases 2 to 4, then the due date. Phases open with the dates the Roadmap shows, saved or estimated; only a changed one is saved.
  const savedOf = (group: ProjectGroup) => [...phaseDates(group), group.due_date].map(short);
  const estimate = (group: ProjectGroup, dueDate: string) => portfolioPlan({ ...group, due_date: dueDate || null }, projects).phases.slice(1).map(phase => fromDay(phase.start));
  const shownOf = (group: ProjectGroup, dueDate = short(group.due_date)) => { const estimates = estimate(group, dueDate); return savedOf(group).map((date, index) => index === 3 ? dueDate : date || (estimates[index] ?? "")); };
  const [phases, setPhases] = useState(() => new Map(shownGroups.map(group => { const kept = draft?.phases.find(entry => entry.groupId === group.id);
    const shown = shownOf(group, kept ? short(kept.dueDate) : undefined); return [group.id, kept ? [...kept.dates.map((date, index) => date ? short(date) : phaseDates(group)[index] ? "" : shown[index]), shown[3]] : shown]; })));
  /** A new due date moves the phases that are still estimates. */
  const setDue = (group: ProjectGroup, dueDate: string) => setPhases(current => { const now = current.get(group.id)!, before = shownOf(group, now[3]), after = shownOf(group, dueDate);
    return new Map(current).set(group.id, now.map((date, index) => index === 3 ? dueDate : date === before[index] ? after[index] : date)); });
  // Projects outside a portfolio have phases of their own. Only what is typed is kept here; the rest shows the saved date, or an estimate that follows the planned dates above it.
  const singles = sections.find(section => !section.group)?.members ?? [];
  const [typed, setTyped] = useState(() => new Map((draft?.projectPhases ?? []).map(entry => [entry.projectId, entry.dates.map(short) as (string | undefined)[]])));
  const typeOwn = (id: number, index: number, value: string) => setTyped(current => new Map(current).set(id, [0, 1, 2].map(at => at === index ? value : current.get(id)?.[at])));
  const ownPhases = (project: Item) => {
    const before = phaseDates(project).map(short), next = before.map((date, index) => typed.get(project.id)?.[index] ?? date), [start, end] = dates.get(project.id)!;
    const plan = projectPhases({ ...project, start_date: start || null, due_date: end || null, phase1_date: next[0] || null, phase2_date: next[1] || null, phase3_date: next[2] || null });
    const set = [start, ...next, end].filter(Boolean), edited = next.join() !== before.join();
    // Dates that were already out of step only matter once something here is changed.
    const wrong = (edited || [start, end].join() !== saved(project).slice(0, 2).join()) && next.some(Boolean) && set.some((date, index) => index > 0 && date < set[index - 1]);
    return { next, edited, wrong, open: Boolean(plan) || next.some(Boolean), shown: next.map((date, index) => date || (typed.get(project.id)?.[index] === "" || !plan ? "" : fromDay(plan[index + 1].start))) };
  };
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const input = list.current?.querySelector<HTMLInputElement>(focusId ? `[data-id="${focusId}"] input` : "[data-id] input"); input?.focus(); input?.closest("section")?.scrollIntoView?.({ block: "nearest" }); }, []);
  const put = (map: Map<number, string[]>, id: number, index: number, value: string) => new Map(map).set(id, map.get(id)!.map((old, at) => at === index ? value : old));

  const wrong = (id: number) => { const [start, end, actualStart, actualEnd] = dates.get(id)!; return backwards(start, end) || backwards(actualStart, actualEnd); };
  const outOfOrder = (id: number) => { const set = [short(groups.find(group => group.id === id)?.start_date), ...phases.get(id)!].filter(Boolean); return set.some((date, index) => index > 0 && date < set[index - 1]); };
  const changed: DateChanges = {
    dates: rows.flatMap(project => { const now = dates.get(project.id)!; if (now.join() === saved(project).join()) return [];
      const [startDate, dueDate, actualStart, actualEnd] = now.map(value => value || null); return [{ projectId: project.id, startDate, dueDate, actualStart, actualEnd }]; }),
    phases: shownGroups.flatMap(group => { const now = phases.get(group.id)!, shown = shownOf(group, now[3]), before = savedOf(group), next = now.map((date, index) => index < 3 && date === shown[index] ? before[index] : date);
      return next.join() === before.join() ? [] : [{ groupId: group.id, dates: next.slice(0, 3).map(value => value || null), dueDate: next[3] || null }]; }),
    projectPhases: singles.flatMap(project => { const { next, edited } = ownPhases(project); return edited ? [{ projectId: project.id, dates: next.map(value => value || null) }] : []; })
  };
  /** A due date before the portfolio starts leaves nothing to draw. */
  const tooEarly = (group: ProjectGroup) => { const due = phases.get(group.id)![3], span = portfolioPlan(group, projects).span; return Boolean(due && span && toDay(due) < span.start); };
  const count = changed.dates.length + changed.phases.length + changed.projectPhases.length, bad = rows.some(project => wrong(project.id)) || singles.some(project => ownPhases(project).wrong) || shownGroups.some(group => outOfOrder(group.id) || tooEarly(group));
  /** For work that went to plan: empty actual dates take the planned ones, never later than today. Nothing is saved until Save. */
  const copyPlan = () => { const today = fromDay(todayDay()); setDates(current => new Map(rows.map(project => {
    const [start, end, actualStart, actualEnd] = current.get(project.id)!, done = isDone(statusTone(project.status)), started = done || project.status === "in_progress" || project.status === "on_hold";
    const past = (date: string) => date && date <= today ? date : "";
    return [project.id, [start, end, actualStart || (started ? past(start) : ""), actualEnd || (done ? past(end) : "")]];
  }))); };
  const submit = (event: FormEvent) => { event.preventDefault(); if (!bad && count) onSave(changed); };
  return <Modal title="Roadmap dates" wide onClose={onClose}>
    <form className="form-stack rv-dates" onSubmit={submit}>
      <div className="rv-dates-help"><p>Leave the actual end empty while a project is still going. Without a due date, a portfolio ends with its last project.</p><button type="button" className="rv-text-button" onClick={copyPlan}>Copy planned dates into empty actual dates</button></div>
      <div className="rv-dates-list" ref={list}>{sections.map(({ group, members }) => <section key={group?.id ?? 0} aria-label={group?.name ?? "Individual projects"}>
        <h3>{group?.name ?? "Individual projects"}</h3>
        {group && <div className="rv-dates-row is-phases" data-id={`g-${group.id}`}><div><strong>Portfolio</strong><small>{phaseDates(group).some(Boolean) ? "Clear a phase to estimate it again." : "Phases are estimated until you change them."}</small></div>
          {phaseNames.slice(1).map((name, index) => <label key={name}>{index + 2} {name} starts<input type="date" aria-label={`Start of phase ${index + 2} of ${group.name}`} aria-invalid={outOfOrder(group.id)} value={phases.get(group.id)![index]} onChange={event => setPhases(current => put(current, group.id, index, event.target.value))} /></label>)}
          <label className="is-due">Due date<input type="date" aria-label={`Due date of ${group.name}`} aria-invalid={outOfOrder(group.id) || tooEarly(group)} value={phases.get(group.id)![3]} onChange={event => setDue(group, event.target.value)} /></label>
          {tooEarly(group) ? <p role="alert">The due date is before the portfolio starts.</p> : outOfOrder(group.id) && <p role="alert">The phases must start in order, between the portfolio's start and its due date.</p>}</div>}
        {members.map(project => { const own = group ? null : ownPhases(project); return <div key={project.id} className="rv-dates-row" data-id={`p-${project.id}`}>
          <div><strong>{project.name}</strong><small className={`is-${statusTone(project.status)}`}>{statusLabel(project.status)}</small></div>
          {fields.map(([label], index) => <label key={label} className={index < 2 ? "is-plan" : "is-actual"}>{index < 2 ? `Planned ${label.toLowerCase()}` : label}<input type="date" aria-label={`${label} of ${project.name}`} value={dates.get(project.id)![index]} aria-invalid={index % 2 === 1 && backwards(dates.get(project.id)![index - 1], dates.get(project.id)![index])} onChange={event => setDates(current => put(current, project.id, index, event.target.value))} /></label>)}
          {wrong(project.id) && <p role="alert">The end must be on or after the start.</p>}
          {own?.open && <><small className="rv-dates-phases">{phaseDates(project).some(Boolean) ? "Clear a phase to estimate it again." : "Phases are estimated until you change them."}</small>
            {phaseNames.slice(1).map((name, index) => <label key={name} className="is-phase">{index + 2} {name} starts<input type="date" aria-label={`Start of phase ${index + 2} of ${project.name}`} aria-invalid={own.wrong} value={own.shown[index]} onChange={event => typeOwn(project.id, index, event.target.value)} /></label>)}
            {own.wrong && !wrong(project.id) && <p role="alert">The phases must start in order, between the planned start and end.</p>}</>}
        </div>; })}
      </section>)}</div>
      <div className="rv-editor-actions">
        <button className="button button-primary" disabled={bad || !count}>{count ? `Save ${count} ${count === 1 ? "change" : "changes"}` : "Save"}</button>
        <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
      </div>
    </form>
  </Modal>;
}
