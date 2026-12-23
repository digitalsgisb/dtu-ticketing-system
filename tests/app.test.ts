import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../server/app.js";
import { db, resetDatabaseForTests, seedDatabase } from "../server/db.js";
import { placeProjectsByName } from "../server/departments.js";
import { projectHandoverEmailContent, standardEmailHtml, submissionUpdateEmailContent, trackingEmailContent } from "../server/services.js";
import fs from "node:fs";
import path from "node:path";
import { paths } from "../server/config.js";
import { tokenHash } from "../server/security.js";

let cookie = "";
let csrf = "";
let managedUserId = 0;
let adminUserId = 0;
let managedCookie = "";
let managedCsrf = "";
let briefingProjectId = 0;
let deletableRequestId = 0;
let deletableAttachmentName = "";

beforeAll(async () => {
  resetDatabaseForTests();
  await seedDatabase();
});

describe("DTU Control Centre API", () => {
  it("reports healthy", async () => {
    const response = await request(app).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
  });

  it("serves private wallboard IoT status without caching or exposing broker configuration", async () => {
    const response = await request(app).get("/api/wallboard/iot");
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.body.systems).toHaveLength(8);
    expect(response.body.systems[0]).not.toHaveProperty("brokerUrl");
    const publicResponse = await request(app).get("/api/wallboard/iot").set("Host", "report.example.com");
    expect(publicResponse.status).toBe(404);
  });

  it("authenticates the initial administrator", async () => {
    const response = await request(app).post("/api/auth/login").send({ username: "admin", password: "ChangeMe123!" });
    expect(response.status).toBe(200);
    cookie = response.headers["set-cookie"][0].split(";")[0];
    csrf = response.body.csrfToken;
    adminUserId = response.body.user.id;
    expect(response.body.user.role).toBe("admin");
    expect(response.headers["set-cookie"][0]).toContain("Max-Age=34560000");
    expect(response.headers["set-cookie"][0]).toContain("HttpOnly");
    expect(response.headers["set-cookie"][0]).toContain("SameSite=Lax");
  });

  it("keeps existing sessions valid beyond their former expiry and renews the browser cookie", async () => {
    const hash = tokenHash(cookie.slice("dtu_session=".length));
    db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run("2000-01-01T00:00:00.000Z", hash);
    const response = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(response.status).toBe(200);
    expect(response.body.user.id).toBe(adminUserId);
    expect(response.body.csrfToken).toBe(csrf);
    expect(response.headers["set-cookie"][0]).toContain(cookie);
    expect(response.headers["set-cookie"][0]).toContain("Max-Age=34560000");
  });

  it("revokes a persistent session on logout even if its cookie is reused", async () => {
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "ChangeMe123!" });
    expect(login.status).toBe(200);
    const logoutCookie = login.headers["set-cookie"][0].split(";")[0];
    const logout = await request(app).post("/api/auth/logout")
      .set("Cookie", logoutCookie).set("x-csrf-token", login.body.csrfToken);
    expect(logout.status).toBe(200);
    expect(logout.headers["set-cookie"].at(-1)).toContain("Expires=Thu, 01 Jan 1970");
    const response = await request(app).get("/api/auth/me").set("Cookie", logoutCookie);
    expect(response.status).toBe(401);
    expect((await request(app).get("/api/auth/me").set("Cookie", cookie)).status).toBe(200);
  });

  it("rejects state changes without CSRF", async () => {
    const response = await request(app).post("/api/staff/projects").set("Cookie", cookie).send({ name: "No CSRF" });
    expect(response.status).toBe(403);
  });

  it("shows admin phone push readiness and explains why a test cannot send without VAPID", async () => {
    const status = await request(app).get("/api/staff/system/storage").set("Cookie", cookie);
    expect(status.status).toBe(200);
    expect(status.body.pushConfigured).toBe(false);
    expect(status.body.pushSubscriptions).toBe(0);

    const test = await request(app).post("/api/staff/system/push/test")
      .set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(test.status).toBe(503);
    expect(test.body.error).toContain("VAPID_PUBLIC_KEY");
  });

  it("lets a signed-in user update their own profile", async () => {
    const changed = await request(app).patch("/api/staff/profile")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "DTU Administrator", email: "admin.updated@example.com" });
    expect(changed.status).toBe(200);
    const profile = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(profile.body.user).toMatchObject({ name: "DTU Administrator", email: "admin.updated@example.com" });
    const invalid = await request(app).patch("/api/staff/profile")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "DTU Administrator", email: "invalid" });
    expect(invalid.status).toBe(400);
  });

  it("lets a lead or admin correct a project requester email", async () => {
    const submitted = await request(app).post("/api/public/requests")
      .field("requesterName", "Request Owner")
      .field("department", "Quality")
      .field("email", "typo@example.com")
      .field("title", "Correct the request contact")
      .field("currentProblem", "The existing request email is incorrect")
      .field("desiredOutcome", "Notifications reach the right person")
      .field("urgency", "medium");
    expect(submitted.status).toBe(201);
    const row = db.prepare("SELECT id FROM project_requests WHERE request_no = ?").get(submitted.body.requestNo) as { id: number };
    const oldLinks = db.prepare("SELECT COUNT(*) AS count FROM public_tracking_tokens WHERE project_request_id = ?").get(row.id) as { count: number };
    expect(oldLinks.count).toBeGreaterThan(0);
    const changed = await request(app).patch(`/api/staff/requests/${row.id}/requester-email`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ email: "correct@example.com" });
    expect(changed.status).toBe(200);
    const detail = await request(app).get(`/api/staff/requests/${row.id}`).set("Cookie", cookie);
    expect(detail.body.item.requester_email).toBe("correct@example.com");
    const remainingLinks = db.prepare("SELECT COUNT(*) AS count FROM public_tracking_tokens WHERE project_request_id = ?").get(row.id) as { count: number };
    expect(remainingLinks.count).toBe(0);
    const invalid = await request(app).patch(`/api/staff/requests/${row.id}/requester-email`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ email: "not-an-email" });
    expect(invalid.status).toBe(400);
  });

  it("creates and safely manages a staff account", async () => {
    const created = await request(app).post("/api/staff/users")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({
        username: "managed.user",
        name: "Managed User",
        email: "managed@example.com",
        role: "member",
        password: "Temporary123!"
      });
    expect(created.status).toBe(201);
    managedUserId = created.body.id;

    const updated = await request(app).patch(`/api/staff/users/${managedUserId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ email: "updated@example.com", active: false });
    expect(updated.status).toBe(200);
    const row = db.prepare("SELECT email, active FROM users WHERE id = ?").get(managedUserId) as { email: string; active: number };
    expect(row.email).toBe("updated@example.com");
    expect(row.active).toBe(0);

    const selfDisable = await request(app).patch(`/api/staff/users/${adminUserId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ active: false });
    expect(selfDisable.status).toBe(400);
  });

  it("assigns one task to several people and notifies each of them", async () => {
    const active = await request(app).patch(`/api/staff/users/${managedUserId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ active: true });
    expect(active.status).toBe(200);
    const created = await request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type: "task", title: "Prepare shared report", assigneeIds: [adminUserId, managedUserId], status: "assigned" });
    expect(created.status).toBe(201);
    const detail = await request(app).get(`/api/staff/tickets/${created.body.id}`).set("Cookie", cookie);
    expect(detail.body.item.assignees.map((user: { id: number }) => user.id).sort((left: number, right: number) => left - right)).toEqual([adminUserId, managedUserId].sort((left, right) => left - right));
    const assigned = db.prepare("SELECT user_id FROM notifications WHERE type = 'assignment' AND link = ? ORDER BY user_id")
      .all(`/tickets/${created.body.id}`) as Array<{ user_id: number }>;
    expect(assigned.map(row => row.user_id)).toEqual([adminUserId, managedUserId].sort((left, right) => left - right));
    const wallboard = await request(app).get("/api/wallboard");
    expect(wallboard.body.tickets.find((item: { id: number }) => item.id === created.body.id).assignee_name).toContain("Managed User");
  });

  it("renders ordinary alerts in the branded email template", () => {
    const html = standardEmailHtml("Assignment <ready>", "Please open the new task.");
    expect(html).toContain("Digital Transformation Unit");
    expect(html).toContain("Assignment &lt;ready&gt;");
    expect(html).not.toContain("Assignment <ready>");
  });

  it("keeps completion evidence on tasks and calculates separate project task progress", async () => {
    const project = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Completion evidence project", departmentName: "DTU" });
    expect(project.status).toBe(201);
    const createTask = (projectId: number | null, title: string) => request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type: "task", title, projectId });
    const first = await createTask(project.body.id, "Deliver first document");
    const second = await createTask(project.body.id, "Deliver second document");
    const general = await createTask(null, "Complete general work");
    expect([first.status, second.status, general.status]).toEqual([201, 201, 201]);

    const completed = await request(app).post(`/api/staff/tickets/${first.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("note", "Final document and proof attached")
      .attach("attachments", Buffer.from("%PDF-1.4\nCompletion proof"), { filename: "proof.pdf", contentType: "application/pdf" });
    expect(completed.status).toBe(200);
    const detail = await request(app).get(`/api/staff/tickets/${first.body.id}`).set("Cookie", cookie);
    expect(detail.body.item.status).toBe("resolved");
    expect(detail.body.comments.find((comment: { is_completion: number }) => comment.is_completion).body).toBe("Final document and proof attached");
    expect(detail.body.attachments[0].original_name).toBe("proof.pdf");
    const download = await request(app).get(`/api/staff/attachments/${detail.body.attachments[0].id}`).set("Cookie", cookie);
    expect(download.status).toBe(200);
    const projectDetail = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(projectDetail.body.project).toMatchObject({ progress: 0, task_total: 2, task_completed: 1, task_progress: 50 });
    const reopened = await request(app).patch(`/api/staff/tickets/${first.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "in_progress" });
    expect(reopened.status).toBe(200);
    const afterReopen = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(afterReopen.body.project.task_progress).toBe(0);
    const finishedAgain = await request(app).post(`/api/staff/tickets/${first.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Verified after reopening");
    expect(finishedAgain.status).toBe(200);

    const generalCompleted = await request(app).post(`/api/staff/tickets/${general.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "")
      .attach("attachments", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "result.jpg", contentType: "image/jpeg" });
    expect(generalCompleted.status).toBe(200);
    const generalDetail = await request(app).get(`/api/staff/tickets/${general.body.id}`).set("Cookie", cookie);
    const preview = await request(app).get(`/api/staff/attachments/${generalDetail.body.attachments[0].id}/preview`).set("Cookie", cookie);
    expect(preview.status).toBe(200);
    expect(preview.headers["content-type"]).toMatch(/^image\/jpeg/);
    const afterGeneral = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(afterGeneral.body.project.task_progress).toBe(50);
  });

  it("resets a staff password and requires a change on next sign-in", async () => {
    const activated = await request(app).patch(`/api/staff/users/${managedUserId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ active: true });
    expect(activated.status).toBe(200);

    const reset = await request(app).post(`/api/staff/users/${managedUserId}/reset-password`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ password: "Replacement123!" });
    expect(reset.status).toBe(200);

    const login = await request(app).post("/api/auth/login")
      .send({ username: "managed.user", password: "Replacement123!" });
    expect(login.status).toBe(200);
    expect(login.body.mustChangePassword).toBe(true);
    managedCookie = login.headers["set-cookie"][0].split(";")[0];
    managedCsrf = login.body.csrfToken;
  });

  it("lets a staff member run their own phone push diagnostic", async () => {
    const result = await request(app).post("/api/staff/push/test")
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf);
    expect(result.status).toBe(503);
    expect(result.body.error).toContain("VAPID_PUBLIC_KEY");
  });

  it("tracks each shared-task completion and its evidence separately", async () => {
    const project = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Shared delivery project", departmentName: "DTU" });
    expect(project.status).toBe(201);
    const task = await request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type: "task", title: "Each person submits their own proof", projectId: project.body.id,
        assigneeIds: [adminUserId, managedUserId], status: "assigned" });
    expect(task.status).toBe(201);
    const before = await request(app).get("/api/staff/dashboard").set("Cookie", managedCookie);

    const first = await request(app).post(`/api/staff/tickets/${task.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf)
      .field("note", "My own deliverable is ready")
      .attach("attachments", Buffer.from("%PDF-1.4\nIndividual evidence"), { filename: "member-proof.pdf", contentType: "application/pdf" });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ completed: 1, total: 2, allComplete: false });
    const detail = await request(app).get(`/api/staff/tickets/${task.body.id}`).set("Cookie", cookie);
    expect(detail.body.item.status).toBe("in_progress");
    expect(detail.body.item.assignee_completed).toBe(1);
    const memberAssignment = detail.body.item.assignees.find((assignee: { id: number }) => assignee.id === managedUserId);
    const adminAssignment = detail.body.item.assignees.find((assignee: { id: number }) => assignee.id === adminUserId);
    expect(memberAssignment.completed_at).toBeTruthy();
    expect(adminAssignment.completed_at).toBeNull();
    expect(detail.body.comments.find((comment: { id: number }) => comment.id === memberAssignment.completion_comment_id).body).toBe("My own deliverable is ready");
    const proof = detail.body.attachments.find((attachment: { comment_id: number }) => attachment.comment_id === memberAssignment.completion_comment_id);
    expect(proof.original_name).toBe("member-proof.pdf");
    const preview = await request(app).get(`/api/staff/attachments/${proof.id}/preview`).set("Cookie", managedCookie);
    expect(preview.status).toBe(200);
    expect(preview.headers["content-type"]).toContain("application/pdf");
    const wallDetail = await request(app).get(`/api/wallboard/work/${task.body.id}`);
    expect(wallDetail.status).toBe(200);
    expect(wallDetail.body.item).toMatchObject({ title: "Each person submits their own proof", status: "in_progress" });
    expect(wallDetail.body.item.assignees).toHaveLength(2);
    expect(wallDetail.body.submissions[0].body).toBe("My own deliverable is ready");
    expect(wallDetail.body.attachments[0].original_name).toBe("member-proof.pdf");
    const wallFile = await request(app).get(`/api/wallboard/completion-files/${proof.id}`);
    expect(wallFile.status).toBe(200);
    expect(wallFile.headers["content-type"]).toContain("application/pdf");
    expect((await request(app).get(`/api/wallboard/work/${task.body.id}`).set("Host", "report.example.com")).status).toBe(404);
    expect((await request(app).get(`/api/wallboard/completion-files/${proof.id}`).set("Host", "report.example.com")).status).toBe(404);
    const progress = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(progress.body.project).toMatchObject({ progress: 0, task_total: 1, task_completed: 0, task_progress: 50 });
    const after = await request(app).get("/api/staff/dashboard").set("Cookie", managedCookie);
    expect(after.body.stats.personalOpen).toBe(before.body.stats.personalOpen - 1);
    expect(after.body.myWork.some((item: { id: number }) => item.id === task.body.id)).toBe(false);

    const edited = await request(app).patch(`/api/staff/tickets/${task.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ priority: "high", assigneeIds: [adminUserId, managedUserId] });
    expect(edited.status).toBe(200);
    const afterEdit = await request(app).get(`/api/staff/tickets/${task.body.id}`).set("Cookie", cookie);
    expect(afterEdit.body.item.assignee_completed).toBe(1);

    const repeated = await request(app).post(`/api/staff/tickets/${task.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).field("note", "Again");
    expect(repeated.status).toBe(409);
    const memberClose = await request(app).patch(`/api/staff/tickets/${task.body.id}`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ status: "resolved" });
    expect(memberClose.status).toBe(403);
    const adminClose = await request(app).patch(`/api/staff/tickets/${task.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "resolved" });
    expect(adminClose.status).toBe(409);

    const second = await request(app).post(`/api/staff/tickets/${task.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Admin deliverable ready");
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ completed: 2, total: 2, allComplete: true });
    const finished = await request(app).get(`/api/staff/tickets/${task.body.id}`).set("Cookie", cookie);
    expect(finished.body.item.status).toBe("resolved");
    expect((await request(app).get(`/api/wallboard/work/${task.body.id}`)).status).toBe(404);
    const completeProgress = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(completeProgress.body.project).toMatchObject({ task_completed: 1, task_progress: 100 });

    const reopened = await request(app).patch(`/api/staff/tickets/${task.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "in_progress" });
    expect(reopened.status).toBe(200);
    const reset = await request(app).get(`/api/staff/tickets/${task.body.id}`).set("Cookie", cookie);
    expect(reset.body.item.assignee_completed).toBe(0);
    expect(reset.body.comments.filter((comment: { is_completion: number }) => comment.is_completion)).toHaveLength(2);
    const resetProgress = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(resetProgress.body.project).toMatchObject({ task_completed: 0, task_progress: 0 });
  });

  it("completes a group task once for all assignees and preserves evidence across mode changes", async () => {
    const project = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Group delivery project", departmentName: "DTU" });
    expect(project.status).toBe(201);
    const task = await request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type: "task", completionMode: "group", title: "Deliver as one team", projectId: project.body.id,
        assigneeIds: [adminUserId, managedUserId], status: "assigned" });
    expect(task.status).toBe(201);
    const blockedClose = await request(app).patch(`/api/staff/tickets/${task.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "resolved" });
    expect(blockedClose.status).toBe(409);
    const before = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(before.body.project).toMatchObject({ task_total: 1, task_completed: 0, task_progress: 0 });
    const empty = await request(app).post(`/api/staff/tickets/${task.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).field("note", "");
    expect(empty.status).toBe(400);

    const completed = await request(app).post(`/api/staff/tickets/${task.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf)
      .field("note", "Team deliverable approved")
      .attach("attachments", Buffer.from("%PDF-1.4\nGroup evidence"), { filename: "team-proof.pdf", contentType: "application/pdf" });
    expect(completed.status).toBe(200);
    expect(completed.body.allComplete).toBe(true);
    const detail = await request(app).get(`/api/staff/tickets/${task.body.id}`).set("Cookie", cookie);
    expect(detail.body.item).toMatchObject({ completion_mode: "group", status: "resolved", assignee_total: 2, assignee_completed: 0 });
    expect(detail.body.comments.some((comment: { body: string }) => comment.body === "Team deliverable approved")).toBe(true);
    expect(detail.body.attachments[0].original_name).toBe("team-proof.pdf");
    const after = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(after.body.project).toMatchObject({ task_completed: 1, task_progress: 100 });
    const repeated = await request(app).post(`/api/staff/tickets/${task.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Again");
    expect(repeated.status).toBe(409);

    const changed = await request(app).patch(`/api/staff/tickets/${task.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ completionMode: "individual", status: "resolved" });
    expect(changed.status).toBe(200);
    const reset = await request(app).get(`/api/staff/tickets/${task.body.id}`).set("Cookie", cookie);
    expect(reset.body.item).toMatchObject({ completion_mode: "individual", status: "in_progress", assignee_completed: 0 });
    expect(reset.body.comments.filter((comment: { is_completion: number }) => comment.is_completion)).toHaveLength(1);
    expect(reset.body.attachments[0].original_name).toBe("team-proof.pdf");
    const resetProgress = await request(app).get(`/api/staff/projects/${project.body.id}`).set("Cookie", cookie);
    expect(resetProgress.body.project).toMatchObject({ task_completed: 0, task_progress: 0 });
  });

  it("supports individual issue evidence and switching an issue to group completion", async () => {
    const issue = await request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type: "issue", completionMode: "individual", title: "Investigate display together",
        assigneeIds: [adminUserId, managedUserId], status: "assigned" });
    expect(issue.status).toBe(201);
    const forbidden = await request(app).patch(`/api/staff/tickets/${issue.body.id}`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ completionMode: "group" });
    expect(forbidden.status).toBe(403);
    const partial = await request(app).post(`/api/staff/tickets/${issue.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).field("note", "My investigation is ready")
      .attach("attachments", Buffer.from("%PDF-1.4\nIssue evidence"), { filename: "issue-proof.pdf", contentType: "application/pdf" });
    expect(partial.status).toBe(200);
    expect(partial.body).toMatchObject({ completed: 1, total: 2, allComplete: false });
    const partialDetail = await request(app).get(`/api/staff/tickets/${issue.body.id}`).set("Cookie", cookie);
    expect(partialDetail.body.item).toMatchObject({ status: "in_progress", assignee_completed: 1 });
    const blockedClose = await request(app).patch(`/api/staff/tickets/${issue.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "closed" });
    expect(blockedClose.status).toBe(409);
    const finalPart = await request(app).post(`/api/staff/tickets/${issue.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Display repaired");
    expect(finalPart.body.allComplete).toBe(true);
    const changed = await request(app).patch(`/api/staff/tickets/${issue.body.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ completionMode: "group" });
    expect(changed.status).toBe(200);
    const reset = await request(app).get(`/api/staff/tickets/${issue.body.id}`).set("Cookie", cookie);
    expect(reset.body.item).toMatchObject({ type: "issue", completion_mode: "group", status: "in_progress", assignee_completed: 0 });
    expect(reset.body.comments.filter((comment: { is_completion: number }) => comment.is_completion)).toHaveLength(2);
    expect(reset.body.attachments[0].original_name).toBe("issue-proof.pdf");
    const team = await request(app).post(`/api/staff/tickets/${issue.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).field("note", "Verified for the whole team");
    expect(team.status).toBe(200);
    expect(team.body.allComplete).toBe(true);
    const done = await request(app).get(`/api/staff/tickets/${issue.body.id}`).set("Cookie", cookie);
    expect(done.body.item.status).toBe("resolved");
    const defaultIssue = await request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ type: "issue", title: "Default team completion" });
    const defaultDetail = await request(app).get(`/api/staff/tickets/${defaultIssue.body.id}`).set("Cookie", cookie);
    expect(defaultDetail.body.item.completion_mode).toBe("group");
  });

  it.each(["issue", "task"])("lets an unassigned admin complete group %s with evidence", async type => {
    const create = async (completionMode: string, assigneeId: number) => request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type, completionMode, title: "Team work managed by administrator", assigneeIds: [assigneeId], status: "assigned" });
    const group = await create("group", managedUserId);
    expect(group.status).toBe(201);
    const empty = await request(app).post(`/api/staff/tickets/${group.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "");
    expect(empty.status).toBe(400);
    const complete = await request(app).post(`/api/staff/tickets/${group.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Administrator verified the team's delivery");
    expect(complete.status).toBe(200);
    expect(complete.body.allComplete).toBe(true);
    const detail = await request(app).get(`/api/staff/tickets/${group.body.id}`).set("Cookie", cookie);
    expect(detail.body.item).toMatchObject({ status: "resolved", assignee_total: 1 });
    expect(detail.body.comments.find((comment: { is_completion: number }) => comment.is_completion))
      .toMatchObject({ author_user_id: adminUserId, body: "Administrator verified the team's delivery" });
    const individual = await create("individual", managedUserId);
    const blockedIndividual = await request(app).post(`/api/staff/tickets/${individual.body.id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Cannot submit another person's part");
    expect(blockedIndividual.status).toBe(403);
    const memberGroup = await create("group", adminUserId);
    const blockedMember = await request(app).post(`/api/staff/tickets/${memberGroup.body.id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).field("note", "Not assigned to this team");
    expect(blockedMember.status).toBe(403);
  });

  it.each(["task", "issue"])("lets admin finish an individual %s for all remaining assignees and delete its evidence", async type => {
    const created = await request(app).post("/api/staff/tickets")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ type, completionMode: "individual", title: "Administrator completion and deletion", assigneeIds: [adminUserId, managedUserId], status: "assigned" });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const partial = await request(app).post(`/api/staff/tickets/${id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("note", "Earlier personal submission");
    expect(partial.body.allComplete).toBe(false);
    const forbidden = await request(app).post(`/api/staff/tickets/${id}/complete`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).field("completeAll", "true").field("note", "Attempt admin completion");
    expect(forbidden.status).toBe(403);
    const complete = await request(app).post(`/api/staff/tickets/${id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("completeAll", "true").field("note", "Admin verified all remaining delivery")
      .attach("attachments", Buffer.from("Verified delivery"), { filename: "delivery.txt", contentType: "text/plain" });
    expect(complete.status).toBe(200);
    expect(complete.body.allComplete).toBe(true);
    const detail = await request(app).get(`/api/staff/tickets/${id}`).set("Cookie", cookie);
    expect(detail.body.item).toMatchObject({ status: "resolved", assignee_completed: 2 });
    const ownAssignment = detail.body.item.assignees.find((person: { id: number }) => person.id === adminUserId);
    expect(ownAssignment.completion_comment_id).toBe(partial.body.commentId);
    expect(detail.body.comments).toHaveLength(2);
    const repeated = await request(app).post(`/api/staff/tickets/${id}/complete`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("completeAll", "true").field("note", "Again");
    expect(repeated.status).toBe(409);
    const attachment = db.prepare("SELECT stored_name FROM attachments WHERE work_item_id = ?").get(id) as { stored_name: string };
    expect(fs.existsSync(path.join(paths.uploads, attachment.stored_name))).toBe(true);
    const denied = await request(app).delete(`/api/staff/tickets/${id}`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf);
    expect(denied.status).toBe(403);
    const missingCsrf = await request(app).delete(`/api/staff/tickets/${id}`).set("Cookie", cookie);
    expect(missingCsrf.status).toBe(403);
    const removed = await request(app).delete(`/api/staff/tickets/${id}`).set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(removed.status).toBe(204);
    expect(db.prepare("SELECT id FROM work_items WHERE id = ?").get(id)).toBeUndefined();
    expect(db.prepare("SELECT id FROM comments WHERE work_item_id = ?").all(id)).toHaveLength(0);
    expect(db.prepare("SELECT id FROM attachments WHERE work_item_id = ?").all(id)).toHaveLength(0);
    expect(db.prepare("SELECT user_id FROM work_item_assignees WHERE work_item_id = ?").all(id)).toHaveLength(0);
    expect(fs.existsSync(path.join(paths.uploads, attachment.stored_name))).toBe(false);
    expect(db.prepare("SELECT action FROM audit_events WHERE entity_type = 'work_item' AND entity_id = ? AND action = 'work_item_deleted'").get(id)).toBeDefined();
    const missing = await request(app).delete(`/api/staff/tickets/${id}`).set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(missing.status).toBe(404);
  });

  it("creates a project and accepts a QR issue report", async () => {
    const created = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Smart Production Board", departmentName: "Production", description: "Digital production status", priority: "high" });
    expect(created.status).toBe(201);
    briefingProjectId = created.body.id;
    const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(created.body.id) as { qr_token: string };
    const issue = await request(app).post(`/api/public/projects/${project.qr_token}/issues`)
      .field("reporterName", "Test Reporter").field("department", "Quality")
      .field("title", "Display is offline").field("description", "The display has been offline since this morning.")
      .field("urgency", "high");
    expect(issue.status).toBe(201);
    expect(issue.body.ticketNo).toMatch(/^TKT-/);
    expect(issue.body.trackingUrl).toContain("/track/");
    const storedIssue = db.prepare("SELECT reporter_department, reporter_email FROM work_items WHERE ticket_no = ?").get(issue.body.ticketNo) as { reporter_department: string; reporter_email: string | null };
    expect(storedIssue.reporter_department).toBe("Quality");
    expect(storedIssue.reporter_email).toBeNull();
  });

  it("gives a portfolio one QR label that its projects share, and lets a reporter pick the system", async () => {
    const group = await request(app).post("/api/staff/monthly-review/groups").set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "QR Portfolio", summary: "", projectIds: [briefingProjectId] });
    expect(group.status).toBe(201);
    const added = await request(app).post("/api/staff/projects").set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Line Display", departmentName: "Production", groupId: group.body.id });
    expect(added.status).toBe(201);
    expect((db.prepare("SELECT group_id FROM projects WHERE id = ?").get(added.body.id) as { group_id: number }).group_id).toBe(group.body.id);
    const missingGroup = await request(app).post("/api/staff/projects").set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Orphan Display", departmentName: "Production", groupId: 999999 });
    expect(missingGroup.status).toBe(400);

    const shared = await request(app).get(`/api/staff/projects/${added.body.id}/qr`).set("Cookie", cookie);
    expect(shared.body).toMatchObject({ kind: "portfolio", portfolio: { id: group.body.id, name: "QR Portfolio", project_count: 2 } });
    const direct = await request(app).get(`/api/staff/portfolios/${group.body.id}/qr`).set("Cookie", cookie);
    expect(direct.body.url).toBe(shared.body.url);
    const token = String(shared.body.url).split("/p/")[1];

    const scanned = await request(app).get(`/api/public/projects/${token}`);
    expect(scanned.body.portfolio.name).toBe("QR Portfolio");
    expect(scanned.body.portfolio.projects.map((item: { id: number }) => item.id).sort()).toEqual([briefingProjectId, added.body.id].sort());
    expect(JSON.stringify(scanned.body)).not.toContain("qr_token");

    const report = (projectId?: number) => {
      const call = request(app).post(`/api/public/projects/${token}/issues`)
        .field("reporterName", "Line Lead").field("department", "Production")
        .field("title", "Display frozen").field("description", "The line display froze during the shift.").field("urgency", "medium");
      return projectId ? call.field("projectId", String(projectId)) : call;
    };
    expect((await report()).status).toBe(400);
    expect((await report(424242)).status).toBe(400);
    const filed = await report(added.body.id);
    expect(filed.status).toBe(201);
    expect((db.prepare("SELECT project_id FROM work_items WHERE ticket_no = ?").get(filed.body.ticketNo) as { project_id: number }).project_id).toBe(added.body.id);

    await request(app).delete(`/api/staff/monthly-review/groups/${group.body.id}`).set("Cookie", cookie).set("x-csrf-token", csrf);
    const own = await request(app).get(`/api/staff/projects/${added.body.id}/qr`).set("Cookie", cookie);
    expect(own.body.kind).toBe("project");
  });

  it("stores up to four titled system links for a project", async () => {
    const updated = await request(app).patch(`/api/staff/projects/${briefingProjectId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({
        links: [
          { title: "Live system", url: "https://production.example.com" },
          { title: "Admin console", url: "admin.example.com/console" },
          { title: "", url: "" }
        ]
      });
    expect(updated.status).toBe(200);

    const detail = await request(app).get(`/api/staff/projects/${briefingProjectId}`).set("Cookie", cookie);
    expect(detail.status).toBe(200);
    expect(detail.body.links).toHaveLength(2);
    expect(detail.body.links[0]).toMatchObject({ title: "Live system", url: "https://production.example.com/" });
    expect(detail.body.links[1]).toMatchObject({ title: "Admin console", url: "https://admin.example.com/console" });

    const adminDirectory = await request(app).get("/api/staff/project-links").set("Cookie", cookie);
    expect(adminDirectory.status).toBe(200);
    expect(adminDirectory.body.linkCount).toBe(2);
    expect(adminDirectory.body.projects[0]).toMatchObject({
      id: briefingProjectId,
      name: "Smart Production Board",
      links: [
        { title: "Live system", url: "https://production.example.com/" },
        { title: "Admin console", url: "https://admin.example.com/console" }
      ]
    });

    const memberDirectory = await request(app).get("/api/staff/project-links").set("Cookie", managedCookie);
    expect(memberDirectory.status).toBe(200);
    expect(memberDirectory.body.projects[0].links).toHaveLength(2);

    const briefingList = await request(app).get("/api/staff/briefing").set("Cookie", cookie);
    expect(briefingList.status).toBe(200);
    const briefingProject = briefingList.body.projects.find((project: { id: number }) => project.id === briefingProjectId);
    expect(briefingProject.links).toHaveLength(2);

    const briefingDetail = await request(app).get(`/api/staff/briefing/projects/${briefingProjectId}`).set("Cookie", cookie);
    expect(briefingDetail.status).toBe(200);
    expect(briefingDetail.body.links[0]).toMatchObject({ title: "Live system", url: "https://production.example.com/" });

    const tooMany = await request(app).patch(`/api/staff/projects/${briefingProjectId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ links: Array.from({ length: 5 }, (_, index) => ({ title: `Link ${index + 1}`, url: `https://example.com/${index + 1}` })) });
    expect(tooMany.status).toBe(400);
  });

  it("publishes a reusable read-only guest showcase and can close it after a visit", async () => {
    const memberView = await request(app).get("/api/staff/showcase").set("Cookie", managedCookie);
    expect(memberView.status).toBe(403);

    const initial = await request(app).get("/api/staff/showcase").set("Cookie", cookie);
    expect(initial.status).toBe(200);
    expect(initial.body.settings.enabled).toBe(0);
    expect(initial.body.settings.show_pdf_export).toBe(0);
    expect(initial.body.url).toMatch(/^https:\/\/dtutracker\.sugidigital\.org\/showcase\//);
    expect(initial.body.dataUrl).toMatch(/^data:image\/png;base64,/);
    const originalUrl = initial.body.url;
    const token = originalUrl.split("/showcase/")[1];

    const secondProject = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Visitor Display System", departmentName: "DTU", description: "Second showcase system", priority: "medium" });
    expect(secondProject.status).toBe(201);
    const reordered = await request(app).patch("/api/staff/showcase/order")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ projectIds: [secondProject.body.id, briefingProjectId] });
    expect(reordered.status).toBe(200);
    const orderedView = await request(app).get("/api/staff/showcase").set("Cookie", cookie);
    expect(orderedView.body.projects.slice(0, 2).map((project: { id: number }) => project.id))
      .toEqual([secondProject.body.id, briefingProjectId]);

    const card = await request(app).patch(`/api/staff/showcase/projects/${briefingProjectId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("visible", "true")
      .field("sortOrder", "1")
      .field("title", "Smart Production")
      .field("summary", "A visitor-safe overview of the production display.")
      .field("category", "Operations")
      .field("storyEyebrow", "Factory intelligence")
      .field("storyTitle", "A smarter production picture")
      .field("overviewLabel", "The platform")
      .field("challengeLabel", "The bottleneck")
      .field("solutionLabel", "Our approach")
      .field("functionsLabel", "What teams gain")
      .field("overview", "A production visibility platform that brings operational information into one focused workspace.")
      .field("problem", "Teams previously relied on fragmented status updates and manual follow-up.")
      .field("solution", "The system presents current work, progress, and exceptions in a clear visual workflow.")
      .field("features", "Live production overview\nProgress tracking\nException highlighting")
      .field("impact", "Leaders can understand the current production picture more quickly.")
      .field("contribution", "Designed and developed by the Digital Transformation Unit.")
      .field("technologies", "React\nExpress\nSQLite")
      .field("imageMode", "custom")
      .attach("image", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "showcase.jpg", contentType: "image/jpeg" });
    expect(card.status).toBe(200);

    const galleryUpload = await request(app).post(`/api/staff/showcase/projects/${briefingProjectId}/gallery/upload`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .attach("images", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "dashboard.jpg", contentType: "image/jpeg" })
      .attach("images", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), { filename: "workflow.png", contentType: "image/png" });
    expect(galleryUpload.status).toBe(201);
    expect(galleryUpload.body.ids).toHaveLength(2);
    for (const slot of ["overview", "challenge", "solution"]) {
      const upload = await request(app).post(`/api/staff/showcase/projects/${briefingProjectId}/story-images/${slot}`)
        .set("Cookie", cookie).set("x-csrf-token", csrf)
        .attach("image", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: `${slot}.jpg`, contentType: "image/jpeg" });
      expect(upload.status).toBe(201);
    }
    const storyImages = await request(app).get(`/api/staff/showcase/projects/${briefingProjectId}/story-images`).set("Cookie", cookie);
    expect(Object.keys(storyImages.body.images).sort()).toEqual(["challenge", "overview", "solution"]);
    expect((await request(app).get(`/api/public/showcase/${token}/projects/${briefingProjectId}/story-images/overview`)).status).toBe(404);
    const caption = await request(app).patch(`/api/staff/showcase/gallery/${galleryUpload.body.ids[0]}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ caption: "Production dashboard" });
    expect(caption.status).toBe(200);

    const opened = await request(app).patch("/api/staff/showcase")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ enabled: true, title: "DTU Systems", intro: "A safe visitor portfolio.", pcEyebrow: "Factory innovation" });
    expect(opened.status).toBe(200);

    const publicView = await request(app).get(`/api/public/showcase/${token}`);
    expect(publicView.status).toBe(200);
    expect(publicView.body.title).toBe("DTU Systems");
    expect(publicView.body.pcEyebrow).toBe("Factory innovation");
    expect(publicView.body.showPdfExport).toBe(false);
    expect(publicView.body.projects).toHaveLength(1);
    expect(publicView.body.projects[0]).toMatchObject({
      id: briefingProjectId,
      name: "Smart Production",
      category: "Operations",
      summary: "A visitor-safe overview of the production display."
    });
    expect(publicView.body.projects[0]).not.toHaveProperty("url");
    expect(publicView.body.projects[0]).not.toHaveProperty("links");
    expect(publicView.body.projects[0]).toMatchObject({
      galleryCount: 3,
      featureCount: 3,
      highlights: ["Live production overview", "Progress tracking", "Exception highlighting"]
    });
    const image = await request(app).get(publicView.body.projects[0].imageUrl);
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toContain("image/jpeg");

    const detail = await request(app).get(`/api/public/showcase/${token}/projects/${briefingProjectId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.project).toMatchObject({
      name: "Smart Production",
      storyEyebrow: "Factory intelligence",
      storyTitle: "A smarter production picture",
      overviewLabel: "The platform",
      challengeLabel: "The bottleneck",
      solutionLabel: "Our approach",
      functionsLabel: "What teams gain",
      problem: "Teams previously relied on fragmented status updates and manual follow-up.",
      features: ["Live production overview", "Progress tracking", "Exception highlighting"],
      technologies: ["React", "Express", "SQLite"]
    });
    expect(detail.body.project).not.toHaveProperty("url");
    expect(detail.body.project).not.toHaveProperty("links");
    expect(detail.body.gallery).toHaveLength(2);
    expect(Object.keys(detail.body.storyImages).sort()).toEqual(["challenge", "overview", "solution"]);
    const storyImage = await request(app).get(detail.body.storyImages.overview);
    expect(storyImage.status).toBe(200);
    expect(storyImage.headers["content-type"]).toContain("image/jpeg");
    const replacedStoryImage = await request(app).post(`/api/staff/showcase/projects/${briefingProjectId}/story-images/overview`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .attach("image", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), { filename: "new-overview.png", contentType: "image/png" });
    expect(replacedStoryImage.status).toBe(201);
    const replacedDetail = await request(app).get(`/api/public/showcase/${token}/projects/${briefingProjectId}`);
    expect(replacedDetail.body.storyImages.overview).not.toBe(detail.body.storyImages.overview);
    expect((await request(app).get(replacedDetail.body.storyImages.overview)).headers["content-type"]).toContain("image/png");
    const removedStoryImage = await request(app).delete(`/api/staff/showcase/projects/${briefingProjectId}/story-images/challenge`)
      .set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(removedStoryImage.status).toBe(200);
    expect((await request(app).get(`/api/public/showcase/${token}/projects/${briefingProjectId}/story-images/challenge`)).status).toBe(404);
    expect(detail.body.gallery[0].caption).toBe("Production dashboard");
    const galleryImage = await request(app).get(detail.body.gallery[0].imageUrl);
    expect(galleryImage.status).toBe(200);
    expect(galleryImage.headers["content-type"]).toContain("image/jpeg");

    const portfolioPdf = await request(app).get(`/api/public/showcase/${token}/portfolio.pdf`);
    expect(portfolioPdf.status).toBe(200);
    expect(portfolioPdf.headers["content-type"]).toContain("application/pdf");
    expect(portfolioPdf.headers["content-disposition"]).toContain("DTU-Digital-Innovation-Portfolio.pdf");
    expect(Buffer.isBuffer(portfolioPdf.body)).toBe(true);
    expect(portfolioPdf.body.subarray(0, 5).toString()).toBe("%PDF-");

    const showPdf = await request(app).patch("/api/staff/showcase")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ showPdfExport: true });
    expect(showPdf.status).toBe(200);
    expect((await request(app).get(`/api/public/showcase/${token}`)).body.showPdfExport).toBe(true);
    const hidePdf = await request(app).patch("/api/staff/showcase")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ showPdfExport: false });
    expect(hidePdf.status).toBe(200);
    expect((await request(app).get(`/api/public/showcase/${token}`)).body.showPdfExport).toBe(false);

    const closed = await request(app).patch("/api/staff/showcase")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ enabled: false });
    expect(closed.status).toBe(200);
    expect((await request(app).get(`/api/public/showcase/${token}`)).status).toBe(410);
    expect((await request(app).get(`/api/public/showcase/${token}/portfolio.pdf`)).status).toBe(410);

    await request(app).patch("/api/staff/showcase")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ enabled: true });
    const reused = await request(app).get("/api/staff/showcase").set("Cookie", cookie);
    expect(reused.body.url).toBe(originalUrl);
    expect((await request(app).get(`/api/public/showcase/${token}`)).status).toBe(200);
  });

  it("lets admins change and clear a project owner", async () => {
    const assigned = await request(app).patch(`/api/staff/projects/${briefingProjectId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ ownerId: managedUserId });
    expect(assigned.status).toBe(200);

    const withOwner = await request(app).get(`/api/staff/projects/${briefingProjectId}`).set("Cookie", cookie);
    expect(withOwner.body.project.owner_id).toBe(managedUserId);
    expect(withOwner.body.project.owner_name).toBe("Managed User");

    const cleared = await request(app).patch(`/api/staff/projects/${briefingProjectId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ ownerId: null });
    expect(cleared.status).toBe(200);

    const withoutOwner = await request(app).get(`/api/staff/projects/${briefingProjectId}`).set("Cookie", cookie);
    expect(withoutOwner.body.project.owner_id).toBeNull();
    expect(withoutOwner.body.project.owner_name).toBeNull();
  });

  it("gives a project several owners, lead first, and lists them all", async () => {
    const adminId = (db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: number }).id;
    const created = await request(app).post("/api/staff/projects").set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Shared Ownership Board", departmentName: "Production", ownerIds: [managedUserId, adminId, managedUserId] });
    expect(created.status).toBe(201);
    const detail = await request(app).get(`/api/staff/projects/${created.body.id}`).set("Cookie", cookie);
    expect(detail.body.project.owner_id).toBe(managedUserId);
    expect(detail.body.project.owners.map((owner: { id: number }) => owner.id)).toEqual([managedUserId, adminId]);
    expect(detail.body.project.owner_name).toMatch(/^Managed User, /);
    const listed = (await request(app).get("/api/staff/projects").set("Cookie", cookie)).body.find((item: { id: number }) => item.id === created.body.id);
    expect(listed.team.filter((member: { owner: boolean }) => member.owner).map((member: { id: number }) => member.id).sort()).toEqual([managedUserId, adminId].sort());

    const reordered = await request(app).patch(`/api/staff/projects/${created.body.id}`).set("Cookie", cookie).set("x-csrf-token", csrf).send({ ownerIds: [adminId] });
    expect(reordered.status).toBe(200);
    const after = await request(app).get(`/api/staff/projects/${created.body.id}`).set("Cookie", cookie);
    expect(after.body.project.owner_id).toBe(adminId);
    expect(after.body.project.owners).toHaveLength(1);
    const unknown = await request(app).patch(`/api/staff/projects/${created.body.id}`).set("Cookie", cookie).set("x-csrf-token", csrf).send({ ownerIds: [987654] });
    expect(unknown.status).toBe(400);
  });

  it("lets an owner be just a name, next to staff owners", async () => {
    const send = (method: "post" | "patch", url: string, body: object) => request(app)[method](`/api/staff/projects${url}`).set("Cookie", cookie).set("x-csrf-token", csrf).send(body);
    const created = await send("post", "", { name: "Built by its champion", departmentName: "HR", owners: ["  Cik   Adnan ", managedUserId, "cik adnan"] });
    expect(created.status).toBe(201);
    const project = async () => (await request(app).get(`/api/staff/projects/${created.body.id}`).set("Cookie", cookie)).body.project;
    expect(await project()).toMatchObject({ owner_id: managedUserId, owners: [{ id: null, name: "Cik Adnan" }, { id: managedUserId }] });
    expect((await project()).owner_name).toMatch(/^Cik Adnan, Managed/);
    const listed = (await request(app).get("/api/staff/projects").set("Cookie", cookie)).body.find((item: { id: number }) => item.id === created.body.id);
    expect(listed.team).toEqual(expect.arrayContaining([{ id: "Cik Adnan", name: "Cik Adnan", owner: true }]));

    // Other edits leave the owners alone; a name can also be the only owner.
    await send("patch", `/${created.body.id}`, { priority: "high" });
    expect((await project()).owners).toHaveLength(2);
    expect((await send("patch", `/${created.body.id}`, { owners: ["Puan Siti"] })).status).toBe(200);
    expect(await project()).toMatchObject({ owner_id: null, owner_name: "Puan Siti", owners: [{ id: null, name: "Puan Siti" }] });
    expect((await send("patch", `/${created.body.id}`, { owners: [" "] })).status).toBe(400);
    expect((await send("patch", `/${created.body.id}`, { owners: ["Puan Siti", 987654] })).status).toBe(400);
  });

  it("keeps a per-project DTU log that feeds the next progress update", async () => {
    const created = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Stability Log Project", departmentName: "DTU", priority: "medium" });
    expect(created.status).toBe(201);
    const projectId = created.body.id;
    const other = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Unrelated Log Project", departmentName: "DTU", priority: "low" });

    const stable = await request(app).post(`/api/staff/projects/${projectId}/logs`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ severity: "stable" });
    expect(stable.status).toBe(201);
    expect(stable.body.entry).toMatchObject({ severity: "stable", resolved: true, summary: "" });

    const vague = await request(app).post(`/api/staff/projects/${projectId}/logs`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ severity: "issue" });
    expect(vague.status).toBe(400);
    const future = await request(app).post(`/api/staff/projects/${projectId}/logs`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ severity: "stable", logDate: "2999-01-01" });
    expect(future.status).toBe(400);

    const issue = await request(app).post(`/api/staff/projects/${projectId}/logs`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf)
      .send({ severity: "issue", summary: "Line 3 gateway dropped readings for 20 minutes", actionTaken: "Restarted the gateway" });
    expect(issue.status).toBe(201);
    expect(issue.body.entry.resolved).toBe(false);
    await request(app).post(`/api/staff/projects/${other.body.id}/logs`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ severity: "down", summary: "Different system outage" });

    const log = await request(app).get(`/api/staff/projects/${projectId}/logs`).set("Cookie", cookie);
    expect(log.status).toBe(200);
    expect(log.body.entries).toHaveLength(2);
    expect(log.body.open.map((entry: { id: number }) => entry.id)).toEqual([issue.body.entry.id]);
    expect(log.body.days).toHaveLength(14);
    expect(log.body.days.at(-1)).toMatchObject({ date: log.body.today, severity: "issue", count: 2 });
    expect(log.body.sinceLastUpdate).toMatchObject({ total: 2, stable: 1, issue: 1, open: 1 });
    expect(log.body.sinceLastUpdate.highlights[0].summary).toContain("gateway");

    const adminDelete = await request(app).delete(`/api/staff/logs/${issue.body.entry.id}`).set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(adminDelete.status).toBe(200);
    const restored = await request(app).post(`/api/staff/projects/${projectId}/logs`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ severity: "minor", summary: "Dashboard loaded slowly", resolved: false });
    const memberDelete = await request(app).delete(`/api/staff/logs/${restored.body.entry.id}`).set("Cookie", managedCookie).set("x-csrf-token", managedCsrf);
    expect(memberDelete.status).toBe(403);

    const resolved = await request(app).patch(`/api/staff/logs/${restored.body.entry.id}`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ resolved: true });
    expect(resolved.status).toBe(200);
    expect(resolved.body.entry).toMatchObject({ resolved: true, resolved_by_name: expect.any(String) });

    db.prepare("UPDATE dtu_logs SET created_at = datetime('now', '-1 minute') WHERE project_id = ?").run(projectId);
    const progress = await request(app).patch(`/api/staff/projects/${projectId}/progress`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).field("currentUpdate", "Gateway stabilised after the restart.");
    expect(progress.status).toBe(200);
    const afterUpdate = await request(app).get(`/api/staff/projects/${projectId}/logs`).set("Cookie", cookie);
    expect(afterUpdate.body.sinceLastUpdate.total).toBe(0);
    expect(afterUpdate.body.open).toHaveLength(0);
  });

  it("lets the project owner publish a progress update", async () => {
    const created = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "Owner Progress Project", departmentName: "DTU", ownerId: managedUserId, priority: "high" });
    expect(created.status).toBe(201);

    const updated = await request(app).patch(`/api/staff/projects/${created.body.id}/progress`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf)
      .field("status", "in_progress")
      .field("progress", "45")
      .field("currentUpdate", "Prototype approved; integration work is now underway.")
      .field("nextAction", "Project owner will complete the integration test by Friday.")
      .attach("images", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "owner-progress.jpg", contentType: "image/jpeg" });
    expect(updated.status).toBe(200);

    const row = db.prepare("SELECT status, progress, current_update, next_action, progress_updated_by FROM projects WHERE id = ?").get(created.body.id) as {
      status: string;
      progress: number;
      current_update: string;
      next_action: string;
      progress_updated_by: number;
    };
    expect(row.status).toBe("in_progress");
    expect(row.progress).toBe(45);
    expect(row.current_update).toContain("integration work");
    expect(row.next_action).toContain("integration test");
    expect(row.progress_updated_by).toBe(managedUserId);
    const imageCount = db.prepare(`
      SELECT COUNT(*) AS count FROM project_update_images pui
      JOIN project_updates pu ON pu.id = pui.project_update_id
      WHERE pu.project_id = ?
    `).get(created.body.id) as { count: number };
    expect(imageCount.count).toBe(1);

    const detail = await request(app).get(`/api/staff/projects/${created.body.id}`).set("Cookie", managedCookie);
    expect(detail.status).toBe(200);
    expect(detail.body.updates[0].images).toHaveLength(1);
    expect(detail.body.updates[0].next_action).toContain("Friday");
    expect(detail.body.project.latest_image_id).toBe(detail.body.updates[0].images[0].id);
    expect(detail.body.navigationProjects.some((project: { id: number }) => project.id === created.body.id)).toBe(true);
    const projectList = await request(app).get("/api/staff/projects").set("Cookie", managedCookie);
    expect(projectList.body.find((project: { id: number }) => project.id === created.body.id).latest_image_id).toBe(detail.body.project.latest_image_id);
    const image = await request(app).get(`/api/staff/projects/progress-images/${detail.body.updates[0].images[0].id}`).set("Cookie", managedCookie);
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toContain("image/jpeg");
  });

  it("uses photo bytes rather than an incorrect iPhone browser MIME label", async () => {
    const created = await request(app).post("/api/staff/projects")
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ name: "iPhone Photo Project", departmentName: "DTU", priority: "medium" });
    expect(created.status).toBe(201);

    const pngBytesLabelledAsWebp = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const updated = await request(app).patch(`/api/staff/projects/${created.body.id}/progress`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("status", "in_progress")
      .field("progress", "30")
      .field("currentUpdate", "Added a field photo captured from an iPhone.")
      .attach("images", pngBytesLabelledAsWebp, { filename: "iphone-photo.webp", contentType: "image/webp" });
    expect(updated.status).toBe(200);

    const detail = await request(app).get(`/api/staff/projects/${created.body.id}`).set("Cookie", cookie);
    const image = await request(app).get(`/api/staff/projects/progress-images/${detail.body.updates[0].images[0].id}`).set("Cookie", cookie);
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toContain("image/png");
  });

  it("lets members publish progress with evidence on projects they do not own", async () => {
    const project = db.prepare("SELECT id FROM projects WHERE owner_id IS NULL ORDER BY id LIMIT 1").get() as { id: number };
    const response = await request(app).patch(`/api/staff/projects/${project.id}/progress`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf)
      .field("status", "in_progress")
      .field("progress", "50")
      .field("nextAction", "Review the installation with the team.")
      .field("currentUpdate", "Member added a field update with supporting evidence.")
      .attach("images", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "member-field.jpg", contentType: "image/jpeg" });
    expect(response.status).toBe(200);
    const detail = await request(app).get(`/api/staff/projects/${project.id}`).set("Cookie", managedCookie);
    expect(detail.body.project).toMatchObject({ progress: 50, status: "in_progress", progress_updated_by: managedUserId, owner_id: null });
    expect(detail.body.updates[0]).toMatchObject({
      author_user_id: managedUserId,
      progress: 50,
      body: "Member added a field update with supporting evidence.",
      next_action: "Review the installation with the team."
    });
    expect(detail.body.updates[0].images).toHaveLength(1);
    const edit = await request(app).patch(`/api/staff/projects/${project.id}`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf).send({ name: "Changed name" });
    expect(edit.status).toBe(403);
  });

  it("limits the progress briefing to admins and leads", async () => {
    const memberView = await request(app).get("/api/staff/briefing").set("Cookie", managedCookie);
    expect(memberView.status).toBe(403);

    const adminView = await request(app).get("/api/staff/briefing").set("Cookie", cookie);
    expect(adminView.status).toBe(200);
    expect(adminView.body.projects.some((project: { id: number }) => project.id === briefingProjectId)).toBe(true);
  });

  it("builds monthly snapshots at Malaysian month boundaries without leaking later progress", async () => {
    const result = db.prepare(`INSERT INTO projects(project_no, name, department_name, qr_token, created_at, progress)
      VALUES ('PRJ-MONTH-TEST', 'Monthly boundary test', 'DTU', 'monthly-boundary-test', '2026-09-01 00:00:00', 95)`).run();
    const id = Number(result.lastInsertRowid);
    const update = db.prepare(`INSERT INTO project_updates(project_id, author_name, body, status, progress, created_at)
      VALUES (?, 'Test', ?, 'in_progress', ?, ?)`);
    update.run(id, 'September baseline', 20, '2026-09-30 15:59:59');
    update.run(id, 'October opening update', 40, '2026-09-30 16:00:00');
    update.run(id, 'October final update', 70, '2026-10-31 15:59:59');
    update.run(id, 'November update must stay out', 95, '2026-10-31 16:00:00');
    db.prepare("UPDATE projects SET status = 'in_progress', current_update = 'Live delivery position' WHERE id = ?").run(id);
    const planned = Number(db.prepare(`INSERT INTO projects(project_no, name, department_name, qr_token, status, created_at)
      VALUES ('PRJ-FUTURE-TEST', 'Future plan', 'DTU', 'future-plan-test', 'planned', '2027-01-01 00:00:00')`).run().lastInsertRowid);
    const quiet = Number(db.prepare(`INSERT INTO projects(project_no, name, department_name, qr_token, status, progress, created_at)
      VALUES ('PRJ-QUIET-TEST', 'Current without updates', 'DTU', 'quiet-current-test', 'on_hold', 10, '2026-01-01 00:00:00')`).run().lastInsertRowid);
    try {
      const report = await request(app).get('/api/staff/monthly-review?month=2026-10').set('Cookie', cookie);
      expect(report.status).toBe(200);
      expect(report.body.projects.find((p: { id: number }) => p.id === id)).toMatchObject({
        progress: 70, baseline_progress: 20, month_updates: 2, current_update: 'October final update', reporting_category: 'Other'
      });
      expect(report.body.currentProjects.find((p: { id: number }) => p.id === id)).toMatchObject({ progress: 95, current_update: 'Live delivery position' });
      expect(report.body.currentProjects.find((p: { id: number }) => p.id === quiet)).toMatchObject({ progress: 10, status: 'on_hold' });
      expect(report.body.currentProjects.some((p: { id: number }) => p.id === planned)).toBe(false);
      expect(report.body.plans.some((p: { id: number }) => p.id === planned)).toBe(true);
      expect(report.body.projects.some((p: { id: number }) => p.id === planned)).toBe(false);
      const category = await request(app).patch('/api/staff/monthly-review/category').set('Cookie', cookie)
        .set('x-csrf-token', csrf).send({ kind: 'project', id, category: 'IoT' });
      expect(category.status).toBe(200);
      const saved = await request(app).get('/api/staff/monthly-review?month=2026-10').set('Cookie', cookie);
      expect(saved.body.projects.find((p: { id: number }) => p.id === id).reporting_category).toBe('IoT');
      expect((await request(app).get('/api/staff/monthly-review?month=2026-13').set('Cookie', cookie)).status).toBe(400);
      expect((await request(app).get('/api/staff/monthly-review').set('Cookie', managedCookie)).status).toBe(403);
      expect((await request(app).patch('/api/staff/monthly-review/category').set('Cookie', managedCookie)
        .set('x-csrf-token', managedCsrf).send({ kind: 'project', id, category: 'AI' })).status).toBe(403);
    } finally { db.prepare('DELETE FROM projects WHERE id IN (?, ?, ?)').run(id, planned, quiet); }
  });

  it("saves many project dates at once, all or none", async () => {
    const save = (dates: object[], phases: object[] = [], projectPhases: object[] = []) => request(app).put("/api/staff/monthly-review/project-dates").set("Cookie", cookie).set("x-csrf-token", csrf).send({ dates: dates.map(entry => ({ actualStart: null, actualEnd: null, ...entry })), phases, projectPhases });
    const add = db.prepare("INSERT INTO projects(project_no, name, department_name, qr_token) VALUES (?, ?, 'DTU', ?)");
    const [one, two] = ["T-DATE-1", "T-DATE-2"].map(no => Number(add.run(no, no, no).lastInsertRowid));
    const stored = () => db.prepare("SELECT start_date, due_date, actual_start, actual_end FROM projects WHERE id IN (?, ?) ORDER BY id").all(one, two);
    expect((await save([{ projectId: one, startDate: "2026-11-02", dueDate: "2026-11-30", actualStart: "2026-11-09", actualEnd: "2026-12-04" }, { projectId: two, startDate: "2026-10-05", dueDate: null }])).status).toBe(200);
    const saved = [{ start_date: "2026-11-02", due_date: "2026-11-30", actual_start: "2026-11-09", actual_end: "2026-12-04" }, { start_date: "2026-10-05", due_date: null, actual_start: null, actual_end: null }];
    expect(stored()).toEqual(saved);
    const good = { projectId: one, startDate: "2026-09-01", dueDate: "2026-09-30" };
    expect((await save([good, { projectId: two, startDate: "2026-11-30", dueDate: "2026-11-02" }])).status).toBe(400);
    expect((await save([good, { projectId: 999999, startDate: null, dueDate: null }])).status).toBe(404);
    expect((await save([good, { projectId: two, startDate: "2026-02-30", dueDate: null }])).status).toBe(400);
    expect((await save([{ ...good, actualStart: "2026-09-10", actualEnd: "2026-09-01" }])).status).toBe(400);
    const group = Number(db.prepare("INSERT INTO project_groups(name) VALUES ('T-PHASES')").run().lastInsertRowid);
    const phases = () => db.prepare("SELECT phase1_date, phase2_date, phase3_date, due_date FROM project_groups WHERE id = ?").get(group);
    expect((await save([], [{ groupId: group, dates: ["2026-10-31", null, "2026-12-31"], dueDate: "2027-01-31" }])).status).toBe(200);
    expect(phases()).toEqual({ phase1_date: "2026-10-31", phase2_date: null, phase3_date: "2026-12-31", due_date: "2027-01-31" });
    expect((await save([good], [{ groupId: group, dates: ["2026-12-31", null, "2026-10-31"], dueDate: null }])).body.error).toBe("The phases must start in order, before the due date");
    expect((await save([good], [{ groupId: group, dates: [null, null, "2026-12-31"], dueDate: "2026-12-01" }])).status).toBe(400);
    expect((await save([good], [{ groupId: 999999, dates: [null, null, null], dueDate: null }])).status).toBe(404);
    expect((await save([])).status).toBe(400);
    expect(phases()).toMatchObject({ phase1_date: "2026-10-31" });
    // A portfolio's own start and due date, around the phases saved above.
    const span = (startDate: string | null, dueDate: string | null, id = group, as = cookie, token = csrf) => request(app).patch(`/api/staff/monthly-review/groups/${id}/dates`).set("Cookie", as).set("x-csrf-token", token).send({ startDate, dueDate });
    const dated = () => db.prepare("SELECT start_date, due_date, phase1_date FROM project_groups WHERE id = ?").get(group);
    expect((await span("2026-10-01", "2027-02-15")).status).toBe(200);
    expect(dated()).toEqual({ start_date: "2026-10-01", due_date: "2027-02-15", phase1_date: "2026-10-31" });
    for (const [start, due] of [["2027-03-01", "2027-02-01"], ["2026-11-15", null], [null, "2026-12-01"], ["2026-02-30", null]]) expect((await span(start, due)).status).toBe(400);
    expect((await span(null, null, 999999)).status).toBe(404);
    expect((await save([], [{ groupId: group, dates: ["2026-09-15", null, null], dueDate: null }])).status).toBe(400);
    expect(dated()).toMatchObject({ start_date: "2026-10-01", due_date: "2027-02-15" });
    db.prepare("UPDATE projects SET group_id = ? WHERE id = ?").run(group, one);
    expect((await request(app).get("/api/staff/projects").set("Cookie", cookie)).body.find((project: { id: number }) => project.id === one)).toMatchObject({ group_start_date: "2026-10-01", group_due_date: "2027-02-15" });
    db.prepare("DELETE FROM project_groups WHERE id = ?").run(group);
    expect(stored()).toEqual(saved);
    // A project's own phases have to fit its plan: the saved one, or the one sent along.
    const own = () => db.prepare("SELECT phase1_date, phase2_date, phase3_date FROM projects WHERE id = ?").get(one);
    expect((await save([], [], [{ projectId: one, dates: ["2026-11-06", null, "2026-11-20"] }])).status).toBe(200);
    expect(own()).toEqual({ phase1_date: "2026-11-06", phase2_date: null, phase3_date: "2026-11-20" });
    expect((await save([], [], [{ projectId: one, dates: [null, null, "2026-12-20"] }])).body.error).toBe("The phases must start in order, between the project's planned start and end");
    expect((await save([{ projectId: one, startDate: "2026-11-02", dueDate: "2026-12-31" }], [], [{ projectId: one, dates: [null, null, "2026-12-20"] }])).status).toBe(200);
    expect(own()).toEqual({ phase1_date: null, phase2_date: null, phase3_date: "2026-12-20" });
    expect((await save([], [], [{ projectId: 999999, dates: [null, null, null] }])).status).toBe(404);
    db.prepare("DELETE FROM projects WHERE id IN (?, ?)").run(one, two);
  });

  it("marks a project's prototype as complete, at 100% and in its history", async () => {
    const id = Number(db.prepare("INSERT INTO projects(project_no, name, department_name, qr_token, status, progress) VALUES ('T-PROTO', 'Proto', 'DTU', 'T-PROTO', 'in_progress', 90)").run().lastInsertRowid);
    const saved = await request(app).patch(`/api/staff/projects/${id}/progress`).set("Cookie", cookie).set("x-csrf-token", csrf).field("currentUpdate", "Prototype works").field("status", "prototype").field("progress", "90");
    expect(saved.status).toBeLessThan(300);
    expect(db.prepare("SELECT status, progress FROM projects WHERE id = ?").get(id)).toEqual({ status: "prototype", progress: 100 });
    expect(db.prepare("SELECT status, progress FROM project_updates WHERE project_id = ?").get(id)).toEqual({ status: "prototype", progress: 100 });
    expect(() => db.prepare("UPDATE projects SET status = 'nonsense' WHERE id = ?").run(id)).toThrow();
    db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  });

  it("places projects on departments and keeps champions and monthly adoption for the Digital Tree", async () => {
    const send = (method: "post" | "patch" | "put" | "delete", url: string, body: object = {}) => request(app)[method](`/api/staff${url}`).set("Cookie", cookie).set("x-csrf-token", csrf).send(body);
    const report = async (month: string) => (await request(app).get(`/api/staff/monthly-review?month=${month}`).set("Cookie", cookie)).body;
    const list = (await report("2026-12")).departments as { id: number; code: string; tier: number; champion_name: string | null }[];
    expect(list.map(item => item.code)).toEqual(["PROD1", "PROD2", "MTN", "SHE", "DTU", "RND", "QM", "MMD", "LOG", "HR", "ACC", "BD"]);
    const code = (value: string) => list.find(item => item.code === value)!.id;

    // Clear spellings are placed; "Production" could be either one, so it waits.
    const typed = db.prepare("INSERT INTO projects(project_no, name, department_name, qr_token) VALUES (?, ?, ?, ?)");
    const hra = Number(typed.run("T-HRA", "Leave board", "HRA", "t-hra").lastInsertRowid);
    const vague = Number(typed.run("T-PROD", "Line board", "Production", "t-prod").lastInsertRowid);
    placeProjectsByName();
    const placed = async (id: number) => (await report("2026-12")).projectDepartments.find((item: { project_id: number }) => item.project_id === id);
    expect(await placed(hra)).toMatchObject({ department_id: code("HR"), used_by: [] });
    expect(await placed(vague)).toMatchObject({ department_id: null });
    // DTU has a place for its own tools, also in a database where it had been taken off the tree.
    db.prepare("UPDATE departments SET tree_tier = 0 WHERE code = 'DTU'").run();
    const own = await send("post", "/projects", { name: "Built by DTU", departmentName: "DTU" });
    expect(await placed(own.body.id)).toMatchObject({ department_id: null });
    await seedDatabase(); placeProjectsByName();
    const dtu = (db.prepare("SELECT id FROM departments WHERE code = 'DTU'").get() as { id: number }).id;
    expect((await send("put", `/monthly-review/projects/${own.body.id}/department`, { departmentId: dtu })).status).toBe(200);
    expect(await placed(own.body.id)).toMatchObject({ department_id: dtu });
    db.prepare("DELETE FROM projects WHERE id = ?").run(own.body.id);
    expect((await send("put", `/monthly-review/projects/${vague}/department`, { departmentId: 999999 })).status).toBe(400);
    expect((await send("put", `/monthly-review/projects/${vague}/department`, { departmentId: code("PROD1") })).status).toBe(200);
    expect(await placed(vague)).toMatchObject({ department_id: code("PROD1") });

    const created = await send("post", "/projects", { name: "Red Tag tree test", departmentId: code("SHE"), usedBy: [code("PROD1"), code("SHE")] });
    expect(created.status).toBe(201);
    expect(await placed(created.body.id)).toEqual({ project_id: created.body.id, department_id: code("SHE"), used_by: [code("PROD1")] });
    expect((await send("patch", `/projects/${created.body.id}`, { usedBy: [999999] })).status).toBe(400);
    await send("patch", `/projects/${created.body.id}`, { progress: 40 });
    expect(await placed(created.body.id)).toMatchObject({ department_id: code("SHE"), used_by: [code("PROD1")] });

    const adoption = (body: object) => send("put", "/monthly-review/adoption", { projectId: created.body.id, departmentId: code("PROD1"), ...body });
    expect((await adoption({ month: "2026-10", activeUsers: 5, targetUsers: 25 })).status).toBe(200);
    expect((await adoption({ month: "2026-12", activeUsers: 18, targetUsers: 25 })).status).toBe(200);
    expect((await adoption({ month: "2026-12", activeUsers: 18, targetUsers: 0 })).status).toBe(400);
    expect((await adoption({ departmentId: code("HR"), month: "2026-12", activeUsers: 1, targetUsers: 2 })).status).toBe(404);
    expect((await report("2026-09")).adoption).toEqual([]);
    expect((await report("2026-11")).adoption).toMatchObject([{ month: "2026-10", active_users: 5, previous_active: null }]);
    expect((await report("2026-12")).adoption).toMatchObject([{ month: "2026-12", active_users: 18, target_users: 25, previous_active: 5, previous_target: 25 }]);
    await adoption({ month: "2026-12", activeUsers: 0, targetUsers: null });
    expect((await report("2026-12")).adoption).toEqual([]);

    const photo = () => request(app).put(`/api/staff/monthly-review/departments/${code("QM")}/photo`).set("Cookie", cookie).set("x-csrf-token", csrf);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
    expect((await photo().attach("photo", png, "me.png")).status).toBe(400);
    expect((await send("patch", `/monthly-review/departments/${code("QM")}`, { championName: " Aina " })).body).toMatchObject({ champion_name: "Aina", champion_photo: null });
    expect((await photo().attach("photo", Buffer.from("not a picture"), "me.png")).status).toBe(400);
    expect((await photo().attach("photo", png, "me.png")).body.champion_photo).toHaveLength(8);
    expect((await request(app).get(`/api/staff/monthly-review/departments/${code("QM")}/photo`).set("Cookie", cookie)).headers["content-type"]).toContain("image/png");
    expect((await send("patch", `/monthly-review/departments/${code("QM")}`, { championName: "" })).body).toMatchObject({ champion_name: null, champion_photo: null });
    expect((await request(app).get(`/api/staff/monthly-review/departments/${code("QM")}/photo`).set("Cookie", cookie)).status).toBe(404);

    // The old "Production" and "Management" departments leave the chart; their projects wait to be placed.
    const old = ["Production", "Management"].map(name => Number(db.prepare("INSERT INTO departments(name, code) VALUES (?, ?)").run(name, name.toUpperCase()).lastInsertRowid));
    db.prepare("UPDATE projects SET department_id = ?, department_name = 'Production' WHERE id = ?").run(old[0], vague);
    await seedDatabase(); placeProjectsByName();
    expect(await placed(vague)).toMatchObject({ department_id: null });
    expect((db.prepare("SELECT department_name FROM projects WHERE id = ?").get(vague) as { department_name: string }).department_name).toBe("Production");

    // Production 1 and 2 became Roll Making and Conversion; projects placed under the old name follow.
    db.prepare("UPDATE departments SET name = 'Production 1', subtitle = 'Roll Making' WHERE code = 'PROD1'").run();
    db.prepare("UPDATE projects SET department_id = ?, department_name = 'Production 1' WHERE id = ?").run(code("PROD1"), vague);
    await seedDatabase();
    expect(db.prepare("SELECT d.name, d.subtitle, p.department_name FROM projects p JOIN departments d ON d.id = p.department_id WHERE p.id = ?").get(vague)).toEqual({ name: "Roll Making", subtitle: "Production 1", department_name: "Roll Making" });

    // Restarting never duplicates a department or moves one.
    await seedDatabase();
    expect((await report("2026-12")).departments).toHaveLength(12);
    db.prepare("DELETE FROM projects WHERE id IN (?, ?, ?)").run(hra, vague, created.body.id);
  });

  it("keeps issues, decisions and project notes by month for the Needs attention tab", async () => {
    const send = (method: "post" | "patch" | "put" | "delete", url: string, body: object = {}) => request(app)[method](`/api/staff/monthly-review${url}`).set("Cookie", cookie).set("x-csrf-token", csrf).send(body);
    const report = async (month: string) => (await request(app).get(`/api/staff/monthly-review?month=${month}`).set("Cookie", cookie)).body;
    expect((await request(app).post("/api/staff/monthly-review/attention").send({})).status).toBe(401);
    const added = await send("post", "/attention", { kind: "decision", need: "  Approve 5 tablets ", projectId: briefingProjectId, ownerName: "Mr Tan", dueDate: "2026-12-30", month: "2026-11" });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ kind: "decision", need: "Approve 5 tablets", project_id: briefingProjectId, owner_name: "Mr Tan", month: "2026-11", resolved_month: null });
    for (const wrong of [{ need: " " }, { dueDate: "2026-02-30" }, { kind: "flag" }, { projectId: 999999 }]) expect((await send("post", "/attention", { kind: "issue", need: "Wi-Fi", month: "2026-11", ...wrong })).status).toBe(400);

    // Solved in December: still open in November's review, gone from December's.
    expect((await send("patch", `/attention/${added.body.id}`, { resolvedMonth: "2026-12" })).body).toMatchObject({ need: "Approve 5 tablets", resolved_month: "2026-12", month: "2026-11" });
    expect((await report("2026-10")).attention).toEqual([]);
    expect((await report("2026-11")).attention).toHaveLength(1);
    expect((await report("2026-12")).attention).toEqual([]);
    await send("patch", `/attention/${added.body.id}`, { resolvedMonth: null });
    expect((await report("2026-12")).attention).toHaveLength(1);
    expect((await send("delete", `/attention/${added.body.id}`)).status).toBe(200);
    expect((await send("delete", `/attention/${added.body.id}`)).status).toBe(404);

    // A project's note carries forward until it is changed or cleared.
    const note = (body: object) => send("put", `/attention/projects/${briefingProjectId}`, body);
    expect((await note({ month: "2026-10", need: "Server space", ownerName: "IT" })).status).toBe(200);
    expect((await report("2026-09")).attentionNotes).toEqual([]);
    expect((await report("2026-11")).attentionNotes).toEqual([{ project_id: briefingProjectId, need: "Server space", owner_name: "IT", due_date: null }]);
    await note({ month: "2026-12" });
    expect((await report("2026-12")).attentionNotes).toEqual([]);
    expect((await report("2026-11")).attentionNotes).toHaveLength(1);

  });

  it("saves roadmap items for the monthly review, checks their dates and links, and keeps them to admins and leads", async () => {
    const send = (method: "post" | "patch" | "delete", url: string, body?: object, who = cookie, token = csrf) =>
      request(app)[method](`/api/staff/monthly-review${url}`).set("Cookie", who).set("x-csrf-token", token).send(body);
    const created = await send("post", "/roadmap", { title: "  Integrate System Monitor  ", startDate: "2026-12-07", endDate: "2027-01-15", projectId: briefingProjectId });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: "Integrate System Monitor", start_date: "2026-12-07", end_date: "2027-01-15", state: "planned", project_id: briefingProjectId, group_id: null });
    const id = created.body.id;
    try {
      // A drag sends only the dates; everything else stays.
      const moved = await send("patch", `/roadmap/${id}`, { startDate: "2026-12-14", endDate: "2027-01-22" });
      expect(moved.body).toMatchObject({ title: "Integrate System Monitor", start_date: "2026-12-14", end_date: "2027-01-22", project_id: briefingProjectId });
      const milestone = await send("patch", `/roadmap/${id}`, { endDate: null, state: "done" });
      expect(milestone.body).toMatchObject({ end_date: null, state: "done" });
      expect((await send("patch", `/roadmap/${id}`, { endDate: "2026-12-01" })).body.error).toBe("The end date must be on or after the start date");
      expect((await send("post", "/roadmap", { title: "Bad date", startDate: "2026-02-30" })).status).toBe(400);
      expect((await send("post", "/roadmap", { title: "Lost link", startDate: "2026-12-01", groupId: 999999 })).body.error).toBe("That portfolio no longer exists");
      expect((await send("post", "/roadmap", { title: "Both", startDate: "2026-12-01", projectId: briefingProjectId, groupId: 1 })).status).toBe(400);
      expect((await send("patch", "/roadmap/999999", { title: "Missing" })).status).toBe(404);
      const report = await request(app).get("/api/staff/monthly-review?month=2026-12").set("Cookie", cookie);
      expect(report.body.roadmap.find((item: { id: number }) => item.id === id)).toMatchObject({ title: "Integrate System Monitor", state: "done" });
      expect((await send("post", "/roadmap", { title: "Member try", startDate: "2026-12-01" }, managedCookie, managedCsrf)).status).toBe(403);
      expect((await send("delete", `/roadmap/${id}`, undefined, managedCookie, managedCsrf)).status).toBe(403);
      expect((await send("delete", `/roadmap/${id}`)).status).toBe(200);
      expect(db.prepare("SELECT id FROM roadmap_items WHERE id = ?").get(id)).toBeUndefined();
    } finally { db.prepare("DELETE FROM roadmap_items WHERE id = ?").run(id); }
  });

  it("binds system links to a project group, shows them to staff only, and removes them on ungroup", async () => {
    const projectIds = [1, 2].map(number => Number(db.prepare(`INSERT INTO projects(project_no, name, department_name, qr_token, progress, status)
      VALUES (?, ?, 'Maintenance', ?, 50, 'in_progress')`).run(`PRJ-GLINK-${number}`, `CMMS child ${number}`, `group-link-token-${number}`).lastInsertRowid));
    const [first, second] = projectIds;
    let groupId = 0;
    try {
      const tooMany = await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'CMMS Test', projectIds, links: Array.from({ length: 5 }, (_, index) => ({ title: `L${index}`, url: `l${index}.example.com` })) });
      expect(tooMany.status).toBe(400);
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'CMMS Test', projectIds, links: [{ title: 'CMMS', url: '' }] })).status).toBe(400);
      const create = await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'CMMS Test', projectIds, links: [{ title: 'CMMS', url: 'cmms.sugidigital.org' }, { title: '', url: '' }, { title: 'Admin', url: 'https://cmms.sugidigital.org/admin' }] });
      expect(create.status).toBe(201); groupId = create.body.id;
      const expectedLinks = [expect.objectContaining({ title: 'CMMS', url: 'https://cmms.sugidigital.org/' }), expect.objectContaining({ title: 'Admin', url: 'https://cmms.sugidigital.org/admin' })];

      const detail = await request(app).get(`/api/staff/projects/${first}`).set('Cookie', cookie);
      expect(detail.body.project.group_links).toEqual(expectedLinks);
      expect(detail.body.links).toEqual([]);
      const listed = await request(app).get('/api/staff/projects').set('Cookie', cookie);
      expect(listed.body.find((project: any) => project.id === second).group_links).toEqual(expectedLinks);
      expect(listed.body.find((project: any) => project.id === second).links).toEqual([]);
      const report = await request(app).get('/api/staff/monthly-review?month=2026-10').set('Cookie', cookie);
      expect(report.body.groups.find((group: { id: number }) => group.id === groupId).links).toEqual(expectedLinks);

      const directory = await request(app).get('/api/staff/project-links').set('Cookie', cookie);
      expect(directory.body.groups.find((group: { id: number }) => group.id === groupId)).toMatchObject({ name: 'CMMS Test', total: 2, links: expectedLinks });
      expect(directory.body.projects.some((project: { id: number }) => projectIds.includes(project.id))).toBe(false);

      const wallboard = await request(app).get('/api/wallboard');
      const publicChild = wallboard.body.projects.find((project: any) => project.id === first);
      expect(publicChild).toBeDefined();
      expect(publicChild).not.toHaveProperty('group_links');

      const reordered = await request(app).patch(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'CMMS Test', projectIds, links: [{ title: 'Admin', url: 'https://cmms.sugidigital.org/admin' }, { title: 'CMMS', url: 'cmms.sugidigital.org' }] });
      expect(reordered.status).toBe(200);
      expect(db.prepare('SELECT title FROM project_group_links WHERE group_id = ? ORDER BY sort_order').all(groupId)).toEqual([{ title: 'Admin' }, { title: 'CMMS' }]);
      await request(app).patch(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', cookie).set('x-csrf-token', csrf).send({ name: 'CMMS Test', projectIds });
      expect(db.prepare('SELECT COUNT(*) AS count FROM project_group_links WHERE group_id = ?').get(groupId)).toEqual({ count: 2 });

      expect((await request(app).delete(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', cookie).set('x-csrf-token', csrf)).status).toBe(200);
      expect(db.prepare('SELECT COUNT(*) AS count FROM project_group_links WHERE group_id = ?').get(groupId)).toEqual({ count: 0 });
      groupId = 0;
    } finally {
      db.prepare('DELETE FROM projects WHERE id IN (?, ?)').run(...projectIds);
      if (groupId) db.prepare('DELETE FROM project_groups WHERE id = ?').run(groupId);
    }
  });

  it("groups related projects without merging their data, and safely edits or ungroups them", async () => {
    const projectIds = [1, 2, 3].map(number => Number(db.prepare(`INSERT INTO projects(project_no, name, department_name, qr_token, progress, status)
      VALUES (?, ?, 'Safety', ?, ?, 'in_progress')`).run(`PRJ-GROUP-TEST-${number}`, `Safety child ${number}`, `group-test-token-${number}`, number * 20).lastInsertRowid));
    const [first, second, third] = projectIds;
    db.prepare("INSERT INTO project_links(project_id, title, url) VALUES (?, 'Red Tag system', 'https://example.com/red-tag')").run(second);
    db.prepare("INSERT INTO project_updates(project_id, author_name, body, status, progress) VALUES (?, 'Test', 'Original project evidence', 'in_progress', 20)").run(first);
    const task = Number(db.prepare("INSERT INTO work_items(ticket_no, project_id, type, title) VALUES ('TKT-GROUP-TEST', ?, 'task', 'Existing task')").run(first).lastInsertRowid);
    let groupId = 0;
    try {
      const create = await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'Safety Digital Test', summary: 'Safety tools together', projectIds: [first, second] });
      expect(create.status).toBe(201); groupId = create.body.id;
      for (const endpoint of ['/api/staff/projects', '/api/staff/briefing', '/api/staff/project-links']) {
        const response = await request(app).get(endpoint).set('Cookie', cookie);
        expect(response.status).toBe(200);
        const projects = Array.isArray(response.body) ? response.body : response.body.projects;
        expect(projects.find((project: any) => project.id === second)).toMatchObject({ group_id: groupId, group_name: 'Safety Digital Test', group_total: 2, progress: 40 });
      }
      for (const endpoint of [`/api/staff/projects/${first}`, `/api/staff/briefing/projects/${first}`]) {
        const response = await request(app).get(endpoint).set('Cookie', cookie);
        expect(response.status).toBe(200);
        expect(response.body.project.group_name).toBe('Safety Digital Test');
        expect(response.body.groupProjects.map((project: any) => project.id).sort()).toEqual([first, second].sort());
      }
      db.prepare("UPDATE projects SET status = 'cancelled' WHERE id = ?").run(second);
      const wallboard = await request(app).get('/api/wallboard');
      const visibleChild = wallboard.body.projects.find((project: any) => project.id === first);
      expect(visibleChild).toMatchObject({ group_name: 'Safety Digital Test', group_total: 1 });
      expect(visibleChild).not.toHaveProperty('group_summary');
      expect(wallboard.body.projects.some((project: any) => project.id === second)).toBe(false);
      db.prepare("UPDATE projects SET status = 'in_progress' WHERE id = ?").run(second);
      const report = await request(app).get('/api/staff/monthly-review?month=2026-10').set('Cookie', cookie);
      expect(report.body.groups.find((group: { id: number }) => group.id === groupId)).toMatchObject({ name: 'Safety Digital Test', project_ids: [first, second] });
      expect(report.body.portfolio.find((project: { id: number }) => project.id === second)).toMatchObject({ group_id: groupId, progress: 40, links: [expect.objectContaining({ url: 'https://example.com/red-tag' })] });
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'safety digital test', projectIds: [third] })).status).toBe(409);
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'Invalid duplicate membership', projectIds: [second, third] })).status).toBe(409);
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'Missing project', projectIds: [99999999] })).status).toBe(400);
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'Repeated project', projectIds: [third, third] })).status).toBe(400);
      const edited = await request(app).patch(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', cookie).set('x-csrf-token', csrf)
        .send({ name: 'Safety Digital Updated', summary: 'Updated umbrella', projectIds: [first, third] });
      expect(edited.status).toBe(200);
      expect(db.prepare('SELECT group_id FROM projects WHERE id = ?').get(second)).toEqual({ group_id: null });
      expect(db.prepare('SELECT group_id FROM projects WHERE id = ?').get(third)).toEqual({ group_id: groupId });
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', cookie).send({ name: 'No CSRF', projectIds: [second] })).status).toBe(403);
      expect((await request(app).post('/api/staff/monthly-review/groups').set('Cookie', managedCookie).set('x-csrf-token', managedCsrf)
        .send({ name: 'Member attempt', projectIds: [second] })).status).toBe(403);
      expect((await request(app).patch(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', managedCookie).set('x-csrf-token', managedCsrf)
        .send({ name: 'Member edit', projectIds: [first] })).status).toBe(403);
      expect((await request(app).delete(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', managedCookie).set('x-csrf-token', managedCsrf)).status).toBe(403);
      const ungrouped = await request(app).delete(`/api/staff/monthly-review/groups/${groupId}`).set('Cookie', cookie).set('x-csrf-token', csrf);
      expect(ungrouped.status).toBe(200);
      expect(db.prepare('SELECT id, group_id, progress FROM projects WHERE id = ?').get(first)).toEqual({ id: first, group_id: null, progress: 20 });
      expect(db.prepare('SELECT body FROM project_updates WHERE project_id = ?').get(first)).toEqual({ body: 'Original project evidence' });
      expect(db.prepare('SELECT project_id FROM work_items WHERE id = ?').get(task)).toEqual({ project_id: first });
      expect(db.prepare('SELECT url FROM project_links WHERE project_id = ?').get(second)).toEqual({ url: 'https://example.com/red-tag' });
    } finally {
      db.prepare('DELETE FROM work_items WHERE id = ?').run(task);
      db.prepare('DELETE FROM projects WHERE id IN (?, ?, ?)').run(...projectIds);
      if (groupId) db.prepare('DELETE FROM project_groups WHERE id = ?').run(groupId);
    }
  });

  it("keeps project request triage in lead and administrator workspaces", async () => {
    const memberView = await request(app).get("/api/staff/requests").set("Cookie", managedCookie);
    expect(memberView.status).toBe(403);

    const adminView = await request(app).get("/api/staff/requests").set("Cookie", cookie);
    expect(adminView.status).toBe(200);
    expect(Array.isArray(adminView.body)).toBe(true);
  });

  it("generates the employee project request QR", async () => {
    const response = await request(app).get("/api/staff/requests/intake-qr").set("Cookie", cookie);
    expect(response.status).toBe(200);
    expect(response.body.url).toMatch(/\/request$/);
    expect(response.body.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it("accepts and exposes supporting documents on a project proposal", async () => {
    const response = await request(app).post("/api/public/requests")
      .set("Host", "requests.dtu.local")
      .set("x-forwarded-proto", "https")
      .field("title", "Digital approval workflow")
      .field("department", "Quality")
      .field("requesterName", "Proposal Owner")
      .field("email", "proposal@example.com")
      .field("currentProblem", "Paper approvals are difficult to track across departments.")
      .field("desiredOutcome", "Create a visible digital approval workflow with clear ownership.")
      .field("urgency", "medium")
      .attach("attachments", Buffer.from("%PDF-1.4\nDTU proposal"), { filename: "proposal.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(201);
    expect(response.body.requestNo).toMatch(/^REQ-/);
    expect(response.body.trackingUrl).toMatch(/^https:\/\/requests\.dtu\.local\/track\//);
    expect(response.body.emailSent).toBe(false);

    const stored = db.prepare("SELECT id, public_origin FROM project_requests WHERE request_no = ?").get(response.body.requestNo) as { id: number; public_origin: string };
    deletableRequestId = stored.id;
    expect(stored.public_origin).toBe("https://requests.dtu.local");
    const staffView = await request(app).get(`/api/staff/requests/${stored.id}`).set("Cookie", cookie);
    expect(staffView.status).toBe(200);
    expect(staffView.body.attachments).toHaveLength(1);
    expect(staffView.body.attachments[0].original_name).toBe("proposal.pdf");
    deletableAttachmentName = (db.prepare("SELECT stored_name FROM attachments WHERE id = ?").get(staffView.body.attachments[0].id) as { stored_name: string }).stored_name;

    const trackingToken = response.body.trackingUrl.split("/track/")[1];
    const trackingView = await request(app).get(`/api/public/track/${trackingToken}`);
    expect(trackingView.status).toBe(200);
    expect(trackingView.body.attachments).toHaveLength(1);
    const download = await request(app).get(`/api/public/attachments/${trackingView.body.attachments[0].id}/${trackingToken}`);
    expect(download.status).toBe(200);
    expect(download.headers["content-disposition"]).toContain("proposal.pdf");

    const refreshedLink = await request(app).post(`/api/staff/requests/${stored.id}/tracking-link`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ publicBaseUrl: "https://requests.sugihara.com.my", email: false });
    expect(refreshedLink.status).toBe(201);
    expect(refreshedLink.body.trackingUrl).toMatch(/^https:\/\/requests\.sugihara\.com\.my\/track\//);
    expect(refreshedLink.body.recipient).toBe("proposal@example.com");
    expect(refreshedLink.body.emailSent).toBe(false);
    const refreshedToken = refreshedLink.body.trackingUrl.split("/track/")[1];
    expect((await request(app).get(`/api/public/track/${refreshedToken}`)).status).toBe(200);
    expect((await request(app).post(`/api/staff/requests/${stored.id}/tracking-link`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf)
      .send({ publicBaseUrl: "https://requests.sugihara.com.my" })).status).toBe(403);
    expect((await request(app).post(`/api/staff/requests/${stored.id}/tracking-link`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ publicBaseUrl: "https://report.example.com" })).status).toBe(400);
  });

  it("deletes a project request while retaining its approved project", async () => {
    const approved = await request(app).patch(`/api/staff/requests/${deletableRequestId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ status: "approved", reportingCategory: "Automation", triageNotes: "Approved for delivery", ownerId: null, dueDate: null });
    expect(approved.status).toBe(200);
    const projectId = approved.body.projectId as number;
    expect(projectId).toBeGreaterThan(0);

    const forbidden = await request(app).delete(`/api/staff/requests/${deletableRequestId}`)
      .set("Cookie", managedCookie).set("x-csrf-token", managedCsrf);
    expect(forbidden.status).toBe(403);

    const removed = await request(app).delete(`/api/staff/requests/${deletableRequestId}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(removed.status).toBe(204);
    expect((await request(app).get(`/api/staff/requests/${deletableRequestId}`).set("Cookie", cookie)).status).toBe(404);
    expect((db.prepare("SELECT source_request_id FROM projects WHERE id = ?").get(projectId) as { source_request_id: number | null }).source_request_id).toBeNull();
    expect((db.prepare("SELECT COUNT(*) AS count FROM public_tracking_tokens WHERE project_request_id = ?").get(deletableRequestId) as { count: number }).count).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS count FROM attachments WHERE project_request_id = ?").get(deletableRequestId) as { count: number }).count).toBe(0);
    expect(fs.existsSync(path.join(paths.uploads, deletableAttachmentName))).toBe(false);
    expect(db.prepare("SELECT id FROM audit_events WHERE action = 'project_request_deleted' AND entity_id = ?").get(deletableRequestId)).toBeTruthy();
  });

  it("syncs approved request progress and records a completed project handover", async () => {
    const submitted = await request(app).post("/api/public/requests")
      .set("Host", "requests.dtu.local").set("x-forwarded-proto", "https")
      .field("title", "Digital maintenance checklist")
      .field("department", "Engineering")
      .field("requesterName", "Maintenance Requester")
      .field("email", "maintenance@example.com")
      .field("currentProblem", "Paper checklists make maintenance follow-up difficult to verify.")
      .field("desiredOutcome", "Provide a digital checklist with a clear completion record.")
      .field("urgency", "medium");
    expect(submitted.status).toBe(201);
    const trackingToken = submitted.body.trackingUrl.split("/track/")[1];
    const requestRow = db.prepare("SELECT id FROM project_requests WHERE request_no = ?").get(submitted.body.requestNo) as { id: number };
    const withoutCategory = await request(app).patch(`/api/staff/requests/${requestRow.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "approved" });
    expect(withoutCategory.status).toBe(400);
    const invalidCategory = await request(app).patch(`/api/staff/requests/${requestRow.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf).send({ status: "approved", reportingCategory: "Bad category" });
    expect(invalidCategory.status).toBe(400);
    expect((db.prepare("SELECT created_project_id FROM project_requests WHERE id = ?").get(requestRow.id) as any).created_project_id).toBeNull();
    const approved = await request(app).patch(`/api/staff/requests/${requestRow.id}`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .send({ status: "approved", reportingCategory: "Automation", triageNotes: "Approved for delivery", ownerId: null, dueDate: null });
    expect(approved.status).toBe(200);
    const projectId = approved.body.projectId as number;
    expect((db.prepare("SELECT reporting_category FROM projects WHERE id = ?").get(projectId) as any).reporting_category).toBe("Automation");
    expect((db.prepare("SELECT reporting_category FROM project_requests WHERE id = ?").get(requestRow.id) as any).reporting_category).toBe("Automation");
    const report = await request(app).get('/api/staff/monthly-review?month=2026-10').set('Cookie', cookie);
    expect(report.body.requestPortfolio.find((item: any) => item.id === requestRow.id)).toMatchObject({ status: "approved", created_project_id: projectId, project_status: "planned", reporting_category: "Automation" });
    expect(report.body.requests.some((item: any) => item.id === requestRow.id)).toBe(false);

    const tooEarly = await request(app).post(`/api/staff/requests/${requestRow.id}/handover`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("handoverUrl", "https://systems.example.com/checklist")
      .field("message", "The completed checklist is ready for your team.")
      .attach("images", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "handover.jpg", contentType: "image/jpeg" });
    expect(tooEarly.status).toBe(409);

    const progress = await request(app).patch(`/api/staff/projects/${projectId}/progress`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("status", "complete_monitoring").field("progress", "100")
      .field("currentUpdate", "Final user acceptance testing is complete.")
      .field("nextAction", "Prepare the formal requester handover.");
    expect(progress.status).toBe(200);

    const withoutPicture = await request(app).post(`/api/staff/requests/${requestRow.id}/handover`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("handoverUrl", "https://systems.example.com/checklist")
      .field("message", "The completed checklist is ready for your team.");
    expect(withoutPicture.status).toBe(400);

    const handedOver = await request(app).post(`/api/staff/requests/${requestRow.id}/handover`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("handoverUrl", "systems.example.com/checklist")
      .field("message", "The completed checklist is ready for your team.")
      .attach("images", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "handover.jpg", contentType: "image/jpeg" });
    expect(handedOver.status).toBe(201);
    expect(handedOver.body).toMatchObject({ recipient: "maintenance@example.com", emailSent: false });

    const project = db.prepare("SELECT status, progress FROM projects WHERE id = ?").get(projectId) as { status: string; progress: number };
    expect(project).toEqual({ status: "completed", progress: 100 });
    const handover = db.prepare("SELECT handover_url, email_sent FROM project_handovers WHERE project_id = ?").get(projectId) as { handover_url: string; email_sent: number };
    expect(handover).toEqual({ handover_url: "https://systems.example.com/checklist", email_sent: 0 });

    const requestDetail = await request(app).get(`/api/staff/requests/${requestRow.id}`).set("Cookie", cookie);
    expect(requestDetail.body.project).toMatchObject({ id: projectId, progress: 100, status: "completed" });
    expect(requestDetail.body.handovers[0]).toMatchObject({ handover_url: "https://systems.example.com/checklist", image_count: 1 });
    const requestList = await request(app).get("/api/staff/requests").set("Cookie", cookie);
    expect(requestList.body.find((item: { id: number }) => item.id === requestRow.id)).toMatchObject({ project_progress: 100, project_status: "completed", handover_count: 1 });
    const requesterView = await request(app).get(`/api/public/track/${trackingToken}`);
    expect(requesterView.body.item).toMatchObject({
      project_no: expect.stringMatching(/^PRJ-/), project_status: "completed", project_progress: 100,
      handover_url: "https://systems.example.com/checklist"
    });
  });

  it("builds a complete, safe branded tracking email", () => {
    const email = trackingEmailContent({
      requesterName: "Aisha <script>", referenceNo: "REQ-2026-001", title: "Mobile progress & approvals",
      trackingUrl: "https://portal.sugihara.com/track/private-token", kind: "request"
    });
    expect(email.subject).toContain("REQ-2026-001");
    expect(email.text).toContain("Best regards,\nDigital Transformation Unit\nSugihara Grand Industries Sdn Bhd");
    expect(email.html).toContain("Track my submission");
    expect(email.html).toContain("Aisha &lt;script&gt;");
    expect(email.html).not.toContain("Aisha <script>");
  });

  it("builds a complete branded requester update email", () => {
    const email = submissionUpdateEmailContent({
      requesterName: "Aisha <script>",
      referenceNo: "REQ-2026-001",
      title: "Digital approval workflow",
      headline: "Your project request has been approved",
      message: "DTU approved the request and created a delivery project.",
      status: "in_progress",
      projectNo: "PRJ-2026-010",
      progress: 35,
      note: "Planning <confirmed>",
      nextAction: "The team will confirm the rollout date.",
      trackingUrl: "https://portal.sugihara.com/track/private-token"
    });
    expect(email.subject).toBe("Your project request has been approved – REQ-2026-001");
    expect(email.text).toContain("Project: PRJ-2026-010");
    expect(email.text).toContain("Progress: 35%");
    expect(email.html).toContain("View latest update");
    expect(email.html).toContain("Planning &lt;confirmed&gt;");
    expect(email.html).not.toContain("Aisha <script>");
  });

  it("builds a complete, safe project handover email", () => {
    const email = projectHandoverEmailContent({
      requesterName: "Aisha <script>",
      referenceNo: "REQ-2026-001",
      projectNo: "PRJ-2026-010",
      projectName: "Digital approval workflow",
      handoverUrl: "https://systems.example.com/approval",
      message: "The production workflow is complete and ready for your department."
    });
    expect(email.subject).toBe("Project completed and ready for handover – PRJ-2026-010");
    expect(email.text).toContain("If you need any further discussion, clarification, or support, please let the Digital Transformation Unit (DTU) know.");
    expect(email.html).toContain("Open project handover");
    expect(email.html).toContain("Aisha &lt;script&gt;");
    expect(email.html).not.toContain("Aisha <script>");
  });

  it("publishes a briefing update with a protected progress photo", async () => {
    const response = await request(app).post(`/api/staff/briefing/projects/${briefingProjectId}/updates`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("status", "in_progress")
      .field("progress", "60")
      .field("currentUpdate", "Management review completed; rollout preparation has started.")
      .field("nextAction", "The team will begin the controlled rollout next week.")
      .attach("images", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]), { filename: "progress.jpg", contentType: "image/jpeg" });
    expect(response.status).toBe(201);

    const detail = await request(app).get(`/api/staff/briefing/projects/${briefingProjectId}`).set("Cookie", cookie);
    const monthly = await request(app).get('/api/staff/monthly-review?month=2026-10').set('Cookie', cookie);
    const photos = monthly.body.portfolio.find((project: any) => project.id === briefingProjectId).photos;
    expect(photos.length).toBeGreaterThan(0);
    expect(photos.length).toBeLessThanOrEqual(4);
    expect(photos[0]).toHaveProperty('id');
    expect(photos[0]).not.toHaveProperty('stored_name');
    expect(detail.status).toBe(200);
    expect(detail.body.project.progress).toBe(60);
    expect(detail.body.updates[0].body).toContain("rollout preparation");
    expect(detail.body.updates[0].next_action).toContain("controlled rollout");
    expect(detail.body.updates[0].images).toHaveLength(1);
    expect(detail.body.project.latest_image_id).toBe(detail.body.updates[0].images[0].id);

    const linkDirectory = await request(app).get("/api/staff/project-links").set("Cookie", managedCookie);
    expect(linkDirectory.status).toBe(200);
    const linkedProject = linkDirectory.body.projects.find((project: { id: number }) => project.id === briefingProjectId);
    expect(linkedProject.latest_image_id).toBe(detail.body.updates[0].images[0].id);

    const image = await request(app).get(`/api/staff/briefing/images/${detail.body.updates[0].images[0].id}`).set("Cookie", cookie);
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toContain("image/jpeg");

    const memberImage = await request(app).get(`/api/staff/briefing/images/${detail.body.updates[0].images[0].id}`).set("Cookie", managedCookie);
    expect(memberImage.status).toBe(403);
  });

  it("accepts complete and monitoring as a project status", async () => {
    const response = await request(app).post(`/api/staff/briefing/projects/${briefingProjectId}/updates`)
      .set("Cookie", cookie).set("x-csrf-token", csrf)
      .field("status", "complete_monitoring")
      .field("progress", "65")
      .field("currentUpdate", "Rollout is complete; DTU is monitoring the live usage window.");
    expect(response.status).toBe(201);

    const project = db.prepare("SELECT status, progress, current_update FROM projects WHERE id = ?").get(briefingProjectId) as {
      status: string;
      progress: number;
      current_update: string;
    };
    expect(project.status).toBe("complete_monitoring");
    expect(project.progress).toBe(100);
    expect(project.current_update).toContain("monitoring");
  });

  it("reports unread notifications and marks them all as read", async () => {
    const summary = await request(app).get("/api/staff/notifications/summary")
      .set("Cookie", cookie);
    expect(summary.status).toBe(200);
    expect(summary.body.unreadCount).toBeGreaterThan(0);
    expect(summary.body.latestUnread.length).toBeGreaterThan(0);
    expect(summary.body.latestUnread[0]).toMatchObject({ id: expect.any(Number), title: expect.any(String), body: expect.any(String) });

    const marked = await request(app).post("/api/staff/notifications/read-all")
      .set("Cookie", cookie).set("x-csrf-token", csrf);
    expect(marked.status).toBe(200);
    expect(marked.body.updated).toBeGreaterThan(0);

    const refreshed = await request(app).get("/api/staff/notifications/summary")
      .set("Cookie", cookie);
    expect(refreshed.body.unreadCount).toBe(0);
  });

  it("does not expose staff routes on the public hostname", async () => {
    const response = await request(app).get("/api/staff/dashboard").set("Host", process.env.PUBLIC_HOSTNAME || "report.example.com").set("Cookie", cookie);
    if (process.env.PUBLIC_HOSTNAME) expect(response.status).toBe(404);
    else expect([200, 401]).toContain(response.status);
  });

  it("includes completed projects on the wallboard without counting them as active", async () => {
    const activeBefore = (db.prepare("SELECT COUNT(*) AS count FROM projects WHERE status IN ('planned','in_progress','on_hold','complete_monitoring')").get() as { count: number }).count;
    db.prepare(`
      INSERT INTO projects(project_no, name, description, department_name, status, priority, progress, qr_token)
      VALUES (?, ?, '', ?, 'completed', 'medium', 100, ?)
    `).run("PRJ-COMPLETE", "Completed Wallboard Project", "Quality", "completed-wallboard-token");
    const response = await request(app).get("/api/wallboard");
    expect(response.status).toBe(200);
    expect(response.body.projects.some((project: { project_no: string; status: string }) =>
      project.project_no === "PRJ-COMPLETE" && project.status === "completed"
    )).toBe(true);
    expect(response.body.projects.every((project: Record<string, unknown>) => "latest_image_id" in project)).toBe(true);
    expect(response.body.stats.activeProjects).toBe(activeBefore);
  });

  it("allows public intake but blocks the wallboard on the public hostname", async () => {
    const intake = await request(app).get("/api/public/config").set("Host", "report.example.com");
    const wallboard = await request(app).get("/api/wallboard").set("Host", "report.example.com");
    expect(intake.status).toBe(200);
    expect(wallboard.status).toBe(404);
  });

  it("serves public branding while keeping staff login private", async () => {
    const logo = await request(app).get("/sugihara-grand-logo.png").set("Host", "report.example.com");
    const favicon = await request(app).get("/dtu-favicon.svg").set("Host", "report.example.com");
    const manifest = await request(app).get("/manifest.webmanifest").set("Host", "report.example.com");
    const serviceWorker = await request(app).get("/sw.js").set("Host", "report.example.com");
    const login = await request(app).get("/login").set("Host", "report.example.com");
    expect(logo.status).toBe(200);
    expect(logo.headers["content-type"]).toContain("image/png");
    expect(favicon.status).toBe(200);
    expect(favicon.headers["content-type"]).toContain("image/svg+xml");
    expect(manifest.status).toBe(200);
    expect(manifest.headers["content-type"]).toMatch(/manifest|json/);
    expect(serviceWorker.status).toBe(200);
    expect(serviceWorker.headers["content-type"]).toContain("javascript");
    expect(login.status).toBe(404);
  });
});
