import path from "node:path";
import { ownerNamesSql } from "./projectOwners.js";
import fs from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { config } from "./config.js";
import { authenticate, blockStaffOnPublicHost, requireCsrf } from "./security.js";
import { authRouter } from "./routes/auth.js";
import { publicRouter } from "./routes/public.js";
import { staffRouter } from "./routes/staff.js";
import { importRouter } from "./routes/imports.js";
import { db } from "./db.js";
import { malaysiaDate, malaysiaMonthStartUtc } from "./time.js";
import { addLiveClient, publishLiveUpdate } from "./liveUpdates.js";
import { assigneesFor, withAssignees } from "./assignees.js";
import { withTaskProgress } from "./projectTasks.js";
import { withProjectGroups } from "./projectGroups.js";
import { iotMonitor } from "./iotMonitor.js";

export const app = express();
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      "img-src": ["'self'", "data:", "blob:"],
      "connect-src": ["'self'", "https://challenges.cloudflare.com"],
      "frame-src": ["https://challenges.cloudflare.com"],
      "script-src": ["'self'", "https://challenges.cloudflare.com"]
    }
  }
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));
app.use(cookieParser());

app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method) || !req.path.startsWith("/api/")) return next();
  res.on("finish", () => {
    if (res.statusCode >= 200 && res.statusCode < 300) publishLiveUpdate();
  });
  next();
});

app.use((req, res, next) => {
  if (!config.publicHostname || req.hostname.toLowerCase() !== config.publicHostname.toLowerCase()) return next();
  if (req.path === "/") return res.redirect("/request");
  const allowed = req.path === "/" || req.path === "/request"
    || req.path === "/sugihara-grand-logo.png"
    || req.path === "/dtu-favicon.svg"
    || req.path === "/manifest.webmanifest"
    || req.path === "/sw.js"
    || req.path === "/pwa-192.png"
    || req.path === "/pwa-512.png"
    || req.path.startsWith("/p/") || req.path.startsWith("/track/") || req.path.startsWith("/showcase/")
    || req.path.startsWith("/api/public/") || req.path.startsWith("/assets/");
  if (!allowed) return res.status(404).send("Not found");
  next();
});

