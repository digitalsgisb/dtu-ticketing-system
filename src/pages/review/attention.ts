import type { Item } from "../MonthlyReview";
import type { Adoption } from "./departments";
import { change, statusTone, toDay, todayDay } from "./model";

export type AttentionItem = { id: number; kind: "issue" | "decision"; need: string; project_id: number | null; owner_name: string; due_date: string | null; pending?: boolean };
export type AttentionNote = { project_id: number; need: string; owner_name: string; due_date: string | null };
export type Highlight = { text: string; projectId: number | null };
export type Highlights = { wins: Highlight[] | null; concerns: Highlight[] | null };
export type AttentionData = { attention: AttentionItem[]; attentionNotes: AttentionNote[]; highlights: Highlights };

/** Amber from 10 points behind plan, red above 25. */
export const amberBehind = 10, redBehind = 25;
/** Flag a project after 30 days without an update, or when under half of its target users are active. */
export const quietDays = 30, lowAdoption = 50;

export type Level = "red" | "amber" | "green" | "grey";
export type Health = { level: Level; label: string; behind: number | null; overdue: number };

/** The day a month is judged on: today while it is running, otherwise its last day. */
export function reviewDay(month: string, today = todayDay()) {
  const [year, number] = month.split("-").map(Number);
  return Math.min(today, toDay(new Date(Date.UTC(year, number, 0)).toISOString()));
}

/** Progress against the share of time between the start and due dates that has passed. */
export function healthOf(item: Item, day: number): Health {
  if (statusTone(item.status) === "done") return { level: "green", label: "Done", behind: null, overdue: 0 };
  const start = item.start_date ? toDay(item.start_date) : null, due = item.due_date ? toDay(item.due_date) : null;
  const overdue = due !== null ? Math.max(0, day - due) : 0;
  const planned = start === null || due === null ? null : day >= due ? 100 : day <= start ? 0 : (day - start) / (due - start) * 100;
  const behind = planned === null ? null : Math.max(0, Math.round(planned - (item.progress ?? 0)));
  const result = (level: Level, label: string) => ({ level, label, behind, overdue });
  if (overdue) return result("red", "Past due");
  if (behind !== null && behind > redBehind) return result("red", `${behind} behind`);
  if (item.status === "on_hold") return result("amber", "On hold");
  if (behind === null) return result("grey", "No dates");
  return behind >= amberBehind ? result("amber", `${behind} behind`) : result("green", "On plan");
}

export const levelLabel: Record<Level, string> = { red: "Red", amber: "Amber", green: "Green", grey: "No dates" };
export function levelMix(healths: Health[]) {
  return (["red", "amber", "green", "grey"] as Level[]).flatMap(level => { const count = healths.filter(health => health.level === level).length; return count ? [{ level, count }] : []; });
}

/** Timestamps are stored in UTC; a day here is a Malaysian day. */
const localDay = (value: string) => Math.floor((Date.parse(/^\d{4}-\d{2}-\d{2} /.test(value) ? `${value.replace(" ", "T")}Z` : value) + 8 * 3_600_000) / 86_400_000);
const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;

export type Flag = { item: Item; level: Level; reasons: string[]; note: AttentionNote | null };

const lower = (text: string) => text.replace(/^[A-Z]/, letter => letter.toLowerCase());
/** Reasons as one phrase: "10 days past due, on hold". */
export const reasonText = (flag: Flag) => flag.reasons.map((reason, index) => index ? lower(reason) : reason).join(", ");

/** Projects that need someone's help, most urgent first. */
export function flagProjects(items: Item[], adoption: Adoption[], notes: AttentionNote[], day: number): Flag[] {
  const users = new Map<number, { active: number; target: number }>();
  adoption.forEach(entry => { const sum = users.get(entry.project_id) ?? { active: 0, target: 0 }; users.set(entry.project_id, { active: sum.active + entry.active_users, target: sum.target + entry.target_users }); });
  const noteOf = new Map(notes.map(note => [note.project_id, note]));
  return items.filter(item => item.status !== "cancelled").flatMap(item => {
    const health = healthOf(item, day), reasons: string[] = [];
    if (health.overdue) reasons.push(`${days(health.overdue)} past due`);
    else if (health.behind !== null && health.behind > redBehind) reasons.push(`${health.behind} points behind plan`);
    if (item.status === "on_hold") reasons.push("On hold");
    if (item.status === "in_progress" || item.status === "on_hold") {
      const last = Math.max(...[item.snapshot_at, item.progress_updated_at, item.created_at].flatMap(value => value ? [localDay(value)] : []));
      if (day - last >= quietDays) reasons.push(`No update for ${days(day - last)}`);
    }
    const reach = users.get(item.id);
    if (reach && reach.active / reach.target * 100 < lowAdoption) reasons.push(`${reach.active} of ${reach.target} users active`);
    if (!reasons.length) return [];
    return [{ item, health, reasons, level: health.level === "red" ? "red" as Level : "amber" as Level, note: noteOf.get(item.id) ?? null }];
  }).sort((a, b) => Number(b.level === "red") - Number(a.level === "red") || b.health.overdue - a.health.overdue || (b.health.behind ?? 0) - (a.health.behind ?? 0) || b.reasons.length - a.reasons.length || (a.item.name ?? "").localeCompare(b.item.name ?? ""))
    .map(({ health: _health, ...flag }) => flag);
}

/** Projects finished this month first, then the biggest gains. */
export function suggestWins(items: Item[]): Highlight[] {
  const live = items.filter(item => item.status !== "cancelled");
  const finished = live.filter(item => statusTone(item.status) === "done" && item.baseline_status && statusTone(item.baseline_status) !== "done");
  const gained = live.filter(item => !finished.includes(item) && (change(item) ?? 0) > 0).sort((a, b) => change(b)! - change(a)! || (a.name ?? "").localeCompare(b.name ?? ""));
  return [...finished.map(item => ({ text: `${item.name} is finished`, projectId: item.id })), ...gained.map(item => ({ text: `${item.name} went from ${item.baseline_progress}% to ${item.progress}%`, projectId: item.id }))];
}
/** Decisions, then issues, then flagged projects: the order of the Needs attention tab. */
export function suggestConcerns(items: AttentionItem[], flags: Flag[]): Highlight[] {
  return [...sortItems(items).map(item => ({ text: item.need.slice(0, 160), projectId: item.project_id })),
    ...flags.map(flag => ({ text: `${flag.item.name}: ${lower(flag.reasons[0])}`.slice(0, 160), projectId: flag.item.id }))];
}
export const sortItems = (items: AttentionItem[]) => [...items].sort((a, b) => Number(b.kind === "decision") - Number(a.kind === "decision") || (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") || a.id - b.id);
