import { Router } from "express";
import { z } from "zod";
import { db } from "./db.js";
import { audit } from "./services.js";
import type { AuthenticatedRequest } from "./types.js";

const itemColumns = "id, kind, need, project_id, owner_name, due_date, month, resolved_month";
const itemRow = (id: number | bigint) => db.prepare(`SELECT ${itemColumns} FROM attention_items WHERE id = ?`).get(id);
type Highlight = { text: string; projectId: number | null };

/**
 * What people wrote for a month's Needs attention tab and banner. The flags themselves are worked out in the browser.
 * An issue or decision shows from the month it was added until the month it was solved. A project's note carries
 * forward until someone changes it. Highlights are null until someone edits them, and suggestions are shown instead.
 */
export function attentionReport(month: string) {
  const saved = db.prepare("SELECT kind, items FROM monthly_highlights WHERE month = ?").all(month) as { kind: "wins" | "concerns"; items: string }[];
  const highlights = (kind: string): Highlight[] | null => { const row = saved.find(item => item.kind === kind); return row ? JSON.parse(row.items) : null; };
  return {
    attention: db.prepare(`SELECT ${itemColumns} FROM attention_items WHERE month <= @month AND (resolved_month IS NULL OR resolved_month > @month)
      ORDER BY due_date IS NULL, due_date, id`).all({ month }),
    attentionNotes: db.prepare(`SELECT project_id, need, owner_name, due_date FROM (
        SELECT n.*, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY month DESC) AS position FROM attention_notes n WHERE month <= ?
      ) WHERE position = 1 AND (need != '' OR owner_name != '' OR due_date IS NOT NULL)`).all(month),
    highlights: { wins: highlights("wins"), concerns: highlights("concerns") }
  };
}

export const monthlyAttentionRouter = Router();
const id = z.coerce.number().int().positive();
const monthText = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => { const day = new Date(`${value}T00:00:00Z`); return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value); });
const user = (req: unknown) => (req as AuthenticatedRequest).user;
const projectExists = (projectId: number) => Boolean(db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId));
const written = { ownerName: z.string().trim().max(120).default(""), dueDate: date.nullable().default(null), month: monthText };

const itemSchema = z.object({ ...written, kind: z.enum(["issue", "decision"]), need: z.string().trim().min(1).max(300), projectId: z.number().int().positive().nullable().default(null) });
const itemError = "Say what you need, and check the date";

monthlyAttentionRouter.post("/attention", (req, res) => {
  const parsed = itemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: itemError });
  const { kind, need, projectId, ownerName, dueDate, month } = parsed.data;
  if (projectId && !projectExists(projectId)) return res.status(400).json({ error: "That project no longer exists" });
  const added = db.prepare(`INSERT INTO attention_items(kind, need, project_id, owner_name, due_date, month, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(kind, need, projectId, ownerName, dueDate, month, user(req).id).lastInsertRowid;
  audit(user(req), "attention_item_created", "attention_item", Number(added), { kind, need }, req.ip);
  res.status(201).json(itemRow(added));
});

monthlyAttentionRouter.patch("/attention/:id", (req, res) => {
  const target = id.safeParse(req.params.id);
  const existing = target.success ? itemRow(target.data) as Record<string, any> | undefined : undefined;
  if (!target.success || !existing) return res.status(404).json({ error: "This item was already removed" });
  // Only the fields sent change; the month it was first raised never does.
  const parsed = itemSchema.extend({ resolvedMonth: monthText.nullable() }).safeParse({ kind: existing.kind, need: existing.need, projectId: existing.project_id,
    ownerName: existing.owner_name, dueDate: existing.due_date, resolvedMonth: existing.resolved_month, ...req.body, month: existing.month });
  if (!parsed.success) return res.status(400).json({ error: itemError });
  const { kind, need, projectId, ownerName, dueDate, resolvedMonth } = parsed.data;
  if (projectId && projectId !== existing.project_id && !projectExists(projectId)) return res.status(400).json({ error: "That project no longer exists" });
  db.prepare(`UPDATE attention_items SET kind = ?, need = ?, project_id = ?, owner_name = ?, due_date = ?, resolved_month = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(kind, need, projectId, ownerName, dueDate, resolvedMonth, target.data);
  audit(user(req), "attention_item_updated", "attention_item", target.data, { kind, need, resolvedMonth }, req.ip);
  res.json(itemRow(target.data));
});

monthlyAttentionRouter.delete("/attention/:id", (req, res) => {
  const target = id.safeParse(req.params.id);
  const existing = target.success ? itemRow(target.data) as { kind: string; need: string } | undefined : undefined;
  if (!target.success || !existing) return res.status(404).json({ error: "This item was already removed" });
  db.prepare("DELETE FROM attention_items WHERE id = ?").run(target.data);
  audit(user(req), "attention_item_removed", "attention_item", target.data, { kind: existing.kind, need: existing.need }, req.ip);
  res.json({ ok: true });
});

/** What a flagged project needs. Saving it empty clears it from that month on. */
monthlyAttentionRouter.put("/attention/projects/:id", (req, res) => {
  const target = id.safeParse(req.params.id);
  const parsed = z.object({ ...written, need: z.string().trim().max(300).default("") }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Keep the need under 300 characters, and check the date" });
  if (!target.success || !projectExists(target.data)) return res.status(404).json({ error: "Project not found" });
  const { need, ownerName, dueDate, month } = parsed.data;
  db.prepare(`INSERT INTO attention_notes(project_id, month, need, owner_name, due_date, updated_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, month) DO UPDATE SET need = excluded.need, owner_name = excluded.owner_name, due_date = excluded.due_date,
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`).run(target.data, month, need, ownerName, dueDate, user(req).id);
  audit(user(req), "attention_note_changed", "project", target.data, { need, month }, req.ip);
  res.json({ ok: true });
});

/** A month's wins or concerns; null goes back to the suggestions, and a list left out stays as it is. */
monthlyAttentionRouter.put("/highlights", (req, res) => {
  const list = z.array(z.object({ text: z.string().trim().min(1).max(160), projectId: z.number().int().positive().nullable().default(null) })).max(3).nullable().optional();
  const parsed = z.object({ month: monthText, wins: list, concerns: list }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Keep up to 3 wins and 3 concerns, each under 160 characters" });
  const { month, ...lists } = parsed.data;
  db.transaction(() => {
    for (const kind of ["wins", "concerns"] as const) {
      const items = lists[kind];
      if (items === null) db.prepare("DELETE FROM monthly_highlights WHERE month = ? AND kind = ?").run(month, kind);
      else if (items) db.prepare(`INSERT INTO monthly_highlights(month, kind, items, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(month, kind) DO UPDATE SET items = excluded.items, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`).run(month, kind, JSON.stringify(items), user(req).id);
    }
  })();
  audit(user(req), "monthly_highlights_changed", "monthly_review", null, { month }, req.ip);
  res.json(attentionReport(month).highlights);
});
