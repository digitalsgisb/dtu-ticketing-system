import { fromDay, portfolioPlan } from "./review/model";
import { CategoryBox } from "../components/CategoryBox";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, formatDate, json } from "../api";
import { useAuth } from "../auth";
import { PencilIcon, PlusIcon, QrIcon, SearchIcon } from "../components/Icons";
import { Badge, Empty, ErrorNotice, Loading, Modal, PageHeader } from "../components/UI";
import { useI18n } from "../i18n";
import { useLiveRefresh } from "../live";
import { TaskProgress } from "../components/TaskProgress";

import { GroupedProjectCollection, GroupSystemLinks, ProjectGroupControls } from "../components/ProjectGroups";
import { applyGroupOverrides, notify, openGroupEditor, useGroupEditing } from "../groupEditing";
import { definitionsFromProjects, flattenProjectGroups, groupProjectItems, type GroupLink } from "../projectGroups";
import { QrModal } from "./ProjectDetail";
import { OwnerPicker, ownerPeople, type Owner } from "../components/OwnerPicker";
import { DepartmentPicker } from "../components/DepartmentPicker";

const completeLikeProjectStatuses = new Set(["complete_monitoring", "prototype", "completed"]);
const projectStatusFilters = [["all", "All"], ["in_progress", "In progress"], ["complete_monitoring", "Monitoring"], ["prototype", "Prototype"], ["on_hold", "On hold"], ["planned", "Planned"], ["completed", "Completed"], ["cancelled", "Cancelled"]] as const;
const projectNavigationKey = "dtu-project-presentation";
const projectScrollKey = "dtu-project-return-scroll";

function savedProjectPreferences() {
  try { return JSON.parse(sessionStorage.getItem("dtu-project-preferences-all") || "{}"); }
  catch { return {}; }
}

