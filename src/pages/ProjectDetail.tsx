import { flattenProjectGroups, type GroupableProject } from "../projectGroups";
import { ProjectGroupContext } from "../components/ProjectGroups";
import { applyGroupOverrides, notify, useGroupEditing } from "../groupEditing";
import { OwnerPicker, ownerPeople } from "../components/OwnerPicker";
import { DepartmentPicker } from "../components/DepartmentPicker";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { api, formatDate, json } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, ErrorNotice, Loading, Modal, PageHeader } from "../components/UI";
import { useI18n } from "../i18n";
import { CompanyLogo } from "../components/CompanyLogo";
import { compressProgressImage } from "../progressImages";
import { TaskProgress } from "../components/TaskProgress";
import { useLiveRefresh } from "../live";
import { LogIcon, PencilIcon, PlusIcon, QrIcon } from "../components/Icons";
import { DtuLog } from "../components/DtuLog";
import { logSummaryLine, type ProjectLog } from "../dtuLog";

const completeLikeProjectStatuses = new Set(["complete_monitoring", "prototype", "completed"]);
const projectStatusOptions = [
  ["planned", "Planned"],
  ["in_progress", "In progress"],
  ["on_hold", "On hold"],
  ["complete_monitoring", "Complete and Monitoring"],
  ["prototype", "Prototype complete"],
  ["completed", "Completed"]
] as const;
const projectLinkSlotCount = 4;
const projectNavigationKey = "dtu-project-presentation";

type ProjectNavigationItem = GroupableProject & { id: number; project_no: string; name: string };

function savedProjectNavigation(): { projects: ProjectNavigationItem[]; returnTo: string } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(projectNavigationKey) || "{}");
    return {
      projects: Array.isArray(saved.projects) ? saved.projects : [],
      returnTo: typeof saved.returnTo === "string" && /^\/projects(?:\?|$)/.test(saved.returnTo) ? saved.returnTo : "/projects"
    };
  } catch { return { projects: [], returnTo: "/projects" }; }
}

type ProjectLinkForm = {
  title: string;
  url: string;
};

function projectLinkSlots(links: any[] = []): ProjectLinkForm[] {
  const filled = links.slice(0, projectLinkSlotCount).map(link => ({
    title: String(link.title ?? ""),
    url: String(link.url ?? "")
  }));
  return [...filled, ...Array.from({ length: Math.max(0, projectLinkSlotCount - filled.length) }, () => ({ title: "", url: "" }))];
}

function shortUrl(value: string) {
  try {
    const url = new URL(value);
    return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return value;
  }
}

export type ProgressDraft = { status: string; progress: number; currentUpdate: string; nextAction: string; files: File[] };
export type EditDraft = { form: Record<string, any>; links: ProjectLinkForm[] };

/** Send a progress update; the device's saved draft is cleared only once the server has it. */
export function sendProgressUpdate(projectId: number, draft: ProgressDraft) {
  const progress = completeLikeProjectStatuses.has(draft.status) ? 100 : draft.progress;
  const body = new FormData();
  body.set("status", draft.status);
  body.set("progress", String(progress));
  body.set("currentUpdate", draft.currentUpdate);
  body.set("nextAction", draft.nextAction);
  draft.files.forEach(file => body.append("images", file));
  return api(`/api/staff/projects/${projectId}/progress`, { method: "PATCH", body }).then(result => { localStorage.removeItem(`dtu-progress-draft-${projectId}`); return result; });
}

const nowStamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");

