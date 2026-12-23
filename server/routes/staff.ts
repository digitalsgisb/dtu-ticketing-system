import crypto from "node:crypto";
import { areDepartments, departmentIdFor, departmentName, setUsedBy, usedBy } from "../departments.js";
import { ownerNamesSql, projectOwners, setProjectOwners, validOwners, leadStaff, ownersSchema } from "../projectOwners.js";
import fs from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import QRCode from "qrcode";
import argon2 from "argon2";
import { z } from "zod";
import { config, paths } from "../config.js";
import { db, nextIdentifier } from "../db.js";
import { detectedImageMimeType, randomToken, requireRole, storageAvailable, tokenHash, uploadExtension, validProposalUpload, validUpload } from "../security.js";
import { audit, cleanText, notify, sendMail, sendMailSafely, sendProjectHandoverEmail, sendSubmissionUpdateEmail, sendTrackingEmail, verifyMailTransport } from "../services.js";
import { normalizePublicBaseUrl, publicBaseForRequest } from "../publicLinks.js";
import type { AuthenticatedRequest } from "../types.js";
import { malaysiaDate } from "../time.js";
import { addLiveClient } from "../liveUpdates.js";
import { assigneesFor, reconcileTaskStatus, replaceAssignees, taskAssigneeProgress, validAssignees, withAssignees } from "../assignees.js";
import { pushConfigured, pushSubscriptionCount, sendTestPush } from "../push.js";
import { withTaskProgress } from "../projectTasks.js";
import { groupLinksFor, withProjectGroups, projectGroupMembers } from "../projectGroups.js";
import { monthlyReviewRouter } from "../monthlyReview.js";
import { dtuLogRouter } from "../dtuLogs.js";
import { systemMonitorRouter } from "../systemMonitor.js";
import { maxSystemLinks as maxProjectLinks, parseSystemLinks as parseProjectLinks, systemLinkSchema as projectLinkSchema, normalizeSystemUrl as normalizeProjectUrl, type SystemLinkInput as ProjectLinkInput } from "../systemLinks.js";

