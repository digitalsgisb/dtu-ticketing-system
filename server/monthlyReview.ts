import crypto from "node:crypto";
import { ownerNamesSql } from "./projectOwners.js";
import { Router } from "express";
import { z } from "zod";
import { db } from "./db.js";
import { requireRole } from "./security.js";
import { malaysiaDate } from "./time.js";
import { audit } from "./services.js";
import type { AuthenticatedRequest } from "./types.js";
import { attentionReport, monthlyAttentionRouter } from "./monthlyAttention.js";
import { departmentReport, monthlyDepartmentsRouter } from "./monthlyDepartments.js";
import { groupLinksFor, replaceGroupLinks } from "./projectGroups.js";
import { maxSystemLinks, parseSystemLinks, systemLinkSchema } from "./systemLinks.js";

export const monthlyReviewRouter = Router();
monthlyReviewRouter.use(requireRole("admin", "lead"));
monthlyReviewRouter.use(monthlyDepartmentsRouter);
monthlyReviewRouter.use(monthlyAttentionRouter);
monthlyReviewRouter.get("/", (req, res) => {
  const month = req.query.month ?? malaysiaDate().slice(0, 7);
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < "2000-01" || month > "2099-12") {
    return res.status(400).json({ error: "Choose a valid reporting month (2000–2099)" });
  }
  const start = `${month}-01 00:00:00`;
  const end = `${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10)} 00:00:00`;
  // SQLite timestamps are UTC; the reporting boundaries are Malaysian midnight.
  const bounds = { start, end };
  const projects = db.prepare(`
    SELECT p.id, p.project_no, p.name, p.description, p.department_name, p.reporting_category, p.group_id,
      p.start_date, p.due_date, ${ownerNamesSql("owner")} AS owner_name, p.created_at,
      u.status, u.progress, u.body AS current_update, u.next_action, u.created_at AS snapshot_at,
      b.progress AS baseline_progress,
      (SELECT COUNT(*) FROM project_updates m WHERE m.project_id = p.id
        AND m.created_at >= datetime(@start, '-8 hours') AND m.created_at < datetime(@end, '-8 hours')) AS month_updates,
      (SELECT i.id FROM project_update_images i JOIN project_updates h ON h.id = i.project_update_id
        WHERE h.project_id = p.id AND h.created_at < datetime(@end, '-8 hours')
        ORDER BY h.created_at DESC, h.id DESC, i.id DESC LIMIT 1) AS image_id,
      CASE WHEN p.created_at >= datetime(@start, '-8 hours') THEN 1 ELSE 0 END AS is_new
    FROM projects p LEFT JOIN users owner ON owner.id = p.owner_id
    LEFT JOIN project_updates u ON u.id = (SELECT id FROM project_updates WHERE project_id = p.id
      AND created_at < datetime(@end, '-8 hours') ORDER BY created_at DESC, id DESC LIMIT 1)
    LEFT JOIN project_updates b ON b.id = (SELECT id FROM project_updates WHERE project_id = p.id
      AND created_at < datetime(@start, '-8 hours') ORDER BY created_at DESC, id DESC LIMIT 1)
    WHERE p.created_at < datetime(@end, '-8 hours')
    ORDER BY month_updates DESC, p.name
  `).all(bounds);
  const plans = db.prepare(`SELECT p.*, ${ownerNamesSql("owner")} AS owner_name FROM projects p
    LEFT JOIN users owner ON owner.id = p.owner_id WHERE p.status = 'planned' ORDER BY p.start_date, p.name`).all();
  const currentProjects = db.prepare(`SELECT p.*, ${ownerNamesSql("owner")} AS owner_name FROM projects p
    LEFT JOIN users owner ON owner.id = p.owner_id
    WHERE p.status IN ('in_progress', 'on_hold', 'complete_monitoring')
    ORDER BY CASE p.status WHEN 'on_hold' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, p.name`).all();
  const requests = db.prepare(`SELECT * FROM project_requests WHERE status IN ('submitted','triage','needs_information')
    ORDER BY created_at DESC`).all();
  const requestPortfolio = db.prepare(`SELECT r.*, p.project_no, p.status AS project_status, p.progress AS project_progress
    FROM project_requests r LEFT JOIN projects p ON p.id = r.created_project_id
    ORDER BY r.created_at DESC, r.id DESC`).all();
  const photos = db.prepare(`SELECT id, project_id, created_at, body FROM (
    SELECT i.id, u.project_id, i.created_at, u.body,
      ROW_NUMBER() OVER (PARTITION BY u.project_id ORDER BY i.created_at DESC, i.id DESC) AS position
    FROM project_update_images i JOIN project_updates u ON u.id = i.project_update_id
  ) WHERE position <= 4 ORDER BY created_at DESC, id DESC`).all() as { id: number; project_id: number }[];
  const links = db.prepare("SELECT id, project_id, title, url FROM project_links ORDER BY sort_order, id").all() as { project_id: number }[];
  const portfolio = (db.prepare(`SELECT p.*, ${ownerNamesSql("owner")} AS owner_name FROM projects p
    LEFT JOIN users owner ON owner.id = p.owner_id ORDER BY p.name COLLATE NOCASE, p.id`).all() as { id: number; group_id: number | null }[])
    .map(project => ({ ...project, links: links.filter(link => link.project_id === project.id), photos: photos.filter(photo => photo.project_id === project.id) }));
  const groupRows = db.prepare("SELECT id, name, summary, phase1_date, phase2_date, phase3_date, start_date, due_date FROM project_groups ORDER BY name COLLATE NOCASE, id").all() as { id: number }[];
  const groupLinks = groupLinksFor(groupRows.map(group => group.id));
  const groups = groupRows
    .map(group => ({ ...group, links: groupLinks.get(group.id) ?? [], project_ids: portfolio.filter(project => project.group_id === group.id).map(project => project.id) }));
  const roadmap = db.prepare(`SELECT id, title, note, start_date, end_date, state, project_id, group_id, updated_at
    FROM roadmap_items ORDER BY start_date, id`).all();
  res.json({ month, projects, currentProjects, plans, requests, requestPortfolio, portfolio, groups, roadmap, ...departmentReport(month), ...attentionReport(month) });
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "Enter a real date");
const phaseDates = z.tuple([isoDate.nullable(), isoDate.nullable(), isoDate.nullable()]);
const projectDatesSchema = z.object({
  dates: z.array(z.object({ projectId: z.number().int().positive(), startDate: isoDate.nullable(), dueDate: isoDate.nullable(), actualStart: isoDate.nullable(), actualEnd: isoDate.nullable() })).max(500).default([]),
  phases: z.array(z.object({ groupId: z.number().int().positive(), dates: phaseDates, dueDate: isoDate.nullable() })).max(200).default([]),
  projectPhases: z.array(z.object({ projectId: z.number().int().positive(), dates: phaseDates })).max(500).default([])
}).refine(body => body.dates.length || body.phases.length || body.projectPhases.length);
const backwards = (start: string | null, end: string | null) => Boolean(start && end && end < start);
const inOrder = (days: (string | null)[]) => { const set = days.filter(Boolean) as string[]; return set.every((day, index) => index === 0 || day >= set[index - 1]); };

