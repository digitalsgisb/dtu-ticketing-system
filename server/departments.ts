import { db } from "./db.js";
import { departmentCodeFor } from "./departmentList.js";

/** The department a typed name belongs to: an exact name or code first, then the known spellings. */
export function departmentIdFor(typed: string): number | null {
  const exact = db.prepare("SELECT id FROM departments WHERE active = 1 AND tree_tier IS NOT 0 AND (name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE)").get(typed.trim(), typed.trim()) as { id: number } | undefined;
  if (exact) return exact.id;
  const code = departmentCodeFor(typed);
  return code ? (db.prepare("SELECT id FROM departments WHERE active = 1 AND tree_tier IS NOT 0 AND code = ?").get(code) as { id: number } | undefined)?.id ?? null : null;
}

export const departmentName = (id: number) => (db.prepare("SELECT name FROM departments WHERE id = ? AND active = 1 AND tree_tier IS NOT 0").get(id) as { name: string } | undefined)?.name ?? null;

/** True when every id is a department projects can belong to. */
export const areDepartments = (ids: number[]) => ids.every(id => departmentName(id) !== null);

/** Replace the departments that also use a project. The owner department is never listed twice. Call inside a transaction. */
export function setUsedBy(projectId: number, ids: number[]) {
  const owner = (db.prepare("SELECT department_id FROM projects WHERE id = ?").get(projectId) as { department_id: number | null }).department_id;
  db.prepare("DELETE FROM project_departments WHERE project_id = ?").run(projectId);
  const insert = db.prepare("INSERT INTO project_departments(project_id, department_id) VALUES (?, ?)");
  [...new Set(ids)].filter(id => id !== owner).forEach(id => insert.run(projectId, id));
}

export const usedBy = (projectId: number | string) => (db.prepare("SELECT department_id FROM project_departments WHERE project_id = ? ORDER BY department_id").all(projectId) as { department_id: number }[]).map(row => row.department_id);

/** Give projects that only have a typed name their department, where the name is clear. The typed name itself is kept. */
export function placeProjectsByName() {
  // Projects under a department that is off the list go back to their typed name, so they wait in "Not placed".
  db.prepare("UPDATE projects SET department_id = NULL WHERE department_id IN (SELECT id FROM departments WHERE tree_tier = 0)").run();
  db.prepare("DELETE FROM project_departments WHERE department_id IN (SELECT id FROM departments WHERE tree_tier = 0)").run();
  const waiting = db.prepare("SELECT id, department_name FROM projects WHERE department_id IS NULL").all() as { id: number; department_name: string }[];
  const place = db.prepare("UPDATE projects SET department_id = ? WHERE id = ?");
  db.transaction(() => waiting.forEach(project => { const id = departmentIdFor(project.department_name); if (id) place.run(id, project.id); }))();
}