export function ProjectsPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [qr, setQr] = useState<any>(null);
  const groupFilter = params.get("group");
  const [grouped, setGrouped] = useState(true);
  const saved = useMemo(() => savedProjectPreferences(), []);
  const [projects, setProjects] = useState<any[] | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [search, setSearch] = useState(params.get("search") ?? saved.search ?? "");
  const [filter, setFilter] = useState(saved.filter || "all");
  const [progressFilter, setProgressFilter] = useState(saved.progressFilter || "all");
  const [deadlineFilter, setDeadlineFilter] = useState(saved.deadlineFilter || "all");
  const [sort, setSort] = useState(saved.sort || "updated_desc");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [showCreate, setShowCreate] = useState<ProjectDraft | true | false>(false);
  const [creating, setCreating] = useState<any[]>([]);
  const [dating, setDating] = useState<PortfolioDates | null>(null);
  const load = () => api<any[]>("/api/staff/projects").then(setProjects);

  useEffect(() => { void load(); void api<any[]>("/api/staff/users").then(setUsers); }, []);
  useLiveRefresh(load);
  useEffect(() => { if (params.has("search")) { setSearch(params.get("search") || ""); setFilter("all"); setProgressFilter("all"); setDeadlineFilter("all"); setSort("updated_desc"); } }, [params]);
  useEffect(() => {
    sessionStorage.setItem("dtu-project-preferences-all", JSON.stringify({ search, filter, progressFilter, deadlineFilter, sort }));
  }, [search, filter, progressFilter, deadlineFilter, sort]);
  useEffect(() => {
    if (!projects) return;
    const savedScroll = sessionStorage.getItem(projectScrollKey);
    if (savedScroll === null) return;
    const scroll = Number(savedScroll);
    if (!Number.isFinite(scroll)) return;
    sessionStorage.removeItem(projectScrollKey);
    requestAnimationFrame(() => window.scrollTo({ top: Math.max(0, scroll) }));
  }, [projects]);

  // Opening a portfolio starts at its title; going back returns to the same place in the list.
  const listScroll = useRef(0);
  const openGroup = (id: number) => { listScroll.current = window.scrollY; navigate(`/projects?group=${id}`); };
  const previousGroup = useRef(groupFilter);
  useLayoutEffect(() => {
    if (previousGroup.current === groupFilter) return;
    window.scrollTo({ top: groupFilter ? 0 : listScroll.current, behavior: "instant" as ScrollBehavior });
    previousGroup.current = groupFilter;
  }, [groupFilter]);

  const filterCount = Number(filter !== "all") + Number(progressFilter !== "all") + Number(deadlineFilter !== "all") + Number(sort !== "updated_desc");
  const hasActiveFilters = Boolean(search.trim()) || filterCount > 0;
  const resetFilters = () => {
    setSearch("");
    setFilter("all");
    setProgressFilter("all");
    setDeadlineFilter("all");
    setSort("updated_desc");
  };
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return [...(projects ?? [])].filter(project => {
      const progress = projectProgress(project);
      const dueDays = daysUntil(project.due_date);
      const matchesStatus = filter === "all" || project.status === filter;
      const matchesProgress = progressFilter === "all"
        || (progressFilter === "early" && progress < 35)
        || (progressFilter === "mid" && progress >= 35 && progress < 75)
        || (progressFilter === "late" && progress >= 75 && progress < 100)
        || (progressFilter === "done" && progress === 100);
      const matchesDeadline = deadlineFilter === "all"
        || (deadlineFilter === "overdue" && dueDays !== null && dueDays < 0)
        || (deadlineFilter === "next14" && dueDays !== null && dueDays >= 0 && dueDays <= 14)
        || (deadlineFilter === "next30" && dueDays !== null && dueDays >= 0 && dueDays <= 30)
        || (deadlineFilter === "none" && dueDays === null);
      const haystack = `${project.group_name ?? ""} ${project.name} ${project.project_no} ${project.department_name} ${project.owner_name ?? ""} ${project.current_update ?? ""} ${project.next_action ?? ""}`.toLowerCase();
      return (!groupFilter || String(project.group_id) === groupFilter) && matchesStatus && matchesProgress && matchesDeadline && query.split(/\s+/).every((word: string) => haystack.includes(word));
    }).sort((left, right) => compareProjects(left, right, sort));
  }, [projects, search, groupFilter, filter, progressFilter, deadlineFilter, sort]);

  if (!projects) return <Loading />;

  const portfolios = definitionsFromProjects(projects);
  const portfolioEntry = groupFilter ? groupProjectItems(projects.filter(project => String(project.group_id) === groupFilter))[0] : undefined;
  const portfolio = portfolioEntry?.group;
  /** Put the new project on screen straight away (greyed until the server numbers it), then swap in the real one. */
  const createProject = (draft: ProjectDraft) => {
    const tempId = -Date.now();
    const group = portfolios.find(item => String(item.id) === draft.groupId);
    const owners = ownerPeople(draft.owners, users);
    const temp = { id: tempId, pending: true, project_no: "New", name: draft.name, description: draft.description, department_name: draft.departmentName, owner_id: draft.owners.find(owner => typeof owner === "number") ?? null, owner_name: owners.map(item => item.name).join(", ") || null,
      status: "planned", priority: draft.priority, start_date: draft.startDate || null, due_date: draft.dueDate || null, progress: 0, team: owners.map(item => ({ id: item.id, name: item.name, owner: true })), links: [], open_count: 0,
      group_id: group?.id ?? null, group_name: group?.name ?? null, group_summary: group?.summary ?? null, group_links: group?.links ?? [], group_total: (group?.project_ids?.length ?? 0) + 1, updated_at: new Date().toISOString() };
    setShowCreate(false);
    setCreating(current => [temp, ...current]);
    api<{ id: number }>("/api/staff/projects", json("POST", { name: draft.name, description: draft.description, departmentName: draft.departmentName, departmentId: draft.departmentId, usedBy: draft.usedBy, priority: draft.priority,
      owners: draft.owners, startDate: draft.startDate || null, dueDate: draft.dueDate || null, groupId: group ? group.id : null }))
      .then(() => load())
      .then(() => notify("success", `${draft.name} added${group ? ` to ${group.name}` : ""}`))
      .catch(err => notify("error", `${draft.name} was not created. ${(err as Error).message}`, { label: "Try again", run: () => setShowCreate(draft) }))
      .finally(() => setCreating(current => current.filter(item => item.id !== tempId)));
  };
  const members = portfolio ? projects.filter(project => project.group_id === portfolio.id) : [];
  const portfolioDates: PortfolioDates = { start: members[0]?.group_start_date ?? "", due: members[0]?.group_due_date ?? "" };
  /** New dates show straight away and go back if the server refuses them. */
  const saveDates = (id: number, name: string, next: PortfolioDates) => {
    const put = (dates: PortfolioDates) => setProjects(list => list?.map(project => project.group_id === id ? { ...project, group_start_date: dates.start || null, group_due_date: dates.due || null } : project) ?? null);
    setDating(null);
    put(next);
    api(`/api/staff/monthly-review/groups/${id}/dates`, json("PATCH", { startDate: next.start || null, dueDate: next.due || null }))
      .then(() => notify("success", `${name} dates saved`))
      .catch(err => { put(portfolioDates); notify("error", `The dates were not saved. ${(err as Error).message}`, { label: "Try again", run: () => setDating(next) }); });
  };
  const shown = creating.length ? [...creating.filter(item => !groupFilter || String(item.group_id) === groupFilter), ...filtered] : filtered;

  const canCreateProject = user?.role === "admin" || user?.role === "lead";
  const rememberProjectContext = () => {
    sessionStorage.setItem(projectNavigationKey, JSON.stringify({
      projects: flattenProjectGroups(filtered, grouped).map(item => ({ id: item.id, project_no: item.project_no, name: item.name })),
      returnTo: `/projects${params.size ? `?${params}` : ""}`
    }));
    sessionStorage.setItem(projectScrollKey, String(window.scrollY));
  };

  return (
    <div className="projects-page">
      {portfolio ? <PortfolioHeader portfolio={portfolio} progress={portfolioEntry?.progress ?? null} canCreate={canCreateProject}
        dates={portfolioDates} members={members} onDates={() => setDating(portfolioDates)}
        onBack={() => navigate("/projects")}
        onQr={() => void api(`/api/staff/portfolios/${portfolio.id}/qr`).then(setQr).catch(err => notify("error", `QR label could not be made. ${(err as Error).message}`))}
        onAdd={() => setShowCreate({ ...emptyProjectDraft, groupId: String(portfolio.id) })} />
      : <PageHeader
        eyebrow="Portfolio"
        title={t("projects")}
        actions={<><ProjectGroupControls />{canCreateProject ? <button className="button button-primary" onClick={() => setShowCreate(true)}><PlusIcon />{t("newProject")}</button> : null}</>}
      />}
      {portfolio && dating && <PortfolioDatesModal name={portfolio.name} value={dating} members={members} id={portfolio.id} onClose={() => setDating(null)} onSave={next => saveDates(portfolio.id, portfolio.name, next)} />}
      <div className="pj-toolbar">
        <div className="search-box pj-search"><SearchIcon /><input aria-label="Search projects" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search" /></div>
        <button type="button" className="pj-filter-toggle" aria-expanded={mobileFiltersOpen} aria-controls="pj-filters" onClick={() => setMobileFiltersOpen(open => !open)}>
          Filters{filterCount > 0 && <b>{filterCount}</b>}
        </button>
        <div id="pj-filters" className={`pj-filters${mobileFiltersOpen ? " is-open" : ""}`}>
          <FilterPill label="Status" value={filter} onChange={setFilter} options={projectStatusFilters} />
          <FilterPill label="Progress" value={progressFilter} onChange={setProgressFilter} options={[["all", "Any"], ["early", "0–34%"], ["mid", "35–74%"], ["late", "75–99%"], ["done", "100%"]]} />
          <FilterPill label="Due" value={deadlineFilter} onChange={setDeadlineFilter} options={[["all", "Any date"], ["overdue", "Overdue"], ["next14", "Next 14 days"], ["next30", "Next 30 days"], ["none", "No date"]]} />
          <FilterPill label="Sort" value={sort} defaultValue="updated_desc" onChange={setSort} options={[["updated_desc", "Recently updated"], ["project_no_asc", "Project ID ↑"], ["project_no_desc", "Project ID ↓"], ["created_desc", "Newest first"], ["deadline_asc", "Due soonest"], ["progress_desc", "Most complete"], ["progress_asc", "Least complete"], ["priority", "Priority"]]} />
        </div>
        <div className="pj-result" aria-live="polite">
          <span><strong>{filtered.length}</strong>{filtered.length !== projects.length ? ` of ${projects.length}` : ""} projects</span>
          {hasActiveFilters && <button type="button" onClick={resetFilters}>Clear</button>}
        </div>
      </div>
      {groupFilter && !portfolio && <Link className="text-link" to="/projects">← All projects</Link>}
      {shown.length ? <GroupedProjectCollection projects={shown} grouped={grouped && !groupFilter} onGroupingChange={setGrouped} controls={!groupFilter} gridClassName="project-grid" onOpenGroup={openGroup} imageFor={(project: any) => project.latest_image_id ? `/api/staff/projects/progress-images/${project.latest_image_id}` : undefined} renderProject={project => {
        const displayedProgress = projectProgress(project);
        if (project.pending) return <article className="project-card is-pending" key={project.id} aria-busy="true"><div className="project-card-main">
          <div className="project-card-image"><div><span>Creating…</span></div></div>
          <div className="project-card-content"><div className="project-card-top"><span className="mono">New</span><Badge value={project.status} /></div><div><h2>{project.name}</h2><p>{project.description || "No project description yet."}</p></div>
            <div className="project-progress"><div><span>{t("progress")}</span><strong>0%</strong></div><div className="bar"><i style={{ width: 0 }} /></div></div></div>
        </div></article>;
        return <article className="project-card" key={project.id}>
          <Link to={`/projects/${project.id}`} className="project-card-main" onClick={rememberProjectContext}>
          <div className="project-card-image">{project.latest_image_id ? <img src={`/api/staff/projects/progress-images/${project.latest_image_id}`} alt={`Latest progress for ${project.name}`} decoding="async" loading="lazy" /> : <div><span>{project.project_no}</span><small>Add a photo with a progress update</small></div>}</div>
          <div className="project-card-content">
            <div className="project-card-top"><span className="mono">{project.project_no}</span><Badge value={project.status} /></div>
            <div><h2>{project.name}</h2><p>{project.description || "No project description yet."}</p></div>
            <div className="project-progress"><div><span>{t("progress")}</span><strong>{displayedProgress}%</strong></div><div className="bar"><i style={{ width: `${displayedProgress}%` }} /></div></div><TaskProgress project={project} compact />
            <ProjectTeam team={project.team ?? []} userId={user?.id} />
            <div className="project-card-meta"><span><small>{t("department")}</small>{project.department_name}</span><span><small>{t("dueDate")}</small>{formatDate(project.due_date)}</span><span><small>Open work</small>{project.open_count || 0}</span></div>
          </div>
          </Link>
          <div className="project-card-category"><span>Category</span><CategoryBox id={project.id} name={project.name} category={project.reporting_category} onSaved={load} /></div>
          <ProjectCardSystem project={project} onOpenProject={rememberProjectContext} />
        </article>;
      }} /> : portfolio && canCreateProject ? <Empty title="No projects here yet" body="Use Add project to start one in this portfolio." /> : <Empty title="No matching projects" />}
      {showCreate && <ProjectCreateModal users={users} portfolios={portfolios} draft={showCreate === true ? undefined : showCreate} onClose={() => setShowCreate(false)} onCreate={createProject} />}
      {qr && <QrModal qr={qr} onClose={() => setQr(null)} />}
    </div>
  );
}