export function ProjectDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { t } = useI18n();
  const [data, setData] = useState<any>(null);
  const [qr, setQr] = useState<any>(null);
  const [editing, setEditing] = useState<EditDraft | true | false>(false);
  const [updatingProgress, setUpdatingProgress] = useState<File[] | true | false>(false);
  const [showLog, setShowLog] = useState(false);
  const [logToday, setLogToday] = useState<{ severity: string | null; open: number } | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [selectedImage, setSelectedImage] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [error, setError] = useState("");
  // While a change is on its way, live refreshes would briefly show the old server copy; hold them until it settles.
  const pending = useRef(0);
  const fetchProject = () => api(`/api/staff/projects/${id}`).then(next => { setData(next); setError(""); }).catch(e => setError(e.message));
  const load = () => pending.current ? Promise.resolve() : fetchProject();
  const loadLog = () => api<ProjectLog>(`/api/staff/projects/${id}/logs`).then(log => setLogToday({ severity: log.days?.at(-1)?.severity ?? null, open: log.open?.length ?? 0 })).catch(() => undefined);
  useLiveRefresh(load);
  useLiveRefresh(loadLog);
  useEffect(() => { void loadLog(); }, [id]);
  useEffect(() => {
    let cancelled = false;
    const changingProject = data !== null;
    setError("");
    if (changingProject) {
      setTransitioning(true);
      window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    void api(`/api/staff/projects/${id}`).then(next => {
      if (cancelled) return;
      setData(next);
      requestAnimationFrame(() => setTransitioning(false));
    }).catch(e => {
      if (cancelled) return;
      setError(e.message);
      setTransitioning(false);
    });
    return () => { cancelled = true; };
  }, [id]);
  useEffect(() => {
    if (user?.role === "member") return;
    void api<any[]>("/api/staff/users").then(setUsers).catch(() => undefined);
  }, [user?.role]);
  useEffect(() => {
    if (!data?.project || new URLSearchParams(location.search).get("update") !== "1") return;
    const project = data.project;
    if (project.status !== "cancelled" && user) setUpdatingProgress(true);
    navigate(location.pathname, { replace: true });
  }, [data?.project, location.pathname, location.search, navigate, user]);
  if (error && !data) return <ErrorNotice message={error} />;
  if (!data) return <Loading />;
  const { project, links = [], updates = [] } = data;
  const displayedProgress = completeLikeProjectStatuses.has(project.status) ? 100 : project.progress;
  const canUpdateProgress = project.status !== "cancelled" && Boolean(user);
  const savedNavigation = savedProjectNavigation();
  const presentationOrder: ProjectNavigationItem[] = savedNavigation.projects.some(item => String(item.id) === String(project.id)) ? savedNavigation.projects : flattenProjectGroups(data.navigationProjects as ProjectNavigationItem[]);
  const currentIndex = presentationOrder.findIndex(item => String(item.id) === String(project.id));
  const previousProject = currentIndex > 0 ? presentationOrder[currentIndex - 1] : null;
  const nextProject = currentIndex >= 0 && currentIndex < presentationOrder.length - 1 ? presentationOrder[currentIndex + 1] : null;
  const goToProject = (projectId: number) => navigate(`/projects/${projectId}`);
  const inPortfolio = Boolean(project.group_id);

  /** Show the update at once; the server catches up behind it, and a refusal puts everything back. */
  const publishProgress = (draft: ProgressDraft) => {
    const before = data;
    const projectId = project.id;
    const tempId = -Date.now();
    const status = draft.status;
    const progress = completeLikeProjectStatuses.has(status) ? 100 : draft.progress;
    const localImages = draft.files.map((file, index) => ({ id: `local-${tempId}-${index}`, src: URL.createObjectURL(file), original_name: file.name }));
    setData((current: any) => ({
      ...current,
      project: { ...current.project, status, progress, current_update: draft.currentUpdate.trim(), next_action: draft.nextAction.trim(), progress_updated_at: nowStamp(), progress_updated_by_name: user?.name },
      updates: [{ id: tempId, pending: true, author_name: user?.name ?? "You", created_at: nowStamp(), status, progress, body: draft.currentUpdate.trim(), next_action: draft.nextAction.trim(), images: localImages }, ...current.updates]
    }));
    setUpdatingProgress(false);
    pending.current++;
    sendProgressUpdate(projectId, draft)
      .then(() => {
        notify("success", `Progress published · ${progress}%`);
        pending.current--;
        return fetchProject();
      })
      .catch(err => {
        pending.current--;
        setData(before);
        notify("error", `Progress was not published. ${(err as Error).message}`, { label: "Try again", run: () => setUpdatingProgress(draft.files.length ? draft.files : true) });
      })
      .finally(() => localImages.forEach(image => URL.revokeObjectURL(image.src)));
  };

  const saveProject = (draft: EditDraft) => {
    const before = data;
    const { form } = draft;
    const owners = ownerPeople(form.owners, users).map(({ id, name }) => ({ id: typeof id === "number" ? id : null, name }));
    const filledLinks = draft.links.filter(link => link.title.trim() && link.url.trim());
    setData((current: any) => ({
      ...current,
      project: { ...current.project, name: form.name, description: form.description, department_name: form.departmentName, department_id: form.departmentId, used_by: form.usedBy, owner_id: owners.find(item => item.id)?.id ?? null, owner_name: owners.map(item => item.name).join(", ") || null, owners, status: form.status, priority: form.priority, start_date: form.startDate || null, due_date: form.dueDate || null, progress: Number(form.progress) },
      links: filledLinks.map((link, index) => ({ id: `local-${index}`, ...link }))
    }));
    setEditing(false);
    pending.current++;
    api(`/api/staff/projects/${project.id}`, json("PATCH", { ...form, startDate: form.startDate || null, dueDate: form.dueDate || null, progress: Number(form.progress), links: draft.links }))
      .then(() => { notify("success", `${form.name} saved`); pending.current--; return fetchProject(); })
      .catch(err => {
        pending.current--;
        setData(before);
        notify("error", `Changes were not saved. ${(err as Error).message}`, { label: "Edit again", run: () => setEditing(draft) });
      });
  };

  return <>
    <div className="project-detail-back-row"><button type="button" className="briefing-back-link" onClick={() => navigate(savedNavigation.returnTo)}>← Projects</button></div>
    <nav className="briefing-presentation-nav project-presentation-nav" aria-label="Project navigation">
      <button type="button" disabled={transitioning || !previousProject} onClick={() => previousProject && goToProject(previousProject.id)}><span>← Previous</span><small>{previousProject?.project_no || "Start of list"}</small></button>
      <label><span>Viewing project <strong>{currentIndex + 1} of {presentationOrder.length}</strong></span><select disabled={transitioning} value={project.id} onChange={event => goToProject(Number(event.target.value))}>{presentationOrder.map(item => <option value={item.id} key={item.id}>{item.project_no} · {item.name}</option>)}</select></label>
      <button type="button" disabled={transitioning || !nextProject} onClick={() => nextProject && goToProject(nextProject.id)}><span>Next →</span><small>{nextProject?.project_no || "End of list"}</small></button>
    </nav>
    <div className={`project-detail-stage${transitioning ? " is-switching" : ""}`} key={project.id} aria-busy={transitioning}>
    <PageHeader eyebrow={project.project_no} title={project.name} description={project.description || "No description has been added."} actions={<div className="project-tools">
      <button type="button" className="project-tool" onClick={() => setShowLog(true)} aria-label="DTU log" title="DTU log">
        <LogIcon />{logToday?.severity && <i className={`dtu-dot is-${logToday.severity}`} aria-hidden="true" />}{logToday && logToday.open > 0 && <b>{logToday.open}</b>}
      </button>
      <button type="button" className="project-tool" onClick={() => void api(`/api/staff/projects/${id}/qr`).then(setQr).catch(err => notify("error", `QR label could not be made. ${(err as Error).message}`))} aria-label={inPortfolio ? "Portfolio QR label" : "QR label"} title={inPortfolio ? `QR label for ${project.group_name}` : "QR label"}><QrIcon /></button>
      {user?.role !== "member" && <button type="button" className="project-tool" onClick={() => setEditing(true)} aria-label="Edit project" title="Edit project"><PencilIcon /></button>}
    </div>} />
    <ProjectGroupContext project={project} members={data.groupProjects} />
    <div className={`project-overview${project.latest_image_id ? " has-photo" : ""}`}>
    {project.latest_image_id ? <figure className="project-detail-cover">
      <img className="project-detail-cover-backdrop" src={`/api/staff/projects/progress-images/${project.latest_image_id}`} alt="" aria-hidden="true" />
      <img className="project-detail-cover-foreground" src={`/api/staff/projects/progress-images/${project.latest_image_id}`} alt={`Latest progress for ${project.name}`} />
      <figcaption>Latest progress photo</figcaption>
    </figure> : null}
    <section className="detail-hero">
      <div className="detail-status"><Badge value={project.status} /><Badge value={project.priority} kind="priority" /></div>
      <div className="detail-facts">
        <div><small>{t("department")}</small><strong>{project.department_name}</strong></div>
        <div><small>{(project.owners?.length ?? 0) > 1 ? "Owners" : t("owner")}</small><strong>{project.owner_name || "Unassigned"}</strong></div>
        {project.start_date && <div><small>Start date</small><strong>{formatDate(project.start_date)}</strong></div>}
        <div><small>{t("dueDate")}</small><strong>{formatDate(project.due_date)}</strong></div>
        <div><small>Project tasks</small><TaskProgress project={project} compact /></div>
      </div>
    </section>
    </div>
    {canUpdateProgress
      ? <button type="button" className="progress-cta" onClick={() => setUpdatingProgress(true)}>
        <span className="progress-cta-value"><strong>{displayedProgress}<small>%</small></strong><span className="progress-cta-bar"><i style={{ width: `${displayedProgress}%` }} /></span></span>
        <span className="progress-cta-label"><PlusIcon />Update progress</span>
      </button>
      : <div className="progress-cta is-static"><span className="progress-cta-value"><strong>{displayedProgress}<small>%</small></strong><span className="progress-cta-bar"><i style={{ width: `${displayedProgress}%` }} /></span></span></div>}
    <section className="project-update-panel">
      <div className="project-update-heading">
        <div><h2>Latest update</h2></div>
        {project.progress_updated_at && <time>{formatDate(project.progress_updated_at, true)}</time>}
      </div>
      {project.current_update
        ? <><div className="project-update-content"><div><strong>What changed</strong><p>{project.current_update}</p></div><div><strong>Next</strong><p className={!project.next_action ? "project-update-empty" : ""}>{project.next_action || "—"}</p></div></div><small>{project.progress_updated_by_name || project.owner_name || "Project owner"}</small></>
        : <p className="project-update-empty">No update yet.</p>}
    </section>
    <SystemLinks links={links} project={project} canEditGroup={user?.role === "admin" || user?.role === "lead"} />
    <section className="panel">
      <div className="panel-heading"><div><h2>History</h2></div><b>{updates.length}</b></div>
      {updates.length ? <div className="briefing-timeline">{updates.map((update: any) => <article key={update.id} className={update.pending ? "is-pending" : undefined} aria-busy={update.pending || undefined}>
        <div className="briefing-timeline-marker"><i /></div>
        <div><header><div><strong>{update.author_name}</strong><span>{update.pending ? "Publishing…" : formatDate(update.created_at, true)}</span></div><div><Badge value={update.status} /><b>{update.progress}%</b></div></header><p>{update.body}</p>
          {update.next_action && <div className="update-next-action"><strong>Next</strong><p>{update.next_action}</p></div>}
          {update.images.length > 0 && <div className="briefing-inline-gallery">{update.images.map((image: any) => <button key={image.id} disabled={update.pending} onClick={() => setSelectedImage({ ...image, update })}><img src={image.src ?? `/api/staff/projects/progress-images/${image.id}`} alt={image.original_name} /></button>)}</div>}
        </div>
      </article>)}</div> : <Empty title="No updates yet" body={canUpdateProgress ? "Use Update progress to post the first one." : undefined} />}
    </section>
    </div>
    {editing && <EditProject project={project} users={users} links={links} draft={editing === true ? undefined : editing} onClose={() => setEditing(false)} onSave={saveProject} />}
    {updatingProgress && <ProgressUpdate project={project} initialFiles={updatingProgress === true ? undefined : updatingProgress} onClose={() => setUpdatingProgress(false)} onPublish={publishProgress} />}
    {showLog && <Modal title="DTU log" onClose={() => { setShowLog(false); void loadLog(); }} wide><DtuLog projectId={project.id} canLog={canUpdateProgress} user={user} embedded /></Modal>}
    {selectedImage && <Modal title={selectedImage.original_name} onClose={() => setSelectedImage(null)} wide><div className="briefing-lightbox"><img src={`/api/staff/projects/progress-images/${selectedImage.id}`} alt={selectedImage.original_name} /><p>{selectedImage.update?.body}</p><small>{selectedImage.update ? `${selectedImage.update.author_name} - ${formatDate(selectedImage.update.created_at, true)}` : formatDate(selectedImage.created_at, true)}</small></div></Modal>}
    {qr && <QrModal qr={qr} onClose={() => setQr(null)} />}
  </>;
}