export const staffRouter = Router();
staffRouter.use("/monthly-review", monthlyReviewRouter);
staffRouter.use(dtuLogRouter);
staffRouter.use("/system-monitor", systemMonitorRouter);
staffRouter.get("/live", (_req, res) => addLiveClient(res));
staffRouter.get("/push/config", (_req, res) => res.json({ publicKey: pushConfigured ? config.vapid.publicKey : null }));
staffRouter.post("/push/subscriptions", (req, res) => {
  if (!pushConfigured) return res.status(503).json({ error: "Phone push is not configured" });
  const parsed = z.object({ endpoint: z.string().url().max(2048), keys: z.object({ p256dh: z.string().min(20).max(255), auth: z.string().min(10).max(255) }) }).safeParse(req.body);
  if (!parsed.success || !parsed.data.endpoint.startsWith("https://")) return res.status(400).json({ error: "Invalid push subscription" });
  db.prepare(`INSERT INTO push_subscriptions(endpoint, user_id, p256dh, auth) VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(parsed.data.endpoint, (req as AuthenticatedRequest).user.id, parsed.data.keys.p256dh, parsed.data.keys.auth);
  res.json({ ok: true });
});
staffRouter.delete("/push/subscriptions", (req, res) => {
  const parsed = z.object({ endpoint: z.string().url() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid push subscription" });
  db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(parsed.data.endpoint, (req as AuthenticatedRequest).user.id);
  res.json({ ok: true });
});
async function testPushForSignedInUser(req: Request, res: Response) {
  const authReq = req as AuthenticatedRequest;
  if (!pushConfigured) return res.status(503).json({ error: "Phone push is not configured. Add VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT to the server environment." });
  if (!pushSubscriptionCount(authReq.user.id)) return res.status(409).json({ error: "No device is registered for your account. On your phone, open Notifications and enable background alerts, then try again." });
  const result = await sendTestPush(authReq.user.id);
  audit(authReq.user, "push_test_sent", "system", null, { attempted: result.attempted, accepted: result.accepted, failed: result.failed }, req.ip);
  if (!result.accepted) {
    const reason = result.expired === result.attempted
      ? "The registered device subscriptions have expired. Re-enable background alerts on your phone."
      : result.failureCodes.some(code => code === 401 || code === 403)
        ? "The push service rejected the server credentials. Check the VAPID settings."
        : `The push service did not accept the test${result.failureCodes.length ? ` (HTTP ${result.failureCodes.join(", ")})` : ""}. Check the server logs and phone subscription.`;
    return res.status(502).json({ error: reason, ...result });
  }
  res.json(result);
}
staffRouter.post("/push/test", testPushForSignedInUser);
staffRouter.patch("/profile", (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.union([z.string().trim().email(), z.null()])
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid name and email address" });
  db.prepare("UPDATE users SET name = ?, email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(parsed.data.name, parsed.data.email, authReq.user.id);
  audit(authReq.user, "profile_updated", "user", authReq.user.id, { emailChanged: parsed.data.email !== authReq.user.email }, req.ip);
  res.json({ ok: true });
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 3 } });
const progressUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 4 } });
const showcaseUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });
const storyImageSlots = new Set(["overview", "challenge", "solution"]);
const galleryUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 8 } });
const statuses = ["new", "triaged", "assigned", "in_progress", "waiting", "resolved", "closed"] as const;
const priorities = ["low", "medium", "high", "critical"] as const;
const projectStatuses = ["planned", "in_progress", "on_hold", "complete_monitoring", "prototype", "completed", "cancelled"] as const;
const activeProjectStatuses = ["planned", "in_progress", "on_hold", "complete_monitoring", "prototype"] as const;
const mutableProjectStatuses = ["planned", "in_progress", "on_hold", "complete_monitoring", "prototype", "completed"] as const;
const completeLikeProjectStatuses = new Set<string>(["complete_monitoring", "prototype", "completed"]);
const staffPassword = z.string().min(12).max(200).regex(/[A-Z]/).regex(/[a-z]/).regex(/[^A-Za-z]/);

function normalizeImageUploads(files: Express.Multer.File[]) {
  for (const file of files) {
    const detectedMimeType = detectedImageMimeType(file.buffer);
    if (!detectedMimeType) return false;
    file.mimetype = detectedMimeType;
  }
  return true;
}


type RequestEmailRecipient = {
  id: number;
  request_no: string;
  title: string;
  requester_name: string;
  requester_email: string;
  public_origin: string | null;
  status: string;
};

type ProjectEmailRecipient = RequestEmailRecipient & {
  project_no: string;
  project_name: string;
  project_status: string;
  project_progress: number;
  project_due_date: string | null;
};

function freshTrackingUrl(request: RequestEmailRecipient) {
  if (!config.smtp.host) return undefined;
  const base = normalizePublicBaseUrl(request.public_origin || config.publicBaseUrl, !config.isProduction);
  if (!base) return undefined;
  const token = randomToken();
  db.prepare("INSERT INTO public_tracking_tokens(token_hash, project_request_id) VALUES (?, ?)")
    .run(tokenHash(token), request.id);
  return `${base}/track/${token}`;
}

function projectEmailRecipient(projectId: number) {
  return db.prepare(`
    SELECT pr.id, pr.request_no, pr.title, pr.requester_name, pr.requester_email, pr.public_origin, pr.status,
      p.project_no, p.name AS project_name, p.status AS project_status, p.progress AS project_progress,
      p.due_date AS project_due_date
    FROM projects p JOIN project_requests pr ON pr.id = p.source_request_id
    WHERE p.id = ?
  `).get(projectId) as ProjectEmailRecipient | undefined;
}

function emailProjectRequester(projectId: number, input: {
  headline: string;
  message: string;
  status?: string;
  progress?: number | null;
  nextAction?: string | null;
  note?: string | null;
}) {
  const recipient = projectEmailRecipient(projectId);
  if (!recipient) return;
  void sendSubmissionUpdateEmail(recipient.requester_email, {
    requesterName: recipient.requester_name,
    referenceNo: recipient.request_no,
    title: recipient.title,
    projectNo: recipient.project_no,
    status: input.status ?? recipient.project_status,
    progress: input.progress === undefined ? recipient.project_progress : input.progress,
    trackingUrl: freshTrackingUrl(recipient),
    ...input
  });
}


function projectLinks(projectId: number | string) {
  return db.prepare(`
    SELECT id, title, url, sort_order FROM project_links
    WHERE project_id = ? ORDER BY sort_order, id
  `).all(projectId);
}

function replaceProjectLinks(projectId: number, links: ProjectLinkInput[]) {
  db.prepare("DELETE FROM project_links WHERE project_id = ?").run(projectId);
  links.forEach((link, index) => {
    db.prepare(`
      INSERT INTO project_links(project_id, title, url, sort_order)
      VALUES (?, ?, ?, ?)
    `).run(projectId, link.title, link.url, index);
  });
}

function showcaseSettings() {
  return db.prepare("SELECT * FROM showcase_settings WHERE id = 1").get() as {
    token: string; enabled: number; title: string; intro: string; pc_eyebrow: string; show_pdf_export: number;
  };
}

staffRouter.get("/showcase", requireRole("admin", "lead"), async (_req, res) => {
  const settings = showcaseSettings();
  const projects = db.prepare(`
    SELECT p.id, p.project_no, p.name, p.description, p.department_name, p.status,
      COALESCE(sp.visible, 0) AS visible, COALESCE(sp.sort_order, 0) AS sort_order,
      sp.title_override, sp.summary_override, COALESCE(sp.category, '') AS category, sp.detail_overview,
      sp.story_eyebrow, sp.story_title, sp.overview_label, sp.challenge_label, sp.solution_label, sp.functions_label, sp.problem_statement,
      sp.solution_description, sp.features_text, sp.impact_statement, sp.contribution,
      sp.technologies_text, COALESCE(sp.image_mode, 'latest') AS image_mode,
      CASE WHEN sp.custom_image_stored_name IS NOT NULL THEN 1 ELSE 0 END AS has_custom_image,
      (SELECT COUNT(*) FROM showcase_project_gallery spg WHERE spg.project_id = p.id) AS gallery_count,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id
    FROM projects p LEFT JOIN showcase_projects sp ON sp.project_id = p.id
    WHERE p.status != 'cancelled'
    ORDER BY COALESCE(sp.sort_order, 9999), p.name
  `).all();
  const url = `${config.showcaseBaseUrl.replace(/\/$/, "")}/showcase/${settings.token}`;
  const dataUrl = await QRCode.toDataURL(url, {
    width: 720,
    margin: 2,
    errorCorrectionLevel: "H",
    color: { dark: "#071827", light: "#ffffff" }
  });
  res.json({ settings, projects, url, dataUrl });
});

staffRouter.patch("/showcase", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    enabled: z.boolean().optional(),
    title: z.string().trim().min(3).max(120).optional(),
    intro: z.string().trim().min(3).max(500).optional(),
    pcEyebrow: z.string().trim().max(80).optional(),
    showPdfExport: z.boolean().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the showcase details" });
  const current = showcaseSettings();
  db.prepare(`
    UPDATE showcase_settings SET enabled = ?, title = ?, intro = ?, pc_eyebrow = ?, show_pdf_export = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
  `).run(
    parsed.data.enabled === undefined ? current.enabled : parsed.data.enabled ? 1 : 0,
    parsed.data.title ?? current.title,
    parsed.data.intro ?? current.intro,
    parsed.data.pcEyebrow ?? current.pc_eyebrow,
    parsed.data.showPdfExport === undefined ? current.show_pdf_export : parsed.data.showPdfExport ? 1 : 0,
    authReq.user.id
  );
  audit(authReq.user, "showcase_updated", "showcase", 1, parsed.data, req.ip);
  res.json({ ok: true });
});

staffRouter.patch("/showcase/order", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    projectIds: z.array(z.number().int().positive()).min(1).max(500)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid showcase order" });
  if (new Set(parsed.data.projectIds).size !== parsed.data.projectIds.length) return res.status(400).json({ error: "Invalid showcase order" });
  const placeholders = parsed.data.projectIds.map(() => "?").join(",");
  const existing = db.prepare(`
    SELECT COUNT(*) AS count FROM projects WHERE status != 'cancelled' AND id IN (${placeholders})
  `).get(...parsed.data.projectIds) as { count: number };
  if (existing.count !== parsed.data.projectIds.length) {
    return res.status(400).json({ error: "One or more showcase projects no longer exist" });
  }
  db.transaction(() => {
    const update = db.prepare(`
      INSERT INTO showcase_projects(project_id, sort_order) VALUES (?, ?)
      ON CONFLICT(project_id) DO UPDATE SET sort_order = excluded.sort_order, updated_at = CURRENT_TIMESTAMP
    `);
    parsed.data.projectIds.forEach((projectId, index) => update.run(projectId, index));
  })();
  audit(authReq.user, "showcase_reordered", "showcase", 1, { projectIds: parsed.data.projectIds }, req.ip);
  res.json({ ok: true });
});

staffRouter.patch("/showcase/projects/:id", requireRole("admin", "lead"), showcaseUpload.single("image"), async (req, res, next) => {
  let storedName = "";
  try {
    const authReq = req as AuthenticatedRequest;
    const project = db.prepare("SELECT id FROM projects WHERE id = ? AND status != 'cancelled'").get(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const parsed = z.object({
      visible: z.preprocess(value => value === true || value === "true", z.boolean()),
      sortOrder: z.coerce.number().int().min(0).max(999),
      title: z.string().trim().max(120).optional().default(""),
      category: z.string().trim().max(80).optional().default(""),
      summary: z.string().trim().max(800).optional().default(""),
      overview: z.string().trim().max(4000).optional().default(""),
      storyEyebrow: z.string().trim().max(100).optional().default(""),
      storyTitle: z.string().trim().max(120).optional().default(""),
      overviewLabel: z.string().trim().max(80).optional().default(""),
      challengeLabel: z.string().trim().max(80).optional().default(""),
      solutionLabel: z.string().trim().max(80).optional().default(""),
      functionsLabel: z.string().trim().max(80).optional().default(""),
      problem: z.string().trim().max(3000).optional().default(""),
      solution: z.string().trim().max(4000).optional().default(""),
      features: z.string().trim().max(4000).optional().default(""),
      impact: z.string().trim().max(3000).optional().default(""),
      contribution: z.string().trim().max(2000).optional().default(""),
      technologies: z.string().trim().max(1200).optional().default(""),
      imageMode: z.enum(["latest", "custom", "none"])
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Check this showcase card" });
    const file = req.file;
    if (file && !normalizeImageUploads([file])) {
      return res.status(400).json({ error: "Cover photos must be valid JPG, PNG, or WebP images" });
    }
    if (file && !(await storageAvailable(file.size))) return res.status(507).json({ error: "Storage capacity is too low for this cover photo" });
    const existing = db.prepare("SELECT custom_image_stored_name FROM showcase_projects WHERE project_id = ?").get(req.params.id) as {
      custom_image_stored_name: string | null;
    } | undefined;
    if (parsed.data.imageMode === "custom" && !file && !existing?.custom_image_stored_name) {
      return res.status(400).json({ error: "Choose a custom cover photo first" });
    }
    if (file) {
      const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : ".webp";
      storedName = `${crypto.randomUUID()}${ext}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
    }
    db.prepare(`
      INSERT INTO showcase_projects(
        project_id, visible, sort_order, title_override, summary_override, category, image_mode,
        custom_image_name, custom_image_stored_name, custom_image_mime_type, custom_image_size,
        detail_overview, story_eyebrow, story_title, overview_label, challenge_label, solution_label, functions_label,
        problem_statement, solution_description, features_text,
        impact_statement, contribution, technologies_text
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        visible = excluded.visible,
        sort_order = excluded.sort_order,
        title_override = excluded.title_override,
        summary_override = excluded.summary_override,
        category = excluded.category,
        image_mode = excluded.image_mode,
        custom_image_name = COALESCE(excluded.custom_image_name, showcase_projects.custom_image_name),
        custom_image_stored_name = COALESCE(excluded.custom_image_stored_name, showcase_projects.custom_image_stored_name),
        custom_image_mime_type = COALESCE(excluded.custom_image_mime_type, showcase_projects.custom_image_mime_type),
        custom_image_size = COALESCE(excluded.custom_image_size, showcase_projects.custom_image_size),
        detail_overview = excluded.detail_overview,
        story_eyebrow = excluded.story_eyebrow,
        story_title = excluded.story_title,
        overview_label = excluded.overview_label,
        challenge_label = excluded.challenge_label,
        solution_label = excluded.solution_label,
        functions_label = excluded.functions_label,
        problem_statement = excluded.problem_statement,
        solution_description = excluded.solution_description,
        features_text = excluded.features_text,
        impact_statement = excluded.impact_statement,
        contribution = excluded.contribution,
        technologies_text = excluded.technologies_text,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      req.params.id, parsed.data.visible ? 1 : 0, parsed.data.sortOrder,
      cleanText(parsed.data.title, 120) || null, cleanText(parsed.data.summary, 800) || null,
      cleanText(parsed.data.category, 80), file ? "custom" : parsed.data.imageMode,
      file ? cleanText(file.originalname, 255) : null, storedName || null, file?.mimetype ?? null, file?.size ?? null,
      cleanText(parsed.data.overview, 4000) || null,
      cleanText(parsed.data.storyEyebrow, 100) || null, cleanText(parsed.data.storyTitle, 120) || null,
      cleanText(parsed.data.overviewLabel, 80) || null, cleanText(parsed.data.challengeLabel, 80) || null,
      cleanText(parsed.data.solutionLabel, 80) || null, cleanText(parsed.data.functionsLabel, 80) || null,
      cleanText(parsed.data.problem, 3000) || null,
      cleanText(parsed.data.solution, 4000) || null, cleanText(parsed.data.features, 4000) || null,
      cleanText(parsed.data.impact, 3000) || null, cleanText(parsed.data.contribution, 2000) || null,
      cleanText(parsed.data.technologies, 1200) || null
    );
    if (storedName && existing?.custom_image_stored_name) {
      await fs.promises.rm(path.join(paths.uploads, existing.custom_image_stored_name), { force: true });
    }
    audit(authReq.user, "showcase_project_updated", "project", Number(req.params.id), {
      visible: parsed.data.visible, sortOrder: parsed.data.sortOrder, imageMode: file ? "custom" : parsed.data.imageMode
    }, req.ip);
    res.json({ ok: true });
  } catch (error) {
    if (storedName) await fs.promises.rm(path.join(paths.uploads, storedName), { force: true });
    next(error);
  }
});

staffRouter.get("/showcase/projects/:id/story-images", requireRole("admin", "lead"), (req, res) => {
  const images = db.prepare("SELECT slot, original_name, stored_name FROM showcase_story_images WHERE project_id = ?")
    .all(req.params.id) as { slot: string; original_name: string; stored_name: string }[];
  res.setHeader("Cache-Control", "no-store");
  res.json({ images: Object.fromEntries(images.map(image => [image.slot, {
    name: image.original_name,
    url: `/api/staff/showcase/projects/${req.params.id}/story-images/${image.slot}/image?v=${encodeURIComponent(image.stored_name)}`
  }])) });
});

staffRouter.post("/showcase/projects/:id/story-images/:slot", requireRole("admin", "lead"), showcaseUpload.single("image"), async (req, res, next) => {
  let storedName = "";
  try {
    if (!storyImageSlots.has(String(req.params.slot))) return res.status(400).json({ error: "Choose a valid case study card" });
    const project = db.prepare("SELECT id FROM projects WHERE id = ? AND status != 'cancelled'").get(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const file = req.file;
    if (!file || !normalizeImageUploads([file])) return res.status(400).json({ error: "Choose a valid JPG, PNG, or WebP image" });
    if (!(await storageAvailable(file.size))) return res.status(507).json({ error: "Storage capacity is too low for this image" });
    const existing = db.prepare("SELECT stored_name FROM showcase_story_images WHERE project_id = ? AND slot = ?")
      .get(req.params.id, req.params.slot) as { stored_name: string } | undefined;
    const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : ".webp";
    storedName = `${crypto.randomUUID()}${ext}`;
    await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
    db.prepare("INSERT OR IGNORE INTO showcase_projects(project_id) VALUES (?)").run(req.params.id);
    db.prepare(`
      INSERT INTO showcase_story_images(project_id, slot, original_name, stored_name, mime_type)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, slot) DO UPDATE SET
        original_name = excluded.original_name, stored_name = excluded.stored_name,
        mime_type = excluded.mime_type, updated_at = CURRENT_TIMESTAMP
    `).run(req.params.id, req.params.slot, cleanText(file.originalname, 255), storedName, file.mimetype);
    storedName = "";
    if (existing) await fs.promises.rm(path.join(paths.uploads, existing.stored_name), { force: true }).catch(() => {});
    audit((req as AuthenticatedRequest).user, "showcase_story_image_updated", "project", Number(req.params.id), { slot: req.params.slot }, req.ip);
    res.status(201).json({ ok: true });
  } catch (error) {
    if (storedName) await fs.promises.rm(path.join(paths.uploads, storedName), { force: true });
    next(error);
  }
});

staffRouter.delete("/showcase/projects/:id/story-images/:slot", requireRole("admin", "lead"), async (req, res, next) => {
  try {
    if (!storyImageSlots.has(String(req.params.slot))) return res.status(400).json({ error: "Choose a valid case study card" });
    const existing = db.prepare("SELECT stored_name FROM showcase_story_images WHERE project_id = ? AND slot = ?")
      .get(req.params.id, req.params.slot) as { stored_name: string } | undefined;
    if (!existing) return res.status(404).json({ error: "Card image not found" });
    db.prepare("DELETE FROM showcase_story_images WHERE project_id = ? AND slot = ?").run(req.params.id, req.params.slot);
    await fs.promises.rm(path.join(paths.uploads, existing.stored_name), { force: true }).catch(() => {});
    audit((req as AuthenticatedRequest).user, "showcase_story_image_removed", "project", Number(req.params.id), { slot: req.params.slot }, req.ip);
    res.json({ ok: true });
  } catch (error) { next(error); }
});

staffRouter.get("/showcase/projects/:id/story-images/:slot/image", requireRole("admin", "lead"), (req, res) => {
  if (!storyImageSlots.has(String(req.params.slot))) return res.status(404).end();
  const image = db.prepare("SELECT stored_name, mime_type FROM showcase_story_images WHERE project_id = ? AND slot = ?")
    .get(req.params.id, req.params.slot) as { stored_name: string; mime_type: string } | undefined;
  if (!image) return res.status(404).end();
  res.setHeader("Content-Type", image.mime_type);
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.resolve(paths.uploads, image.stored_name));
});

staffRouter.get("/showcase/projects/:id/gallery", requireRole("admin", "lead"), (req, res) => {
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND status != 'cancelled'").get(req.params.id);
  if (!project) return res.status(404).json({ error: "Project not found" });
  const gallery = db.prepare(`
    SELECT spg.id, spg.source_image_id, spg.custom_image_name, spg.caption, spg.sort_order,
      COALESCE(spg.custom_image_name, pui.original_name) AS original_name
    FROM showcase_project_gallery spg
    LEFT JOIN project_update_images pui ON pui.id = spg.source_image_id
    WHERE spg.project_id = ? ORDER BY spg.sort_order, spg.id
  `).all(req.params.id).map((item: any) => ({
    ...item,
    imageUrl: `/api/staff/showcase/gallery/${item.id}/image`
  }));
  const progressImages = db.prepare(`
    SELECT pui.id, pui.original_name, pui.created_at,
      (SELECT spg.id FROM showcase_project_gallery spg
       WHERE spg.project_id = pu.project_id AND spg.source_image_id = pui.id) AS gallery_id
    FROM project_update_images pui
    JOIN project_updates pu ON pu.id = pui.project_update_id
    WHERE pu.project_id = ? ORDER BY pui.created_at DESC, pui.id DESC
  `).all(req.params.id).map((image: any) => ({
    ...image,
    imageUrl: `/api/staff/projects/progress-images/${image.id}`
  }));
  res.json({ gallery, progressImages, maximum: 12 });
});

staffRouter.post("/showcase/projects/:id/gallery/progress", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    sourceImageId: z.number().int().positive(),
    caption: z.string().trim().max(180).optional().default("")
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a valid progress image" });
  const source = db.prepare(`
    SELECT pui.id, pui.original_name FROM project_update_images pui
    JOIN project_updates pu ON pu.id = pui.project_update_id
    WHERE pui.id = ? AND pu.project_id = ?
  `).get(parsed.data.sourceImageId, req.params.id) as { id: number; original_name: string } | undefined;
  if (!source) return res.status(404).json({ error: "Progress image not found" });
  const count = (db.prepare("SELECT COUNT(*) AS count FROM showcase_project_gallery WHERE project_id = ?").get(req.params.id) as { count: number }).count;
  if (count >= 12) return res.status(400).json({ error: "A portfolio can contain up to 12 gallery images" });
  const sortOrder = (db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM showcase_project_gallery WHERE project_id = ?").get(req.params.id) as { value: number }).value;
  try {
    const result = db.prepare(`
      INSERT INTO showcase_project_gallery(project_id, source_image_id, caption, sort_order)
      VALUES (?, ?, ?, ?)
    `).run(req.params.id, source.id, cleanText(parsed.data.caption || source.original_name.replace(/\.[^.]+$/, ""), 180), sortOrder);
    audit(authReq.user, "showcase_gallery_image_added", "project", Number(req.params.id), { sourceImageId: source.id }, req.ip);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch {
    res.status(409).json({ error: "This progress image is already in the portfolio gallery" });
  }
});

staffRouter.post("/showcase/projects/:id/gallery/upload", requireRole("admin", "lead"), galleryUpload.array("images", 8), async (req, res, next) => {
  const storedNames: string[] = [];
  try {
    const authReq = req as AuthenticatedRequest;
    const project = db.prepare("SELECT id FROM projects WHERE id = ? AND status != 'cancelled'").get(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!files.length) return res.status(400).json({ error: "Choose at least one gallery image" });
    const count = (db.prepare("SELECT COUNT(*) AS count FROM showcase_project_gallery WHERE project_id = ?").get(req.params.id) as { count: number }).count;
    if (count + files.length > 12) return res.status(400).json({ error: "A portfolio can contain up to 12 gallery images" });
    if (!normalizeImageUploads(files)) {
      return res.status(400).json({ error: "Gallery images must be valid JPG, PNG, or WebP files" });
    }
    if (!(await storageAvailable(files.reduce((total, file) => total + file.size, 0)))) {
      return res.status(507).json({ error: "Storage capacity is too low for these gallery images" });
    }
    for (const file of files) {
      const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : ".webp";
      const storedName = `${crypto.randomUUID()}${ext}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
      storedNames.push(storedName);
    }
    const firstOrder = (db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM showcase_project_gallery WHERE project_id = ?").get(req.params.id) as { value: number }).value;
    const ids = db.transaction(() => files.map((file, index) => Number(db.prepare(`
      INSERT INTO showcase_project_gallery(
        project_id, custom_image_name, custom_image_stored_name, custom_image_mime_type,
        custom_image_size, caption, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.params.id, cleanText(file.originalname, 255), storedNames[index], file.mimetype, file.size,
      cleanText(file.originalname.replace(/\.[^.]+$/, ""), 180), firstOrder + index
    ).lastInsertRowid)))();
    audit(authReq.user, "showcase_gallery_images_uploaded", "project", Number(req.params.id), { count: files.length }, req.ip);
    res.status(201).json({ ids });
  } catch (error) {
    await Promise.all(storedNames.map(name => fs.promises.rm(path.join(paths.uploads, name), { force: true })));
    next(error);
  }
});

staffRouter.patch("/showcase/gallery/:galleryId", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({ caption: z.string().trim().max(180) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Caption must be 180 characters or fewer" });
  const item = db.prepare("SELECT id, project_id FROM showcase_project_gallery WHERE id = ?").get(req.params.galleryId) as { id: number; project_id: number } | undefined;
  if (!item) return res.status(404).json({ error: "Gallery image not found" });
  db.prepare("UPDATE showcase_project_gallery SET caption = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(cleanText(parsed.data.caption, 180), item.id);
  audit(authReq.user, "showcase_gallery_caption_updated", "project", item.project_id, { galleryId: item.id }, req.ip);
  res.json({ ok: true });
});

staffRouter.delete("/showcase/gallery/:galleryId", requireRole("admin", "lead"), async (req, res, next) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const item = db.prepare("SELECT id, project_id, custom_image_stored_name FROM showcase_project_gallery WHERE id = ?").get(req.params.galleryId) as {
      id: number; project_id: number; custom_image_stored_name: string | null;
    } | undefined;
    if (!item) return res.status(404).json({ error: "Gallery image not found" });
    db.prepare("DELETE FROM showcase_project_gallery WHERE id = ?").run(item.id);
    if (item.custom_image_stored_name) await fs.promises.rm(path.join(paths.uploads, item.custom_image_stored_name), { force: true });
    audit(authReq.user, "showcase_gallery_image_removed", "project", item.project_id, { galleryId: item.id }, req.ip);
    res.json({ ok: true });
  } catch (error) { next(error); }
});

staffRouter.get("/showcase/gallery/:galleryId/image", requireRole("admin", "lead"), (req, res) => {
  const item = db.prepare(`
    SELECT COALESCE(spg.custom_image_stored_name, pui.stored_name) AS stored_name,
      COALESCE(spg.custom_image_mime_type, pui.mime_type) AS mime_type
    FROM showcase_project_gallery spg
    LEFT JOIN project_update_images pui ON pui.id = spg.source_image_id
    WHERE spg.id = ?
  `).get(req.params.galleryId) as { stored_name: string | null; mime_type: string | null } | undefined;
  if (!item?.stored_name || !item.mime_type) return res.status(404).end();
  res.setHeader("Content-Type", item.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.sendFile(path.resolve(paths.uploads, item.stored_name));
});

staffRouter.get("/showcase/projects/:id/image", requireRole("admin", "lead"), (req, res) => {
  const item = db.prepare(`
    SELECT image_mode, custom_image_stored_name, custom_image_mime_type FROM showcase_projects WHERE project_id = ?
  `).get(req.params.id) as {
    image_mode: "latest" | "custom" | "none";
    custom_image_stored_name: string | null;
    custom_image_mime_type: string | null;
  } | undefined;
  if (!item || item.image_mode === "none") return res.status(404).end();
  let image: { stored_name: string; mime_type: string } | undefined;
  if (item.image_mode === "custom" && item.custom_image_stored_name && item.custom_image_mime_type) {
    image = { stored_name: item.custom_image_stored_name, mime_type: item.custom_image_mime_type };
  } else {
    image = db.prepare(`
      SELECT pui.stored_name, pui.mime_type FROM project_update_images pui
      JOIN project_updates pu ON pu.id = pui.project_update_id
      WHERE pu.project_id = ? ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1
    `).get(req.params.id) as { stored_name: string; mime_type: string } | undefined;
  }
  if (!image) return res.status(404).end();
  res.setHeader("Content-Type", image.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.sendFile(path.resolve(paths.uploads, image.stored_name));
});

staffRouter.get("/dashboard", (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const today = malaysiaDate();
  const stats = {
    activeProjects: (db.prepare("SELECT COUNT(*) AS n FROM projects WHERE status IN ('planned','in_progress','on_hold','complete_monitoring','prototype')").get() as { n: number }).n,
    openIssues: (db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE type = 'issue' AND status NOT IN ('resolved','closed')").get() as { n: number }).n,
    overdue: (db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE due_date < ? AND status NOT IN ('resolved','closed')").get(today) as { n: number }).n,
    untriaged: (db.prepare("SELECT COUNT(*) AS n FROM project_requests WHERE status IN ('submitted','triage')").get() as { n: number }).n,
    personalOpen: (db.prepare("SELECT COUNT(*) AS n FROM work_items w JOIN work_item_assignees a ON a.work_item_id = w.id WHERE a.user_id = ? AND a.completed_at IS NULL AND w.status NOT IN ('resolved','closed')").get(user.id) as { n: number }).n,
    personalOverdue: (db.prepare("SELECT COUNT(*) AS n FROM work_items w JOIN work_item_assignees a ON a.work_item_id = w.id WHERE a.user_id = ? AND a.completed_at IS NULL AND w.due_date < ? AND w.status NOT IN ('resolved','closed')").get(user.id, today) as { n: number }).n,
    ownedProjects: (db.prepare("SELECT COUNT(*) AS n FROM projects p JOIN project_owners po ON po.project_id = p.id WHERE po.user_id = ? AND p.status NOT IN ('completed','cancelled')").get(user.id) as { n: number }).n,
    unreadNotifications: (db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(user.id) as { n: number }).n
  };
  const myWork = db.prepare(`
    SELECT w.*, p.name AS project_name, u.name AS assignee_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id LEFT JOIN users u ON u.id = w.assignee_id
    WHERE EXISTS (SELECT 1 FROM work_item_assignees a WHERE a.work_item_id = w.id AND a.user_id = ? AND a.completed_at IS NULL) AND w.status NOT IN ('resolved','closed')
    ORDER BY CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, w.due_date
    LIMIT 8
  `).all(user.id);
  const upcoming = db.prepare(`
    SELECT w.id, w.ticket_no, w.title, w.status, w.priority, w.due_date, p.name AS project_name, u.name AS assignee_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id LEFT JOIN users u ON u.id = w.assignee_id
    WHERE w.due_date IS NOT NULL AND w.status NOT IN ('resolved','closed')
    ORDER BY w.due_date LIMIT 8
  `).all();
  const myUpcoming = db.prepare(`
    SELECT w.id, w.ticket_no, w.title, w.status, w.priority, w.due_date, p.name AS project_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id
    WHERE EXISTS (SELECT 1 FROM work_item_assignees a WHERE a.work_item_id = w.id AND a.user_id = ? AND a.completed_at IS NULL) AND w.due_date IS NOT NULL AND w.status NOT IN ('resolved','closed')
    ORDER BY w.due_date LIMIT 8
  `).all(user.id);
  const workload = db.prepare(`
    SELECT u.id, u.name, COUNT(w.id) AS count
    FROM users u LEFT JOIN work_item_assignees a ON a.user_id = u.id AND a.completed_at IS NULL LEFT JOIN work_items w ON w.id = a.work_item_id AND w.status NOT IN ('resolved','closed')
    WHERE u.active = 1 GROUP BY u.id ORDER BY count DESC, u.name
  `).all();
  const activity = db.prepare("SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 10").all();
  res.json({ stats, myWork: withAssignees(myWork as Array<{ id: number }>), upcoming: withAssignees(upcoming as Array<{ id: number }>), myUpcoming: withAssignees(myUpcoming as Array<{ id: number }>), workload, activity });
});

staffRouter.get("/projects", (_req, res) => {
  // Each card opens its own system, so the list carries every project's links in one query.
  const links = db.prepare("SELECT id, project_id, title, url FROM project_links ORDER BY sort_order, id").all() as Array<{ id: number; project_id: number; title: string; url: string }>;
  const linksByProject = new Map<number, Array<{ id: number; title: string; url: string }>>();
  for (const { project_id: projectId, ...link } of links) linksByProject.set(projectId, [...(linksByProject.get(projectId) ?? []), link]);
  // A project's team: its owner plus everyone assigned to any of its work items.
  const teamRows = db.prepare(`
    SELECT po.project_id, u.id, u.name, 1 AS is_owner FROM project_owners po JOIN users u ON u.id = po.user_id
    UNION
    SELECT w.project_id, u.id, u.name, 0 AS is_owner FROM work_item_assignees a
      JOIN work_items w ON w.id = a.work_item_id JOIN users u ON u.id = a.user_id
      WHERE w.project_id IS NOT NULL
  `).all() as Array<{ project_id: number; id: number; name: string; is_owner: number }>;
  // An owner without an account goes by their name.
  const namedOwners = db.prepare("SELECT project_id, name AS id, name, 1 AS is_owner FROM project_owner_names").all() as Array<{ project_id: number; id: string; name: string; is_owner: number }>;
  const teamByProject = new Map<number, Map<number | string, { id: number | string; name: string; owner: boolean }>>();
  for (const row of [...teamRows, ...namedOwners]) {
    const team = teamByProject.get(row.project_id) ?? new Map();
    const existing = team.get(row.id);
    team.set(row.id, { id: row.id, name: row.name, owner: Boolean(existing?.owner || row.is_owner) });
    teamByProject.set(row.project_id, team);
  }
  const teamFor = (projectId: number) => [...(teamByProject.get(projectId)?.values() ?? [])]
    .sort((left, right) => Number(right.owner) - Number(left.owner) || left.name.localeCompare(right.name));
  res.json(withProjectGroups(withTaskProgress(db.prepare(`
    SELECT p.*, ${ownerNamesSql("u")} AS owner_name,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id,
      COUNT(w.id) AS work_count,
      SUM(CASE WHEN w.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS open_count
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id LEFT JOIN work_items w ON w.project_id = p.id
    GROUP BY p.id ORDER BY p.updated_at DESC
  `).all() as Array<{ id: number }>).map(project => ({ ...project, links: linksByProject.get(project.id) ?? [], team: teamFor(project.id) }))));
});

staffRouter.get("/project-links", (_req, res) => {
  const rows = db.prepare(`
    SELECT p.id AS project_id, p.project_no, p.name AS project_name,
      p.department_name, p.status, p.progress, p.updated_at AS project_updated_at,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id,
      pl.id, pl.title, pl.url, pl.sort_order
    FROM project_links pl
    JOIN projects p ON p.id = pl.project_id
    ORDER BY p.project_no COLLATE NOCASE, pl.sort_order, pl.id
  `).all() as Array<Record<string, unknown>>;

  const projects = new Map<number, Record<string, unknown> & { links: Record<string, unknown>[] }>();
  for (const row of rows) {
    const projectId = Number(row.project_id);
    if (!projects.has(projectId)) {
      projects.set(projectId, {
        id: projectId,
        project_no: row.project_no,
        name: row.project_name,
        department_name: row.department_name,
        status: row.status,
        progress: row.progress,
        updated_at: row.project_updated_at,
        latest_image_id: row.latest_image_id,
        links: []
      });
    }
    projects.get(projectId)!.links.push({
      id: row.id,
      title: row.title,
      url: row.url,
      sort_order: row.sort_order
    });
  }

  const groupRows = db.prepare(`SELECT g.id, g.name, g.summary, (SELECT COUNT(*) FROM projects p WHERE p.group_id = g.id) AS total
    FROM project_groups g WHERE EXISTS (SELECT 1 FROM project_group_links gl WHERE gl.group_id = g.id)
    ORDER BY g.name COLLATE NOCASE, g.id`).all() as Array<{ id: number; name: string; summary: string; total: number }>;
  const groupLinks = groupLinksFor(groupRows.map(group => group.id));
  const groups = groupRows.map(group => ({ ...group, links: groupLinks.get(group.id) ?? [] }));
  res.json({
    projects: withProjectGroups([...projects.values()].map(project => ({ ...project, id: Number(project.id) }))),
    groups,
    linkCount: rows.length + groups.reduce((total, group) => total + group.links.length, 0)
  });
});

/** The department picked from the list, or the one a typed name means. Null when the choice is not valid. */
function chosenDepartment({ departmentId, departmentName: typed, usedBy = [] }: { departmentId?: number | null; departmentName?: string; usedBy?: number[] }) {
  if (!areDepartments(usedBy)) return null;
  if (departmentId) { const name = departmentName(departmentId); return name ? { id: departmentId, name } : null; }
  return typed ? { id: departmentIdFor(typed), name: cleanText(typed, 150) } : null;
}

staffRouter.post("/projects", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    name: z.string().trim().min(3).max(200),
    description: z.string().max(5000).default(""),
    departmentName: z.string().trim().min(2).max(150).optional(),
    departmentId: z.number().int().positive().nullable().optional(),
    usedBy: z.array(z.number().int().positive()).max(50).optional(),
    ownerId: z.number().int().positive().nullable().optional(),
    ownerIds: z.array(z.number().int().positive()).max(20).optional(),
    owners: ownersSchema.optional(),
    status: z.enum(projectStatuses).default("planned"),
    priority: z.enum(priorities).default("medium"),
    startDate: z.string().nullable().optional(),
    dueDate: z.string().nullable().optional(),
    links: z.array(projectLinkSchema).max(maxProjectLinks).optional(),
    groupId: z.number().int().positive().nullable().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid project data", details: parsed.error.flatten() });
  const parsedLinks = parseProjectLinks(parsed.data.links);
  if (!parsedLinks.ok) return res.status(400).json({ error: parsedLinks.error });
  const owners = validOwners(parsed.data.owners ?? parsed.data.ownerIds ?? (parsed.data.ownerId ? [parsed.data.ownerId] : []));
  if (!owners) return res.status(400).json({ error: "One of the chosen owners is not a staff account" });
  const department = chosenDepartment(parsed.data);
  if (!department) return res.status(400).json({ error: "Choose a department from the list" });
  const groupId = parsed.data.groupId ?? null;
  if (groupId && !db.prepare("SELECT id FROM project_groups WHERE id = ?").get(groupId)) return res.status(400).json({ error: "That portfolio no longer exists" });
  const projectNo = nextIdentifier("PRJ");
  const id = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO projects(project_no, name, description, department_name, department_id, owner_id, status, priority, start_date, due_date, qr_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(projectNo, cleanText(parsed.data.name, 200), cleanText(parsed.data.description), department.name, department.id,
      leadStaff(owners), parsed.data.status, parsed.data.priority, parsed.data.startDate || null, parsed.data.dueDate || null, crypto.randomBytes(18).toString("base64url"));
    const projectId = Number(result.lastInsertRowid);
    setProjectOwners(projectId, owners);
    if (parsed.data.usedBy) setUsedBy(projectId, parsed.data.usedBy);
    if (groupId) db.prepare("UPDATE projects SET group_id = ? WHERE id = ?").run(groupId, projectId);
    replaceProjectLinks(projectId, parsedLinks.links);
    return projectId;
  })();
  audit(authReq.user, "project_created", "project", id, { projectNo, owners, ...(groupId ? { groupId } : {}) }, req.ip);
  res.status(201).json({ id, projectNo });
});

staffRouter.get("/projects/:id", (req, res) => {
  const project = db.prepare(`
    SELECT p.*, ${ownerNamesSql("u")} AS owner_name, updater.name AS progress_updated_by_name,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id
    FROM projects p
    LEFT JOIN users u ON u.id = p.owner_id
    LEFT JOIN users updater ON updater.id = p.progress_updated_by
    WHERE p.id = ?
  `).get(req.params.id);
  if (!project) return res.status(404).json({ error: "Project not found" });
  const workItems = withAssignees(db.prepare(`
    SELECT w.*, u.name AS assignee_name FROM work_items w LEFT JOIN users u ON u.id = w.assignee_id
    WHERE w.project_id = ? ORDER BY w.updated_at DESC
  `).all(req.params.id) as Array<{ id: number }>);
  const updates = db.prepare(`
    SELECT pu.*, COUNT(pui.id) AS image_count
    FROM project_updates pu
    LEFT JOIN project_update_images pui ON pui.project_update_id = pu.id
    WHERE pu.project_id = ?
    GROUP BY pu.id
    ORDER BY pu.created_at DESC, pu.id DESC
  `).all(req.params.id) as any[];
  const images = db.prepare(`
    SELECT pui.id, pui.project_update_id, pui.original_name, pui.mime_type, pui.size, pui.created_at
    FROM project_update_images pui
    JOIN project_updates pu ON pu.id = pui.project_update_id
    WHERE pu.project_id = ?
    ORDER BY pui.created_at DESC, pui.id DESC
  `).all(req.params.id);
  const navigationProjects = db.prepare(`
    SELECT id, project_no, name FROM projects
    ORDER BY updated_at DESC, id DESC
  `).all();
  res.json({
    project: { ...withProjectGroups(withTaskProgress([project as { id: number }]))[0], owners: projectOwners(String(req.params.id)), used_by: usedBy(String(req.params.id)) },
    groupProjects: projectGroupMembers(String(req.params.id)),
    links: projectLinks(String(req.params.id)),
    workItems,
    updates: updates.map(update => ({ ...update, images: images.filter((image: any) => image.project_update_id === update.id) })),
    navigationProjects: withProjectGroups(navigationProjects as Array<{ id: number }>)
  });
});

staffRouter.patch("/projects/:id/progress", progressUpload.array("images", 4), async (req, res, next) => {
  const storedNames: string[] = [];
  try {
    const authReq = req as unknown as AuthenticatedRequest;
    const existing = db.prepare("SELECT id, status, progress FROM projects WHERE id = ?").get(req.params.id) as {
      id: number;
      status: string;
      progress: number;
    } | undefined;
    if (!existing) return res.status(404).json({ error: "Project not found" });
    const parsed = z.object({
      status: z.enum(mutableProjectStatuses).optional(),
      progress: z.coerce.number().int().min(0).max(100).optional(),
      currentUpdate: z.string().trim().min(3).max(1000),
      nextAction: z.string().trim().max(1000).optional().default("")
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Add a progress update between 3 and 1000 characters" });
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!normalizeImageUploads(files)) {
      return res.status(400).json({ error: "Progress photos must be valid JPG, PNG, or WebP images" });
    }
    if (!(await storageAvailable(files.reduce((total, file) => total + file.size, 0)))) {
      return res.status(507).json({ error: "Storage capacity is too low for these progress photos" });
    }
    const status = parsed.data.status ?? existing.status;
    const progress = completeLikeProjectStatuses.has(status) ? 100 : (parsed.data.progress ?? existing.progress);
    const body = cleanText(parsed.data.currentUpdate, 1000);
    const nextAction = cleanText(parsed.data.nextAction, 1000);
    for (const file of files) {
      const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : ".webp";
      const storedName = `${crypto.randomUUID()}${ext}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
      storedNames.push(storedName);
    }
    const updateId = db.transaction(() => {
      db.prepare(`
        UPDATE projects SET status = ?, progress = ?, current_update = ?, next_action = ?,
          progress_updated_at = CURRENT_TIMESTAMP, progress_updated_by = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(status, progress, body, nextAction, authReq.user.id, existing.id);
      const result = db.prepare(`
        INSERT INTO project_updates(project_id, author_user_id, author_name, body, next_action, status, progress)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(existing.id, authReq.user.id, authReq.user.name, body, nextAction, status, progress);
      const id = Number(result.lastInsertRowid);
      files.forEach((file, index) => {
        db.prepare(`
          INSERT INTO project_update_images(project_update_id, original_name, stored_name, mime_type, size)
          VALUES (?, ?, ?, ?, ?)
        `).run(id, cleanText(file.originalname, 255), storedNames[index], file.mimetype, file.size);
      });
      return id;
    })();
    audit(authReq.user, "project_progress_updated", "project", existing.id, {
      updateId,
      status,
      progress,
      currentUpdate: parsed.data.currentUpdate,
      nextAction: parsed.data.nextAction,
      images: files.length
    }, req.ip);
    emailProjectRequester(existing.id, {
      headline: "Your project has a new progress update",
      message: body,
      status,
      progress,
      nextAction
    });
    res.json({ ok: true, id: updateId });
  } catch (error) {
    await Promise.all(storedNames.map(name => fs.promises.rm(path.join(paths.uploads, name), { force: true })));
    next(error);
  }
});

staffRouter.get("/projects/progress-images/:id", (req, res) => {
  const image = db.prepare("SELECT stored_name, original_name, mime_type FROM project_update_images WHERE id = ?").get(req.params.id) as {
    stored_name: string; original_name: string; mime_type: string;
  } | undefined;
  if (!image) return res.status(404).end();
  res.setHeader("Content-Type", image.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(path.resolve(paths.uploads, image.stored_name));
});

staffRouter.get("/briefing", requireRole("admin", "lead"), async (_req, res) => {
  const projects = (db.prepare(`
    SELECT p.*, ${ownerNamesSql("owner")} AS owner_name, updater.name AS progress_updated_by_name,
      (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id AND w.status NOT IN ('resolved','closed')) AS open_work_count,
      (SELECT COUNT(*) FROM project_updates pu WHERE pu.project_id = p.id) AS update_count,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id
    FROM projects p
    LEFT JOIN users owner ON owner.id = p.owner_id
    LEFT JOIN users updater ON updater.id = p.progress_updated_by
    WHERE p.status != 'cancelled'
    ORDER BY CASE p.status WHEN 'in_progress' THEN 0 WHEN 'complete_monitoring' THEN 1 WHEN 'on_hold' THEN 2 WHEN 'planned' THEN 3 ELSE 4 END,
      CASE p.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      p.updated_at DESC
  `).all() as any[]).map(project => ({ ...project, links: projectLinks(project.id) }));
  const projectsWithTaskProgress = withProjectGroups(withTaskProgress(projects));
  const storage = await fs.promises.statfs(paths.uploads);
  const imageStats = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM project_update_images").get() as { count: number; bytes: number };
  res.json({
    projects: projectsWithTaskProgress,
    stats: {
      total: projects.length,
      active: projects.filter((project: any) => activeProjectStatuses.includes(project.status)).length,
      inProgress: projects.filter((project: any) => project.status === "in_progress").length,
      monitoring: projects.filter((project: any) => project.status === "complete_monitoring").length,
      onHold: projects.filter((project: any) => project.status === "on_hold").length,
      completed: projects.filter((project: any) => project.status === "completed").length,
      imageCount: imageStats.count,
      imageBytes: imageStats.bytes,
      freeBytes: Number(storage.bavail) * Number(storage.bsize)
    }
  });
});

staffRouter.get("/briefing/projects/:id", requireRole("admin", "lead"), (req, res) => {
  const project = db.prepare(`
    SELECT p.*, ${ownerNamesSql("owner")} AS owner_name, updater.name AS progress_updated_by_name,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id
    FROM projects p
    LEFT JOIN users owner ON owner.id = p.owner_id
    LEFT JOIN users updater ON updater.id = p.progress_updated_by
    WHERE p.id = ?
  `).get(req.params.id);
  if (!project) return res.status(404).json({ error: "Project not found" });
  const updates = db.prepare(`
    SELECT pu.*, COUNT(pui.id) AS image_count
    FROM project_updates pu
    LEFT JOIN project_update_images pui ON pui.project_update_id = pu.id
    WHERE pu.project_id = ?
    GROUP BY pu.id
    ORDER BY pu.created_at DESC, pu.id DESC
  `).all(req.params.id) as any[];
  const images = db.prepare(`
    SELECT pui.id, pui.project_update_id, pui.original_name, pui.mime_type, pui.size, pui.created_at
    FROM project_update_images pui
    JOIN project_updates pu ON pu.id = pui.project_update_id
    WHERE pu.project_id = ?
    ORDER BY pui.created_at DESC, pui.id DESC
  `).all(req.params.id);
  const workItems = withAssignees(db.prepare(`
    SELECT w.id, w.ticket_no, w.title, w.type, w.status, w.priority, w.due_date, u.name AS assignee_name
    FROM work_items w LEFT JOIN users u ON u.id = w.assignee_id
    WHERE w.project_id = ?
    ORDER BY CASE WHEN w.status IN ('resolved','closed') THEN 1 ELSE 0 END,
      CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      w.due_date
  `).all(req.params.id) as Array<{ id: number }>);
  const navigationProjects = db.prepare(`
    SELECT id, project_no, name FROM projects WHERE status != 'cancelled'
    ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'complete_monitoring' THEN 1 WHEN 'on_hold' THEN 2 WHEN 'planned' THEN 3 ELSE 4 END,
      CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      updated_at DESC
  `).all();
  res.json({
    project: withProjectGroups(withTaskProgress([project as { id: number }]))[0],
    groupProjects: projectGroupMembers(String(req.params.id)),
    updates: updates.map(update => ({ ...update, images: images.filter((image: any) => image.project_update_id === update.id) })),
    links: projectLinks(String(req.params.id)),
    workItems,
    navigationProjects: withProjectGroups(navigationProjects as Array<{ id: number }>)
  });
});

staffRouter.post("/briefing/projects/:id/updates", requireRole("admin", "lead"), progressUpload.array("images", 4), async (req, res, next) => {
  const storedNames: string[] = [];
  try {
    const authReq = req as unknown as AuthenticatedRequest;
    const project = db.prepare("SELECT id, status, progress FROM projects WHERE id = ?").get(req.params.id) as {
      id: number; status: typeof projectStatuses[number]; progress: number;
    } | undefined;
    if (!project) return res.status(404).json({ error: "Project not found" });
    const parsed = z.object({
      currentUpdate: z.string().trim().min(3).max(3000),
      nextAction: z.string().trim().max(1000).optional().default(""),
      status: z.enum(projectStatuses),
      progress: z.coerce.number().int().min(0).max(100)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Check the progress update details" });
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!normalizeImageUploads(files)) {
      return res.status(400).json({ error: "Progress photos must be valid JPG, PNG, or WebP images" });
    }
    if (!(await storageAvailable(files.reduce((total, file) => total + file.size, 0)))) {
      return res.status(507).json({ error: "Storage capacity is too low for these progress photos" });
    }
    const status = parsed.data.status;
    const progress = completeLikeProjectStatuses.has(status) ? 100 : parsed.data.progress;
    const body = cleanText(parsed.data.currentUpdate, 3000);
    const nextAction = cleanText(parsed.data.nextAction, 1000);
    for (const file of files) {
      const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : ".webp";
      const storedName = `${crypto.randomUUID()}${ext}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
      storedNames.push(storedName);
    }
    const updateId = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO project_updates(project_id, author_user_id, author_name, body, next_action, status, progress)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(project.id, authReq.user.id, authReq.user.name, body, nextAction, status, progress);
      const id = Number(result.lastInsertRowid);
      files.forEach((file, index) => {
        db.prepare(`
          INSERT INTO project_update_images(project_update_id, original_name, stored_name, mime_type, size)
          VALUES (?, ?, ?, ?, ?)
        `).run(id, cleanText(file.originalname, 255), storedNames[index], file.mimetype, file.size);
      });
      db.prepare(`
        UPDATE projects SET status = ?, progress = ?, current_update = ?, next_action = ?,
          progress_updated_at = CURRENT_TIMESTAMP, progress_updated_by = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(status, progress, body, nextAction, authReq.user.id, project.id);
      return id;
    })();
    audit(authReq.user, "briefing_update_created", "project", project.id, { updateId, status, progress, images: files.length }, req.ip);
    emailProjectRequester(project.id, {
      headline: "Your project has a new progress update",
      message: body,
      status,
      progress,
      nextAction
    });
    res.status(201).json({ id: updateId });
  } catch (error) {
    await Promise.all(storedNames.map(name => fs.promises.rm(path.join(paths.uploads, name), { force: true })));
    next(error);
  }
});

staffRouter.get("/briefing/images/:id", requireRole("admin", "lead"), (req, res) => {
  const image = db.prepare("SELECT stored_name, original_name, mime_type FROM project_update_images WHERE id = ?").get(req.params.id) as {
    stored_name: string; original_name: string; mime_type: string;
  } | undefined;
  if (!image) return res.status(404).end();
  res.setHeader("Content-Type", image.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(path.resolve(paths.uploads, image.stored_name));
});

staffRouter.patch("/projects/:id", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as unknown as AuthenticatedRequest;
  const existing = db.prepare("SELECT * FROM projects WHERE id = ?").get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) return res.status(404).json({ error: "Project not found" });
  const parsed = z.object({
    name: z.string().trim().min(3).max(200).optional(),
    description: z.string().max(5000).optional(),
    departmentName: z.string().trim().min(2).max(150).optional(),
    departmentId: z.number().int().positive().nullable().optional(),
    usedBy: z.array(z.number().int().positive()).max(50).optional(),
    ownerId: z.number().int().positive().nullable().optional(),
    ownerIds: z.array(z.number().int().positive()).max(20).optional(),
    owners: ownersSchema.optional(),
    status: z.enum(projectStatuses).optional(),
    priority: z.enum(priorities).optional(),
    startDate: z.string().nullable().optional(),
    dueDate: z.string().nullable().optional(),
    progress: z.number().int().min(0).max(100).optional(),
    links: z.array(projectLinkSchema).max(maxProjectLinks).optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid project data" });
  const parsedLinks = parsed.data.links === undefined ? undefined : parseProjectLinks(parsed.data.links);
  if (parsedLinks && !parsedLinks.ok) return res.status(400).json({ error: parsedLinks.error });
  const d = parsed.data;
  const chosenOwners = d.owners ?? d.ownerIds ?? (d.ownerId === undefined ? undefined : d.ownerId ? [d.ownerId] : []);
  const owners = chosenOwners && validOwners(chosenOwners);
  if (owners === null) return res.status(400).json({ error: "One of the chosen owners is not a staff account" });
  const department = d.departmentId || d.departmentName !== undefined ? chosenDepartment(d) : { id: existing.department_id as number | null, name: String(existing.department_name) };
  if (!department || !areDepartments(d.usedBy ?? [])) return res.status(400).json({ error: "Choose a department from the list" });
  const status = String(d.status ?? existing.status);
  const progress = completeLikeProjectStatuses.has(status) ? 100 : (d.progress ?? Number(existing.progress));
  db.transaction(() => {
    db.prepare(`
      UPDATE projects SET name = ?, description = ?, department_name = ?, department_id = ?, owner_id = ?, status = ?,
        priority = ?, start_date = ?, due_date = ?, progress = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(d.name ?? existing.name, d.description ?? existing.description, department.name, department.id,
      d.ownerId === undefined ? existing.owner_id : d.ownerId, status, d.priority ?? existing.priority,
      d.startDate === undefined ? existing.start_date : d.startDate, d.dueDate === undefined ? existing.due_date : d.dueDate,
      progress, req.params.id);
    if (parsedLinks) replaceProjectLinks(Number(req.params.id), parsedLinks.links);
    if (owners) setProjectOwners(Number(req.params.id), owners);
    if (d.usedBy || department.id !== existing.department_id) setUsedBy(Number(req.params.id), d.usedBy ?? usedBy(String(req.params.id)));
  })();
  audit(authReq.user, "project_updated", "project", Number(req.params.id), d, req.ip);
  const visibleChanges = [
    d.name !== undefined ? "project name" : "",
    d.status !== undefined ? "status" : "",
    d.priority !== undefined ? "priority" : "",
    d.startDate !== undefined ? "start date" : "",
    d.dueDate !== undefined ? "target date" : "",
    d.progress !== undefined ? "progress" : "",
    d.description !== undefined ? "project brief" : ""
  ].filter(Boolean);
  emailProjectRequester(Number(req.params.id), {
    headline: "Your project details have been updated",
    message: visibleChanges.length
      ? `DTU updated the following information: ${visibleChanges.join(", ")}.`
      : "DTU updated the project information and delivery setup.",
    status,
    progress
  });
  res.json({ ok: true });
});

const qrImage = (url: string) => QRCode.toDataURL(url, { width: 600, margin: 2, errorCorrectionLevel: "H", color: { dark: "#081a2b", light: "#ffffff" } });

/** A portfolio's one QR label: anyone scanning it picks which of its projects the issue is about. */
async function portfolioQr(groupId: number | string) {
  const group = db.prepare(`SELECT g.id, g.name, g.qr_token, (SELECT COUNT(*) FROM projects p WHERE p.group_id = g.id) AS project_count
    FROM project_groups g WHERE g.id = ?`).get(groupId) as { id: number; name: string; qr_token: string; project_count: number } | undefined;
  if (!group) return null;
  const url = `${config.publicBaseUrl}/p/${group.qr_token}`;
  return { kind: "portfolio" as const, dataUrl: await qrImage(url), url, portfolio: { id: group.id, name: group.name, project_count: group.project_count } };
}

staffRouter.get("/projects/:id/qr", async (req, res) => {
  const project = db.prepare("SELECT project_no, name, qr_token, group_id FROM projects WHERE id = ?").get(req.params.id) as { project_no: string; name: string; qr_token: string; group_id: number | null } | undefined;
  if (!project) return res.status(404).json({ error: "Project not found" });
  // Projects in a portfolio share the portfolio's label instead of carrying their own.
  if (project.group_id) {
    const shared = await portfolioQr(project.group_id);
    if (shared) return res.json(shared);
  }
  const url = `${config.publicBaseUrl}/p/${project.qr_token}`;
  res.json({ kind: "project", dataUrl: await qrImage(url), url, project: { project_no: project.project_no, name: project.name } });
});

staffRouter.get("/portfolios/:id/qr", async (req, res) => {
  const shared = await portfolioQr(req.params.id);
  if (!shared) return res.status(404).json({ error: "Portfolio not found" });
  res.json(shared);
});

staffRouter.get("/tickets", (req, res) => {
  const where: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of [["status", "w.status"], ["type", "w.type"], ["projectId", "w.project_id"]] as const) {
    if (req.query[key]) { where.push(`${column} = ?`); values.push(req.query[key]); }
  }
  if (req.query.assigneeId) { where.push("EXISTS (SELECT 1 FROM work_item_assignees a WHERE a.work_item_id = w.id AND a.user_id = ?)"); values.push(req.query.assigneeId); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  res.json(withAssignees(db.prepare(`
    SELECT w.*, p.name AS project_name, u.name AS assignee_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id LEFT JOIN users u ON u.id = w.assignee_id
    ${clause} ORDER BY w.updated_at DESC
  `).all(...values) as Array<{ id: number }>));
});

staffRouter.post("/tickets", (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    projectId: z.number().int().positive().nullable().optional(),
    type: z.enum(["task", "issue"]),
    completionMode: z.enum(["individual", "group"]).optional(),
    title: z.string().trim().min(3).max(200),
    description: z.string().max(5000).default(""),
    priority: z.enum(priorities).default("medium"),
    status: z.enum(statuses).default("new"),
    assigneeId: z.number().int().positive().nullable().optional(),
    assigneeIds: z.array(z.number().int().positive()).max(30).optional(),
    dueDate: z.string().nullable().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid work item", details: parsed.error.flatten() });
  const assigneeIds = parsed.data.assigneeIds ?? (parsed.data.assigneeId ? [parsed.data.assigneeId] : []);
  if (!validAssignees(assigneeIds)) return res.status(400).json({ error: "Choose distinct active assignees" });
  if (assigneeIds.length && ["resolved", "closed"].includes(parsed.data.status))
    return res.status(400).json({ error: "Assigned tasks can be completed only after each assignee submits their work" });
  const ticketNo = nextIdentifier("TKT");
  const id = db.transaction(() => {
  const result = db.prepare(`
    INSERT INTO work_items(ticket_no, project_id, type, completion_mode, title, description, priority, status, assignee_id, due_date, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(ticketNo, parsed.data.projectId ?? null, parsed.data.type, parsed.data.completionMode ?? (parsed.data.type === "issue" ? "group" : "individual"), cleanText(parsed.data.title, 200),
    cleanText(parsed.data.description), parsed.data.priority, parsed.data.status, assigneeIds[0] ?? null,
    parsed.data.dueDate || null, authReq.user.id);
  const createdId = Number(result.lastInsertRowid);
  replaceAssignees(createdId, assigneeIds);
  return createdId;
  })();
  for (const userId of assigneeIds) notify(userId, "assignment", `${ticketNo} assigned to you`, parsed.data.title, `/tickets/${id}`);
  audit(authReq.user, "work_item_created", "work_item", id, { ticketNo }, req.ip);
  res.status(201).json({ id, ticketNo });
});

staffRouter.get("/tickets/:id", (req, res) => {
  const rawItem = db.prepare(`
    SELECT w.*, p.name AS project_name, u.name AS assignee_name
    FROM work_items w LEFT JOIN projects p ON p.id = w.project_id LEFT JOIN users u ON u.id = w.assignee_id
    WHERE w.id = ?
  `).get(req.params.id) as { id: number } | undefined;
  if (!rawItem) return res.status(404).json({ error: "Work item not found" });
  const item = withAssignees([rawItem])[0];
  const comments = db.prepare(`
    SELECT c.*, u.name AS user_name FROM comments c LEFT JOIN users u ON u.id = c.author_user_id
    WHERE c.work_item_id = ? ORDER BY c.created_at
  `).all(req.params.id);
  const attachments = db.prepare("SELECT id, comment_id, original_name, mime_type, size, public_visible, created_at FROM attachments WHERE work_item_id = ?").all(req.params.id);
  const auditEvents = db.prepare("SELECT * FROM audit_events WHERE entity_type = 'work_item' AND entity_id = ? ORDER BY created_at DESC").all(req.params.id);
  res.json({ item, comments, attachments, auditEvents });
});

staffRouter.patch("/tickets/:id", (req, res) => {
  const authReq = req as unknown as AuthenticatedRequest;
  const existing = db.prepare("SELECT * FROM work_items WHERE id = ?").get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) return res.status(404).json({ error: "Work item not found" });
  const parsed = z.object({
    title: z.string().trim().min(3).max(200).optional(),
    description: z.string().max(5000).optional(),
    priority: z.enum(priorities).optional(),
    status: z.enum(statuses).optional(),
    completionMode: z.enum(["individual", "group"]).optional(),
    assigneeId: z.number().int().positive().nullable().optional(),
    assigneeIds: z.array(z.number().int().positive()).max(30).optional(),
    dueDate: z.string().nullable().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid work item update" });
  const d = parsed.data;
  if (authReq.user.role === "member") {
    const assignment = assigneesFor(Number(req.params.id)).find(user => user.id === authReq.user.id);
    if (!assignment || assignment.completed_at || ["resolved", "closed"].includes(String(existing.status)) ||
        d.assigneeId !== undefined || d.assigneeIds !== undefined || d.title !== undefined ||
        d.description !== undefined || d.priority !== undefined || d.dueDate !== undefined || d.completionMode !== undefined ||
        (d.status !== undefined && !["in_progress", "waiting"].includes(d.status)))
      return res.status(403).json({ error: "Only a lead or admin can change work settings or reopen completed work" });
  }
  const previousAssignees = assigneesFor(Number(req.params.id));
  const previousIds = previousAssignees.map(user => user.id);
  const assigneeIds = d.assigneeIds ?? (d.assigneeId === undefined ? previousIds : d.assigneeId ? [d.assigneeId] : []);
  const modeChanged = d.completionMode !== undefined && d.completionMode !== existing.completion_mode;
  const completionMode = d.completionMode ?? existing.completion_mode;
  if (new Set(assigneeIds).size !== assigneeIds.length || !validAssignees(assigneeIds.filter(id => !previousIds.includes(id))))
    return res.status(400).json({ error: "Choose distinct active assignees" });
  if (assigneeIds.length && d.status && ["resolved", "closed"].includes(d.status) && !modeChanged
      && ((completionMode === "group" && !["resolved", "closed"].includes(String(existing.status))) ||
        (completionMode !== "group" && !assigneeIds.every(id => previousAssignees.some(user => user.id === id && user.completed_at)))))
    return res.status(409).json({ error: completionMode === "group" ? "Submit the group completion before closing this work item" : "Each assignee must complete their part before this work item can be closed" });
  const nextStatus = modeChanged ? (assigneeIds.length ? "in_progress" : "new") : d.status ?? existing.status;
  db.transaction(() => {
  db.prepare(`
    UPDATE work_items SET title = ?, description = ?, priority = ?, status = ?, completion_mode = ?, assignee_id = ?, due_date = ?,
      resolved_at = CASE WHEN ? IN ('resolved','closed') THEN COALESCE(resolved_at, CURRENT_TIMESTAMP) ELSE NULL END,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(d.title ?? existing.title, d.description ?? existing.description, d.priority ?? existing.priority,
    nextStatus, completionMode, assigneeIds[0] ?? null,
    d.dueDate === undefined ? existing.due_date : d.dueDate, nextStatus, req.params.id);
  replaceAssignees(Number(req.params.id), assigneeIds);
  if (modeChanged || (["resolved", "closed"].includes(String(existing.status)) && d.status && !["resolved", "closed"].includes(d.status))) {
    db.prepare("UPDATE work_item_assignees SET completed_at = NULL, completion_comment_id = NULL WHERE work_item_id = ?").run(req.params.id);
  }
  reconcileTaskStatus(Number(req.params.id));
  })();
  for (const userId of assigneeIds.filter(id => !previousIds.includes(id))) notify(userId, "assignment", `${existing.ticket_no} assigned to you`, String(d.title ?? existing.title), `/tickets/${req.params.id}`);
  if (existing.reporter_email && d.status && d.status !== existing.status) {
    void sendMailSafely(String(existing.reporter_email), `${existing.ticket_no} status updated`,
      `Your issue is now ${d.status.replaceAll("_", " ")}.`);
  }
  audit(authReq.user, "work_item_updated", "work_item", Number(req.params.id), d, req.ip);
  res.json({ ok: true });
});

staffRouter.delete("/tickets/:id", requireRole("admin"), async (req, res, next) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const itemId = Number(req.params.id);
    if (!Number.isInteger(itemId) || itemId <= 0) return res.status(400).json({ error: "Invalid work item" });
    const item = db.prepare("SELECT id, ticket_no, title, project_id FROM work_items WHERE id = ?").get(itemId) as { id: number; ticket_no: string; title: string; project_id: number | null } | undefined;
    if (!item) return res.status(404).json({ error: "Work item not found" });
    const attachments = db.prepare(`SELECT DISTINCT a.stored_name FROM attachments a LEFT JOIN comments c ON c.id = a.comment_id
      WHERE a.work_item_id = ? OR c.work_item_id = ?`).all(itemId, itemId) as { stored_name: string }[];
    db.transaction(() => {
      db.prepare("DELETE FROM notifications WHERE link = ?").run(`/tickets/${itemId}`);
      db.prepare("DELETE FROM work_items WHERE id = ?").run(itemId);
      audit(authReq.user, "work_item_deleted", "work_item", itemId, { ticketNo: item.ticket_no, title: item.title, projectId: item.project_id }, req.ip);
    })();
    await Promise.all(attachments.map(async attachment => {
      const attachmentPath = path.resolve(paths.uploads, attachment.stored_name);
      if (path.dirname(attachmentPath) !== path.resolve(paths.uploads)) return;
      try { await fs.promises.unlink(attachmentPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not remove deleted work attachment", error); }
    }));
    res.status(204).end();
  } catch (error) { next(error); }
});

staffRouter.post("/tickets/:id/complete", upload.array("attachments", 3), async (req, res, next) => {
  const storedNames: string[] = [];
  try {
    const authReq = req as AuthenticatedRequest;
    const item = db.prepare("SELECT id, ticket_no, title, type, completion_mode, status, project_id FROM work_items WHERE id = ?").get(req.params.id) as {
      id: number; ticket_no: string; title: string; type: string; completion_mode: string; status: string; project_id: number | null;
    } | undefined;
    if (!item) return res.status(404).json({ error: "Work item not found" });
    if (["resolved", "closed"].includes(item.status)) return res.status(409).json({ error: "This work item is already complete" });
    const assignees = assigneesFor(item.id);
    const adminComplete = authReq.user.role === "admin" && req.body.completeAll === "true";
    if (req.body.completeAll === "true" && !adminComplete) return res.status(403).json({ error: "Only an admin can complete work for all assignees" });
    const canCompleteForTeam = item.completion_mode === "group" && ["admin", "lead"].includes(authReq.user.role);
    if (assignees.length && !assignees.some(user => user.id === authReq.user.id) && !canCompleteForTeam && !adminComplete)
      return res.status(403).json({ error: "Only an assigned person can complete their part of this work item" });
    if (!assignees.length && authReq.user.role === "member")
      return res.status(403).json({ error: "This work item must be assigned before you can complete it" });
    if (!adminComplete && item.completion_mode !== "group" && assignees.some(user => user.id === authReq.user.id && user.completed_at))
      return res.status(409).json({ error: "You have already completed your part of this work item" });
    const parsed = z.object({ note: z.string().trim().max(5000).default("") }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Completion note is too long" });
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!parsed.data.note && !files.length) return res.status(400).json({ error: "Add a completion note or attach at least one file" });
    if (files.some(file => !validProposalUpload(file))) return res.status(400).json({ error: "Attach valid pictures, PDF, Office documents, or text files" });
    if (!(await storageAvailable(files.reduce((total, file) => total + file.size, 0)))) return res.status(507).json({ error: "Storage capacity is too low" });
    for (const file of files) {
      const storedName = `${crypto.randomUUID()}${uploadExtension(file)}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
      storedNames.push(storedName);
    }
    const commentId = db.transaction(() => {
      const result = db.prepare(`INSERT INTO comments(work_item_id, author_user_id, author_name, body, is_completion)
        VALUES (?, ?, ?, ?, 1)`).run(item.id, authReq.user.id, authReq.user.name, cleanText(parsed.data.note) || "Task completed");
      const id = Number(result.lastInsertRowid);
      if (adminComplete && item.completion_mode !== "group") {
        db.prepare(`UPDATE work_item_assignees SET completed_at = CURRENT_TIMESTAMP, completion_comment_id = ?
          WHERE work_item_id = ? AND completed_at IS NULL`).run(id, item.id);
        const completion = db.prepare("UPDATE work_items SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status NOT IN ('resolved', 'closed')").run(item.id);
        if (!completion.changes) throw new Error("TASK_ALREADY_COMPLETE");
      } else if (assignees.length && item.completion_mode !== "group") {
        const completion = db.prepare(`UPDATE work_item_assignees SET completed_at = CURRENT_TIMESTAMP, completion_comment_id = ?
          WHERE work_item_id = ? AND user_id = ? AND completed_at IS NULL`).run(id, item.id, authReq.user.id);
        if (!completion.changes) throw new Error("ASSIGNEE_ALREADY_COMPLETE");
        db.prepare("UPDATE work_items SET status = 'in_progress', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(item.id);
        reconcileTaskStatus(item.id);
      } else {
        const completion = db.prepare("UPDATE work_items SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status NOT IN ('resolved', 'closed')").run(item.id);
        if (!completion.changes) throw new Error("TASK_ALREADY_COMPLETE");
      }
      files.forEach((file, index) => db.prepare(`INSERT INTO attachments(work_item_id, comment_id, original_name, stored_name, mime_type, size)
        VALUES (?, ?, ?, ?, ?, ?)`).run(item.id, id, cleanText(file.originalname, 255), storedNames[index], file.mimetype, file.size));
      const completionProgress = taskAssigneeProgress(item.id);
      audit(authReq.user, item.completion_mode !== "group" && completionProgress.total && completionProgress.completed < completionProgress.total ? "task_part_completed" : "work_item_completed",
        "work_item", item.id, { commentId: id, evidenceCount: files.length, projectId: item.project_id,
          completed: completionProgress.completed, total: completionProgress.total, completedByAdmin: adminComplete }, req.ip);
      return id;
    })();
    const progress = taskAssigneeProgress(item.id);
    res.json({ ok: true, commentId, completed: item.completion_mode === "group" ? 1 : progress.completed, total: item.completion_mode === "group" ? 1 : progress.total, allComplete: item.completion_mode === "group" || !progress.total || progress.completed === progress.total });
  } catch (error) {
    await Promise.all(storedNames.map(name => fs.promises.rm(path.join(paths.uploads, name), { force: true })));
    if (error instanceof Error && error.message === "ASSIGNEE_ALREADY_COMPLETE") return res.status(409).json({ error: "You have already completed your part of this work item" });
    if (error instanceof Error && error.message === "TASK_ALREADY_COMPLETE") return res.status(409).json({ error: "This work item is already complete" });
    next(error);
  }
});

staffRouter.post("/tickets/:id/comments", upload.array("attachments", 3), async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthenticatedRequest;
    const parsed = z.object({
      body: z.string().trim().min(1).max(5000),
      publicVisible: z.preprocess(value => value === true || value === "true", z.boolean()).default(false)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Comment is required" });
    const item = db.prepare("SELECT * FROM work_items WHERE id = ?").get(req.params.id) as { id: number; ticket_no: string; assignee_id: number | null; reporter_email: string | null } | undefined;
    if (!item) return res.status(404).json({ error: "Work item not found" });
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!(await storageAvailable(files.reduce((n, f) => n + f.size, 0)))) return res.status(507).json({ error: "Storage capacity is too low" });
    if (files.some(file => !validUpload(file))) return res.status(400).json({ error: "One or more attachments are invalid" });
    const result = db.prepare(`
      INSERT INTO comments(work_item_id, author_user_id, author_name, body, public_visible)
      VALUES (?, ?, ?, ?, ?)
    `).run(item.id, authReq.user.id, authReq.user.name, cleanText(parsed.data.body), parsed.data.publicVisible ? 1 : 0);
    const commentId = Number(result.lastInsertRowid);
    for (const file of files) {
      const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : file.mimetype === "image/webp" ? ".webp" : ".pdf";
      const storedName = `${crypto.randomUUID()}${ext}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
      db.prepare(`
        INSERT INTO attachments(work_item_id, comment_id, original_name, stored_name, mime_type, size, public_visible)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(item.id, commentId, cleanText(file.originalname, 255), storedName, file.mimetype, file.size, parsed.data.publicVisible ? 1 : 0);
    }
    for (const assignee of assigneesFor(item.id)) if (assignee.id !== authReq.user.id) notify(assignee.id, "comment", `New comment on ${item.ticket_no}`, parsed.data.body.slice(0, 140), `/tickets/${item.id}`);
    if (parsed.data.publicVisible && item.reporter_email) void sendMailSafely(item.reporter_email, `Update on ${item.ticket_no}`, parsed.data.body);
    audit(authReq.user, "comment_created", "work_item", item.id, { publicVisible: parsed.data.publicVisible }, req.ip);
    res.status(201).json({ id: commentId });
  } catch (error) { next(error); }
});

staffRouter.get("/attachments/:id", (req, res) => {
  const attachment = db.prepare("SELECT * FROM attachments WHERE id = ?").get(req.params.id) as { stored_name: string; original_name: string } | undefined;
  if (!attachment) return res.status(404).end();
  res.download(path.join(paths.uploads, attachment.stored_name), attachment.original_name);
});

staffRouter.get("/attachments/:id/preview", (req, res) => {
  const attachment = db.prepare("SELECT stored_name, mime_type FROM attachments WHERE id = ?").get(req.params.id) as { stored_name: string; mime_type: string } | undefined;
  if (!attachment || !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(attachment.mime_type)) return res.status(404).end();
  res.setHeader("Content-Type", attachment.mime_type);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.sendFile(path.resolve(paths.uploads, attachment.stored_name));
});

staffRouter.get("/requests", requireRole("admin", "lead"), (_req, res) => {
  res.json(db.prepare(`
    SELECT pr.*, p.project_no, p.name AS project_name, p.status AS project_status,
      p.progress AS project_progress, p.current_update AS project_current_update,
      p.progress_updated_at AS project_progress_updated_at,
      (SELECT COUNT(*) FROM project_handovers ph WHERE ph.project_id = p.id) AS handover_count
    FROM project_requests pr
    LEFT JOIN projects p ON p.id = pr.created_project_id
    ORDER BY pr.updated_at DESC
  `).all());
});

staffRouter.get("/requests/intake-qr", requireRole("admin", "lead"), async (req, res) => {
  const url = `${publicBaseForRequest(req, config.publicBaseUrl)}/request`;
  const dataUrl = await QRCode.toDataURL(url, {
    width: 720,
    margin: 2,
    errorCorrectionLevel: "H",
    color: { dark: "#081a2b", light: "#ffffff" }
  });
  res.json({ dataUrl, url });
});

staffRouter.get("/requests/:id", requireRole("admin", "lead"), (req, res) => {
  const item = db.prepare("SELECT * FROM project_requests WHERE id = ?").get(req.params.id) as { created_project_id?: number | null } | undefined;
  if (!item) return res.status(404).json({ error: "Request not found" });
  const comments = db.prepare("SELECT * FROM comments WHERE project_request_id = ? ORDER BY created_at").all(req.params.id);
  const attachments = db.prepare("SELECT id, original_name, mime_type, size, created_at FROM attachments WHERE project_request_id = ? ORDER BY created_at").all(req.params.id);
  const project = item.created_project_id ? db.prepare(`
    SELECT p.*, ${ownerNamesSql("u")} AS owner_name, updater.name AS progress_updated_by_name,
      (SELECT pui.id FROM project_update_images pui
        JOIN project_updates pu ON pu.id = pui.project_update_id
        WHERE pu.project_id = p.id ORDER BY pui.created_at DESC, pui.id DESC LIMIT 1) AS latest_image_id
    FROM projects p
    LEFT JOIN users u ON u.id = p.owner_id
    LEFT JOIN users updater ON updater.id = p.progress_updated_by
    WHERE p.id = ?
  `).get(item.created_project_id) : null;
  const handovers = item.created_project_id ? db.prepare(`
    SELECT ph.*, COUNT(pui.id) AS image_count
    FROM project_handovers ph
    LEFT JOIN project_update_images pui ON pui.project_update_id = ph.project_update_id
    WHERE ph.project_id = ?
    GROUP BY ph.id
    ORDER BY ph.created_at DESC, ph.id DESC
  `).all(item.created_project_id) : [];
  res.json({ item, project, handovers, comments, attachments });
});

staffRouter.patch("/requests/:id/requester-email", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({ email: z.string().trim().email().max(254) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid requester email address" });
  const item = db.prepare("SELECT id, requester_email FROM project_requests WHERE id = ?").get(req.params.id) as {
    id: number; requester_email: string;
  } | undefined;
  if (!item) return res.status(404).json({ error: "Request not found" });
  if (parsed.data.email !== item.requester_email) db.transaction(() => {
    db.prepare("UPDATE project_requests SET requester_email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(parsed.data.email, item.id);
    db.prepare("DELETE FROM public_tracking_tokens WHERE project_request_id = ?").run(item.id);
  })();
  audit(authReq.user, "project_request_email_updated", "project_request", item.id,
    { previousEmail: item.requester_email, email: parsed.data.email }, req.ip);
  res.json({ ok: true, email: parsed.data.email });
});

staffRouter.post("/requests/:id/handover", requireRole("admin", "lead"), progressUpload.array("images", 4), async (req, res, next) => {
  const storedNames: string[] = [];
  let persisted = false;
  try {
    const authReq = req as AuthenticatedRequest;
    const parsed = z.object({
      handoverUrl: z.string().trim().min(1).max(1000),
      message: z.string().trim().min(3).max(2000)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Add the handover link and a complete message for the requester" });
    let handoverUrl = "";
    try { handoverUrl = normalizeProjectUrl(parsed.data.handoverUrl); }
    catch { return res.status(400).json({ error: "Enter a valid http or https handover link" }); }
    const linked = db.prepare(`
      SELECT pr.id AS request_id, pr.request_no, pr.title, pr.requester_name, pr.requester_email,
        p.id AS project_id, p.project_no, p.name AS project_name, p.status, p.progress
      FROM project_requests pr
      JOIN projects p ON p.id = pr.created_project_id
      WHERE pr.id = ?
    `).get(req.params.id) as {
      request_id: number; request_no: string; title: string; requester_name: string; requester_email: string;
      project_id: number; project_no: string; project_name: string; status: string; progress: number;
    } | undefined;
    if (!linked) return res.status(404).json({ error: "This request does not have an approved project to hand over" });
    if (linked.status === "cancelled" || (!completeLikeProjectStatuses.has(linked.status) && linked.progress < 100)) {
      return res.status(409).json({ error: "Set the project progress to 100% before sending the handover" });
    }
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (files.length === 0) return res.status(400).json({ error: "Add at least one handover picture" });
    if (!normalizeImageUploads(files)) return res.status(400).json({ error: "Handover pictures must be valid JPG, PNG, or WebP images" });
    if (!(await storageAvailable(files.reduce((total, file) => total + file.size, 0)))) {
      return res.status(507).json({ error: "Storage capacity is too low for these handover pictures" });
    }
    for (const file of files) {
      const ext = file.mimetype === "image/jpeg" ? ".jpg" : file.mimetype === "image/png" ? ".png" : ".webp";
      const storedName = `${crypto.randomUUID()}${ext}`;
      await fs.promises.writeFile(path.join(paths.uploads, storedName), file.buffer, { flag: "wx" });
      storedNames.push(storedName);
    }
    const message = cleanText(parsed.data.message, 2000);
    const completionNote = `Project handover sent to ${linked.requester_name}. ${message}`;
    const nextAction = "For further discussion, clarification, or support, please contact the Digital Transformation Unit (DTU).";
    const ids = db.transaction(() => {
      db.prepare(`
        UPDATE projects SET status = 'completed', progress = 100, current_update = ?, next_action = ?,
          progress_updated_at = CURRENT_TIMESTAMP, progress_updated_by = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(completionNote, nextAction, authReq.user.id, linked.project_id);
      db.prepare("UPDATE project_requests SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(linked.request_id);
      const update = db.prepare(`
        INSERT INTO project_updates(project_id, author_user_id, author_name, body, next_action, status, progress)
        VALUES (?, ?, ?, ?, ?, 'completed', 100)
      `).run(linked.project_id, authReq.user.id, authReq.user.name, completionNote, nextAction);
      const updateId = Number(update.lastInsertRowid);
      files.forEach((file, index) => db.prepare(`
        INSERT INTO project_update_images(project_update_id, original_name, stored_name, mime_type, size)
        VALUES (?, ?, ?, ?, ?)
      `).run(updateId, cleanText(file.originalname, 255), storedNames[index], file.mimetype, file.size));
      const handover = db.prepare(`
        INSERT INTO project_handovers(project_id, project_request_id, project_update_id, handover_url, message,
          handed_over_by, handed_over_by_name, recipient_email)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(linked.project_id, linked.request_id, updateId, handoverUrl, message, authReq.user.id, authReq.user.name, linked.requester_email);
      return { updateId, handoverId: Number(handover.lastInsertRowid) };
    })();
    persisted = true;
    const delivery = await sendProjectHandoverEmail(linked.requester_email, {
      requesterName: linked.requester_name,
      referenceNo: linked.request_no,
      projectNo: linked.project_no,
      projectName: linked.project_name,
      handoverUrl,
      message
    }, files.map(file => ({ filename: cleanText(file.originalname, 255), content: file.buffer, contentType: file.mimetype })));
    db.prepare("UPDATE project_handovers SET email_sent = ?, email_error = ? WHERE id = ?")
      .run(delivery.sent ? 1 : 0, delivery.sent ? null : cleanText(delivery.reason, 1000), ids.handoverId);
    audit(authReq.user, "project_handed_over", "project", linked.project_id, {
      requestId: linked.request_id, handoverId: ids.handoverId, handoverUrl, recipient: linked.requester_email,
      images: files.length, emailSent: delivery.sent
    }, req.ip);
    res.status(201).json({
      ok: true, handoverId: ids.handoverId, recipient: linked.requester_email,
      emailSent: delivery.sent, emailReason: delivery.sent ? undefined : delivery.reason
    });
  } catch (error) {
    if (!persisted) await Promise.all(storedNames.map(name => fs.promises.rm(path.join(paths.uploads, name), { force: true })));
    next(error);
  }
});

staffRouter.delete("/requests/:id", requireRole("admin", "lead"), async (req, res, next) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const requestId = Number(req.params.id);
    if (!Number.isInteger(requestId) || requestId <= 0) return res.status(400).json({ error: "Invalid request" });
    const item = db.prepare(`
      SELECT id, request_no, title, created_project_id FROM project_requests WHERE id = ?
    `).get(requestId) as { id: number; request_no: string; title: string; created_project_id: number | null } | undefined;
    if (!item) return res.status(404).json({ error: "Request not found" });
    const attachments = db.prepare(`
      SELECT DISTINCT a.stored_name FROM attachments a
      LEFT JOIN comments c ON c.id = a.comment_id
      WHERE a.project_request_id = ? OR c.project_request_id = ?
    `).all(requestId, requestId) as { stored_name: string }[];

    db.transaction(() => {
      db.prepare("UPDATE projects SET source_request_id = NULL WHERE source_request_id = ?").run(requestId);
      db.prepare("DELETE FROM notifications WHERE link = ?").run(`/requests/${requestId}`);
      db.prepare("DELETE FROM project_requests WHERE id = ?").run(requestId);
      audit(authReq.user, "project_request_deleted", "project_request", requestId, {
        requestNo: item.request_no,
        title: item.title,
        retainedProjectId: item.created_project_id
      }, req.ip);
    })();

    await Promise.all(attachments.map(async attachment => {
      try { await fs.promises.unlink(path.join(paths.uploads, attachment.stored_name)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Could not remove request attachment ${attachment.stored_name}`, error);
      }
    }));
    res.status(204).end();
  } catch (error) { next(error); }
});

staffRouter.post("/requests/:id/tracking-link", requireRole("admin", "lead"), async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    email: z.boolean().optional().default(false),
    publicBaseUrl: z.string().trim().max(1000).optional().default("")
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid tracking link request" });
  const item = db.prepare(`
    SELECT id, request_no, title, requester_name, requester_email, public_origin
    FROM project_requests WHERE id = ?
  `).get(req.params.id) as {
    id: number; request_no: string; title: string; requester_name: string;
    requester_email: string; public_origin: string | null;
  } | undefined;
  if (!item) return res.status(404).json({ error: "Request not found" });

  const candidate = parsed.data.publicBaseUrl || item.public_origin || config.publicBaseUrl;
  const publicBaseUrl = normalizePublicBaseUrl(candidate, !config.isProduction);
  if (!publicBaseUrl) return res.status(400).json({
    error: "Enter the real public portal address first, for example https://requests.your-company.com"
  });

  const token = randomToken();
  db.transaction(() => {
    db.prepare("INSERT INTO public_tracking_tokens(token_hash, project_request_id) VALUES (?, ?)")
      .run(tokenHash(token), item.id);
    db.prepare("UPDATE project_requests SET public_origin = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(publicBaseUrl, item.id);
  })();
  const trackingUrl = `${publicBaseUrl}/track/${token}`;
  const delivery = parsed.data.email
    ? await sendTrackingEmail(item.requester_email, {
      requesterName: item.requester_name,
      referenceNo: item.request_no,
      title: item.title,
      trackingUrl,
      kind: "request"
    })
    : { sent: false, reason: undefined };
  audit(authReq.user, parsed.data.email ? "project_request_tracking_link_emailed" : "project_request_tracking_link_created",
    "project_request", item.id, { recipient: parsed.data.email ? item.requester_email : null, emailSent: delivery.sent }, req.ip);
  res.status(201).json({
    trackingUrl,
    recipient: item.requester_email,
    emailSent: delivery.sent,
    emailReason: delivery.sent ? undefined : delivery.reason
  });
});

staffRouter.patch("/requests/:id", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    status: z.enum(["submitted", "triage", "needs_information", "approved", "rejected"]),
    triageNotes: z.string().max(5000).optional().default(""),
    ownerId: z.number().int().positive().nullable().optional(),
    dueDate: z.string().nullable().optional(),
    reportingCategory: z.enum(["AI", "IoT", "Software", "Automation", "Infrastructure", "Other"]).optional()
  }).refine(value => value.status !== "approved" || Boolean(value.reportingCategory), "Choose a project category before approving").safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a valid category before approving, and check the request details" });
  const request = db.prepare("SELECT * FROM project_requests WHERE id = ?").get(req.params.id) as Record<string, unknown> | undefined;
  if (!request) return res.status(404).json({ error: "Request not found" });
  let projectId = request.created_project_id as number | null;
  const operation = db.transaction(() => {
    if (parsed.data.status === "approved" && !projectId) {
      const projectNo = nextIdentifier("PRJ");
      const project = db.prepare(`
        INSERT INTO projects(project_no, name, description, department_name, department_id, owner_id, status, priority, due_date, qr_token, source_request_id)
        VALUES (?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?)
      `).run(projectNo, request.title, request.desired_outcome, request.department_name, departmentIdFor(String(request.department_name)), parsed.data.ownerId ?? null,
        request.urgency, parsed.data.dueDate || request.target_date || null, crypto.randomBytes(18).toString("base64url"), request.id);
      projectId = Number(project.lastInsertRowid);
      if (parsed.data.ownerId) setProjectOwners(projectId, [parsed.data.ownerId]);
    }
    if (parsed.data.status === "approved" && projectId) db.prepare("UPDATE projects SET reporting_category = ? WHERE id = ?").run(parsed.data.reportingCategory!, projectId);
    db.prepare(`
      UPDATE project_requests SET status = ?, triage_notes = ?, created_project_id = ?, reporting_category = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(parsed.data.status, cleanText(parsed.data.triageNotes), projectId, parsed.data.reportingCategory ?? request.reporting_category ?? "Other", req.params.id);
  });
  operation();
  if (parsed.data.status !== request.status) {
    const recipient = request as unknown as RequestEmailRecipient;
    const project = projectId ? db.prepare("SELECT project_no FROM projects WHERE id = ?").get(projectId) as { project_no: string } | undefined : undefined;
    const content = {
      submitted: { headline: "Your project request has been received", message: "Your request is in the DTU intake queue.", nextAction: "DTU will review the request and share the next decision." },
      triage: { headline: "Your project request is under review", message: "DTU has started reviewing the need, impact, and delivery options.", nextAction: "We will contact you if more information is required." },
      needs_information: { headline: "DTU needs more information", message: "We need a little more information before making a decision on your project request.", nextAction: "Open your private tracking page and reply to DTU with the requested details." },
      approved: { headline: "Your project request has been approved", message: "Good news — DTU approved your request and created a delivery project.", nextAction: "The DTU team will plan the work and continue sharing progress updates by email." },
      rejected: { headline: "Your project request was not approved", message: "DTU has completed the review and will not move this request into delivery at this time.", nextAction: "Review the DTU note below for context. You can reply through the private tracking page if clarification is needed." }
    }[parsed.data.status];
    void sendSubmissionUpdateEmail(recipient.requester_email, {
      requesterName: recipient.requester_name,
      referenceNo: recipient.request_no,
      title: recipient.title,
      headline: content.headline,
      message: content.message,
      status: parsed.data.status,
      projectNo: project?.project_no,
      nextAction: content.nextAction,
      note: cleanText(parsed.data.triageNotes) || null,
      trackingUrl: freshTrackingUrl(recipient)
    });
  }
  audit(authReq.user, parsed.data.status === "approved" ? "project_request_approved" : "project_request_updated",
    "project_request", Number(req.params.id), { ...parsed.data, projectId }, req.ip);
  res.json({ ok: true, projectId });
});

staffRouter.post("/requests/:id/comments", requireRole("admin", "lead"), (req, res) => {
  const authReq = req as unknown as AuthenticatedRequest;
  const parsed = z.object({ body: z.string().trim().min(1).max(5000), publicVisible: z.boolean().default(false) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Comment is required" });
  const item = db.prepare("SELECT * FROM project_requests WHERE id = ?").get(req.params.id) as RequestEmailRecipient | undefined;
  if (!item) return res.status(404).json({ error: "Request not found" });
  const result = db.prepare(`
    INSERT INTO comments(project_request_id, author_user_id, author_name, body, public_visible) VALUES (?, ?, ?, ?, ?)
  `).run(req.params.id, authReq.user.id, authReq.user.name, cleanText(parsed.data.body), parsed.data.publicVisible ? 1 : 0);
  if (parsed.data.publicVisible) void sendSubmissionUpdateEmail(item.requester_email, {
    requesterName: item.requester_name,
    referenceNo: item.request_no,
    title: item.title,
    headline: "DTU added an update to your request",
    message: cleanText(parsed.data.body),
    status: item.status,
    nextAction: "Open your private tracking page to review the update and reply if needed.",
    trackingUrl: freshTrackingUrl(item)
  });
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

staffRouter.get("/users", (_req, res) => {
  res.json(db.prepare("SELECT id, username, name, email, role, active, created_at FROM users ORDER BY active DESC, name").all());
});

staffRouter.post("/users", requireRole("admin"), async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({
    username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/),
    name: z.string().trim().min(2).max(120),
    email: z.string().email().nullable().optional(),
    role: z.enum(["admin", "lead", "member"]),
    password: staffPassword
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid user details", details: parsed.error.flatten() });
  const hash = await argon2.hash(parsed.data.password, { type: argon2.argon2id });
  try {
    const result = db.prepare(`
      INSERT INTO users(username, name, email, password_hash, role, must_change_password)
      VALUES (?, ?, ?, ?, ?, 1)
    `).run(parsed.data.username, parsed.data.name, parsed.data.email ?? null, hash, parsed.data.role);
    const id = Number(result.lastInsertRowid);
    audit(authReq.user, "user_created", "user", id, { username: parsed.data.username, role: parsed.data.role }, req.ip);
    res.status(201).json({ id });
  } catch {
    res.status(409).json({ error: "Username already exists" });
  }
});

staffRouter.patch("/users/:id", requireRole("admin"), (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: "Invalid user" });
  const existing = db.prepare("SELECT id, name, email, role, active FROM users WHERE id = ?").get(userId) as {
    id: number; name: string; email: string | null; role: "admin" | "lead" | "member"; active: number;
  } | undefined;
  if (!existing) return res.status(404).json({ error: "User not found" });
  const parsed = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().email().nullable().optional(),
    role: z.enum(["admin", "lead", "member"]).optional(),
    active: z.boolean().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid user details", details: parsed.error.flatten() });
  const nextRole = parsed.data.role ?? existing.role;
  const nextActive = parsed.data.active === undefined ? Boolean(existing.active) : parsed.data.active;
  if (userId === authReq.user.id && (nextRole !== existing.role || !nextActive)) {
    return res.status(400).json({ error: "You cannot change your own role or disable your own account" });
  }
  if (existing.role === "admin" && existing.active && (nextRole !== "admin" || !nextActive)) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1").get() as { count: number };
    if (activeAdmins.count <= 1) return res.status(400).json({ error: "At least one active administrator is required" });
  }
  db.prepare(`
    UPDATE users SET name = ?, email = ?, role = ?, active = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(parsed.data.name ?? existing.name, parsed.data.email === undefined ? existing.email : parsed.data.email,
    nextRole, nextActive ? 1 : 0, userId);
  if (!nextActive) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  audit(authReq.user, "user_updated", "user", userId, {
    name: parsed.data.name, emailChanged: parsed.data.email !== undefined, role: parsed.data.role,
    active: parsed.data.active
  }, req.ip);
  res.json({ ok: true });
});

staffRouter.post("/users/:id/reset-password", requireRole("admin"), async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: "Invalid user" });
  const existing = db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
  if (!existing) return res.status(404).json({ error: "User not found" });
  const parsed = z.object({ password: staffPassword }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Use at least 12 characters with upper and lower case letters, plus a number or symbol" });
  }
  const hash = await argon2.hash(parsed.data.password, { type: argon2.argon2id });
  db.transaction(() => {
    db.prepare("UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(hash, userId);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  })();
  audit(authReq.user, "user_password_reset", "user", userId, {}, req.ip);
  res.json({ ok: true });
});

staffRouter.get("/departments", (_req, res) => {
  res.json(db.prepare("SELECT id, name, code, active, created_at, tree_tier IS NOT 0 AS takes_projects FROM departments WHERE active = 1 ORDER BY COALESCE(tree_tier, 2), sort_order, name").all());
});

staffRouter.post("/departments", requireRole("admin"), (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(150), code: z.string().trim().min(2).max(20) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid department" });
  try {
    const result = db.prepare("INSERT INTO departments(name, code) VALUES (?, ?)").run(parsed.data.name, parsed.data.code.toUpperCase());
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch { res.status(409).json({ error: "Department or code already exists" }); }
});

staffRouter.get("/notifications", (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  res.json(db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50").all(user.id));
});

staffRouter.get("/notifications/summary", (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const result = db.prepare("SELECT COUNT(*) AS unreadCount FROM notifications WHERE user_id = ? AND read_at IS NULL").get(user.id) as { unreadCount: number };
  const latestUnread = db.prepare(`
    SELECT id, title, body, link FROM notifications
    WHERE user_id = ? AND read_at IS NULL
    ORDER BY id DESC LIMIT 5
  `).all(user.id);
  res.json({ ...result, latestUnread });
});

staffRouter.post("/notifications/:id/read", (req, res) => {
  const user = (req as unknown as AuthenticatedRequest).user;
  db.prepare("UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?").run(req.params.id, user.id);
  res.json({ ok: true });
});

staffRouter.post("/notifications/read-all", (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const result = db.prepare("UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND read_at IS NULL").run(user.id);
  res.json({ ok: true, updated: result.changes });
});

staffRouter.get("/audit", requireRole("admin", "lead"), (_req, res) => {
  res.json(db.prepare("SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 250").all());
});

staffRouter.get("/system/storage", requireRole("admin"), async (req, res) => {
  const stats = await fs.promises.statfs(paths.uploads);
  const localBackups = (await fs.promises.readdir(paths.backups, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith(".enc"))
    .map(entry => entry.name)
    .sort()
    .reverse();
  res.json({
    totalBytes: Number(stats.blocks) * Number(stats.bsize),
    freeBytes: Number(stats.bavail) * Number(stats.bsize),
    minimumFreeBytes: config.minFreeStorageMb * 1024 * 1024,
    smtpConfigured: Boolean(config.smtp.host),
    pushConfigured,
    pushSubscriptions: pushSubscriptionCount((req as AuthenticatedRequest).user.id),
    smtp: {
      host: config.smtp.host || null,
      port: config.smtp.port,
      secure: config.smtp.secure,
      from: config.smtp.from
    },
    backupConfigured: Boolean(process.env.BACKUP_ENCRYPTION_KEY),
    r2Configured: Boolean(process.env.R2_ENDPOINT && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET),
    latestLocalBackup: localBackups[0] ?? null
  });
});

staffRouter.post("/system/push/test", requireRole("admin"), testPushForSignedInUser);

staffRouter.post("/system/email/test", requireRole("admin"), async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const parsed = z.object({ recipient: z.string().trim().email().max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid test email address" });
  if (!config.smtp.host) return res.status(503).json({ error: "SMTP is not configured on the server" });
  try {
    await verifyMailTransport();
    await sendMail(parsed.data.recipient, "DTU Control Centre email test",
      `Email delivery is working.\n\nSent from DTU Control Centre at ${new Date().toISOString()}.`);
    audit(authReq.user, "smtp_test_sent", "system", null, { recipient: parsed.data.recipient }, req.ip);
    res.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "SMTP connection failed";
    res.status(502).json({ error: `SMTP test failed: ${message.slice(0, 240)}` });
  }
});
