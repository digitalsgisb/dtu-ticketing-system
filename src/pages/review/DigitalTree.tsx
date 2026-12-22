import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, json } from "../../api";
import { notify } from "../../groupEditing";
import type { Item } from "../MonthlyReview";
import { CrownIcon, DepartmentIcon, DoneIcon } from "./departmentIcons";
import { adoptionTotal, buildBranches, byDivision, shortName, type Adoption, type Branch, type Department, type TreeData } from "./departments";
import { DepartmentScreen, type DepartmentEdits } from "./DepartmentScreen";
import { OrgChart } from "./OrgChart";
import { toneLabel, type Tone } from "./model";
import type { Tree } from "./treeShared";
import "./digital-tree.css";

const noPortfolios: { id: number; name: string }[] = [];
const legend: Tone[] = ["active", "hold", "planned", "done"];
const media = (query: string) => window.matchMedia?.(query).matches ?? false;

function Champion({ department }: { department: Department }) {
  return <span className={`dt-badge-crown${department.champion_name ? " has-champion" : ""}`}><CrownIcon /></span>;
}
const spoken = ({ department, projects }: Branch) => `${department.name}, ${projects.length} ${projects.length === 1 ? "project" : "projects"}, ${department.champion_name ? `champion ${department.champion_name}` : "no champion yet"}`;