function SystemLinks({ links, project: loaded, canEditGroup }: { links: any[]; project: GroupableProject; canEditGroup?: boolean }) {
  const { overrides } = useGroupEditing();
  const [{ group_name: groupName, group_links: groupLinks = [] }] = applyGroupOverrides([loaded], overrides);
  const slots = projectLinkSlots(links);
  const hasGroupLinks = Boolean(groupName && groupLinks.length);
  return <section className="system-links-panel" id="system-links">
    <div className="panel-heading"><div><span className="eyebrow">System access</span><h2>System links</h2></div></div>
    {hasGroupLinks && <div className="system-link-group">
      <div className="system-link-subheading"><strong>{groupName}</strong><small>Shared by every project in this group{canEditGroup ? " · use Edit on the group above to change them" : ""}</small></div>
      <div className="system-link-grid">
        {groupLinks.map((link, index) => <a className={`system-link-card system-link-card-group${index === 0 ? " is-primary" : ""}`} href={link.url} target="_blank" rel="noreferrer" key={link.id ?? index}>
          <small>{index === 0 ? "Main system" : "Group link"}</small><strong>{link.title}</strong><span>{shortUrl(link.url)}</span>
        </a>)}
      </div>
    </div>}
    {hasGroupLinks && !links.length ? null : <>
    {hasGroupLinks && <div className="system-link-subheading"><strong>This project</strong></div>}
    <div className="system-link-grid">
      {slots.map((link, index) => link.url
        ? <a className="system-link-card" href={link.url} target="_blank" rel="noreferrer" key={index}>
          <small>System link {index + 1}</small><strong>{link.title}</strong><span>{shortUrl(link.url)}</span>
        </a>
        : <div className="system-link-card system-link-placeholder" key={index}>
          <small>System link {index + 1}</small><strong>Not set</strong><span>Placeholder</span>
        </div>)}
    </div></>}
  </section>;
}

