import { CategoryBox } from "../components/CategoryBox";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, formatDate, json } from "../api";
import { useAuth } from "../auth";
import { PlusIcon, SearchIcon } from "../components/Icons";
import { Badge, Empty, ErrorNotice, Loading, Modal, PageHeader } from "../components/UI";
import { useI18n } from "../i18n";
import { useLiveRefresh } from "../live";
import { TaskProgress } from "../components/TaskProgress";

import { GroupedProjectCollection, GroupSystemLinks, ProjectGroupControls } from "../components/ProjectGroups";
import { applyGroupOverrides, useGroupEditing } from "../groupEditing";
import { flattenProjectGroups, type GroupLink } from "../projectGroups";

const completeLikeProjectStatuses = new Set(["complete_monitoring", "completed"]);
const projectStatusFilters = [["all", "All"], ["in_progress", "In progress"], ["complete_monitoring", "Monitoring"], ["on_hold", "On hold"], ["planned", "Planned"], ["completed", "Completed"], ["cancelled", "Cancelled"]] as const;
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
  const [showCreate, setShowCreate] = useState(false);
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
      <PageHeader
        eyebrow="Portfolio"
        title={t("projects")}
        actions={<><ProjectGroupControls />{canCreateProject ? <button className="button button-primary" onClick={() => setShowCreate(true)}><PlusIcon />{t("newProject")}</button> : null}</>}
      />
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
      {groupFilter && <Link className="text-link" to="/projects">← All project groups</Link>}
      {filtered.length ? <GroupedProjectCollection projects={filtered} grouped={grouped} onGroupingChange={setGrouped} gridClassName="project-grid" startExpanded={Boolean(groupFilter)} imageFor={(project: any) => project.latest_image_id ? `/api/staff/projects/progress-images/${project.latest_image_id}` : undefined} renderProject={project => {
        const displayedProgress = projectProgress(project);
        return <article className="project-card" key={project.id}>
          <Link to={`/projects/${project.id}`} className="project-card-main" onClick={rememberProjectContext}>
          <div className="project-card-image">{project.latest_image_id ? <img src={`/api/staff/projects/progress-images/${project.latest_image_id}`} alt={`Latest progress for ${project.name}`} /> : <div><span>{project.project_no}</span><small>Add a photo with a progress update</small></div>}</div>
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
      }} /> : <Empty title="No matching projects" />}
      {showCreate && <ProjectCreateModal users={users} onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); void load(); }} />}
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

function ProjectCreateModal({ users, onClose, onCreated }: { users: any[]; onClose: () => void; onCreated: () => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState({ name: "", description: "", departmentName: "", ownerId: "", priority: "medium", dueDate: "" });
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError("");
    try {
      await api("/api/staff/projects", json("POST", { ...form, ownerId: form.ownerId ? Number(form.ownerId) : null, dueDate: form.dueDate || null }));
      onCreated();
    } catch (err) { setError((err as Error).message); }
  };
  return <Modal title={t("newProject")} onClose={onClose}>
    <form className="form-stack" onSubmit={submit}>
      <ErrorNotice message={error} />
      <label>{t("title")}<input required minLength={3} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
      <label>{t("description")}<textarea rows={4} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
      <div className="form-grid">
        <label>{t("department")}<input required value={form.departmentName} onChange={e => setForm({ ...form, departmentName: e.target.value })} /></label>
        <label>{t("owner")}<select value={form.ownerId} onChange={e => setForm({ ...form, ownerId: e.target.value })}><option value="">Unassigned</option>{users.filter(u => u.active).map(u => <option value={u.id} key={u.id}>{u.name}</option>)}</select></label>
        <label>{t("priority")}<select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}><option>low</option><option>medium</option><option>high</option><option>critical</option></select></label>
        <label>{t("dueDate")}<input type="date" value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
      </div>
      <div className="form-actions"><button type="button" className="button button-secondary" onClick={onClose}>{t("cancel")}</button><button className="button button-primary">{t("create")}</button></div>
    </form>
  </Modal>;
}

type TeamMember = { id: number; name: string; owner: boolean };

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join("").toUpperCase();

/** Who works on this project: overlapping initials, owner first, with the viewer called out. */
function ProjectTeam({ team, userId }: { team: TeamMember[]; userId?: number }) {
  if (!team.length) return <div className="pj-team is-empty"><span>No one assigned yet</span></div>;
  const shown = team.slice(0, 4);
  const owner = team.find(member => member.owner);
  const onIt = team.some(member => member.id === userId);
  const others = team.length - (owner ? 1 : 0);
  const label = owner ? `${owner.id === userId ? "You" : owner.name.split(" ")[0]}${others ? ` + ${others} ${others === 1 ? "other" : "others"}` : ""}` : `${team.length} ${team.length === 1 ? "person" : "people"}`;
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
