import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type CSSProperties } from "react";
import { api, formatDate, json } from "../../api";
import { Modal } from "../../components/UI";
import { notify } from "../../groupEditing";
import type { Item } from "../MonthlyReview";
import type { ProjectGroup } from "../MonthlyReviewPortfolio";
import { ProjectDates, type DateChanges } from "./ProjectDates";
import { dateRange, fromDay, isoWeek, monthWeek, monthWeeks, roadmapBands, shortDate, statusLabel, statusTone, isDone, toDay, todayDay, weekRange, type Phase, type RoadmapBand, type RoadmapBar, type RoadmapItem, type Span } from "./model";

type Draft = { id?: number; title: string; note: string; start_date: string; end_date: string; state: RoadmapItem["state"]; link: string };
const emptyDraft = (start: string): Draft => ({ title: "", note: "", start_date: start, end_date: "", state: "planned", link: "" });
const toDraft = (item: RoadmapItem): Draft => ({ id: item.id, title: item.title, note: item.note, start_date: item.start_date, end_date: item.end_date ?? "", state: item.state, link: item.project_id ? `p-${item.project_id}` : item.group_id ? `g-${item.group_id}` : "" });
const body = (draft: Draft) => ({ title: draft.title.trim(), note: draft.note.trim(), startDate: draft.start_date, endDate: draft.end_date || null, state: draft.state,
  projectId: draft.link.startsWith("p-") ? Number(draft.link.slice(2)) : null, groupId: draft.link.startsWith("g-") ? Number(draft.link.slice(2)) : null });
const fromDraft = (draft: Draft, id: number): RoadmapItem => { const sent = body(draft); return { id, title: sent.title, note: sent.note, start_date: sent.startDate, end_date: sent.endDate, state: sent.state, project_id: sent.projectId, group_id: sent.groupId }; };
type Drag = { id: number; mode: "move" | "start" | "end"; x: number; perDay: number; start: number; end: number | null; dx: number };

type Tip = { key: string; left: number; top: number; above: boolean };
const stateLabel = { planned: "Planned", in_progress: "In progress", done: "Done" };

/** Both of a project's bars in words, for the hover card and for screen readers. */
const spanText = (span?: Span) => span ? dateRange(span.start, span.end) : null;
/** Days past the planned end: at the finish, or so far when it is still going. */
function lateBy({ planned, actual, project }: RoadmapBar, today: number) {
  if (!planned || !project || project.status === "planned") return 0;
  return Math.max(0, (isDone(statusTone(project.status)) ? actual?.end ?? planned.end : today) - planned.end);
}

/** Each phase and its weeks, with the one under way marked. */
function TipPhases({ phases, today }: { phases: Phase[]; today: number }) {
  return <dl className="rv-tip-phases">{phases.map(phase => <div key={phase.number} className={today >= phase.start && today <= phase.end ? "is-now" : undefined}><dt><b>{phase.number}</b>{phase.name}</dt><dd>{monthWeeks(phase)}</dd></div>)}</dl>;
}

