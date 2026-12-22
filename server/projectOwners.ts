import { z } from "zod";
import { db } from "./db.js";

/**
 * A project can have several owners, kept in the order they were chosen. An owner is a staff account (project_owners)
 * or just a name for someone without one (project_owner_names); both tables share one order. projects.owner_id keeps
 * the first staff owner so older queries and reports still work.
 */
export type Owner = number | string;
export const ownersSchema = z.array(z.union([z.number().int().positive(), z.string().trim().min(2).max(80)])).max(20);

const ownerRows = (project: string) => `SELECT ou.id, ou.name, po.sort_order FROM project_owners po JOIN users ou ON ou.id = po.user_id WHERE po.project_id = ${project}
  UNION ALL SELECT NULL, pn.name, pn.sort_order FROM project_owner_names pn WHERE pn.project_id = ${project}`;

export const ownerNamesSql = (fallback: string) => `COALESCE((SELECT group_concat(name, ', ') FROM (
  ${ownerRows("p.id")} ORDER BY sort_order, id
)), ${fallback}.name)`;

/** Someone without an account has a null id. */
export function projectOwners(projectId: number | string) {
  return db.prepare(`SELECT id, name FROM (${ownerRows("@projectId")}) ORDER BY sort_order, id`).all({ projectId }) as Array<{ id: number | null; name: string }>;
}

/** Owners in the order given, without repeats; null when an id is not a staff account. */
export function validOwners(owners: Owner[]) {
  const seen = new Set<Owner>();
  const unique = owners.map(owner => typeof owner === "string" ? owner.replace(/\s+/g, " ").trim() : owner)
    .filter(owner => { const key = typeof owner === "string" ? owner.toLowerCase() : owner; return !seen.has(key) && Boolean(seen.add(key)); });
  const isStaff = db.prepare("SELECT 1 FROM users WHERE id = ?");
  return unique.every(owner => typeof owner === "string" || isStaff.get(owner)) ? unique : null;
}

export const leadStaff = (owners: Owner[]) => owners.find((owner): owner is number => typeof owner === "number") ?? null;

/** Replace a project's owners and keep projects.owner_id on the first staff owner. Call inside a transaction. */
export function setProjectOwners(projectId: number, owners: Owner[]) {
  db.prepare("DELETE FROM project_owners WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM project_owner_names WHERE project_id = ?").run(projectId);
  const staff = db.prepare("INSERT INTO project_owners(project_id, user_id, sort_order) VALUES (?, ?, ?)");
  const named = db.prepare("INSERT OR IGNORE INTO project_owner_names(project_id, name, sort_order) VALUES (?, ?, ?)");
  owners.forEach((owner, index) => (typeof owner === "number" ? staff : named).run(projectId, owner, index));
  db.prepare("UPDATE projects SET owner_id = ? WHERE id = ?").run(leadStaff(owners), projectId);
}