app.get("/api/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.use("/api/public", publicRouter);
app.use("/api/auth", blockStaffOnPublicHost, authRouter);
app.use("/api/staff", blockStaffOnPublicHost, authenticate, requireCsrf, staffRouter);
app.use("/api/staff/imports", blockStaffOnPublicHost, authenticate, requireCsrf, importRouter);

app.get("/api/wallboard/live", blockStaffOnPublicHost, (_req, res) => addLiveClient(res));
app.get("/api/wallboard/iot", blockStaffOnPublicHost, (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.json(iotMonitor.snapshot());
});

app.get("/api/wallboard", blockStaffOnPublicHost, (_req, res) => {
  const today = malaysiaDate();
  const stats = {
    activeProjects: (db.prepare("SELECT COUNT(*) AS n FROM projects WHERE status IN ('planned','in_progress','on_hold','complete_monitoring','prototype')").get() as { n: number }).n,
    openIssues: (db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE type = 'issue' AND status NOT IN ('resolved','closed')").get() as { n: number }).n,
    overdue: (db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE due_date < ? AND status NOT IN ('resolved','closed')").get(today) as { n: number }).n,
    completedMonth: (db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE status IN ('resolved','closed') AND resolved_at >= datetime(?)").get(malaysiaMonthStartUtc()) as { n: number }).n
  };
  const projects = withTaskProgress(db.prepare(`
    SELECT p.id, p.project_no, p.name, p.status, p.priority, p.progress, p.due_date,
      p.current_update, p.progress_updated_at, ${ownerNamesSql("u")} AS owner_name,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    WHERE p.status IN ('planned','in_progress','on_hold','complete_monitoring','prototype','completed')
    ORDER BY CASE p.status
        WHEN 'in_progress' THEN 0 WHEN 'on_hold' THEN 1 WHEN 'planned' THEN 2
        WHEN 'complete_monitoring' THEN 3 WHEN 'prototype' THEN 4 WHEN 'completed' THEN 5 ELSE 6 END,
      p.progress DESC,
      CASE p.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      CASE WHEN p.status = 'completed' THEN p.updated_at END DESC, p.due_date
  `).all() as Array<{ id: number }>);
  const tickets = withAssignees(db.prepare(`
    SELECT w.id, w.ticket_no, w.title, w.type, w.completion_mode, w.status, w.priority, w.due_date, p.name AS project_name, u.name AS assignee_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id LEFT JOIN users u ON u.id = w.assignee_id
    WHERE w.status NOT IN ('resolved','closed')
    ORDER BY CASE WHEN w.due_date < ? THEN 0 ELSE 1 END,
      CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, w.due_date
  `).all(today) as Array<{ id: number }>);
  res.json({ stats, projects: withProjectGroups(projects, true), tickets, generatedAt: new Date().toISOString() });
});

app.get("/api/wallboard/work/:id", blockStaffOnPublicHost, (req, res) => {
  const item = db.prepare(`SELECT w.id, w.ticket_no, w.title, w.description, w.type, w.completion_mode,
    w.status, w.priority, w.due_date, w.created_at, w.resolved_at, p.name AS project_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id
    WHERE w.id = ? AND w.type = 'task' AND w.status NOT IN ('resolved','closed')`).get(req.params.id) as Record<string, unknown> | undefined;
  if (!item) return res.status(404).json({ error: "Work item not found" });
  const submissions = db.prepare(`SELECT id, author_name, body, created_at FROM comments
    WHERE work_item_id = ? AND is_completion = 1 ORDER BY created_at, id`).all(req.params.id) as Array<{ id: number }>;
  const attachments = db.prepare(`SELECT a.id, a.comment_id, a.original_name, a.mime_type, a.size
    FROM attachments a JOIN comments c ON c.id = a.comment_id
    WHERE c.work_item_id = ? AND c.is_completion = 1 ORDER BY a.id`).all(req.params.id);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ item: { ...item, assignees: assigneesFor(Number(req.params.id)) }, submissions, attachments });
});

app.get("/api/wallboard/completion-files/:id", blockStaffOnPublicHost, (req, res) => {
  const file = db.prepare(`SELECT a.stored_name, a.original_name, a.mime_type FROM attachments a
    JOIN comments c ON c.id = a.comment_id JOIN work_items w ON w.id = c.work_item_id
    WHERE a.id = ? AND c.is_completion = 1 AND w.type = 'task' AND w.status NOT IN ('resolved','closed')`).get(req.params.id) as {
      stored_name: string; original_name: string; mime_type: string;
    } | undefined;
  if (!file) return res.status(404).end();
  if (!["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(file.mime_type))
    return res.download(path.resolve(config.dataDir, "uploads", file.stored_name), file.original_name);
  res.setHeader("Content-Type", file.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, no-store");
  res.sendFile(path.resolve(config.dataDir, "uploads", file.stored_name));
});

app.get("/api/wallboard/progress-images/:id", blockStaffOnPublicHost, (req, res) => {
  const image = db.prepare("SELECT stored_name, mime_type FROM project_update_images WHERE id = ?").get(req.params.id) as {
    stored_name: string;
    mime_type: string;
  } | undefined;
  if (!image) return res.status(404).end();
  res.setHeader("Content-Type", image.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(path.resolve(config.dataDir, "uploads", image.stored_name));
});

const dist = path.join(config.root, "dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { maxAge: config.isProduction ? "1d" : 0 }));
  app.get("/{*path}", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(dist, "index.html"));
  });
}

app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(error);
  if ("code" in error && error.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "Each attachment must be 5 MB or smaller" });
  res.status(500).json({ error: config.isProduction ? "Unexpected server error" : error.message });
});