/** Every department and its DTU projects: as an organisation chart in the review, or on the Christmas tree. */
export function DigitalTree({ look = "chart", portfolios = noPortfolios, month, monthLabel, items, data: loaded, onOpenProject, onReload }: { look?: "chart" | "christmas"; portfolios?: { id: number; name: string }[]; month: string; monthLabel: string; items: Item[]; data: TreeData; onOpenProject: (id: number, order: number[]) => void; onReload: () => Promise<unknown> }) {
  const viewKey = `dtu-tree-view-${look}`;
  // Edits show here at once and stay until the server has confirmed them all.
  const [local, setLocal] = useState<TreeData | null>(null);
  const pending = useRef(0);
  const data = local ?? loaded;
  const { branches, unplaced, projects } = useMemo(() => {
    const built = buildBranches(data, items);
    // ← and → follow the order on screen.
    return look === "chart" ? { ...built, branches: byDivision(built.branches).flatMap(division => division.branches) } : built;
  }, [data, items, look]);
  const [open, setOpen] = useState<number | "unplaced" | null>(null);
  const [draft, setDraft] = useState<{ id: number; edits: DepartmentEdits } | null>(null);
  const [supported, setSupported] = useState(true);
  const [view, setView] = useState<"chart" | "tree" | "tiles">(() => look === "chart" ? "chart" : window.innerWidth < 760 || sessionStorage.getItem(viewKey) === "tiles" ? "tiles" : "tree");
  const [light, setLight] = useState<{ id: number; x: number; y: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLDivElement>(null), tree = useRef<Tree | null>(null);
  const badges = useRef(new Map<number, HTMLElement>());
  const selected = typeof open === "number" ? branches.find(branch => branch.department.id === open) ?? null : null;
  const selectedId = selected?.department.id ?? null;

  const lights = branches.map(branch => ({ id: branch.department.id, tier: branch.department.tier, lights: branch.projects.map(project => ({ id: project.item.id, tone: project.tone })) }));
  const shape = JSON.stringify(lights);
  const latest = useRef({ lights, selectedId }); latest.current = { lights, selectedId };
  useEffect(() => {
    if (view !== "tree" || !canvas.current) return;
    let live = true;
    const host = canvas.current;
    void import("./christmasTree").then(({ createChristmasTree }) => {
      if (!live) return;
      tree.current = createChristmasTree(host, {
        reduced: media("(prefers-reduced-motion: reduce)"),
        badge: id => badges.current.get(id) ?? null,
        covered: () => { const width = stage.current?.clientWidth ?? 1; return Math.min(600, width * .46) / width; },
        onPick: setOpen, onLight: setLight,
        onSlow: () => { sessionStorage.setItem(viewKey, "tiles"); setView("tiles"); }
      });
      tree.current.setBranches(latest.current.lights); tree.current.start();
      if (latest.current.selectedId !== null) tree.current.focus(latest.current.selectedId);
    }).catch(() => { if (live) { setSupported(false); setView("tiles"); } });
    return () => { live = false; tree.current?.dispose(); tree.current = null; setLight(null); };
  }, [view]);
  useEffect(() => { tree.current?.setBranches(latest.current.lights); }, [shape]);
  useEffect(() => { tree.current?.focus(selectedId); }, [selectedId]);

  const close = () => { const id = selectedId; setOpen(null); setDraft(null); if (id !== null) requestAnimationFrame(() => badges.current.get(id)?.focus({ preventScroll: true })); };
  const step = (by: number) => { const at = branches.findIndex(branch => branch.department.id === selectedId); setDraft(null); setOpen(branches[(at + by + branches.length) % branches.length].department.id); };
  const keys = useRef({ open, close, step }); keys.current = { open, close, step };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (keys.current.open === null || document.querySelector("[role=dialog]")) return;
      const typing = event.target instanceof HTMLElement && event.target.closest("input, select, textarea");
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); keys.current.close(); }
      else if (!typing && typeof keys.current.open === "number" && (event.key === "ArrowRight" || event.key === "ArrowLeft")) { event.preventDefault(); keys.current.step(event.key === "ArrowRight" ? 1 : -1); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  /** Show the change, send it, then take the server's version; put everything back if it fails. */
  const save = (next: TreeData, send: () => Promise<unknown>, failed: (message: string) => void) => {
    setLocal(next); pending.current++;
    void send().catch(error => failed((error as Error).message)).then(() => onReload()).finally(() => { if (--pending.current === 0) setLocal(null); });
  };
  const saveDepartment = (branch: Branch, edits: DepartmentEdits) => {
    const { department } = branch, champion = edits.champion.trim() || null;
    const changed = branch.projects.flatMap(({ item, adoption }) => {
      const entry = edits.users[item.id]; if (!entry) return [];
      const target = entry.target === "" ? null : Number(entry.target), active = target === null ? 0 : Number(entry.active || 0);
      return target === (adoption?.target_users ?? null) && active === (adoption?.active_users ?? 0) ? [] : [{ projectId: item.id, active, target, adoption }];
    });
    const adoption = [...data.adoption.filter(entry => entry.department_id !== department.id || !changed.some(change => change.projectId === entry.project_id)),
      ...changed.flatMap(({ projectId, active, target, adoption: old }): Adoption[] => target === null ? [] : [{ project_id: projectId, department_id: department.id, month, active_users: active, target_users: target,
        previous_active: old ? old.month === month ? old.previous_active : old.active_users : null, previous_target: old ? old.month === month ? old.previous_target : old.target_users : null }])];
    const photoGone = !champion || edits.photo === "remove";
    const next = { ...data, adoption, departments: data.departments.map(item => item.id === department.id ? { ...item, champion_name: champion, champion_photo: photoGone ? null : item.champion_photo } : item) };
    setDraft(null);
    const base = `/api/staff/monthly-review/departments/${department.id}`;
    save(next, async () => {
      if (champion !== department.champion_name) await api(base, json("PATCH", { championName: champion ?? "" }));
      if (champion && edits.photo instanceof File) { const form = new FormData(); form.append("photo", edits.photo); await api(`${base}/photo`, { method: "PUT", body: form }); }
      if (champion && edits.photo === "remove") await api(`${base}/photo`, { method: "DELETE" });
      await Promise.all(changed.map(({ projectId, active, target }) => api("/api/staff/monthly-review/adoption", json("PUT", { projectId, departmentId: department.id, month, activeUsers: active, targetUsers: target }))));
      notify("success", `${department.name} saved`);
    }, message => notify("error", `${department.name} was not fully saved. ${message}`, { label: "Edit again", run: () => { setOpen(department.id); setDraft({ id: department.id, edits }); } }));
  };
  const placeProject = (item: Item, departmentId: number) => {
    const link = data.projectDepartments.find(entry => entry.project_id === item.id);
    save({ ...data, projectDepartments: [...data.projectDepartments.filter(entry => entry.project_id !== item.id), { project_id: item.id, department_id: departmentId, used_by: (link?.used_by ?? []).filter(id => id !== departmentId) }] },
      () => api(`/api/staff/monthly-review/projects/${item.id}/department`, json("PUT", { departmentId })),
      message => notify("error", `${item.name} was not placed. ${message}`));
  };
  // Nothing left to place: go back to the tree.
  useEffect(() => { if (open === "unplaced" && !unplaced.length) setOpen(null); }, [open, unplaced.length]);

  const recorded = projects.flatMap(item => item.progress == null ? [] : [item.progress]);
  const average = recorded.length ? Math.round(recorded.reduce((sum, value) => sum + value, 0) / recorded.length) : null;
  const shownIds = new Set(projects.map(item => item.id));
  const adoption = adoptionTotal(data.adoption.filter(entry => shownIds.has(entry.project_id)));
  const reached = branches.filter(branch => branch.projects.length).length;
  const monitored = branches.flatMap(branch => branch.projects).filter(project => project.owned && project.tone === "done" && project.item.status === "complete_monitoring").length;
  const tones = new Map<Tone, number>(); branches.forEach(branch => branch.projects.forEach(project => { if (project.owned) tones.set(project.tone, (tones.get(project.tone) ?? 0) + 1); }));
  const hovered = light && projects.find(item => item.id === light.id);
  const choose = (next: "tree" | "tiles") => { sessionStorage.setItem(viewKey, next); setView(next); };
  const register = (id: number, element: HTMLElement | null) => { if (element) badges.current.set(id, element); else badges.current.delete(id); };
  const badge = (branch: Branch) => <button key={branch.department.id} type="button" ref={element => register(branch.department.id, element)}
    className={`dt-badge is-tier-${branch.department.tier}${branch.projects.length ? "" : " is-bare"}${selectedId === branch.department.id ? " is-open" : ""}`} aria-label={spoken(branch)} aria-expanded={selectedId === branch.department.id}
    onPointerEnter={() => tree.current?.hold(true)} onPointerLeave={() => tree.current?.hold(false)} onClick={() => setOpen(branch.department.id)}>
    <span className="dt-badge-glass"><Champion department={branch.department} /><DepartmentIcon code={branch.department.code} /></span>
    <span className="dt-badge-name">{shortName(branch.department)}</span>
    <span className="dt-badge-count">{branch.projects.length || "None yet"}</span>
  </button>;

  // Tiles sit in the page's flow, so the badges must not keep the tree's inline positions.
  useLayoutEffect(() => { if (view === "tiles") badges.current.forEach(element => element.removeAttribute("style")); }, [view]);

  return <section ref={stage} className={`dt-stage is-${view} is-${look}${open !== null ? " has-screen" : ""}`} aria-label="Digital Tree">
    {view === "tree" && <div ref={canvas} className="dt-canvas" />}
    <header className="dt-intro">
      {view === "chart" ? <h2>{monthLabel}</h2> : <><p>{monthLabel}</p><h2>{projects.length} projects in {reached} of {branches.length} departments</h2></>}
      <dl><div><dt>Average progress</dt><dd>{average == null ? "—" : `${average}%`}</dd></div><div><dt>User adoption</dt><dd>{adoption.now == null ? "—" : `${adoption.now}%`}</dd></div><div><dt>Champions</dt><dd>{branches.filter(branch => branch.department.champion_name).length}</dd></div></dl>
    </header>
    {view === "chart" ? <OrgChart branches={branches} portfolios={portfolios} selectedId={selectedId} register={register} onPick={setOpen} onOpenProject={onOpenProject} />
      : <div key={view} className="dt-badges">{branches.map(badge)}</div>}
    {hovered && view === "tree" && <div className="dt-tip" style={{ left: light!.x, top: light!.y }}><strong>{hovered.name}</strong><span>{hovered.progress == null ? "No progress yet" : `${hovered.progress}%`}</span></div>}
    <footer className="dt-foot">
      <ul className="dt-legend" aria-label="Projects by status">{legend.filter(tone => view !== "chart" || tone !== "done").map(tone => <li key={tone} className={`is-${tone}`}><i />{toneLabel[tone]} <b>{tones.get(tone) ?? 0}</b></li>)}
        {view === "chart" && [false, true].map(monitoring => <li key={String(monitoring)} className="is-done"><i><DoneIcon monitoring={monitoring} /></i>{monitoring ? "Monitoring" : "Completed"} <b>{monitoring ? monitored : (tones.get("done") ?? 0) - monitored}</b></li>)}</ul>
      <div className="dt-tools">
        {unplaced.length > 0 && <button type="button" className="dt-tool dt-unplaced" onClick={() => { setDraft(null); setOpen("unplaced"); }}>{unplaced.length} not placed</button>}
        {view !== "chart" && supported && <button type="button" className="dt-tool dt-switch" onClick={() => choose(view === "tree" ? "tiles" : "tree")}>{view === "tree" ? "Show as tiles" : "Show the tree"}</button>}
      </div>
    </footer>
    {selected && <DepartmentScreen key={`${selected.department.id}-${draft?.id === selected.department.id ? "again" : ""}`} branch={selected} monthLabel={monthLabel} draft={draft?.id === selected.department.id ? draft.edits : undefined}
      onStep={step} onClose={close} onSave={edits => saveDepartment(selected, edits)} onOpenProject={id => onOpenProject(id, selected.projects.map(project => project.item.id))} />}
    {open === "unplaced" && <aside className="dt-screen" aria-label="Projects not placed">
      <header className="dt-screen-head"><div><h2>Not placed</h2><p>Pick the department each project belongs to.</p></div><div className="dt-screen-nav"><button type="button" aria-label="Back to the tree" onClick={close}>×</button></div></header>
      <ul className="dt-place">{unplaced.map(item => <li key={item.id}><span><strong>{item.name}</strong><small>Typed as “{item.department_name}”</small></span>
        <select aria-label={`Department for ${item.name}`} value="" onChange={event => { const id = Number(event.target.value); if (id) placeProject(item, id); }}><option value="">Choose department</option>{data.departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</select></li>)}</ul>
    </aside>}
  </section>;
}