/** The card's main action: open the project's own system, else its group's, else point to where links are added. */
function ProjectCardSystem({ project, onOpenProject }: { project: any; onOpenProject: () => void }) {
  const { overrides } = useGroupEditing();
  const [withGroup] = applyGroupOverrides([project], overrides);
  const own = (project.links ?? []) as GroupLink[];
  const links = own.length ? own : withGroup.group_links ?? [];
  if (links.length) return <div className="project-card-system"><GroupSystemLinks links={links} groupName={own.length ? project.name : withGroup.group_name ?? project.name} /></div>;
  return <Link to={`/projects/${project.id}#system-links`} className="project-card-system-empty" onClick={onOpenProject}>No system link yet · <span>Add one</span></Link>;
}

type ProjectDraft = { name: string; description: string; departmentId: number | null; departmentName: string; usedBy: number[]; owners: Owner[]; priority: string; startDate: string; dueDate: string; groupId: string };
const emptyProjectDraft: ProjectDraft = { name: "", description: "", departmentId: null, departmentName: "", usedBy: [], owners: [], priority: "medium", startDate: "", dueDate: "", groupId: "" };

type PortfolioDates = { start: string; due: string };
/** The dates a portfolio runs between: its own, or those of its projects where it has none. */
function portfolioSpan(id: number, dates: PortfolioDates, members: any[]) {
  const span = portfolioPlan({ id, name: "", summary: "", project_ids: [], start_date: dates.start || null, due_date: dates.due || null }, members).span;
  return { start: dates.start || (span ? fromDay(span.start) : ""), due: dates.due || (span ? fromDay(span.end) : "") };
}

