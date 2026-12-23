import { RequestStageFilter, RequestStageSections, requestStages, RequestOverviewTable, RequestViewSwitch } from "../components/RequestDashboard";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, formatDate, json } from "../api";
import { Badge, Empty, ErrorNotice, Loading, Modal, PageHeader } from "../components/UI";
import { useI18n } from "../i18n";
import { useLiveRefresh } from "../live";
import { compressProgressImage } from "../progressImages";
import { ProgressUpdate, sendProgressUpdate } from "./ProjectDetail";
import { notify } from "../groupEditing";

const projectCategories = ["AI", "IoT", "Software", "Automation", "Infrastructure", "Other"];
const completeLikeProjectStatuses = new Set(["complete_monitoring", "prototype", "completed"]);

export function RequestsPage() {
  const { t } = useI18n();
  const [items, setItems] = useState<any[] | null>(null);
  const [status, setStatus] = useState("");
  const [layout, setLayout] = useState("table");
  const [qr, setQr] = useState<any>(null);
  const [qrError, setQrError] = useState("");
  const load = () => api<any[]>("/api/staff/requests").then(setItems);
  useEffect(() => { void load(); }, []);
  useLiveRefresh(load);
  const showQr = async () => {
    setQrError("");
    try { setQr(await api("/api/staff/requests/intake-qr")); }
    catch (error) { setQrError((error as Error).message); }
  };
  const filtered = useMemo(() => (items ?? []).filter(i => !status || i.status === status), [items, status]);
  if (!items) return <Loading />;
  return <>
    <PageHeader eyebrow="Demand intake" title={t("requests")} description="Triage new digitalization opportunities before they enter the active portfolio." actions={<button className="button button-primary" onClick={() => void showQr()}>Show employee request QR</button>} />
    <ErrorNotice message={qrError} />
    <RequestStageFilter items={items} value={status} onChange={setStatus} />
    <div className="toolbar"><select aria-label="Request stage" className="filter-select" value={status} onChange={e => setStatus(e.target.value)}><option value="">All stages</option>{requestStages.map(stage => <option value={stage.status} key={stage.status}>{stage.name}</option>)}</select><div className="result-count">{filtered.length} requests</div></div>
    <RequestViewSwitch value={layout} onChange={setLayout} />
    {layout === "table" ? <RequestOverviewTable items={filtered} /> : <RequestStageSections items={filtered} selected={status} renderItem={item => <Link to={`/requests/${item.id}`} className="request-card" key={item.id}>
      <div><span className="mono">{item.request_no}</span><Badge value={item.status} /></div><h2>{item.title}</h2><p>{item.current_problem}</p>
      <footer><span><small>{t("department")}</small>{item.department_name}</span><span><small>Requested by</small>{item.requester_name}</span><span><small>{t("submitted")}</small>{formatDate(item.created_at)}</span>{item.created_project_id && <span className="request-linked-progress"><small>{item.project_no} progress</small><strong>{completeLikeProjectStatuses.has(item.project_status) ? 100 : item.project_progress}%</strong></span>}<Badge value={item.urgency} kind="priority" /></footer>
    </Link>} />}
    {qr && <EmployeeRequestQrModal qr={qr} onClose={() => setQr(null)} />}
  </>;
}

