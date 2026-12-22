import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { paths } from "./config.js";
import { db } from "./db.js";
import { areDepartments, departmentName, setUsedBy } from "./departments.js";
import { detectedImageMimeType, storageAvailable } from "./security.js";
import { audit, cleanText } from "./services.js";
import type { AuthenticatedRequest } from "./types.js";

const departmentColumns = `id, name, code, COALESCE(tree_tier, 2) AS tier, subtitle, champion_name,
  CASE WHEN champion_photo IS NULL THEN NULL ELSE substr(champion_photo, 1, 8) END AS champion_photo`;
const department = (id: number) => db.prepare(`SELECT ${departmentColumns} FROM departments WHERE id = ? AND active = 1 AND tree_tier IS NOT 0`).get(id);

/**
 * What the Digital Tree needs for a month. Adoption carries forward: each project and department shows its last
 * figures up to that month, next to the ones before them. A null target means "not tracked".
 */
export function departmentReport(month: string) {
  const adoption = db.prepare(`SELECT project_id, department_id, month, active_users, target_users, previous_active, previous_target FROM (
      SELECT a.*, LEAD(active_users) OVER latest AS previous_active, LEAD(target_users) OVER latest AS previous_target,
        ROW_NUMBER() OVER latest AS position
      FROM project_adoption a WHERE month <= ? WINDOW latest AS (PARTITION BY project_id, department_id ORDER BY month DESC)
    ) WHERE position = 1 AND target_users IS NOT NULL`).all(month);
  return {
    departments: db.prepare(`SELECT ${departmentColumns} FROM departments WHERE active = 1 AND tree_tier IS NOT 0 ORDER BY tier, sort_order, name`).all(),
    projectDepartments: db.prepare(`SELECT p.id AS project_id, p.department_id,
      (SELECT group_concat(department_id) FROM project_departments d WHERE d.project_id = p.id) AS used_by FROM projects p`).all()
      .map(row => { const item = row as { project_id: number; department_id: number | null; used_by: string | null }; return { ...item, used_by: item.used_by ? item.used_by.split(",").map(Number) : [] }; }),
    adoption
  };
}

export const monthlyDepartmentsRouter = Router();
const id = z.coerce.number().int().positive();
const user = (req: unknown) => (req as AuthenticatedRequest).user;

monthlyDepartmentsRouter.patch("/departments/:id", (req, res) => {
  const target = id.safeParse(req.params.id);
  if (!target.success || !department(target.data)) return res.status(404).json({ error: "Department not found" });
  const parsed = z.object({ championName: z.string().trim().max(120) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "The champion's name can be up to 120 characters" });
  const name = cleanText(parsed.data.championName, 120) || null;
  db.prepare("UPDATE departments SET champion_name = ? WHERE id = ?").run(name, target.data);
  if (!name) removePhoto(target.data);
  audit(user(req), "department_champion_changed", "department", target.data, { champion: name }, req.ip);
  res.json(department(target.data));
});

const storedPhoto = (departmentId: number) => (db.prepare("SELECT champion_photo FROM departments WHERE id = ?").get(departmentId) as { champion_photo: string | null }).champion_photo;
function removePhoto(departmentId: number) {
  const stored = storedPhoto(departmentId);
  db.prepare("UPDATE departments SET champion_photo = NULL, champion_photo_type = NULL WHERE id = ?").run(departmentId);
  if (stored) void fs.promises.rm(path.join(paths.uploads, stored), { force: true }).catch(() => undefined);
}