/** Planned and actual dates of projects, phases of projects, and phases and due dates of portfolios, in one go: all are saved or none. Unlike a project edit, this emails nobody. */
monthlyReviewRouter.put("/project-dates", (req, res) => {
  const parsed = projectDatesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter real dates" });
  const { dates, phases, projectPhases } = parsed.data;
  if (dates.some(entry => backwards(entry.startDate, entry.dueDate) || backwards(entry.actualStart, entry.actualEnd))) return res.status(400).json({ error: "The end date must be on or after the start date" });
  if (phases.some(entry => !inOrder([...entry.dates, entry.dueDate]))) return res.status(400).json({ error: "The phases must start in order, before the due date" });
  const project = db.prepare("SELECT start_date, due_date FROM projects WHERE id = ?"), group = db.prepare("SELECT start_date FROM project_groups WHERE id = ?");
  if ([...dates, ...projectPhases].some(entry => !project.get(entry.projectId))) return res.status(404).json({ error: "One of the projects no longer exists" });
  if (phases.some(entry => !group.get(entry.groupId))) return res.status(404).json({ error: "One of the portfolios no longer exists" });
  if (phases.some(entry => !inOrder([(group.get(entry.groupId) as { start_date: string | null }).start_date, ...entry.dates, entry.dueDate]))) return res.status(400).json({ error: "The portfolio starts after its phases or its due date" });
  // A project's phases fit inside its plan: the one sent along, or the one it already has.
  if (projectPhases.some(({ projectId, dates: days }) => {
    const sent = dates.find(entry => entry.projectId === projectId), old = project.get(projectId) as { start_date: string | null; due_date: string | null };
    const plan = sent ? [sent.startDate, sent.dueDate] : [old.start_date, old.due_date].map(day => day?.slice(0, 10) ?? null);
    return !inOrder([plan[0], ...days, plan[1]]);
  })) return res.status(400).json({ error: "The phases must start in order, between the project's planned start and end" });
  const saveProject = db.prepare("UPDATE projects SET start_date = ?, due_date = ?, actual_start = ?, actual_end = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?");
  const savePhases = db.prepare("UPDATE project_groups SET phase1_date = ?, phase2_date = ?, phase3_date = ?, due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?");
  const saveProjectPhases = db.prepare("UPDATE projects SET phase1_date = ?, phase2_date = ?, phase3_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?");
  db.transaction(() => {
    for (const entry of dates) saveProject.run(entry.startDate, entry.dueDate, entry.actualStart, entry.actualEnd, entry.projectId);
    for (const entry of phases) savePhases.run(...entry.dates, entry.dueDate, entry.groupId);
    for (const entry of projectPhases) saveProjectPhases.run(...entry.dates, entry.projectId);
  })();
  const user = (req as unknown as AuthenticatedRequest).user;
  for (const { projectId, ...entry } of dates) audit(user, "project_dates_changed", "project", projectId, entry, req.ip);
  for (const { projectId, ...entry } of projectPhases) audit(user, "project_phases_changed", "project", projectId, entry, req.ip);
  for (const { groupId, ...entry } of phases) audit(user, "portfolio_dates_changed", "project_group", groupId, entry, req.ip);
  res.json({ ok: true });
});

