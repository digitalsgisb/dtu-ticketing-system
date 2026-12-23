import type { Item } from "../MonthlyReview";
import type { ProjectGroup } from "../MonthlyReviewPortfolio";

/** The colour a status is shown in: colour means status, nothing else. */
export type Tone = "done" | "monitoring" | "prototype" | "active" | "hold" | "planned" | "muted";
export function statusTone(status?: string | null): Tone {
  if (status === "completed") return "done";
  if (status === "complete_monitoring") return "monitoring";
  if (status === "prototype") return "prototype";
  if (status === "in_progress") return "active";
  if (status === "on_hold") return "hold";
  if (status === "planned") return "planned";
  return "muted";
}
/** Finished work: completed, completed and being monitored, or a finished prototype. */
export const isDone = (tone: Tone) => tone === "done" || tone === "monitoring" || tone === "prototype";
export function statusLabel(status?: string | null) {
  return ({ completed: "Completed", complete_monitoring: "Monitoring", prototype: "Prototype complete", in_progress: "In progress", on_hold: "On hold", planned: "Planned", cancelled: "Cancelled" } as Record<string, string>)[status ?? ""] ?? "No status";
}

export const toneLabel: Record<Tone, string> = { done: "Completed", monitoring: "Monitoring", prototype: "Prototype", active: "In progress", hold: "On hold", planned: "Planned", muted: "No status" };
export const change = (item: Item) => item.progress != null && item.baseline_progress != null ? item.progress - item.baseline_progress : null;
const average = (values: number[]) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

export type ProgressRow = { key: string; name: string; group?: ProjectGroup; members: Item[]; progress: number | null; change: number | null; updates: number };
/** Portfolios first (each the average of its projects), then projects outside any portfolio. Highest progress first. */
export function progressRows(items: Item[], groups: ProjectGroup[]) {
  const byProgress = (a: { progress: number | null; name: string }, b: { progress: number | null; name: string }) => (b.progress ?? -1) - (a.progress ?? -1) || a.name.localeCompare(b.name);
  const portfolios: ProgressRow[] = groups.flatMap(group => {
    const members = items.filter(item => item.group_id === group.id).sort((a, b) => byProgress({ progress: a.progress, name: a.name ?? "" }, { progress: b.progress, name: b.name ?? "" }));
    if (!members.length) return [];
    const changes = members.map(change).filter((value): value is number => value !== null);
    return [{ key: `g-${group.id}`, name: group.name, group, members,
      progress: average(members.flatMap(member => member.progress == null ? [] : [member.progress])),
      change: average(changes), updates: members.reduce((sum, member) => sum + (member.month_updates ?? 0), 0) }];
  }).sort(byProgress);
  const singles: ProgressRow[] = items.filter(item => !item.group_id || !groups.some(group => group.id === item.group_id))
    .map(item => ({ key: `p-${item.id}`, name: item.name ?? "Untitled project", members: [item], progress: item.progress, change: change(item), updates: item.month_updates ?? 0 }))
    .sort(byProgress);
  return { portfolios, singles };
}

/** Status mix for a portfolio row, e.g. 5 done, 2 in progress. */
export function statusMix(members: Item[]) {
  const counts = new Map<Tone, number>();
  members.forEach(member => counts.set(statusTone(member.status), (counts.get(statusTone(member.status)) ?? 0) + 1));
  return (["hold", "active", "planned", "done", "monitoring", "prototype", "muted"] as Tone[]).flatMap(tone => counts.get(tone) ? [{ tone, count: counts.get(tone)! }] : []);
}

// ---- Roadmap time maths (all dates are plain YYYY-MM-DD in UTC so a day is always 24h) ----
export type RoadmapItem = { id: number; title: string; note: string; start_date: string; end_date: string | null; state: "planned" | "in_progress" | "done"; project_id: number | null; group_id: number | null; pending?: boolean };
const DAY = 86_400_000;
export const toDay = (value: string) => Math.floor(Date.parse(`${value.slice(0, 10)}T00:00:00Z`) / DAY);
export const fromDay = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
/** Monday on or before the 1st of last month, to the Sunday on or after the end of the month after next. */
export function weekRange(month: string, shiftWeeks = 0) {
  const [year, number] = month.split("-").map(Number);
  const first = Date.UTC(year, number - 2, 1) / DAY;
  const last = Date.UTC(year, number + 2, 0) / DAY;
  const monday = (day: number) => day - ((new Date(day * DAY).getUTCDay() + 6) % 7);
  const start = monday(first) + shiftWeeks * 7;
  const end = monday(last) + 6 + shiftWeeks * 7;
  const weeks = Array.from({ length: (end - start + 1) / 7 }, (_, index) => start + index * 7);
  return { start, end, days: end - start + 1, weeks };
}
export const todayDay = () => toDay(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date()));
export const shortDate = (day: number) => new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(day * DAY));

