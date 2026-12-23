import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatDate } from "../../api";
import { CrownIcon, DepartmentIcon, PersonIcon } from "./departmentIcons";
import { adoptionPercent, byPortfolio, type Branch, type BranchProject } from "./departments";
import { statusLabel } from "./model";

export type DepartmentEdits = { champion: string; photo: File | "remove" | null; users: Record<number, { active: string; target: string }> };
const signed = (value: number) => value > 0 ? `+${value}` : String(value);

function startEdits(branch: Branch): DepartmentEdits {
  return { champion: branch.department.champion_name ?? "", photo: null,
    users: Object.fromEntries(branch.projects.map(({ item, adoption }) => [item.id, { active: adoption ? String(adoption.active_users) : "", target: adoption ? String(adoption.target_users) : "" }])) };
}

function ProjectRow({ project, onOpen }: { project: BranchProject; onOpen: () => void }) {
  const { item, adoption } = project;
  return <li><button type="button" className={`dt-project is-${project.tone}`} onClick={onOpen}>
    <span className="dt-project-top"><strong>{item.name}</strong><b>{item.progress == null ? "—" : `${item.progress}%`}</b></span>
    <span className="dt-project-bar"><i style={{ width: `${item.progress ?? 0}%` }} /></span>
    <span className="dt-project-facts"><span className="dt-project-status">{statusLabel(item.status)}</span>
      {!project.owned && project.owner && <span>Shared by {project.owner.name}</span>}
      <span>{adoption ? `${adoption.active_users} of ${adoption.target_users} users (${adoptionPercent(adoption)}%)` : "Users not tracked"}</span></span>
    {item.current_update && <span className="dt-project-update">{item.current_update}{(item.snapshot_at || item.progress_updated_at) && <time>{formatDate(item.snapshot_at || item.progress_updated_at)}</time>}</span>}
  </button></li>;
}

export function DepartmentScreen({ branch, portfolios, monthLabel, draft, onStep, onClose, onSave, onOpenProject }: { branch: Branch; portfolios: { id: number; name: string }[]; monthLabel: string; draft?: DepartmentEdits; onStep: (by: number) => void; onClose: () => void; onSave: (edits: DepartmentEdits) => void; onOpenProject: (id: number) => void }) {
  const { department } = branch, groups = byPortfolio(branch.projects, portfolios), projects = groups.flatMap(group => group.projects);
  const [edits, setEdits] = useState<DepartmentEdits | null>(draft ?? null);
  const [error, setError] = useState("");
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeButton.current?.focus({ preventScroll: true }); }, []);
  const setUsers = (id: number, patch: Partial<{ active: string; target: string }>) => setEdits(current => current && { ...current, users: { ...current.users, [id]: { ...current.users[id], ...patch } } });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!edits) return;
    const missing = projects.find(({ item }) => edits.users[item.id]?.active && !edits.users[item.id].target);
    if (missing) return setError(`Add a target for ${missing.item.name}, or clear its active users.`);
    setError(""); setEdits(null); onSave(edits);
  };
  const photo = department.champion_photo && `/api/staff/monthly-review/departments/${department.id}/photo?v=${department.champion_photo}`;
  return <aside className="dt-screen" aria-label={department.name}>
    <header className="dt-screen-head">
      <span className="dt-screen-icon"><DepartmentIcon code={department.code} /></span>
      <div><h2>{department.name}</h2>{department.subtitle && <p>{department.subtitle}</p>}</div>
      <div className="dt-screen-nav"><button type="button" aria-label="Previous department" onClick={() => onStep(-1)}>←</button><button type="button" aria-label="Next department" onClick={() => onStep(1)}>→</button><button ref={closeButton} type="button" aria-label="Back to the tree" onClick={onClose}>×</button></div>
    </header>
    {edits ? <form className="dt-edit" onSubmit={submit}>
      <label className="dt-field">Champion<input autoFocus maxLength={120} value={edits.champion} placeholder="Leave empty if there is none" onChange={event => setEdits({ ...edits, champion: event.target.value })} /></label>
      {edits.champion.trim() && <div className="dt-field"><label>Photo (optional)<input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => setEdits({ ...edits, photo: event.target.files?.[0] ?? null })} /></label>
        {photo && <label className="dt-check"><input type="checkbox" checked={edits.photo === "remove"} onChange={event => setEdits({ ...edits, photo: event.target.checked ? "remove" : null })} />Remove the current photo</label>}</div>}
      {projects.length > 0 && <table className="dt-users"><caption>Users in {monthLabel}. Leave a target empty if users are not tracked.</caption>
        <thead><tr><th scope="col">Project</th><th scope="col">Active</th><th scope="col">Target</th></tr></thead>
        <tbody>{projects.map(({ item }) => <tr key={item.id}><th scope="row">{item.name}</th>
          <td><input aria-label={`Active users of ${item.name}`} type="number" min={0} max={100000} value={edits.users[item.id]?.active ?? ""} onChange={event => setUsers(item.id, { active: event.target.value })} /></td>
          <td><input aria-label={`Target users of ${item.name}`} type="number" min={1} max={100000} value={edits.users[item.id]?.target ?? ""} onChange={event => setUsers(item.id, { target: event.target.value })} /></td></tr>)}</tbody></table>}
      {error && <p className="dt-error" role="alert">{error}</p>}
      <div className="dt-edit-actions"><button type="button" className="dt-tool" onClick={() => { setEdits(null); setError(""); }}>Cancel</button><button className="dt-tool is-main">Save</button></div>
    </form> : <>
      <div className={`dt-champion${department.champion_name ? " has-champion" : ""}`}>
        <span className="dt-champion-face"><CrownIcon />{photo ? <img src={photo} alt="" /> : <PersonIcon />}</span>
        <div><strong>{department.champion_name ?? "No champion yet"}</strong>{department.champion_name && <span>Department champion</span>}</div>
        <button type="button" className="dt-tool dt-edit-open" onClick={() => setEdits(startEdits(branch))}>Edit</button>
      </div>
      <dl className="dt-numbers">
        <div><dd>{projects.length}</dd><dt>{projects.length === 1 ? "Project" : "Projects"}</dt></div>
        <div><dd>{branch.average == null ? "—" : `${branch.average}%`}</dd><dt>Average progress</dt></div>
        <div><dd>{branch.adoption == null ? "—" : `${branch.adoption}%`}{branch.adoptionChange ? <small>{signed(branch.adoptionChange)}</small> : null}</dd><dt>User adoption</dt></div>
      </dl>
      {projects.length ? groups.map(group => <section key={group.name} className="dt-portfolio" aria-label={group.name}>
        {(groups.length > 1 || group.projects[0].item.group_id != null) && <h3>{group.name}{group.average != null && <b>{group.average}%</b>}</h3>}
        <ul className="dt-projects">{group.projects.map(project => <ProjectRow key={project.item.id} project={project} onOpen={() => onOpenProject(project.item.id)} />)}</ul></section>)
        : <p className="dt-none">DTU has no project here yet.</p>}
    </>}
  </aside>;
}
