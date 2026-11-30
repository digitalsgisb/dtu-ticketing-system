import { Router } from "express";
import { z } from "zod";
import { db } from "./db.js";
import { audit, cleanText } from "./services.js";
import { malaysiaDate } from "./time.js";
import type { AuthenticatedRequest } from "./types.js";

/** How the system ran, from best to worst. The order is the severity rank. */
export const logSeverities = ["stable", "minor", "issue", "down"] as const;
export type LogSeverity = typeof logSeverities[number];

const stripDays = 14;
const backdateDays = 7;
const severityRank = `CASE severity WHEN 'down' THEN 3 WHEN 'issue' THEN 2 WHEN 'minor' THEN 1 ELSE 0 END`;

type LogRow = {
  id: number; project_id: number; log_date: string; severity: LogSeverity; summary: string; action_taken: string;
  resolved: number; resolved_at: string | null; resolved_by_name: string | null; author_user_id: number | null; author_name: string; created_at: string;
};

function serialize(row: LogRow) {
  return { ...row, resolved: Boolean(row.resolved) };
}

/** The last `stripDays` Malaysia dates, oldest first, each with its worst reported severity. */
function dayStrip(projectId: number) {
  const from = malaysiaDate(-(stripDays - 1));
  const rows = db.prepare(`
    SELECT log_date, MAX(${severityRank}) AS rank, COUNT(*) AS count
    FROM dtu_logs WHERE project_id = ? AND log_date >= ? GROUP BY log_date
  `).all(projectId, from) as Array<{ log_date: string; rank: number; count: number }>;
  const byDate = new Map(rows.map(row => [row.log_date, row]));
  return Array.from({ length: stripDays }, (_, index) => {
    const date = malaysiaDate(index - (stripDays - 1));
    const row = byDate.get(date);
    return { date, severity: row ? logSeverities[row.rank] : null, count: row?.count ?? 0 };
  });
}

/** What the log says since the project's last progress update, so the update can be written from it. */
export function logSinceLastUpdate(projectId: number) {
  const project = db.prepare("SELECT progress_updated_at FROM projects WHERE id = ?").get(projectId) as { progress_updated_at: string | null } | undefined;
  const since = project?.progress_updated_at ?? null;
  const rows = (since
    ? db.prepare("SELECT * FROM dtu_logs WHERE project_id = ? AND created_at > ? ORDER BY log_date, created_at").all(projectId, since)
    : db.prepare("SELECT * FROM dtu_logs WHERE project_id = ? AND log_date >= ? ORDER BY log_date, created_at").all(projectId, malaysiaDate(-29))) as LogRow[];
  const counts = Object.fromEntries(logSeverities.map(severity => [severity, rows.filter(row => row.severity === severity).length])) as Record<LogSeverity, number>;
  return {
    since,
    total: rows.length,
    days: new Set(rows.map(row => row.log_date)).size,
    ...counts,
    open: rows.filter(row => !row.resolved).length,
    highlights: rows.filter(row => row.severity !== "stable").slice(-5).map(serialize)
  };
}

export function projectLog(projectId: number) {
  const entries = db.prepare(`
    SELECT * FROM dtu_logs WHERE project_id = ? AND log_date >= ?
    ORDER BY log_date DESC, created_at DESC, id DESC LIMIT 80
  `).all(projectId, malaysiaDate(-29)) as LogRow[];
  const open = db.prepare(`
    SELECT * FROM dtu_logs WHERE project_id = ? AND resolved = 0
    ORDER BY ${severityRank} DESC, log_date DESC, id DESC
  `).all(projectId) as LogRow[];
  return {
    today: malaysiaDate(),
    earliestDate: malaysiaDate(-backdateDays),
    days: dayStrip(projectId),
    entries: entries.map(serialize),
    open: open.map(serialize),
    sinceLastUpdate: logSinceLastUpdate(projectId)
  };
}

const createSchema = z.object({
  severity: z.enum(logSeverities),
  summary: z.string().trim().max(1000).optional().default(""),
  actionTaken: z.string().trim().max(1000).optional().default(""),
  resolved: z.boolean().optional(),
  logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
});

export const dtuLogRouter = Router();