function PortfolioDatesModal({ id, name, value, members, onClose, onSave }: { id: number; name: string; value: PortfolioDates; members: any[]; onClose: () => void; onSave: (next: PortfolioDates) => void }) {
  const [form, setForm] = useState(value);
  const own = portfolioSpan(id, { start: "", due: "" }, members), wrong = Boolean(form.start && form.due && form.due < form.start);
  return <Modal title={`${name} dates`} onClose={onClose}>
    <form className="form-stack" onSubmit={event => { event.preventDefault(); if (!wrong) onSave(form); }}>
      <div className="form-grid pf-dates-form">
        <label>Start date<input type="date" autoFocus value={form.start} onChange={event => setForm({ ...form, start: event.target.value })} />{!form.start && own.start && <small>First project: {formatDate(own.start)}</small>}</label>
        <label>Due date<input type="date" aria-invalid={wrong} value={form.due} onChange={event => setForm({ ...form, due: event.target.value })} />{!form.due && own.due && <small>Last project: {formatDate(own.due)}</small>}</label>
      </div>
      {wrong && <p role="alert" className="notice notice-error">The due date must be on or after the start date.</p>}
      <div className="form-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={wrong}>Save dates</button></div>
    </form>
  </Modal>;
}

/** A portfolio's own page header: its numbers, its one QR label, and the way to add a project straight into it. */
function PortfolioHeader({ portfolio, progress, canCreate, dates, members, onBack, onQr, onAdd, onDates }: { portfolio: { id: number; name: string; summary: string; total: number; links: GroupLink[] }; progress: number | null; canCreate: boolean; dates: PortfolioDates; members: any[]; onBack: () => void; onQr: () => void; onAdd: () => void; onDates: () => void }) {
  const span = portfolioSpan(portfolio.id, dates, members);
  return <header className="pf-header">
    <button type="button" className="briefing-back-link" onClick={onBack}>← All projects</button>
    <div className="pf-top">
      <div className="pf-title"><span className="pg-eyebrow">Portfolio</span><h1>{portfolio.name}</h1>{portfolio.summary && <p>{portfolio.summary}</p>}
        <dl className="pf-dates"><div><dt>Start</dt><dd>{span.start ? formatDate(span.start) : "Not set"}</dd></div><div><dt>{dates.due ? "Due" : "Ends"}</dt><dd>{span.due ? formatDate(span.due) : "Not set"}</dd></div>
          {canCreate && <button type="button" className="text-link" onClick={onDates}>Edit dates</button>}</dl></div>
      <div className="pf-numbers"><div><strong>{progress == null ? "—" : `${progress}%`}</strong><small>Average</small></div><div><strong>{portfolio.total}</strong><small>{portfolio.total === 1 ? "Project" : "Projects"}</small></div></div>
    </div>
    <div className="pf-actions">
      {canCreate && <button type="button" className="button button-primary" onClick={onAdd}><PlusIcon />Add project</button>}
      <button type="button" className="button button-secondary" onClick={onQr}><QrIcon />Portfolio QR</button>
      {canCreate && <button type="button" className="button button-secondary" onClick={() => openGroupEditor(portfolio.id)}><PencilIcon />Edit portfolio</button>}
      <GroupSystemLinks links={portfolio.links} groupName={portfolio.name} />
    </div>
  </header>;
}