/** Where a portfolio stands, opened by clicking its bar. Clicking anywhere else, or Escape, closes it. */
function PortfolioTip({ title, portfolio: { span, phases, over, progress, finished, total, latest }, tip, today, onClose }: { title: string; portfolio: NonNullable<RoadmapBand["portfolio"]>; tip: Omit<Tip, "above">; today: number; onClose: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  // Tall enough to run off a small screen, so it moves up until all of it shows, but never above the top.
  useLayoutEffect(() => { const box = card.current!; box.style.top = `${tip.top}px`; const { top, bottom } = box.getBoundingClientRect();
    box.style.top = `${tip.top - Math.max(0, Math.min(bottom - window.innerHeight + 12, top - 12))}px`; }, [tip.top, latest?.id]);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const press = (event: PointerEvent) => { if (!(event.target as Element).closest(".is-portfolio-tip, .rv-portfolio-bar, .photo-popup")) close.current(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close.current(); } };
    window.addEventListener("pointerdown", press, true); window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", press, true); window.removeEventListener("keydown", key, true); };
  }, []);
  const photos = (latest?.photos ?? []).filter(photo => photo.body === latest!.current_update).slice(0, 4);
  return <div ref={card} className="rv-tip is-portfolio-tip" style={{ left: tip.left }} role="group" aria-label={`${title} details`}>
    <button type="button" className="rv-tip-close" aria-label="Close details" onClick={onClose}>×</button>
    <strong>{title}</strong>
    <div className="rv-tip-progress"><b>{progress == null ? "—" : `${progress}%`}</b><span>complete<small>{finished} of {total} {total === 1 ? "project" : "projects"} finished</small></span></div>
    <div className="rv-tip-meter"><i style={{ width: `${progress ?? 0}%` }} /></div>
    {span && <p className="rv-tip-span">{monthWeeks(span)}{over > 0 && <em>Projects end {over} {over === 1 ? "day" : "days"} later</em>}</p>}
    <TipPhases phases={phases} today={today} />
    {latest ? <><p className="rv-tip-update">{latest.current_update}</p><small>{latest.name}{latest.progress_updated_at && `, ${formatDate(latest.progress_updated_at)}`}</small>{photos.length > 0 && <div className="rv-tip-photos">{photos.map(photo => <a key={photo.id} href={`/api/staff/projects/progress-images/${photo.id}`} data-photo={latest.name} target="_blank" rel="noreferrer"><img src={`/api/staff/projects/progress-images/${photo.id}`} alt={`Photo from the latest update of ${latest.name}`} /></a>)}</div>}</> : <p className="rv-tip-update">No update yet</p>}
  </div>;
}

/** Where a project stands, shown while its bars or name are pointed at. */
function RoadmapTip({ bar, tip, today }: { bar: RoadmapBar; tip: Tip; today: number }) {
  const { project, item, planned, actual } = bar, late = lateBy(bar, today);
  return <div className={`rv-tip is-${bar.tone}${tip.above ? " is-above" : ""}`} style={{ left: tip.left, top: tip.top }} aria-hidden="true">
    <strong>{bar.title}</strong>
    <p className="rv-tip-status"><i />{item ? stateLabel[item.state] : statusLabel(project?.status)}{!item && project?.progress != null && <b>{project.progress}%</b>}</p>
    {!item && <dl className="rv-tip-dates"><div className="is-plan"><dt>Planned</dt><dd>{planned ? monthWeeks(planned) : "No dates"}</dd></div><div className="is-actual"><dt>Actual</dt><dd>{actual ? project?.actual_end ? monthWeeks(actual) : `${monthWeek(actual.start)} until now` : "No dates"}{late > 0 && <em>{late} {late === 1 ? "day" : "days"} late</em>}</dd></div></dl>}
    {bar.phases && <TipPhases phases={bar.phases} today={today} />}
    <p className="rv-tip-update">{item ? item.note || project?.name || "Extra plan" : project?.current_update || "No update yet"}</p>
    {item ? <small>{bar.end === null ? monthWeek(bar.start) : monthWeeks({ start: bar.start, end: bar.end })}</small> : project?.current_update && project.progress_updated_at && <small>Updated {formatDate(project.progress_updated_at)}</small>}
  </div>;
}

/** Phase names over a bar, with a line where each one starts. One that began before these weeks keeps its name at the left edge, without a line. */
function PhaseMarks({ phases, at }: { phases: Phase[]; at: (day: number) => number }) {
  const shown = phases.map(phase => ({ ...phase, from: Math.max(0, at(phase.start)), to: Math.min(100, at(phase.end + 1)), begins: phase.number > 1 && at(phase.start) >= 0 })).filter(phase => phase.to > phase.from);
  return <>
      {shown.map(phase => <div key={phase.number} className={`rv-phase${phase.begins ? " is-start" : ""}`} style={{ left: `${phase.from}%`, width: `${phase.to - phase.from}%` }} aria-hidden="true"><b><i>Phase </i>{phase.number}</b><span>{phase.name}</span></div>)}
  </>;
}
const phaseText = (phases: Phase[] = []) => phases.map(phase => `, phase ${phase.number} ${phase.name} ${dateRange(phase.start, phase.end)}`).join("");

