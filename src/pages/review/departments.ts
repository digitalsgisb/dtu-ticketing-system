import type { Item } from "../MonthlyReview";
import { isDone, statusTone, type Tone } from "./model";

export type Department = { id: number; name: string; code: string; tier: number; subtitle: string; champion_name: string | null; champion_photo: string | null };
export type ProjectDepartment = { project_id: number; department_id: number | null; used_by: number[] };
export type Adoption = { project_id: number; department_id: number; month: string; active_users: number; target_users: number; previous_active: number | null; previous_target: number | null };
export type TreeData = { departments: Department[]; projectDepartments: ProjectDepartment[]; adoption: Adoption[] };

export type BranchProject = { item: Item; tone: Tone; owner: Department | null; owned: boolean; adoption: Adoption | null };
export type Branch = { department: Department; projects: BranchProject[]; average: number | null; adoption: number | null; adoptionChange: number | null };

/** Names short enough to sit on a badge. */
const shortNames: Record<string, string> = { DTU: "DTU", QM: "QM", HR: "HR", BD: "BD" };
export const shortName = (department: Department) => shortNames[department.code] ?? department.name;

/** The company's own organisation chart. Departments not listed here report straight to the top, without a division. */
const divisionList = [
  { name: "Manufacturing", codes: ["PROD1", "PROD2", "SHE", "MTN", "DTU"] },
  { name: "Technical", codes: ["RND", "QM"] },
  { name: "MM & Logistics", codes: ["MMD", "LOG"] }
];
export function byDivision(branches: Branch[]) {
  const listed = divisionList.map(({ name, codes }) => ({ name, branches: codes.flatMap(code => branches.filter(branch => branch.department.code === code)) }));
  const direct = branches.filter(branch => !divisionList.some(division => division.codes.includes(branch.department.code)));
  return [...listed, { name: "", branches: direct }].filter(division => division.branches.length);
}

export type Cluster = { portfolio: string | null; projects: BranchProject[]; done: number };
/** A department's projects as the chart draws them: those standing alone first, then each portfolio together, largest first. */
export function clusters(projects: BranchProject[], portfolios: { id: number; name: string }[]): Cluster[] {
  const groups = portfolios.map(({ id, name }) => ({ name, members: projects.filter(project => project.item.group_id === id) })).filter(group => group.members.length > 1);
  const grouped = new Set(groups.flatMap(group => group.members));
  const cluster = (portfolio: string | null, members: BranchProject[]) => ({ portfolio, projects: members, done: members.filter(project => isDone(project.tone)).length });
  return [cluster(null, projects.filter(project => !grouped.has(project))), ...groups.sort((a, b) => b.members.length - a.members.length).map(group => cluster(group.name, group.members))].filter(entry => entry.projects.length);
}

/** The same projects as a list: each portfolio by name with its average, then the projects outside one. */
export function byPortfolio(projects: BranchProject[], portfolios: { id: number; name: string }[]) {
  const groups = portfolios.map(({ id, name }) => ({ name, projects: projects.filter(project => project.item.group_id === id) })).sort((a, b) => a.name.localeCompare(b.name));
  const singles = projects.filter(project => !portfolios.some(({ id }) => id === project.item.group_id));
  return [...groups, { name: "Individual projects", projects: singles }].filter(group => group.projects.length).map(group => {
    const values = group.projects.flatMap(({ item }) => item.progress == null ? [] : [item.progress]);
    return { ...group, average: values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null };
  });
}

/** Items under the department each belongs to, in the chart's order; those without one come last. The order within a department is kept. */
export function byDepartment(items: Item[], data: TreeData) {
  const owner = new Map(data.projectDepartments.map(link => [link.project_id, link.department_id]));
  const { branches } = buildBranches({ ...data, projectDepartments: [] }, []);
  const known = byDivision(branches).flatMap(division => division.branches).map(({ department }): { department: Department | null; items: Item[] } => ({ department, items: items.filter(item => owner.get(item.id) === department.id) }));
  const placed = new Set(known.flatMap(entry => entry.items));
  return [...known, { department: null, items: items.filter(item => !placed.has(item)) }].filter(entry => entry.items.length);
}

const percent = (active: number, target: number) => target > 0 ? Math.round(active / target * 100) : null;
export const adoptionPercent = (entry: Adoption) => percent(entry.active_users, entry.target_users)!;

/** Users across several entries as one percentage, and the change where every entry has an earlier month to compare with. */
export function adoptionTotal(entries: Adoption[]) {
  if (!entries.length) return { now: null, change: null };
  const now = percent(entries.reduce((sum, entry) => sum + entry.active_users, 0), entries.reduce((sum, entry) => sum + entry.target_users, 0));
  const before = entries.every(entry => entry.previous_active != null && entry.previous_target)
    ? percent(entries.reduce((sum, entry) => sum + entry.previous_active!, 0), entries.reduce((sum, entry) => sum + entry.previous_target!, 0)) : null;
  return { now, change: now != null && before != null ? now - before : null };
}

const toneOrder: Tone[] = ["active", "hold", "planned", "done", "monitoring", "prototype", "muted"];

/** Projects as the tree shows them: today's figures for the running month, otherwise what was recorded by month end. */
export function treeItems(report: { projects?: Item[]; portfolio?: Item[] } | null, running: boolean) {
  const now = new Map(running ? (report?.portfolio ?? []).map(item => [item.id, item]) : []);
  return (report?.projects ?? []).map(item => { const today = now.get(item.id); return today ? { ...item, status: today.status ?? item.status, progress: today.progress ?? item.progress, current_update: today.current_update || item.current_update, progress_updated_at: today.progress_updated_at } : item; });
}
export const treeData = (report: Partial<TreeData> | null): TreeData => ({ departments: report?.departments ?? [], projectDepartments: report?.projectDepartments ?? [], adoption: report?.adoption ?? [] });

/**
 * One branch per department, in tree order. A project hangs on its owner's branch and on each department that also
 * uses it, but only the owner counts it in the average. Projects without a department come back as `unplaced`.
 */
export function buildBranches(data: TreeData, items: Item[]) {
  const live = items.filter(item => item.status !== "cancelled");
  const links = new Map(data.projectDepartments.map(link => [link.project_id, link]));
  const departments = new Map(data.departments.map(department => [department.id, department]));
  const branches: Branch[] = data.departments.map(department => {
    const projects = live.flatMap(item => {
      const link = links.get(item.id);
      const owned = link?.department_id === department.id;
      if (!owned && !link?.used_by.includes(department.id)) return [];
      return [{ item, owned, tone: statusTone(item.status), owner: departments.get(link.department_id ?? -1) ?? null,
        adoption: data.adoption.find(entry => entry.project_id === item.id && entry.department_id === department.id) ?? null }];
    }).sort((a, b) => Number(b.owned) - Number(a.owned) || toneOrder.indexOf(a.tone) - toneOrder.indexOf(b.tone) || (b.item.progress ?? -1) - (a.item.progress ?? -1) || (a.item.name ?? "").localeCompare(b.item.name ?? ""));
    const values = projects.flatMap(project => project.owned && project.item.progress != null ? [project.item.progress] : []);
    const adoption = adoptionTotal(projects.flatMap(project => project.adoption ? [project.adoption] : []));
    return { department, projects, average: values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null, adoption: adoption.now, adoptionChange: adoption.change };
  });
  const placed = (item: Item) => { const link = links.get(item.id); return Boolean(link?.department_id && departments.has(link.department_id)); };
  return { branches, unplaced: live.filter(item => !placed(item)), projects: live.filter(placed) };
}