function ProjectCreateModal({ users, portfolios, draft, onClose, onCreate }: { users: any[]; portfolios: Array<{ id: number; name: string }>; draft?: ProjectDraft; onClose: () => void; onCreate: (draft: ProjectDraft) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState<ProjectDraft>(() => draft ?? emptyProjectDraft);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onCreate(form);
  };
  const portfolioName = portfolios.find(item => String(item.id) === form.groupId)?.name;
  return <Modal title={portfolioName ? `New project in ${portfolioName}` : t("newProject")} onClose={onClose}>
    <form className="form-stack" onSubmit={submit}>
      <label>{t("title")}<input required minLength={3} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
      <label>{t("description")}<textarea rows={4} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
      <div className="form-grid">
        <DepartmentPicker label={t("department")} value={form} onChange={choice => setForm({ ...form, ...choice })} />
        <OwnerPicker users={users} value={form.owners} onChange={owners => setForm({ ...form, owners })} />
        <label>{t("priority")}<select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}><option>low</option><option>medium</option><option>high</option><option>critical</option></select></label>
        <label>Start date<input type="date" value={form.startDate} onChange={e => setForm({ ...form, startDate: e.target.value })} /></label>
        <label>{t("dueDate")}<input type="date" min={form.startDate || undefined} value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
        {portfolios.length > 0 && <label>Portfolio<select value={form.groupId} onChange={e => setForm({ ...form, groupId: e.target.value })}><option value="">None</option>{portfolios.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      </div>
      <div className="form-actions"><button type="button" className="button button-secondary" onClick={onClose}>{t("cancel")}</button><button className="button button-primary">{t("create")}</button></div>
    </form>
  </Modal>;
}

type TeamMember = { id: Owner; name: string; owner: boolean };

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join("").toUpperCase();

/** Who works on this project: overlapping initials, owner first, with the viewer called out. */
function ProjectTeam({ team, userId }: { team: TeamMember[]; userId?: number }) {
  if (!team.length) return <div className="pj-team is-empty"><span>No one assigned yet</span></div>;
  const shown = team.slice(0, 4);
  const owner = team.find(member => member.owner);
  const onIt = team.some(member => member.id === userId);
  const others = team.length - (owner ? 1 : 0);
  const label = owner ? `${owner.id === userId ? "You" : typeof owner.id === "string" ? owner.name : owner.name.split(" ")[0]}${others ? ` + ${others} ${others === 1 ? "other" : "others"}` : ""}` : `${team.length} ${team.length === 1 ? "person" : "people"}`;
  return <div className="pj-team" title={team.map(member => `${member.name}${member.owner ? " (owner)" : ""}`).join(", ")}>
    <ul aria-hidden="true">{shown.map(member => <li key={member.id} className={`${member.owner ? "is-owner" : ""}${member.id === userId ? " is-you" : ""}`}>{initials(member.name)}</li>)}{team.length > shown.length && <li className="is-more">+{team.length - shown.length}</li>}</ul>
    <span><span className="sr-only">Team: </span>{label}</span>{onIt && owner?.id !== userId && <b>You're on this</b>}
  </div>;
}

function FilterPill({ label, value, onChange, options, defaultValue = "all" }: { label: string; value: string; onChange: (value: string) => void; options: ReadonlyArray<readonly [string, string]>; defaultValue?: string }) {
  return <label className={`pj-pill${value !== defaultValue ? " is-set" : ""}`}>
    <span>{label}</span>
    <select value={value} onChange={event => onChange(event.target.value)}>{options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}</select>
  </label>;
}

function projectProgress(project: any) {
  return completeLikeProjectStatuses.has(project.status) ? 100 : Number(project.progress ?? 0);
}

function parseProjectDate(value?: string | null) {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00`
    : value.includes(" ") && !value.includes("T")
      ? `${value.replace(" ", "T")}Z`
      : value;
  const time = new Date(normalized).getTime();
  return Number.isNaN(time) ? null : time;
}

function daysUntil(value?: string | null) {
  const time = parseProjectDate(value);
  if (time === null) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.floor((time - today.getTime()) / 86_400_000);
}

function projectNoValue(value?: string | null) {
  const match = String(value ?? "").match(/(\d+)(?!.*\d)/);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function compareProjectNo(left: any, right: any) {
  return projectNoValue(left.project_no) - projectNoValue(right.project_no)
    || String(left.project_no ?? "").localeCompare(String(right.project_no ?? ""), undefined, { numeric: true, sensitivity: "base" });
}

function compareProjects(left: any, right: any, sort: string) {
  if (sort === "project_no_asc") return compareProjectNo(left, right);
  if (sort === "project_no_desc") return compareProjectNo(right, left);
  if (sort === "created_desc") return compareDateDesc(left.created_at, right.created_at);
  if (sort === "deadline_asc") return compareDateAsc(left.due_date, right.due_date) || compareProjectNo(left, right);
  if (sort === "progress_desc") return projectProgress(right) - projectProgress(left) || compareProjectNo(left, right);
  if (sort === "progress_asc") return projectProgress(left) - projectProgress(right) || compareProjectNo(left, right);
  if (sort === "priority") return comparePriority(left, right) || compareProjectNo(left, right);
  return compareDateDesc(left.progress_updated_at || left.updated_at || left.created_at, right.progress_updated_at || right.updated_at || right.created_at)
    || compareProjectNo(left, right);
}

function compareDateAsc(left?: string | null, right?: string | null) {
  return (parseProjectDate(left) ?? Number.MAX_SAFE_INTEGER) - (parseProjectDate(right) ?? Number.MAX_SAFE_INTEGER);
}

function compareDateDesc(left?: string | null, right?: string | null) {
  return (parseProjectDate(right) ?? 0) - (parseProjectDate(left) ?? 0);
}

function comparePriority(left: any, right: any) {
  const rank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  return (rank[left.priority] ?? 9) - (rank[right.priority] ?? 9);
}