function EmployeeRequestQrModal({ qr, onClose }: { qr: any; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(qr.url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return <Modal title="Employee project request QR" onClose={onClose} wide>
    <div className="request-qr-label" id="qr-label">
      <div className="request-qr-brand"><img src="/dtu-favicon.svg" alt="" /><div><strong>Digital Transformation Unit</strong><span>Project Request Portal</span></div></div>
      <div className="request-qr-content">
        <div><span className="eyebrow">Scan to submit</span><h2>Have an idea for a digitalization project?</h2><p>Employees can describe the current problem, expected outcome, urgency, and target date—no staff account required.</p><div className="request-qr-steps"><span><b>01</b>Submit request</span><span><b>02</b>Save tracking link</span><span><b>03</b>Follow DTU updates</span></div></div>
        <div className="request-qr-code-wrap"><img className="qr-code" src={qr.dataUrl} alt="Employee project request QR code" /><strong>Scan with your phone</strong></div>
      </div>
      <small>{qr.url}</small>
    </div>
    <div className="request-qr-actions">
      <a className="button button-secondary" href="/request" target="_blank" rel="noreferrer">Open employee form</a>
      <button className="button button-secondary" onClick={() => void copy()}>{copied ? "Link copied" : "Copy link"}</button>
      <a className="button button-secondary" href={qr.dataUrl} download="DTU-project-request-QR.png">Download QR only</a>
      <button className="button button-primary" onClick={() => window.print()}>Print QR poster</button>
    </div>
  </Modal>;
}

export function RequestDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useI18n();
  const [data, setData] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [form, setForm] = useState({ status: "triage", triageNotes: "", ownerId: "", dueDate: "", reportingCategory: "" });
  const [comment, setComment] = useState("");
  const [publicVisible, setPublicVisible] = useState(true);
  const [error, setError] = useState("");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [trackingUrl, setTrackingUrl] = useState("");
  const [trackingBusy, setTrackingBusy] = useState<"open" | "email" | "">("");
  const [trackingNotice, setTrackingNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [trackingCopied, setTrackingCopied] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [editingEmail, setEditingEmail] = useState(false);
  const [requesterEmail, setRequesterEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [emailSaving, setEmailSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState("");
  const [updatingProgress, setUpdatingProgress] = useState(false);
  const [showHandover, setShowHandover] = useState(false);
  const [handoverNotice, setHandoverNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = (syncForm = true) => api(`/api/staff/requests/${id}`).then((d: any) => {
    setData(d);
    if (syncForm) setForm(f => ({ ...f, status: d.item.status, triageNotes: d.item.triage_notes || "", reportingCategory: d.item.reporting_category && d.item.reporting_category !== "Other" ? d.item.reporting_category : "" }));
    setPublicBaseUrl(current => current || d.item.public_origin || window.location.origin);
  });
  useEffect(() => { void load(); void api<any[]>("/api/staff/users").then(setUsers); }, [id]);
  useLiveRefresh(() => load(false));
  if (!data) return <Loading />;
  const item = data.item;
  const project = data.project;
  const displayedProgress = project ? (completeLikeProjectStatuses.has(project.status) ? 100 : Number(project.progress ?? 0)) : 0;
  const handoverReady = Boolean(project && project.status !== "cancelled" && displayedProgress === 100);
  const update = async (status: string) => {
    setError("");
    if (status === "approved" && !form.reportingCategory) { setError("Choose a project category before approving this request."); document.getElementById("request-project-category")?.focus(); return; }
    setDecisionBusy(status);
    try {
      const result = await api<{ ok: true; projectId: number | null }>(`/api/staff/requests/${id}`, json("PATCH", { ...form, reportingCategory: form.reportingCategory || undefined, status, ownerId: form.ownerId ? Number(form.ownerId) : null, dueDate: form.dueDate || null }));
      if (status === "approved" && result.projectId) {
        navigate(`/projects/${result.projectId}`);
        return;
      }
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setDecisionBusy(""); }
  };
  const addComment = async () => {
    if (!comment.trim()) return;
    await api(`/api/staff/requests/${id}/comments`, json("POST", { body: comment, publicVisible }));
    setComment(""); await load();
  };
  const createTrackingLink = async (email: boolean) => {
    setTrackingNotice(null);
    setTrackingBusy(email ? "email" : "open");
    const trackerWindow = email ? null : window.open("about:blank", "_blank");
    if (trackerWindow) trackerWindow.opener = null;
    try {
      const result = await api<{ trackingUrl: string; recipient: string; emailSent: boolean; emailReason?: string }>(
        `/api/staff/requests/${id}/tracking-link`, json("POST", { email, publicBaseUrl })
      );
      setTrackingUrl(result.trackingUrl);
      setPublicBaseUrl(result.trackingUrl.split("/track/")[0]);
      if (trackerWindow) trackerWindow.location.replace(result.trackingUrl);
      if (email) setTrackingNotice(result.emailSent
        ? { kind: "success", text: `Tracking email sent to ${result.recipient}.` }
        : { kind: "error", text: `Link created, but email was not sent: ${result.emailReason || "mail delivery failed"}.` });
      else setTrackingNotice({ kind: "success", text: trackerWindow ? "Secure tracker opened in a new tab." : "Secure link created. Use Open tracker below." });
      await load();
    } catch (e) {
      trackerWindow?.close();
      setTrackingNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setTrackingBusy("");
    }
  };
  const copyTrackingLink = async () => {
    if (!trackingUrl) return;
    try {
      await navigator.clipboard.writeText(trackingUrl);
      setTrackingCopied(true);
      window.setTimeout(() => setTrackingCopied(false), 1800);
    } catch { setTrackingNotice({ kind: "error", text: "Copy failed. Select and copy the link manually." }); }
  };
  const deleteRequest = async () => {
    setDeleting(true);
    setError("");
    try {
      await api(`/api/staff/requests/${id}`, { method: "DELETE" });
      navigate("/requests", { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setDeleting(false);
      setShowDelete(false);
    }
  };
  const saveRequesterEmail = async (event: FormEvent) => {
    event.preventDefault();
    setEmailError(""); setEmailSaving(true);
    try {
      await api(`/api/staff/requests/${id}/requester-email`, json("PATCH", { email: requesterEmail.trim() }));
      setEditingEmail(false);
      setTrackingNotice(null);
      await load(false);
    } catch (err) { setEmailError((err as Error).message); }
    finally { setEmailSaving(false); }
  };
  return <>
    <PageHeader eyebrow={item.request_no} title={item.title} description={`Requested by ${item.requester_name} · ${item.department_name}`} actions={<><Badge value={item.urgency} kind="priority" /><Badge value={item.status} /><button className="button button-danger" onClick={() => setShowDelete(true)}>Delete request</button></>} />
    <ErrorNotice message={error} />
    <div className="detail-layout">
      <div className="detail-main">
        <section className="panel request-brief"><div><span className="eyebrow">Current problem</span><p>{item.current_problem}</p></div><div><span className="eyebrow">Desired outcome</span><p>{item.desired_outcome}</p></div>
          <div className="detail-facts"><div><small>Expected users</small><strong>{item.expected_users || "—"}</strong></div><div><small>Target date</small><strong>{formatDate(item.target_date)}</strong></div><div><small>Requester email</small><strong>{item.requester_email}</strong><button type="button" className="button button-secondary button-compact" onClick={() => { setRequesterEmail(item.requester_email); setEmailError(""); setEditingEmail(true); }}>Correct email</button></div></div>
          <div className="request-attachment-block">
            <div className="request-attachment-heading">
              <div><span className="eyebrow">Supporting documents</span><strong>Documents uploaded with this request</strong></div>
              {data.attachments?.length > 0 && <span>{data.attachments.length} file{data.attachments.length === 1 ? "" : "s"}</span>}
            </div>
            {data.attachments?.length > 0 ? <div className="request-document-list">{data.attachments.map((attachment: any) => <a className="request-document" href={`/api/staff/attachments/${attachment.id}`} data-photo={attachment.mime_type?.startsWith("image/") ? attachment.original_name : undefined} key={attachment.id}>
              <span className="request-document-icon" aria-hidden="true">↓</span>
              <span><strong>{attachment.original_name}</strong><small>{attachment.size ? `${Math.ceil(attachment.size / 1024)} KB` : "Supporting document"} · {attachment.mime_type?.startsWith("image/") ? "Click to view" : "Click to download"}</small></span>
            </a>)}</div> : <div className="request-document-empty"><span aria-hidden="true">—</span><div><strong>No document uploaded</strong><small>The requester did not attach any supporting files.</small></div></div>}
          </div>
        </section>
        {project && <section className="panel request-project-delivery">
          <div className="panel-heading"><div><span className="eyebrow">Approved project</span><h2>Delivery progress</h2></div><Badge value={project.status} /></div>
          <div className={`request-project-summary${project.latest_image_id ? " has-image" : ""}`}>
            {project.latest_image_id && <img src={`/api/staff/projects/progress-images/${project.latest_image_id}`} alt={`Latest progress for ${project.name}`} />}
            <div>
              <div className="request-project-title"><span className="mono">{project.project_no}</span><strong>{project.name}</strong></div>
              <div className="project-progress"><div><span>Progress shared with My Projects</span><strong>{displayedProgress}%</strong></div><div className="bar"><i style={{ width: `${displayedProgress}%` }} /></div></div>
              {project.current_update ? <p>{project.current_update}</p> : <p className="project-update-empty">No progress update has been published yet.</p>}
              {project.next_action && <small>Next: {project.next_action}</small>}
            </div>
          </div>
          <div className="request-project-actions">
            <Link className="button button-secondary" to={`/projects/${project.id}`}>Open in My Projects</Link>
            <button className="button button-secondary" onClick={() => setUpdatingProgress(true)}>Update progress</button>
            {handoverReady && <button className="button button-primary" onClick={() => setShowHandover(true)}>{data.handovers?.length ? "Send another handover" : "Project handover"}</button>}
          </div>
          {!handoverReady && <div className="notice">The Project handover button will appear when progress reaches 100%.</div>}
          {handoverNotice && <div className={`notice ${handoverNotice.kind === "success" ? "notice-success" : "notice-error"}`} role="status">{handoverNotice.text}</div>}
          {data.handovers?.length > 0 && <div className="handover-history"><span className="eyebrow">Handover history</span>{data.handovers.map((handover: any) => <article key={handover.id}><div><a href={handover.handover_url} target="_blank" rel="noreferrer">Open handover link ↗</a><small>{formatDate(handover.created_at, true)} · {handover.image_count} picture{handover.image_count === 1 ? "" : "s"}</small></div><Badge value={handover.email_sent ? "email_sent" : "email_failed"} /></article>)}</div>}
        </section>}
        <section className="panel"><div className="panel-heading"><div><span className="eyebrow">Discussion</span><h2>{t("comments")}</h2></div></div>
          {data.comments.length ? <div className="comment-list">{data.comments.map((c: any) => <article className="comment" key={c.id}><div className="avatar">{c.author_name[0]}</div><div><div><strong>{c.author_name}</strong><span>{formatDate(c.created_at, true)}</span></div><p>{c.body}</p></div></article>)}</div> : <Empty title="No updates yet" />}
          <div className="comment-form"><textarea rows={3} value={comment} onChange={e => setComment(e.target.value)} placeholder="Ask a question or record a triage note…" /><div><label className="checkbox"><input type="checkbox" checked={publicVisible} onChange={e => setPublicVisible(e.target.checked)} />{t("publicUpdate")}</label><button className="button button-primary" onClick={() => void addComment()}>{t("addComment")}</button></div></div>
        </section>
      </div>
      <aside className="panel detail-sidebar">
        <section className="request-tracking-tools">
          <div className="request-tracking-heading"><div><span className="eyebrow">Requester access</span><h2>Secure tracking link</h2></div><span className="secure-pill">Private</span></div>
          <p>Create a fresh link you can open, copy, or send to <strong>{item.requester_email}</strong>.</p>
          <label>Public portal address<input type="url" inputMode="url" value={publicBaseUrl} onChange={e => setPublicBaseUrl(e.target.value)} placeholder="https://requests.your-company.com" /></label>
          <div className="request-tracking-actions">
            <button className="button button-secondary" disabled={Boolean(trackingBusy)} onClick={() => void createTrackingLink(false)}>{trackingBusy === "open" ? "Opening…" : "Open tracker"}</button>
            <button className="button button-primary" disabled={Boolean(trackingBusy)} onClick={() => void createTrackingLink(true)}>{trackingBusy === "email" ? "Sending…" : "Resend tracking email"}</button>
          </div>
          {trackingUrl && <div className="request-tracking-result"><small>Latest secure link</small><input value={trackingUrl} readOnly aria-label="Latest secure tracking link" /><div><a className="button button-secondary" href={trackingUrl} target="_blank" rel="noreferrer">Open</a><button className="button button-secondary" onClick={() => void copyTrackingLink()}>{trackingCopied ? "Copied" : "Copy"}</button></div></div>}
          {trackingNotice && <div className={`notice ${trackingNotice.kind === "success" ? "notice-success" : "notice-error"}`} role="status">{trackingNotice.text}</div>}
        </section>
        <div className="panel-heading"><div><span className="eyebrow">Triage</span><h2>Decision</h2></div></div>
        <label>Internal triage notes<textarea rows={5} value={form.triageNotes} onChange={e => setForm({ ...form, triageNotes: e.target.value })} /></label>
        {!item.created_project_id && <label>Project category <span className="muted">· Required for approval</span><select id="request-project-category" value={form.reportingCategory} onChange={event => setForm({ ...form, reportingCategory: event.target.value })}><option value="">Choose category…</option>{projectCategories.map(category => <option key={category}>{category}</option>)}</select><small>The approved project will use this category.</small></label>}
        <label>Project owner<select value={form.ownerId} onChange={e => setForm({ ...form, ownerId: e.target.value })}><option value="">Unassigned</option>{users.filter(u => u.active).map(u => <option value={u.id} key={u.id}>{u.name}</option>)}</select></label>
        <label>Proposed deadline<input type="date" value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
        {!['approved', 'rejected'].includes(item.status) && <>
          <button className="button button-primary button-block" disabled={Boolean(decisionBusy)} onClick={() => void update("approved")}>{decisionBusy === "approved" ? "Approving…" : t("approve")}</button>
          <button className="button button-secondary button-block" disabled={Boolean(decisionBusy)} onClick={() => void update("needs_information")}>{decisionBusy === "needs_information" ? "Saving…" : t("needsInfo")}</button>
          <button className="button button-danger-text button-block" disabled={Boolean(decisionBusy)} onClick={() => void update("rejected")}>{decisionBusy === "rejected" ? "Rejecting…" : t("reject")}</button>
        </>}
        {item.status === "rejected" && <div className="notice">This request has been rejected. The decision actions are closed.</div>}
        {item.created_project_id && <Link className="notice notice-success" to={`/projects/${item.created_project_id}`}>Project created — open it →</Link>}
      </aside>
    </div>
    {showDelete && <Modal title="Delete project request?" onClose={() => !deleting && setShowDelete(false)}>
      <div className="form-stack">
        <p>This permanently deletes <strong>{item.request_no} · {item.title}</strong>, its discussion, attachments, and private tracking links.</p>
        {item.created_project_id && <div className="notice">The approved project will be kept. Only its link back to this request will be removed.</div>}
        <div className="form-actions"><button className="button button-secondary" disabled={deleting} onClick={() => setShowDelete(false)}>Cancel</button><button className="button button-danger" disabled={deleting} onClick={() => void deleteRequest()}>{deleting ? "Deleting…" : "Delete permanently"}</button></div>
      </div>
    </Modal>}
    {editingEmail && <Modal title="Correct requester email" onClose={() => !emailSaving && setEditingEmail(false)}>
      <form className="form-stack" onSubmit={saveRequesterEmail}>
        <p className="muted">Future tracking, progress, and handover emails will use the corrected address. Old tracking links will expire; resend a fresh link after saving.</p>
        <ErrorNotice message={emailError} />
        <label>Requester email<input type="email" required maxLength={254} autoFocus value={requesterEmail} onChange={event => setRequesterEmail(event.target.value)} /></label>
        <div className="form-actions"><button type="button" className="button button-secondary" disabled={emailSaving} onClick={() => setEditingEmail(false)}>Cancel</button><button className="button button-primary" disabled={emailSaving || requesterEmail.trim() === item.requester_email}>{emailSaving ? "Saving…" : "Save email"}</button></div>
      </form>
    </Modal>}
    {updatingProgress && project && <ProgressUpdate project={project} onClose={() => setUpdatingProgress(false)} onPublish={draft => {
      setUpdatingProgress(false);
      notify("progress", "Publishing progress…");
      sendProgressUpdate(project.id, draft).then(() => { notify("success", "Progress published"); return load(); })
        .catch(err => notify("error", `Progress was not published. ${(err as Error).message}`, { label: "Try again", run: () => setUpdatingProgress(true) }));
    }} />}
    {showHandover && project && <ProjectHandoverModal request={item} project={project} onClose={() => setShowHandover(false)} onSent={async result => {
      setShowHandover(false);
      setHandoverNotice(result.emailSent
        ? { kind: "success", text: `Project handover emailed successfully to ${result.recipient}.` }
        : { kind: "error", text: `Handover saved, but the email was not sent: ${result.emailReason || "mail delivery failed"}.` });
      await load();
    }} />}
  </>;
}

function ProjectHandoverModal({ request, project, onClose, onSent }: {
  request: any;
  project: any;
  onClose: () => void;
  onSent: (result: { recipient: string; emailSent: boolean; emailReason?: string }) => void | Promise<void>;
}) {
  const [handoverUrl, setHandoverUrl] = useState("");
  const [message, setMessage] = useState(`We are pleased to confirm that ${project.name} has been completed and is ready for your use.`);
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  useEffect(() => () => previews.forEach(URL.revokeObjectURL), [previews]);
  const chooseFiles = async (list: FileList | null) => {
    setError("");
    const selected = Array.from(list ?? []).slice(0, Math.max(0, 4 - files.length));
    if (!selected.length) return;
    try {
      const compressed = await Promise.all(selected.map(compressProgressImage));
      setFiles(current => [...current, ...compressed].slice(0, 4));
      setPreviews(current => [...current, ...compressed.map(file => URL.createObjectURL(file))].slice(0, 4));
    } catch (err) { setError((err as Error).message); }
  };
  const removeFile = (index: number) => {
    URL.revokeObjectURL(previews[index]);
    setFiles(current => current.filter((_, itemIndex) => itemIndex !== index));
    setPreviews(current => current.filter((_, itemIndex) => itemIndex !== index));
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!files.length) { setError("Add at least one handover picture."); return; }
    setError("");
    setSending(true);
    const body = new FormData();
    body.set("handoverUrl", handoverUrl);
    body.set("message", message);
    files.forEach(file => body.append("images", file));
    try {
      const result = await api<{ recipient: string; emailSent: boolean; emailReason?: string }>(`/api/staff/requests/${request.id}/handover`, { method: "POST", body });
      await onSent(result);
    } catch (err) {
      setError((err as Error).message);
      setSending(false);
    }
  };
  return <Modal title="Project handover" onClose={onClose} wide>
    <form className="form-stack handover-form" onSubmit={send}>
      <ErrorNotice message={error} />
      <div className="handover-recipient"><span className="eyebrow">Email recipient</span><strong>{request.requester_name}</strong><small>{request.requester_email}</small></div>
      <div className="notice notice-success">This will mark {project.project_no} as completed and email the requester a full handover with the link and attached pictures.</div>
      <label>Project handover link<input required type="url" inputMode="url" maxLength={1000} value={handoverUrl} onChange={event => setHandoverUrl(event.target.value)} placeholder="https://your-completed-project-link.com" /></label>
      <label>Handover message<textarea required minLength={3} maxLength={2000} rows={5} value={message} onChange={event => setMessage(event.target.value)} /><small>The email automatically includes the project reference, completed status, handover link, DTU contact note, and company sign-off.</small></label>
      <section className="quick-photo-control">
        <div><span><span className="eyebrow">Completion evidence</span><h3>Handover pictures <small>Required · up to 4</small></h3></span><b>{files.length}/4</b></div>
        <div className="quick-photo-actions">
          <label className="button button-primary">📷 Take picture<input type="file" accept="image/*" capture="environment" onChange={event => { void chooseFiles(event.target.files); event.target.value = ""; }} /></label>
          <label className="button button-secondary">＋ Choose pictures<input type="file" accept="image/*,.heic,.heif" multiple onChange={event => { void chooseFiles(event.target.files); event.target.value = ""; }} /></label>
        </div>
      </section>
      {previews.length > 0 && <div className="briefing-upload-previews progress-photo-previews">{previews.map((preview, index) => <figure key={preview}><img src={preview} alt={`Selected handover ${index + 1}`} /><button type="button" aria-label={`Remove picture ${index + 1}`} onClick={() => removeFile(index)}>×</button></figure>)}</div>}
      <div className="form-actions"><button type="button" className="button button-secondary" disabled={sending} onClick={onClose}>Cancel</button><button className="button button-primary" disabled={sending || !handoverUrl.trim() || message.trim().length < 3 || files.length === 0}>{sending ? "Sending handover…" : "Complete & email handover"}</button></div>
    </form>
  </Modal>;
}