const roadmapSchema = z.object({
  title: z.string().trim().min(1).max(160),
  note: z.string().trim().max(1000).default(""),
  startDate: isoDate,
  endDate: isoDate.nullable().default(null),
  state: z.enum(["planned", "in_progress", "done"]).default("planned"),
  projectId: z.number().int().positive().nullable().default(null),
  groupId: z.number().int().positive().nullable().default(null)
});

/** Checks a roadmap item; returns an error message, or null when it can be saved. */
function roadmapProblem(item: z.infer<typeof roadmapSchema>) {
  if (item.endDate && item.endDate < item.startDate) return "The end date must be on or after the start date";
  if (item.projectId && item.groupId) return "Link the item to a project or a portfolio, not both";
  if (item.projectId && !db.prepare("SELECT id FROM projects WHERE id = ?").get(item.projectId)) return "That project no longer exists";
  if (item.groupId && !db.prepare("SELECT id FROM project_groups WHERE id = ?").get(item.groupId)) return "That portfolio no longer exists";
  return null;
}
const roadmapRow = (id: number | bigint) => db.prepare(`SELECT id, title, note, start_date, end_date, state, project_id, group_id, updated_at
  FROM roadmap_items WHERE id = ?`).get(id);

monthlyReviewRouter.post("/roadmap", (req, res) => {
  const parsed = roadmapSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a title and a start date for the roadmap item" });
  const problem = roadmapProblem(parsed.data);
  if (problem) return res.status(400).json({ error: problem });
  const { title, note, startDate, endDate, state, projectId, groupId } = parsed.data;
  const authReq = req as unknown as AuthenticatedRequest;
  const id = db.prepare(`INSERT INTO roadmap_items(title, note, start_date, end_date, state, project_id, group_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(title, note, startDate, endDate, state, projectId, groupId, authReq.user.id).lastInsertRowid;
  audit(authReq.user, "roadmap_item_created", "roadmap_item", Number(id), { title, startDate, endDate }, req.ip);
  res.status(201).json(roadmapRow(id));
});

monthlyReviewRouter.patch("/roadmap/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = Number.isSafeInteger(id) && id > 0 ? db.prepare("SELECT * FROM roadmap_items WHERE id = ?").get(id) as Record<string, any> | undefined : undefined;
  if (!existing) return res.status(404).json({ error: "Roadmap item not found" });
  // Only the fields sent change, so a drag can send just the dates.
  const parsed = roadmapSchema.safeParse({ title: existing.title, note: existing.note, startDate: existing.start_date, endDate: existing.end_date,
    state: existing.state, projectId: existing.project_id, groupId: existing.group_id, ...req.body });
  if (!parsed.success) return res.status(400).json({ error: "Enter a title and a start date for the roadmap item" });
  const problem = roadmapProblem(parsed.data);
  if (problem) return res.status(400).json({ error: problem });
  const { title, note, startDate, endDate, state, projectId, groupId } = parsed.data;
  db.prepare(`UPDATE roadmap_items SET title = ?, note = ?, start_date = ?, end_date = ?, state = ?, project_id = ?, group_id = ?,
    updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(title, note, startDate, endDate, state, projectId, groupId, id);
  audit((req as unknown as AuthenticatedRequest).user, "roadmap_item_updated", "roadmap_item", id, { title, startDate, endDate, state }, req.ip);
  res.json(roadmapRow(id));
});

monthlyReviewRouter.delete("/roadmap/:id", (req, res) => {
  const id = Number(req.params.id);
  const item = Number.isSafeInteger(id) && id > 0 ? db.prepare("SELECT title FROM roadmap_items WHERE id = ?").get(id) as { title: string } | undefined : undefined;
  if (!item) return res.status(404).json({ error: "Roadmap item not found" });
  db.prepare("DELETE FROM roadmap_items WHERE id = ?").run(id);
  audit((req as unknown as AuthenticatedRequest).user, "roadmap_item_removed", "roadmap_item", id, item, req.ip);
  res.json({ ok: true });
});

const groupSchema = z.object({ name: z.string().trim().min(1).max(120), summary: z.string().trim().max(3000).default(""),
  projectIds: z.array(z.number().int().positive()).min(1).max(1000).refine(ids => new Set(ids).size === ids.length, "Choose each project once"),
  links: z.array(systemLinkSchema).max(maxSystemLinks).optional() });

monthlyReviewRouter.post("/groups", (req, res) => saveGroup(req as unknown as AuthenticatedRequest, res));
monthlyReviewRouter.patch("/groups/:id", (req, res) => saveGroup(req as unknown as AuthenticatedRequest, res, Number(req.params.id)));

function saveGroup(req: AuthenticatedRequest, res: import("express").Response, id?: number) {
  if (id !== undefined && (!Number.isSafeInteger(id) || id <= 0 || !db.prepare("SELECT id FROM project_groups WHERE id = ?").get(id))) {
    return res.status(404).json({ error: "Project group not found" });
  }
  const parsed = groupSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a group name and choose at least one project" });
  const { name, summary, projectIds } = parsed.data;
  const parsedLinks = parsed.data.links === undefined ? undefined : parseSystemLinks(parsed.data.links);
  if (parsedLinks && !parsedLinks.ok) return res.status(400).json({ error: parsedLinks.error });
  if (db.prepare("SELECT id FROM project_groups WHERE name = ? COLLATE NOCASE AND id != ?").get(name, id ?? 0)) {
    return res.status(409).json({ error: "A project group with this name already exists" });
  }
  const placeholders = projectIds.map(() => "?").join(",");
  const projects = db.prepare(`SELECT id, group_id FROM projects WHERE id IN (${placeholders})`).all(...projectIds) as { id: number; group_id: number | null }[];
  if (projects.length !== projectIds.length) return res.status(400).json({ error: "One or more selected projects no longer exist" });
  if (projects.some(project => project.group_id !== null && project.group_id !== id)) {
    return res.status(409).json({ error: "A selected project already belongs to another group. Remove it from that group first." });
  }
  const groupId = db.transaction(() => {
    const resultId = id ?? Number(db.prepare("INSERT INTO project_groups(name, summary, qr_token) VALUES (?, ?, ?)").run(name, summary, crypto.randomBytes(18).toString("base64url")).lastInsertRowid);
    if (id !== undefined) {
      db.prepare("UPDATE project_groups SET name = ?, summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(name, summary, id);
      db.prepare("UPDATE projects SET group_id = NULL WHERE group_id = ?").run(id);
    }
    db.prepare(`UPDATE projects SET group_id = ? WHERE id IN (${placeholders})`).run(resultId, ...projectIds);
    if (parsedLinks) replaceGroupLinks(resultId, parsedLinks.links);
    return resultId;
  })();
  audit(req.user, id === undefined ? "project_group_created" : "project_group_updated", "project_group", groupId, { name, projectIds, ...(parsedLinks ? { links: parsedLinks.links.length } : {}) }, req.ip);
  res.status(id === undefined ? 201 : 200).json({ id: groupId });
}

/** A portfolio's own start and due date. Its saved phases have to fit between them. */
monthlyReviewRouter.patch("/groups/:id/dates", (req, res) => {
  const parsed = z.object({ startDate: isoDate.nullable(), dueDate: isoDate.nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter real dates" });
  const { startDate, dueDate } = parsed.data, id = Number(req.params.id);
  const group = db.prepare("SELECT phase1_date, phase2_date, phase3_date FROM project_groups WHERE id = ?").get(id) as Record<string, string | null> | undefined;
  if (!group) return res.status(404).json({ error: "Portfolio not found" });
  if (backwards(startDate, dueDate)) return res.status(400).json({ error: "The due date must be on or after the start date" });
  if (!inOrder([startDate, group.phase1_date, group.phase2_date, group.phase3_date, dueDate])) return res.status(400).json({ error: "Its phases on the Roadmap fall outside these dates. Change the phases there first" });
  db.prepare("UPDATE project_groups SET start_date = ?, due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(startDate, dueDate, id);
  audit((req as unknown as AuthenticatedRequest).user, "portfolio_dates_changed", "project_group", id, { startDate, dueDate }, req.ip);
  res.json({ ok: true });
});

monthlyReviewRouter.delete("/groups/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(404).json({ error: "Project group not found" });
  const group = db.prepare("SELECT name FROM project_groups WHERE id = ?").get(id) as { name: string } | undefined;
  if (!group) return res.status(404).json({ error: "Project group not found" });
  // ON DELETE SET NULL returns every child to the individual portfolio; ON DELETE CASCADE removes the group's own system links.
  db.prepare("DELETE FROM project_groups WHERE id = ?").run(id);
  audit((req as unknown as AuthenticatedRequest).user, "project_group_removed", "project_group", id, group, req.ip);
  res.json({ ok: true });
});

monthlyReviewRouter.patch("/category", (req, res) => {
  const parsed = z.object({ kind: z.enum(["project", "request"]), id: z.number().int().positive(),
    category: z.enum(["AI", "IoT", "Software", "Automation", "Infrastructure", "Other"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid category" });
  const { kind, id, category } = parsed.data;
  const result = db.prepare(`UPDATE ${kind === "project" ? "projects" : "project_requests"} SET reporting_category = ? WHERE id = ?`).run(category, id);
  if (!result.changes) return res.status(404).json({ error: "Item not found" });
  audit((req as unknown as AuthenticatedRequest).user, "reporting_category_changed", kind, id, { category }, req.ip);
  res.json({ ok: true });
});