const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });
monthlyDepartmentsRouter.put("/departments/:id/photo", photoUpload.single("photo"), async (req, res, next) => {
  try {
    const target = id.safeParse(req.params.id);
    const current = target.success ? department(target.data) as { champion_name: string | null } | undefined : undefined;
    if (!target.success || !current) return res.status(404).json({ error: "Department not found" });
    if (!current.champion_name) return res.status(400).json({ error: "Add the champion's name before their photo" });
    const type = req.file && detectedImageMimeType(req.file.buffer);
    if (!req.file || !type) return res.status(400).json({ error: "The photo must be a JPG, PNG, or WebP image" });
    if (!(await storageAvailable(req.file.size))) return res.status(507).json({ error: "Storage capacity is too low for this photo" });
    const stored = `${crypto.randomUUID()}${{ "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" }[type]}`;
    await fs.promises.writeFile(path.join(paths.uploads, stored), req.file.buffer, { flag: "wx" });
    removePhoto(target.data);
    db.prepare("UPDATE departments SET champion_photo = ?, champion_photo_type = ? WHERE id = ?").run(stored, type, target.data);
    audit(user(req), "department_champion_photo_changed", "department", target.data, {}, req.ip);
    res.json(department(target.data));
  } catch (error) { next(error); }
});

monthlyDepartmentsRouter.delete("/departments/:id/photo", (req, res) => {
  const target = id.safeParse(req.params.id);
  if (!target.success || !department(target.data)) return res.status(404).json({ error: "Department not found" });
  removePhoto(target.data);
  audit(user(req), "department_champion_photo_removed", "department", target.data, {}, req.ip);
  res.json(department(target.data));
});

monthlyDepartmentsRouter.get("/departments/:id/photo", (req, res) => {
  const photo = db.prepare("SELECT champion_photo, champion_photo_type FROM departments WHERE id = ?").get(req.params.id) as { champion_photo: string | null; champion_photo_type: string | null } | undefined;
  if (!photo?.champion_photo) return res.status(404).end();
  res.setHeader("Content-Type", photo.champion_photo_type!);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(path.resolve(paths.uploads, photo.champion_photo));
});

/** One month's users for a project in a department. An empty target stops tracking it from that month on. */
monthlyDepartmentsRouter.put("/adoption", (req, res) => {
  const users = z.number().int().min(0).max(100_000);
  const parsed = z.object({ projectId: id, departmentId: id, month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
    activeUsers: users, targetUsers: users.min(1).nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter active users and a target of at least 1, or leave the target empty" });
  const { projectId, departmentId, month, activeUsers, targetUsers } = parsed.data;
  const linked = db.prepare(`SELECT id FROM projects p WHERE id = @projectId AND (department_id = @departmentId
    OR EXISTS (SELECT 1 FROM project_departments d WHERE d.project_id = p.id AND d.department_id = @departmentId))`).get({ projectId, departmentId });
  if (!linked) return res.status(404).json({ error: "That project is no longer in this department" });
  db.prepare(`INSERT INTO project_adoption(project_id, department_id, month, active_users, target_users, updated_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, department_id, month) DO UPDATE SET active_users = excluded.active_users, target_users = excluded.target_users,
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`).run(projectId, departmentId, month, activeUsers, targetUsers, user(req).id);
  audit(user(req), "project_adoption_recorded", "project", projectId, { departmentId, month, activeUsers, targetUsers }, req.ip);
  res.json({ ok: true });
});

/** Put a project on its branch from the "Not placed" list. */
monthlyDepartmentsRouter.put("/projects/:id/department", (req, res) => {
  const target = id.safeParse(req.params.id);
  const parsed = z.object({ departmentId: id }).safeParse(req.body);
  if (!parsed.success || !areDepartments([parsed.data.departmentId])) return res.status(400).json({ error: "Choose a department from the list" });
  if (!target.success || !db.prepare("SELECT id FROM projects WHERE id = ?").get(target.data)) return res.status(404).json({ error: "Project not found" });
  const { departmentId } = parsed.data;
  db.transaction(() => {
    const others = (db.prepare("SELECT department_id FROM project_departments WHERE project_id = ?").all(target.data) as { department_id: number }[]).map(row => row.department_id);
    db.prepare("UPDATE projects SET department_id = ?, department_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(departmentId, departmentName(departmentId), target.data);
    setUsedBy(target.data, others);
  })();
  audit(user(req), "project_department_changed", "project", target.data, { departmentId }, req.ip);
  res.json({ ok: true });
});