/** A portfolio as one long bar, from its first project to its due date, split into its phases. Its button folds the projects away. */
function PortfolioRow({ title, portfolio: { span, phases, over, progress }, count, open, at, onToggle, onEdit, shown, onShow }: { title: string; portfolio: NonNullable<RoadmapBand["portfolio"]>; count: number; open: boolean; at: (day: number) => number; onToggle: () => void; onEdit?: () => void; shown: boolean; onShow: (event: React.MouseEvent<HTMLElement>) => void }) {
  const left = span ? Math.max(0, at(span.start)) : 0, right = span ? Math.min(100, at(span.end + 1)) : 0;
  return <div className="rv-gantt-row is-portfolio">
    <div className="rv-gantt-label">
      <button className="rv-fold" aria-expanded={open} disabled={!count} onClick={onToggle}><span>{title}{span && <small>{dateRange(span.start, span.end)}</small>}{over > 0 && <small className="is-over">Projects end {over} {over === 1 ? "day" : "days"} later</small>}</span><i aria-hidden="true" /></button>
      {onEdit && <button className="rv-text-button" onClick={onEdit}>Change dates</button>}
    </div>
    <div className="rv-track">
      {span && right > left && <button type="button" className={`rv-portfolio-bar${shown ? " is-shown" : ""}${at(span.start) < 0 ? " is-cut-start" : ""}${at(span.end + 1) > 100 ? " is-cut-end" : ""}`} style={{ left: `${left}%`, width: `${right - left}%` }} aria-expanded={shown} onClick={onShow}
        aria-label={`${title}, ${progress == null ? "" : `${progress}% complete, `}${dateRange(span.start, span.end)}${phaseText(phases)}`} />}
      <PhaseMarks phases={phases} at={at} />
    </div>
  </div>;
}