export function ProgressUpdate({ project, initialFiles, onClose, onPublish }: { project: any; initialFiles?: File[]; onClose: () => void; onPublish: (draft: ProgressDraft) => void }) {
  const { t } = useI18n();
  const draftKey = `dtu-progress-draft-${project.id}`;
  const [form, setForm] = useState(() => {
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) || "null");
      return draft && typeof draft === "object"
        ? { status: draft.status || project.status, progress: Number(draft.progress ?? project.progress), currentUpdate: draft.currentUpdate || "", nextAction: draft.nextAction || "" }
        : { status: project.status, progress: project.progress, currentUpdate: "", nextAction: "" };
    } catch { return { status: project.status, progress: project.progress, currentUpdate: "", nextAction: "" }; }
  });
  const [files, setFiles] = useState<File[]>(() => initialFiles ?? []);
  const [previews, setPreviews] = useState<string[]>(() => (initialFiles ?? []).map(file => URL.createObjectURL(file)));
  const [error, setError] = useState("");
  const [logSince, setLogSince] = useState<ProjectLog["sinceLastUpdate"] | null>(null);
  const [usedHints, setUsedHints] = useState<string[]>([]);
  const updateRef = useRef<HTMLTextAreaElement>(null);
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  useEffect(() => () => previewsRef.current.forEach(URL.revokeObjectURL), []);
  useEffect(() => {
    let cancelled = false;
    void api<ProjectLog>(`/api/staff/projects/${project.id}/logs`).then(log => { if (!cancelled) setLogSince(log.sinceLastUpdate); }).catch(() => undefined);
    const focus = requestAnimationFrame(() => updateRef.current?.focus({ preventScroll: true }));
    return () => { cancelled = true; cancelAnimationFrame(focus); };
  }, [project.id]);
  const addToUpdate = (hint: string, text: string) => {
    setForm(current => ({ ...current, currentUpdate: (current.currentUpdate.trim() ? `${current.currentUpdate.trimEnd()}
${text}` : text).slice(0, 1000) }));
    setUsedHints(current => [...current, hint]);
    requestAnimationFrame(() => updateRef.current?.focus());
  };
  const lastPlanned = String(project.next_action ?? "").trim();
  const logLine = logSince ? logSummaryLine(logSince) : "";
  useEffect(() => {
    localStorage.setItem(draftKey, JSON.stringify(form));
  }, [draftKey, form]);
  const setProgress = (value: number) => {
    const progress = Math.max(0, Math.min(100, value));
    const status = progress === 100
      ? (completeLikeProjectStatuses.has(form.status) ? form.status : "complete_monitoring")
      : completeLikeProjectStatuses.has(form.status) ? "in_progress" : form.status;
    setForm({ ...form, progress, status });
  };
  const chooseFiles = async (list: FileList | null) => {
    setError("");
    const selected = Array.from(list ?? []).slice(0, Math.max(0, 4 - files.length));
    if (!selected.length) return;
    try {
      const compressed = await Promise.all(selected.map(compressProgressImage));
      setFiles(current => [...current, ...compressed].slice(0, 4));
      setPreviews(current => [...current, ...compressed.map(file => URL.createObjectURL(file))].slice(0, 4));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const removeFile = (index: number) => {
    URL.revokeObjectURL(previews[index]);
    setFiles(current => current.filter((_, itemIndex) => itemIndex !== index));
    setPreviews(current => current.filter((_, itemIndex) => itemIndex !== index));
  };
  const canPublish = form.currentUpdate.trim().length >= 3;
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canPublish) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!canPublish) return;
    // The draft stays saved on this device until the server confirms, so a refused update can be retried as typed.
    onPublish({ ...form, files });
  };
  return <Modal title="Update progress" onClose={onClose}>
    <form className="form-stack progress-update-form" onSubmit={save} onKeyDown={onKeyDown}>
      <ErrorNotice message={error} />
      <div className="progress-update-summary"><span className="mono">{project.project_no}</span><strong>{project.name}</strong><small>Your draft is saved on this device until you publish it.</small></div>
      <section className="quick-progress-control" aria-labelledby="progress-control-title">
        <div className="quick-progress-heading"><div><span className="eyebrow">Completion</span><h3 id="progress-control-title">How far along is it?</h3></div><output>{form.progress}%</output></div>
        <div className="quick-progress-stepper">
          <button type="button" aria-label="Decrease progress by 5 percent" onClick={() => setProgress(form.progress - 5)}>−5</button>
          <div className="quick-progress-track"><i style={{ width: `${form.progress}%` }} /></div>
          <button type="button" aria-label="Increase progress by 5 percent" onClick={() => setProgress(form.progress + 5)}>+5</button>
        </div>
        <div className="quick-progress-presets" role="group" aria-label="Set project progress">
          {[0, 25, 50, 75, 100].map(value => <button type="button" className={form.progress === value ? "active" : ""} aria-pressed={form.progress === value} key={value} onClick={() => setProgress(value)}>{value === 100 ? "Done" : `${value}%`}</button>)}
        </div>
      </section>
      <section className="quick-status-control" aria-labelledby="status-control-title">
        <div><span className="eyebrow">Status</span><h3 id="status-control-title">What stage is it in?</h3></div>
        <div className="quick-status-options">
          {projectStatusOptions.map(([value, label]) => <button type="button" className={form.status === value ? "active" : ""} aria-pressed={form.status === value} key={value} onClick={() => setForm({ ...form, status: value, progress: completeLikeProjectStatuses.has(value) ? 100 : form.progress })}>{label}</button>)}
        </div>
      </section>
      {(lastPlanned || logLine) && <section className="progress-context" aria-label="Shortcuts">
        {lastPlanned && <div className="progress-context-item">
          <div><small>Last next step</small><p>{lastPlanned}</p></div>
          <button type="button" disabled={usedHints.includes("planned")} onClick={() => addToUpdate("planned", `Done: ${lastPlanned}`)}>{usedHints.includes("planned") ? "Added" : "Mark done"}</button>
        </div>}
        {logSince && logLine && <div className="progress-context-item">
          <div><small>Log since last update</small><p>{logSince.total} {logSince.total === 1 ? "entry" : "entries"}{logSince.issue + logSince.down ? `, ${logSince.issue + logSince.down} problem${logSince.issue + logSince.down === 1 ? "" : "s"}` : ""}{logSince.open ? `, ${logSince.open} open` : ""}</p></div>
          <button type="button" disabled={usedHints.includes("log")} onClick={() => addToUpdate("log", logLine)}>{usedHints.includes("log") ? "Added" : "Add"}</button>
        </div>}
      </section>}
      <div className="progress-update-fields">
        <label><span>What changed?</span><small>A short sentence is enough. Mention the outcome, progress, or blocker.</small><textarea ref={updateRef} required minLength={3} maxLength={1000} rows={3} value={form.currentUpdate} onChange={e => setForm({ ...form, currentUpdate: e.target.value })} placeholder="Example: User testing is complete and three fixes were identified." /></label>
        <label><span>What happens next? <em>Optional</em></span><small>Add an owner or date if that helps the team.</small><textarea maxLength={1000} rows={2} value={form.nextAction} onChange={e => setForm({ ...form, nextAction: e.target.value })} placeholder="Example: Hafiz will prepare the pilot by Friday." /></label>
      </div>
      <section className="quick-photo-control">
        <div><span className="eyebrow">Evidence</span><h3>Add photos <small>Optional · up to 4</small></h3></div>
        <div className="quick-photo-actions">
          <label className="button button-primary">📷 Take photo<input type="file" accept="image/*" capture="environment" onChange={e => { void chooseFiles(e.target.files); e.target.value = ""; }} /></label>
          <label className="button button-secondary">＋ Choose photos<input type="file" accept="image/*,.heic,.heif" multiple onChange={e => { void chooseFiles(e.target.files); e.target.value = ""; }} /></label>
        </div>
        <small>Large photos are compressed before upload.</small>
      </section>
      {previews.length > 0 && <div className="briefing-upload-previews progress-photo-previews">{previews.map((preview, index) => <figure key={preview}><img src={preview} alt={`Selected progress ${index + 1}`} /><button type="button" aria-label={`Remove photo ${index + 1}`} onClick={() => removeFile(index)}>×</button></figure>)}</div>}
      <div className="form-actions progress-update-actions"><button type="button" className="button button-secondary" onClick={onClose}>{t("cancel")}</button><button className="button button-primary" disabled={!canPublish}>Publish update</button>
        <small>{files.length ? `${files.length} photo${files.length === 1 ? "" : "s"} ready` : `${form.progress}% · ${projectStatusOptions.find(([value]) => value === form.status)?.[1]}`}</small>
      </div>
    </form>
  </Modal>;
}