/** Dates as people read them, with years only when the two are in different years. */
export function dateRange(start: number, end: number | null) {
  if (end === null) return shortDate(start);
  const year = (day: number) => fromDay(day).slice(0, 4), years = year(start) !== year(end);
  return `${shortDate(start)}${years ? ` ${year(start)}` : ""} – ${shortDate(end)}${years ? ` ${year(end)}` : ""}`;
}

/**
 * The week a day falls in, counted inside its month: W1 to W4, or W5 in a longer month. Weeks run Monday to Sunday and
 * belong to the month holding most of their days, so the week of 28 December to 3 January is December's W5.
 */
export function weekOfMonth(day: number) {
  const thursday = new Date((day - ((new Date(day * DAY).getUTCDay() + 6) % 7) + 3) * DAY);
  return { month: thursday.toISOString().slice(0, 7), week: Math.ceil(thursday.getUTCDate() / 7) };
}
const monthName = (month: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-MY", { ...options, timeZone: "UTC" }).format(new Date(`${month}-15T00:00:00Z`));
/** Such as "Jan W2". */
export function monthWeek(day: number) { const { month, week } = weekOfMonth(day); return `${monthName(month, { month: "short" })} W${week}`; }
/** From one week to another, with years only when they differ. */
export function monthWeeks({ start, end }: Span) {
  const year = (day: number) => weekOfMonth(day).month.slice(0, 4), years = year(start) !== year(end), first = monthWeek(start), last = monthWeek(end);
  return first === last && !years ? first : `${first}${years ? ` ${year(start)}` : ""} – ${last}${years ? ` ${year(end)}` : ""}`;
}
/** The months over a run of weeks, each spanning its own weeks. */
export function monthsOver(weeks: number[]) {
  const list: { key: string; label: string; start: number; weeks: number }[] = [];
  for (const start of weeks) {
    const { month } = weekOfMonth(start), last = list[list.length - 1];
    if (last?.key === month) last.weeks++; else list.push({ key: month, label: "", start, weeks: 1 });
  }
  return list.map(entry => ({ ...entry, label: entry.weeks > 1 ? monthName(entry.key, { month: "long", year: "numeric" }) : monthName(entry.key, { month: "short" }) }));
}

/** The phases a portfolio, or a project outside one, goes through. Research starts with the work itself; the saved dates say when each later one starts. */
export const phaseNames = ["Research", "Develop", "User testing", "Handover"];
const handoverDays = 14;
export const phaseDates = (saved: Pick<ProjectGroup, "phase1_date" | "phase2_date" | "phase3_date">) => [saved.phase1_date ?? null, saved.phase2_date ?? null, saved.phase3_date ?? null];
export type Span = { start: number; end: number };
/** Null unless both ends are known and in order: a backwards pair can't be drawn. */
const spanOf = (start: number | null, end: number | null): Span | undefined => start !== null && end !== null && end >= start ? { start, end } : undefined;
const dayOf = (value?: string | null) => value ? toDay(value) : null;
/** Work under way has no finish yet, so it runs up to today. */
export function actualSpan(project: Item, today: number) {
  return spanOf(dayOf(project.actual_start), dayOf(project.actual_end) ?? (project.status === "in_progress" || project.status === "on_hold" ? today : null));
}
export const plannedSpan = (project: Item) => spanOf(dayOf(project.start_date), dayOf(project.due_date));

/** A project's bar covers its plan and its actual dates together. */
export type RoadmapBar = { planned?: Span; actual?: Span; key: string; title: string; note?: string; start: number; end: number | null; tone: Tone; kind: "item" | "project"; item?: RoadmapItem; project?: Item; phases?: Phase[] };
export type Phase = { number: number; name: string } & Span;
/** Splits a stretch of time into phases. Those without a saved date are estimated: the last two weeks are Handover, and the time before it is one fifth Research, half Develop and the rest User testing. */
function splitPhases({ start, end }: Span, saved: (number | null)[]): Phase[] {
  const length = end - start + 1, handover = saved[2] ?? end + 1 - (length >= handoverDays * 2 ? handoverDays : Math.floor(length / 4));
  const estimates = [start + Math.round((handover - start) * .2), start + Math.round((handover - start) * .7), handover];
  const starts = [start];
  // An estimate gives way to the saved dates around it, so the phases stay in order.
  estimates.forEach((estimate, index) => {
    const next = saved.slice(index + 1).find(day => day !== null) ?? end;
    starts.push(Math.min(end, Math.max(starts[index], saved[index] ?? Math.min(estimate, next))));
  });
  return starts.map((day, index) => ({ number: index + 1, name: phaseNames[index], start: day, end: Math.max(day, (starts[index + 1] ?? end + 1) - 1) }));
}
/** The phases of a project outside a portfolio, over its planned dates. */
export function projectPhases(project: Item) {
  const planned = plannedSpan(project);
  return planned ? splitPhases(planned, phaseDates(project).map(dayOf)) : undefined;
}
/** A portfolio from its start to its due date, split into phases. Without them it runs from its first project to its last. */
export function portfolioPlan(group: ProjectGroup, projects: Item[], today = todayDay()): { span?: Span; phases: Phase[]; over: number } {
  const spans = projects.filter(project => project.group_id === group.id && project.status !== "cancelled").flatMap(project => [plannedSpan(project), actualSpan(project, today)]).filter(span => span !== undefined);
  const from = dayOf(group.start_date), due = dayOf(group.due_date);
  if (!spans.length && (from === null || due === null)) return { phases: [], over: 0 };
  const saved = phaseDates(group).map(dayOf), start = from ?? Math.min(...spans.map(span => span.start)), lastEnd = Math.max(start, ...spans.map(span => span.end));
  // Without a due date, handover still gets its two weeks when it starts as the last project ends.
  const end = due !== null ? Math.max(start, due) : Math.max(lastEnd, saved[2] === null ? 0 : saved[2] + handoverDays - 1);
  return { span: { start, end }, over: due === null ? 0 : Math.max(0, lastEnd - end), phases: splitPhases({ start, end }, saved) };
}
/** `portfolio.span` is missing when none of its projects is dated; `over` is how many days its projects run past its due date, `progress` the average of its projects, and `latest` the project updated last. */
export type RoadmapBand = { portfolio?: { group: ProjectGroup; span?: Span; phases: Phase[]; over: number; progress: number | null; finished: number; total: number; latest?: Item }; key: string; title: string; bars: RoadmapBar[] };
const itemTone = (state: RoadmapItem["state"]): Tone => state === "done" ? "done" : state === "in_progress" ? "active" : "planned";

/** One band per portfolio, then projects outside portfolios, then items linked to nothing. */
export function roadmapBands(items: RoadmapItem[], projects: Item[], groups: ProjectGroup[], today = todayDay()) {
  const shown = projects.filter(project => project.status !== "cancelled");
  const dated = shown.filter(project => plannedSpan(project) || actualSpan(project, today));
  const undated = shown.length - dated.length;
  const projectById = new Map(projects.map(project => [project.id, project]));
  const itemBar = (item: RoadmapItem): RoadmapBar => ({ key: `i-${item.id}`, title: item.title, note: item.note, start: toDay(item.start_date), end: item.end_date ? toDay(item.end_date) : null, tone: itemTone(item.state), kind: "item", item, project: item.project_id ? projectById.get(item.project_id) : undefined });
  const projectBar = (project: Item): RoadmapBar => {
    const planned = plannedSpan(project), actual = actualSpan(project, today), spans = [planned, actual].filter(span => span !== undefined);
    return { key: `p-${project.id}`, title: project.name ?? "Project", planned, actual, start: Math.min(...spans.map(span => span.start)), end: Math.max(...spans.map(span => span.end)), tone: statusTone(project.status), kind: "project", project };
  };
  const groupOf = (item: RoadmapItem) => item.group_id ?? (item.project_id ? projectById.get(item.project_id)?.group_id ?? null : null);
  const byStart = (a: RoadmapBar, b: RoadmapBar) => a.start - b.start || a.title.localeCompare(b.title);
  const standing = (members: Item[]) => ({ progress: average(members.flatMap(member => member.progress == null ? [] : [member.progress])), finished: members.filter(member => isDone(statusTone(member.status))).length, total: members.length,
    latest: members.filter(member => member.current_update).sort((a, b) => (b.progress_updated_at ?? "").localeCompare(a.progress_updated_at ?? ""))[0] });
  const bands: RoadmapBand[] = groups.map(group => ({ key: `g-${group.id}`, title: group.name, portfolio: { group, ...portfolioPlan(group, shown, today), ...standing(shown.filter(project => project.group_id === group.id)) },
    bars: [...items.filter(item => groupOf(item) === group.id).map(itemBar), ...dated.filter(project => project.group_id === group.id).map(projectBar)].sort(byStart) }));
  const knownGroups = new Set(groups.map(group => group.id));
  bands.push({ key: "singles", title: "Individual projects", bars: [...items.filter(item => item.project_id && !knownGroups.has(groupOf(item) ?? -1)).map(itemBar), ...dated.filter(project => !knownGroups.has(project.group_id ?? -1)).map(project => ({ ...projectBar(project), phases: projectPhases(project) }))].sort(byStart) });
  bands.push({ key: "other", title: "Other plans", bars: items.filter(item => !item.project_id && !(item.group_id && knownGroups.has(item.group_id))).map(itemBar).sort(byStart) });
  return { bands: bands.filter(band => band.bars.length || band.portfolio?.span), undated };
}