/** Weekly timeline from last month to the month after next. Each project runs from its start to its end in its status colour; extra plans show lighter. */
export function Roadmap({ month, items: saved, projects: savedProjects, groups: savedGroups, onOpenProject }: { month: string; items: RoadmapItem[]; projects: Item[]; groups: ProjectGroup[]; onOpenProject: (id: number, order: number[]) => void }) {
  const [items, setItems] = useState(saved);
  const pending = useRef(0);
  useEffect(() => { if (!pending.current) setItems(saved); }, [saved]);
  const [projects, setProjects] = useState(savedProjects);
  useEffect(() => { if (!pending.current) setProjects(savedProjects); }, [savedProjects]);
  const [groups, setGroups] = useState(savedGroups);
  useEffect(() => { if (!pending.current) setGroups(savedGroups); }, [savedGroups]);
  const [dating, setDating] = useState<{ focusId?: string; draft?: DateChanges } | null>(null);
  const [editing, setEditing] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [shift, setShift] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const moved = useRef(false);
  const section = useRef<HTMLElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [card, setCard] = useState<Omit<Tip, "above"> | null>(null);
  useEffect(() => setShift(0), [month]);

  const range = weekRange(month, shift);
  const at = (day: number) => ((day - range.start) / range.days) * 100;
  const today = todayDay();
  const { bands, undated } = roadmapBands(items, projects, groups);
  const live = (bar: RoadmapBar): { start: number; end: number | null } => {
    if (!drag || bar.item?.id !== drag.id) return { start: bar.start, end: bar.end };
    const delta = Math.round(drag.dx / drag.perDay);
    if (drag.mode === "move") return { start: drag.start + delta, end: drag.end === null ? null : drag.end + delta };
    if (drag.mode === "start") return { start: Math.min(drag.start + delta, drag.end ?? drag.start), end: drag.end };
    return { start: drag.start, end: Math.max((drag.end ?? drag.start) + delta, drag.start) };
  };
  const inRange = (bar: RoadmapBar) => (bar.end ?? bar.start) >= range.start && bar.start <= range.end;
  const overlaps = (span: Span) => span.end >= range.start && span.start <= range.end;
  const visible = bands.map(band => ({ ...band, bars: band.bars.filter(bar => inRange(bar) || (drag && bar.item?.id === drag.id)) })).filter(band => band.bars.length || (band.portfolio?.span && overlaps(band.portfolio.span)));
  const foldable = visible.filter(band => band.portfolio && band.bars.length), allFolded = foldable.length > 0 && foldable.every(band => folded.has(band.key));
  const toggle = (key: string) => setFolded(current => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; });
  const hidden = bands.reduce((sum, band) => sum + band.bars.length, 0) - visible.reduce((sum, band) => sum + band.bars.length, 0);
  const projectOrder = visible.flatMap(band => band.bars.flatMap(bar => bar.project ? [bar.project.id] : []));

  // ---- Optimistic saves: the timeline changes at once; a refusal puts it back and says why. ----
  const run = async (apply: () => void, undo: () => void, request: () => Promise<unknown>, failure: string, retry?: () => void) => {
    apply(); pending.current++;
    try { await request(); }
    catch (err) { undo(); notify("error", `${failure}: ${(err as Error).message}`, retry ? { label: "Edit again", run: retry } : undefined); }
    finally { pending.current--; }
  };
  const save = (next: Draft) => {
    setDraft(null);
    if (next.id) {
      const before = items.find(item => item.id === next.id)!;
      const after = fromDraft(next, next.id);
      void run(() => setItems(list => list.map(item => item.id === next.id ? { ...after, pending: true } : item)),
        () => setItems(list => list.map(item => item.id === next.id ? before : item)),
        async () => { const row = await api<RoadmapItem>(`/api/staff/monthly-review/roadmap/${next.id}`, json("PATCH", body(next))); setItems(list => list.map(item => item.id === next.id ? row : item)); },
        "The change was not saved", () => setDraft(next));
      return;
    }
    const temp = -Date.now();
    void run(() => setItems(list => [...list, { ...fromDraft(next, temp), pending: true }]),
      () => setItems(list => list.filter(item => item.id !== temp)),
      async () => { const row = await api<RoadmapItem>("/api/staff/monthly-review/roadmap", json("POST", body(next))); setItems(list => list.map(item => item.id === temp ? row : item)); notify("success", `${row.title} added to the roadmap`); },
      `${next.title.trim()} was not added`, () => setDraft(next));
  };
  const saveDates = (changed: DateChanges) => {
    setDating(null);
    const dates = new Map(changed.dates.map(entry => [entry.projectId, entry])), phases = new Map(changed.phases.map(entry => [entry.groupId, entry])), own = new Map(changed.projectPhases.map(entry => [entry.projectId, entry.dates]));
    const before = new Map(projects.map(project => [project.id, project])), beforeGroups = new Map(groups.map(group => [group.id, group]));
    void run(() => {
      setProjects(list => list.map(project => { const entry = dates.get(project.id); return entry ? { ...project, start_date: entry.startDate, due_date: entry.dueDate, actual_start: entry.actualStart, actual_end: entry.actualEnd } : project; }));
      setProjects(list => list.map(project => { const days = own.get(project.id); return days ? { ...project, phase1_date: days[0], phase2_date: days[1], phase3_date: days[2] } : project; }));
      setGroups(list => list.map(group => { const entry = phases.get(group.id); return entry ? { ...group, phase1_date: entry.dates[0], phase2_date: entry.dates[1], phase3_date: entry.dates[2], due_date: entry.dueDate } : group; }));
    }, () => {
      setProjects(list => list.map(project => { const old = dates.has(project.id) && before.get(project.id); return old ? { ...project, start_date: old.start_date, due_date: old.due_date, actual_start: old.actual_start, actual_end: old.actual_end } : project; }));
      setProjects(list => list.map(project => { const old = own.has(project.id) && before.get(project.id); return old ? { ...project, phase1_date: old.phase1_date, phase2_date: old.phase2_date, phase3_date: old.phase3_date } : project; }));
      setGroups(list => list.map(group => { const old = phases.has(group.id) && beforeGroups.get(group.id); return old ? { ...group, phase1_date: old.phase1_date, phase2_date: old.phase2_date, phase3_date: old.phase3_date, due_date: old.due_date } : group; }));
    }, () => api("/api/staff/monthly-review/project-dates", json("PUT", changed)), "The dates were not saved", () => setDating({ draft: changed }));
  };
  const remove = (id: number) => {
    setDraft(null);
    const before = items;
    const item = items.find(entry => entry.id === id)!;
    void run(() => setItems(list => list.filter(entry => entry.id !== id)), () => setItems(before),
      () => api(`/api/staff/monthly-review/roadmap/${id}`, json("DELETE")), `${item.title} was not removed`);
  };
  const reschedule = (item: RoadmapItem, start: number, end: number | null) => {
    const next = { ...toDraft(item), start_date: fromDay(start), end_date: end === null ? "" : fromDay(end) };
    void run(() => setItems(list => list.map(entry => entry.id === item.id ? { ...entry, start_date: next.start_date, end_date: next.end_date || null, pending: true } : entry)),
      () => setItems(list => list.map(entry => entry.id === item.id ? item : entry)),
      async () => { const row = await api<RoadmapItem>(`/api/staff/monthly-review/roadmap/${item.id}`, json("PATCH", { startDate: next.start_date, endDate: next.end_date || null })); setItems(list => list.map(entry => entry.id === item.id ? row : entry)); },
      `${item.title} was not moved`);
  };

  // ---- Dragging: move the bar, or pull either end. Dates snap to whole days. ----
  const grab = (event: ReactPointerEvent<HTMLElement>, bar: RoadmapBar, mode: Drag["mode"]) => {
    if (!editing || !bar.item || bar.item.pending || event.button !== 0) return;
    event.stopPropagation();
    const track = (event.currentTarget.closest(".rv-track") as HTMLElement | null)?.getBoundingClientRect();
    if (!track?.width) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    moved.current = false;
    setDrag({ id: bar.item.id, mode, x: event.clientX, perDay: track.width / range.days, start: bar.start, end: bar.end, dx: 0 });
  };
  const pull = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    if (Math.abs(dx) > 3) moved.current = true;
    setDrag({ ...drag, dx });
  };
  const drop = (bar: RoadmapBar) => {
    if (!drag) return;
    const { start, end } = live(bar);
    setDrag(null);
    if (moved.current && bar.item && (start !== bar.start || end !== bar.end)) reschedule(bar.item, start, end);
  };
  const press = (bar: RoadmapBar) => {
    if (moved.current) { moved.current = false; return; }
    if (editing && bar.item) setDraft(toDraft(bar.item));
    else if (editing && bar.project) setDating({ focusId: bar.key });
    else if (bar.project) onOpenProject(bar.project.id, projectOrder);
  };
  const nudge = (event: React.KeyboardEvent, bar: RoadmapBar) => {
    if (!editing || !bar.item || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const step = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : 7);
    reschedule(bar.item, bar.start + step, bar.end === null ? null : bar.end + step);
  };

  const point = (target: EventTarget, row: HTMLElement, key: string) => {
    if (!(target as HTMLElement).closest(".rv-gantt-bar, .rv-milestone, .rv-gantt-title")) return setTip(null);
    const host = section.current!.getBoundingClientRect(), at = (row.querySelector(".rv-gantt-bar, .rv-milestone") ?? row).getBoundingClientRect();
    // Below the bar where there is room, otherwise above it; never past the right edge.
    const above = at.bottom + (row.querySelector(".rv-phase") ? 330 : 200) > window.innerHeight;
    setTip({ key, above, left: Math.max(0, Math.min(at.left - host.left, host.width - 340)), top: (above ? at.top - 8 : at.bottom + 8) - host.top });
  };
  /** Opens a portfolio's card beside the pointer, or by the middle of the bar for a key press. A second click closes it. */
  const showCard = (key: string, event: React.MouseEvent<HTMLElement>) => {
    if (card?.key === key) return setCard(null);
    const host = section.current!.getBoundingClientRect(), at = event.currentTarget.getBoundingClientRect(), x = event.detail ? event.clientX : (at.left + at.right) / 2;
    setTip(null); setCard({ key, left: Math.max(0, x - host.left + (x + 410 > host.right ? -404 : 24)), top: at.bottom + 8 - host.top });
  };
  const cardBand = card ? visible.find(band => band.key === card.key) : undefined;
  const pointed = tip && !drag ? visible.flatMap(band => band.bars).find(bar => bar.key === tip.key) : undefined;

  const months = (() => {
    const list: { key: string; label: string; from: number; to: number }[] = [];
    for (let day = range.start; day <= range.end; day++) {
      const iso = fromDay(day).slice(0, 7);
      if (list[list.length - 1]?.key !== iso) list.push({ key: iso, label: new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}-15T00:00:00Z`)), from: day, to: day });
      else list[list.length - 1].to = day;
    }
    return list;
  })();

  return <section ref={section} className="rv-section rv-roadmap" aria-label="Roadmap">
    <div className="rv-summary rv-roadmap-tools">
      <div className="rv-range">
        <button onClick={() => setShift(value => value - 4)} aria-label="Show 4 weeks earlier">‹</button>
        <span>{shortDate(range.start)} – {shortDate(range.end)}</span>
        <button onClick={() => setShift(value => value + 4)} aria-label="Show 4 weeks later">›</button>
        {shift !== 0 && <button className="rv-text-button" onClick={() => setShift(0)}>Today</button>}
      </div>
      <div className="rv-legend" aria-label="Legend"><span className="is-plan">Planned</span><span className="is-actual">Actual</span>{items.length > 0 && <span className="is-item">Extra plan</span>}</div>
      <div className="rv-summary-tools">
        <label className="rv-switch"><input type="checkbox" checked={editing} onChange={event => { setEditing(event.target.checked); setDrag(null); }} />Edit</label>
        {foldable.length > 0 && <button className="rv-text-button" onClick={() => setFolded(allFolded ? new Set() : new Set(foldable.map(band => band.key)))}>{allFolded ? "Show all projects" : "Hide all projects"}</button>}
        {editing && <button className="rv-text-button" onClick={() => setDating({})}>Set dates</button>}
        {editing && <button className="rv-add" onClick={() => setDraft(emptyDraft(fromDay(Math.max(today, range.start))))}>Add item</button>}
      </div>
    </div>

    <div className={`rv-gantt${editing ? " is-editing" : ""}`} style={{ "--weeks": range.weeks.length } as React.CSSProperties}>
      <div className="rv-gantt-head" aria-hidden="true">
        <div className="rv-gantt-corner" />
        <div className="rv-track rv-scale">
          {months.map(entry => <span key={entry.key} className="rv-scale-month" style={{ left: `${at(entry.from)}%`, width: `${((entry.to - entry.from + 1) / range.days) * 100}%` }}>{entry.to - entry.from < 13 ? entry.label.slice(0, 3) : entry.label}</span>)}
          {range.weeks.map(week => <span key={week} className={`rv-week${today >= week && today < week + 7 ? " is-now" : ""}`} style={{ left: `${at(week)}%`, width: `${(7 / range.days) * 100}%` }} title={`Week of ${shortDate(week)}`}>W{isoWeek(week)}</span>)}
        </div>
      </div>
      <div className="rv-gantt-body">
        {today >= range.start && today <= range.end && <div className="rv-today" style={{ left: `calc(var(--rv-label) + (100% - var(--rv-label)) * ${(today - range.start + 0.5) / range.days})` }}><span>Today</span></div>}
        {visible.map(band => <div key={band.key} className="rv-gantt-band" role="group" aria-label={band.title}>
          {band.portfolio ? <PortfolioRow title={band.title} portfolio={band.portfolio} count={band.bars.length} open={!folded.has(band.key)} at={at} onToggle={() => toggle(band.key)} onEdit={editing ? () => setDating({ focusId: band.key }) : undefined} shown={card?.key === band.key} onShow={event => showCard(band.key, event)} />
            : <div className="rv-gantt-band-title">{band.title}</div>}
          <div className="rv-fold-body" data-open={!folded.has(band.key)} inert={folded.has(band.key)}><div>{band.bars.map((bar, index) => {
            const { start, end } = live(bar);
            const left = Math.max(0, at(start)), right = Math.min(100, at((end ?? start) + 1));
            const dates = dateRange(start, end);
            const label = bar.item ? `${bar.title}, ${dates}, ${stateLabel[bar.item.state]}` : `${bar.title}, planned ${spanText(bar.planned) ?? "without dates"}, actual ${spanText(bar.actual) ?? "without dates"}, ${statusLabel(bar.project?.status)}${phaseText(bar.phases)}`;
            const clickable = Boolean(bar.project || (editing && bar.item));
            // Rows open one after another from the top and close from the bottom; long lists stop adding delay after 8.
            const order = { "--in": Math.min(index, 8), "--out": Math.min(band.bars.length - 1 - index, 8) } as CSSProperties;
            return <div key={bar.key} style={order} className={`rv-gantt-row${bar.phases ? " has-phases" : ""}${bar.item?.pending ? " is-pending" : ""}`} onMouseOver={event => point(event.target, event.currentTarget, bar.key)} onMouseLeave={() => setTip(null)} onFocus={event => point(event.target, event.currentTarget, bar.key)} onBlur={() => setTip(null)}>
              <div className="rv-gantt-label">
                {editing && bar.item ? <button className="rv-gantt-title" onClick={() => setDraft(toDraft(bar.item!))}>{bar.title}</button> : bar.project ? <button className="rv-gantt-title" onClick={() => onOpenProject(bar.project!.id, projectOrder)}>{bar.title}</button> : <span className="rv-gantt-title">{bar.title}</span>}
                {bar.kind === "project" ? <small className={`rv-gantt-status is-${bar.tone}`}>{statusLabel(bar.project?.status)}</small> : <small>{bar.note || bar.project?.name || dates}</small>}
              </div>
              <div className="rv-track">
                {end === null
                  ? <button className={`rv-milestone is-${bar.tone}`} style={{ left: `${at(start + 0.5)}%` }} aria-label={label} disabled={!clickable} onPointerDown={event => grab(event, bar, "move")} onPointerMove={pull} onPointerUp={() => drop(bar)} onPointerCancel={() => setDrag(null)} onClick={() => press(bar)} onKeyDown={event => nudge(event, bar)} />
                  : bar.kind === "project" ? ([["plan", bar.planned], ["actual", bar.actual]] as const).map(([kind, span]) => span && overlaps(span) && <button key={kind} className={`rv-gantt-bar is-project is-${kind}${at(span.start) < 0 ? " is-cut-start" : ""}${at(span.end + 1) > 100 ? " is-cut-end" : ""}`}
                      style={{ left: `${Math.max(0, at(span.start))}%`, width: `${Math.max(Math.min(100, at(span.end + 1)) - Math.max(0, at(span.start)), 0.6)}%` }} aria-label={label} tabIndex={-1} onClick={() => press(bar)}><span className={/\d{4}/.test(spanText(span)!) ? "is-long" : undefined}>{spanText(span)}</span></button>)
                  : <button className={`rv-gantt-bar is-${bar.tone} is-${bar.kind}${at(start) < 0 ? " is-cut-start" : ""}${at(end + 1) > 100 ? " is-cut-end" : ""}`} style={{ left: `${left}%`, width: `${Math.max(right - left, 0.6)}%` }} aria-label={label} disabled={!clickable}
                      onPointerDown={event => grab(event, bar, "move")} onPointerMove={pull} onPointerUp={() => drop(bar)} onPointerCancel={() => setDrag(null)} onClick={() => press(bar)} onKeyDown={event => nudge(event, bar)}>
                      {editing && bar.item && <><i className="rv-handle is-start" onPointerDown={event => grab(event, bar, "start")} /><i className="rv-handle is-end" onPointerDown={event => grab(event, bar, "end")} /></>}
                      <span>{dates}</span>
                    </button>}
                {bar.phases && <PhaseMarks phases={bar.phases} at={at} />}
              </div>
            </div>;
          })}</div></div>
        </div>)}
        {!visible.length && <p className="rv-empty">{items.length || bands.length ? "Nothing planned in these weeks." : "Nothing on the roadmap yet."} {editing ? "Use Add item to plan a step." : "Switch on Edit to add one."}</p>}
      </div>
    </div>
    <p className="rv-footnote">
      {editing ? "Drag a bar to move it, or an end to resize it. " : ""}
      {undated > 0 && <>{undated} {undated === 1 ? "project needs" : "projects need"} a start or end date to show here. <button className="rv-text-button" onClick={() => setDating({})}>Add dates</button> </>}
      {hidden ? `${hidden} ${hidden === 1 ? "item is" : "items are"} outside these weeks.` : ""}
    </p>
    {cardBand?.portfolio && <PortfolioTip key={cardBand.key} title={cardBand.title} portfolio={cardBand.portfolio} tip={card!} today={today} onClose={() => setCard(null)} />}
    {pointed && <RoadmapTip bar={pointed} tip={tip!} today={today} />}
    {draft && <RoadmapEditor draft={draft} groups={groups} projects={projects} onSave={save} onDelete={remove} onClose={() => setDraft(null)} />}
    {dating && <ProjectDates projects={projects} groups={groups} {...dating} onSave={saveDates} onClose={() => setDating(null)} />}
  </section>;
}

function RoadmapEditor({ draft: start, groups, projects, onSave, onDelete, onClose }: { draft: Draft; groups: ProjectGroup[]; projects: Item[]; onSave: (draft: Draft) => void; onDelete: (id: number) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(start);
  const [confirm, setConfirm] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));
  const badEnd = Boolean(draft.end_date && draft.end_date < draft.start_date);
  const submit = (event: FormEvent) => { event.preventDefault(); if (!badEnd) onSave(draft); };
  const live = projects.filter(project => project.status !== "cancelled").sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  return <Modal title={draft.id ? "Edit roadmap item" : "Add to the roadmap"} onClose={onClose}>
    <form className="form-stack rv-editor" onSubmit={submit}>
      <label>What's next<input required autoFocus maxLength={160} value={draft.title} onChange={event => set({ title: event.target.value })} placeholder="e.g. Integrate System Monitor with DTU Tracker" /></label>
      <div className="rv-editor-dates">
        <label>Start<input required type="date" value={draft.start_date} onChange={event => set({ start_date: event.target.value })} /></label>
        <label>End<input type="date" min={draft.start_date} value={draft.end_date} onChange={event => set({ end_date: event.target.value })} aria-invalid={badEnd} /></label>
      </div>
      <p className="rv-editor-hint">{badEnd ? "The end date must be on or after the start date." : "Leave End empty for a milestone."}</p>
      <label>State<select value={draft.state} onChange={event => set({ state: event.target.value as Draft["state"] })}><option value="planned">Planned</option><option value="in_progress">In progress</option><option value="done">Done</option></select></label>
      <label>Linked to<select value={draft.link} onChange={event => set({ link: event.target.value })}>
        <option value="">Nothing (Other plans)</option>
        {groups.length > 0 && <optgroup label="Portfolios">{groups.map(group => <option key={group.id} value={`g-${group.id}`}>{group.name}</option>)}</optgroup>}
        <optgroup label="Projects">{live.map(project => <option key={project.id} value={`p-${project.id}`}>{project.name}</option>)}</optgroup>
      </select></label>
      <label>Note<textarea maxLength={1000} value={draft.note} onChange={event => set({ note: event.target.value })} placeholder="Optional" /></label>
      <div className="rv-editor-actions">
        <button className="button button-primary" disabled={!draft.title.trim() || !draft.start_date || badEnd}>{draft.id ? "Save changes" : "Add to roadmap"}</button>
        <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
        {draft.id && <button type="button" className={`button button-secondary rv-delete${confirm ? " is-confirming" : ""}`} onClick={() => confirm ? onDelete(draft.id!) : setConfirm(true)}>{confirm ? "Confirm remove" : "Remove"}</button>}
      </div>
    </form>
  </Modal>;
}
