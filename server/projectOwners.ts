import { db } from "./db.js";

/**
 * A project can have several owners. They live in project_owners in the order they were chosen;
 * projects.owner_id keeps the first one (the lead) so older queries and reports still work.
 */
export const ownerNamesSql = (fallback: string) => `COALESCE((SELECT group_concat(name, ', ') FROM (
  SELECT ou.name FROM project_owners po JOIN users ou ON ou.id = po.user_id WHERE po.project_id = p.id ORDER BY po.sort_order, po.user_id
)), ${fallback}.name)`;

export function projectOwners(projectId: number | string) {
  return db.prepare(`SELECT u.id, u.name FROM project_owners po JOIN users u ON u.id = po.user_id
    WHERE po.project_id = ? ORDER BY po.sort_order, po.user_id`).all(projectId) as Array<{ id: number; name: string }>;
}

/** Owner ids in the order given, without repeats; null when one of them is not a staff account. */
export function validOwnerIds(ids: number[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return unique;
  const found = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE id IN (${unique.map(() => "?").join(",")})`).get(...unique) as { n: number };
  return found.n === unique.length ? unique : null;
}

/** Replace a project's owners and keep projects.owner_id on the first of them. Call inside a transaction. */
export function setProjectOwners(projectId: number, ids: number[]) {
  db.prepare("DELETE FROM project_owners WHERE project_id = ?").run(projectId);
  const insert = db.prepare("INSERT INTO project_owners(project_id, user_id, sort_order) VALUES (?, ?, ?)");
  ids.forEach((userId, index) => insert.run(projectId, userId, index));
  db.prepare("UPDATE projects SET owner_id = ? WHERE id = ?").run(ids[0] ?? null, projectId);
}