dtuLogRouter.get("/projects/:id/logs", (req, res) => {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(req.params.id) as { id: number } | undefined;
  if (!project) return res.status(404).json({ error: "Project not found" });
  res.json(projectLog(project.id));
});

dtuLogRouter.post("/projects/:id/logs", (req, res) => {
  const authReq = req as unknown as AuthenticatedRequest;
  const project = db.prepare("SELECT id, status FROM projects WHERE id = ?").get(req.params.id) as { id: number; status: string } | undefined;
  if (!project) return res.status(404).json({ error: "Project not found" });
  if (project.status === "cancelled") return res.status(409).json({ error: "Cancelled projects no longer take log entries" });
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose how the system ran and keep notes under 1000 characters" });
  const { severity } = parsed.data;
  const summary = cleanText(parsed.data.summary, 1000);
  const actionTaken = cleanText(parsed.data.actionTaken, 1000);
  if (severity !== "stable" && summary.length < 3) return res.status(400).json({ error: "Say what happened in at least 3 characters" });
  const logDate = parsed.data.logDate ?? malaysiaDate();
  if (logDate > malaysiaDate() || logDate < malaysiaDate(-backdateDays)) {
    return res.status(400).json({ error: `Log dates can go back up to ${backdateDays} days and cannot be in the future` });
  }
  const resolved = severity === "stable" ? true : parsed.data.resolved ?? severity === "minor";
  const result = db.prepare(`
    INSERT INTO dtu_logs(project_id, log_date, severity, summary, action_taken, resolved, resolved_at, resolved_by_name, author_user_id, author_name)
    VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? THEN CURRENT_TIMESTAMP END, CASE WHEN ? THEN ? END, ?, ?)
  `).run(project.id, logDate, severity, summary, actionTaken, resolved ? 1 : 0, resolved ? 1 : 0, resolved ? 1 : 0, authReq.user.name, authReq.user.id, authReq.user.name);
  const id = Number(result.lastInsertRowid);
  audit(authReq.user, "dtu_log_created", "project", project.id, { logId: id, severity, logDate, resolved }, req.ip);
  const entry = db.prepare("SELECT * FROM dtu_logs WHERE id = ?").get(id) as LogRow;
  res.status(201).json({ entry: serialize(entry) });
});

dtuLogRouter.patch("/logs/:id", (req, res) => {
  const authReq = req as unknown as AuthenticatedRequest;
  const parsed = z.object({ resolved: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Say whether the entry is resolved" });
  const entry = db.prepare("SELECT * FROM dtu_logs WHERE id = ?").get(req.params.id) as LogRow | undefined;
  if (!entry) return res.status(404).json({ error: "Log entry not found" });
  if (entry.severity === "stable") return res.status(400).json({ error: "Stable entries have nothing to resolve" });
  const resolved = parsed.data.resolved;
  db.prepare(`
    UPDATE dtu_logs SET resolved = ?, resolved_at = CASE WHEN ? THEN CURRENT_TIMESTAMP END,
      resolved_by_name = CASE WHEN ? THEN ? END, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(resolved ? 1 : 0, resolved ? 1 : 0, resolved ? 1 : 0, authReq.user.name, entry.id);
  audit(authReq.user, resolved ? "dtu_log_resolved" : "dtu_log_reopened", "project", entry.project_id, { logId: entry.id }, req.ip);
  res.json({ entry: serialize(db.prepare("SELECT * FROM dtu_logs WHERE id = ?").get(entry.id) as LogRow) });
});

dtuLogRouter.delete("/logs/:id", (req, res) => {
  const authReq = req as unknown as AuthenticatedRequest;
  const entry = db.prepare("SELECT * FROM dtu_logs WHERE id = ?").get(req.params.id) as LogRow | undefined;
  if (!entry) return res.status(404).json({ error: "Log entry not found" });
  if (entry.author_user_id !== authReq.user.id && authReq.user.role !== "admin") {
    return res.status(403).json({ error: "Only the person who wrote this entry can remove it" });
  }
  db.prepare("DELETE FROM dtu_logs WHERE id = ?").run(entry.id);
  audit(authReq.user, "dtu_log_deleted", "project", entry.project_id, { logId: entry.id, severity: entry.severity, logDate: entry.log_date }, req.ip);
  res.json({ ok: true });
});