function EditProject({ project, users, links: projectLinks, draft, onClose, onSave }: { project: any; users: any[]; links: any[]; draft?: EditDraft; onClose: () => void; onSave: (draft: EditDraft) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState<Record<string, any>>(() => draft?.form ?? { name: project.name, description: project.description, departmentId: project.department_id ?? null, departmentName: project.department_name, usedBy: project.used_by ?? [], owners: project.owners?.length ? project.owners.map((owner: any) => owner.id ?? owner.name) : project.owner_id ? [project.owner_id] : [], status: project.status, priority: project.priority, startDate: project.start_date || "", dueDate: project.due_date || "", progress: project.progress });
  const [links, setLinks] = useState<ProjectLinkForm[]>(() => draft?.links ?? projectLinkSlots(projectLinks));
  const [error, setError] = useState("");
  const updateLink = (index: number, patch: Partial<ProjectLinkForm>) => {
    setLinks(current => current.map((link, itemIndex) => itemIndex === index ? { ...link, ...patch } : link));
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (String(form.name).trim().length < 3) return setError("Give the project a name of at least 3 characters.");
    onSave({ form, links });
  };
  return <Modal title="Edit project" onClose={onClose}><form className="form-stack" onSubmit={save}><ErrorNotice message={error} />
    <label>{t("title")}<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
    <label>{t("description")}<textarea rows={4} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
    <div className="form-grid">
      <DepartmentPicker label={t("department")} value={{ departmentId: form.departmentId, departmentName: form.departmentName, usedBy: form.usedBy }} onChange={choice => setForm({ ...form, ...choice })} />
      <OwnerPicker users={users} value={form.owners} onChange={owners => setForm({ ...form, owners })} />
      <label>{t("status")}<select value={form.status} onChange={e => {
        const status = e.target.value;
        setForm({ ...form, status, progress: completeLikeProjectStatuses.has(status) ? 100 : form.progress });
      }}>{projectStatusOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}<option value="cancelled">Cancelled</option></select></label>
      <label>{t("priority")}<select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}><option>low</option><option>medium</option><option>high</option><option>critical</option></select></label>
      <label>Start date<input type="date" value={form.startDate} onChange={e => setForm({ ...form, startDate: e.target.value })} /></label>
      <label>{t("dueDate")}<input type="date" min={form.startDate || undefined} value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
      <label>{t("progress")} ({form.progress}%)<input type="range" min="0" max="100" step="5" value={form.progress} onChange={e => setForm({ ...form, progress: Number(e.target.value) })} /></label>
    </div>
    <div className="project-link-editor">
      <div className="project-link-editor-heading"><span className="eyebrow">System links</span><small>{projectLinkSlotCount} slots</small></div>
      {links.map((link, index) => <div className="project-link-row" key={index}>
        <label>Title<input maxLength={80} value={link.title} onChange={e => updateLink(index, { title: e.target.value })} placeholder={`System link ${index + 1}`} /></label>
        <label>URL<input inputMode="url" maxLength={1000} value={link.url} onChange={e => updateLink(index, { url: e.target.value })} placeholder="https://example.com" /></label>
      </div>)}
    </div>
    <div className="form-actions"><button type="button" className="button button-secondary" onClick={onClose}>{t("cancel")}</button><button className="button button-primary">{t("save")}</button></div>
  </form></Modal>;
}

export function QrModal({ qr, onClose }: { qr: any; onClose: () => void }) {
  const print = () => window.print();
  const portfolio = qr.kind === "portfolio" ? qr.portfolio : null;
  return <Modal title={portfolio ? "Portfolio QR label" : "Project QR label"} onClose={onClose}>
    {portfolio && <p className="qr-shared-note">One label for all {portfolio.project_count} projects in {portfolio.name}. People pick the system when they report.</p>}
    <div className="qr-label" id="qr-label"><div className="qr-company"><CompanyLogo /><span>Digital Transformation Unit</span></div><img className="qr-code" src={qr.dataUrl} alt={portfolio ? "Portfolio issue reporting QR code" : "Project issue reporting QR code"} /><h2>{portfolio ? portfolio.name : qr.project.name}</h2><strong>{portfolio ? `${portfolio.project_count} ${portfolio.project_count === 1 ? "system" : "systems"}` : qr.project.project_no}</strong><p>Report an issue</p><small>{qr.url}</small></div>
    <div className="form-actions"><button className="button button-secondary" onClick={onClose}>Close</button><button className="button button-primary" onClick={print}>Print label</button></div>
  </Modal>;
}
