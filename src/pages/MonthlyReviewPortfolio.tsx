import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatDate } from "../api";
import type { Item } from "./MonthlyReview";
import { saveGroup, ungroupGroup, type GroupDraft } from "../groupEditing";
import "./monthly-review.css";

export type ProjectGroup = { id: number; name: string; summary: string; project_ids: number[]; phase1_date?: string | null; phase2_date?: string | null; phase3_date?: string | null; start_date?: string | null; due_date?: string | null; links?: { id?: number; title: string; url: string }[] };
type GroupLinkSlot = { title: string; url: string };
const groupLinkSlotCount = 4;
const groupLinkSlots = (links: GroupLinkSlot[] = []): GroupLinkSlot[] => [...links.slice(0, groupLinkSlotCount).map(({ title, url }) => ({ title, url })), ...Array.from({ length: Math.max(0, groupLinkSlotCount - links.length) }, () => ({ title: "", url: "" }))];
export function PortfolioDialog({ title, children, onClose, variant, closing = false }: { title: string; children: ReactNode; onClose: () => void; variant?: "glass"; closing?: boolean }) {
  const headingId = useId();
  const dialog = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close.current(); }
      if (event.key !== "Tab") return;
      const elements = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)') ?? []);
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", key, true);
    return () => { document.body.style.overflow = overflow; window.removeEventListener("keydown", key, true); queueMicrotask(() => { if (previous?.isConnected) previous.focus(); }); };
  }, []);
  return createPortal(<div className={`mr-portfolio-backdrop${variant === "glass" ? " is-glass" : ""}${closing ? " is-closing" : ""}`} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><section className={`mr-portfolio-dialog${variant === "glass" ? " is-glass" : ""}${closing ? " is-closing" : ""}`} data-review-dialog ref={dialog} role="dialog" aria-modal="true" aria-labelledby={headingId}><header><div><span className="mr-kicker">DTU · PROJECT PORTFOLIO</span><h2 id={headingId}>{title}</h2></div><button ref={closeButton} className="icon-button" onClick={onClose} aria-label="Close project dialog">×</button></header><div className="mr-dialog-body">{children}</div></section></div>, document.body);
}

export function ProjectPhotos({ projects }: { projects: Item[] }) {
  const photos = projects.flatMap(project => (project.photos ?? []).map(photo => ({ ...photo, name: project.name })));
  return <section className="mr-detail-section"><h3>Progress photos</h3>{photos.length ? <div className="mr-detail-photos">{photos.map(photo => <figure key={photo.id}><a href={`/api/staff/projects/progress-images/${photo.id}`} data-photo={photo.name} target="_blank" rel="noreferrer"><img src={`/api/staff/projects/progress-images/${photo.id}`} alt={`Progress photo for ${photo.name}`} loading="lazy" /></a><figcaption>{projects.length > 1 && <strong>{photo.name} · </strong>}{formatDate(photo.created_at)}{photo.body && <p>{photo.body}</p>}</figcaption></figure>)}</div> : <p className="muted">No progress photos have been added yet. Add pictures with a project progress update.</p>}</section>;
}

export function ProjectLinks({ projects }: { projects: Item[] }) {
  const links = projects.flatMap(project => (project.links ?? []).flatMap(link => {
    try { if (!["http:", "https:"].includes(new URL(link.url).protocol)) return []; } catch { return []; }
    return [{ ...link, projectName: project.name }];
  }));
  return <section className="mr-detail-section"><h3>Project links</h3>{links.length ? <div className="mr-detail-links">{links.map((link, index) => <a key={`${link.id}-${index}`} href={link.url} target="_blank" rel="noopener noreferrer"><strong>{link.title} ↗</strong>{projects.length > 1 && <span>{link.projectName}</span>}<small>{link.url}</small></a>)}</div> : <p className="muted">No system link has been added yet. You can add links in the full project record.</p>}</section>;
}

export function ProjectGroupManager({ portfolio, groups, focusGroupId = null, initialDraft, onClose, closing = false }: { portfolio: Item[]; groups: ProjectGroup[]; focusGroupId?: number | null; initialDraft?: GroupDraft; onClose: () => void; closing?: boolean }) {
  const focusGroup = focusGroupId == null ? undefined : groups.find(group => group.id === focusGroupId);
  const start = initialDraft ?? (focusGroup ? { ...focusGroup, links: focusGroup.links ?? [] } : undefined);
  const [focused, setFocused] = useState(Boolean(start));
  const [editing, setEditing] = useState<number | null>(start?.id ?? null);
  const [name, setName] = useState(start?.name ?? "");
  const [summary, setSummary] = useState(start?.summary ?? "");
  const [selected, setSelected] = useState<Set<number>>(new Set(start?.project_ids ?? []));
  const [links, setLinks] = useState<GroupLinkSlot[]>(groupLinkSlots(start?.links));
  const [search, setSearch] = useState("");
  const [confirmUngroup, setConfirmUngroup] = useState<number | null>(null);
  const reset = () => { setEditing(null); setName(""); setSummary(""); setSelected(new Set()); setLinks(groupLinkSlots()); setSearch(""); setConfirmUngroup(null); };
  const edit = (group: ProjectGroup) => { setEditing(group.id); setName(group.name); setSummary(group.summary); setSelected(new Set(group.project_ids)); setLinks(groupLinkSlots(group.links)); setSearch(""); setConfirmUngroup(null); };
  const save = (event: FormEvent) => {
    event.preventDefault();
    // Optimistic: every page shows the result at once; the toast confirms it or rolls it back.
    void saveGroup({ ...(editing ? { id: editing } : {}), name: name.trim(), summary: summary.trim(), project_ids: [...selected], links });
    if (focused) onClose(); else reset();
  };
  const ungroup = (group: ProjectGroup) => {
    if (confirmUngroup !== group.id) { setConfirmUngroup(group.id); return; }
    setConfirmUngroup(null);
    void ungroupGroup(group);
    if (editing === group.id) { if (focused) onClose(); else reset(); }
  };
  const updateLink = (index: number, patch: Partial<GroupLinkSlot>) => setLinks(current => current.map((link, at) => at === index ? { ...link, ...patch } : link));
  const moveLinkUp = (index: number) => setLinks(current => { const next = [...current]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; });
  const editingGroup = groups.find(group => group.id === editing);
  const ungroupLabel = (group: ProjectGroup) => confirmUngroup === group.id ? "Confirm ungroup" : "Ungroup";
  return <PortfolioDialog title={focused && editing ? `Edit ${name || "group"}` : "Group related projects"} onClose={onClose} variant="glass" closing={closing}>
    {focused
      ? <button type="button" className="mr-group-back" onClick={() => { setFocused(false); reset(); }}>← All groups</button>
      : <p className="mr-group-help">Present related work under one name, for example Safety Digital with Hayari Hattoo and Red Tag. Projects keep their own links, progress, and history. Group system links open from the group and from every project inside it.</p>}
    {!focused && groups.length > 0 && <div className="mr-existing-groups">{groups.map(group => <article key={group.id} className={editing === group.id ? "is-editing" : undefined}>
      <div><strong>{group.name}</strong><small>{group.project_ids.length} projects{group.links?.length ? ` · ${group.links.length} system ${group.links.length === 1 ? "link" : "links"}` : ""}</small></div>
      <button disabled={group.id < 0} onClick={() => edit(group)} aria-label={`Edit group ${group.name}`}>Edit</button>
      <button disabled={group.id < 0} className={confirmUngroup === group.id ? "is-confirming" : undefined} onClick={() => ungroup(group)} aria-label={`${ungroupLabel(group)} ${group.name}`}>{ungroupLabel(group)}</button>
    </article>)}</div>}
    <form className="form-stack" onSubmit={save}>{!focused && <h3>{editing ? "Edit group" : "Create a group"}</h3>}
      <label>Group name<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Safety Digital" /></label>
      <label>Group summary<textarea maxLength={3000} value={summary} onChange={event => setSummary(event.target.value)} placeholder="What these projects deliver together" /></label>
      <fieldset className="mr-group-links">
        <legend>Group system links <small>Up to {groupLinkSlotCount}. The first link is the main "Open" button.</small></legend>
        {links.map((link, index) => <div className="mr-group-link-row" key={index}>
          <label>Title<input maxLength={80} value={link.title} onChange={event => updateLink(index, { title: event.target.value })} placeholder={index === 0 ? "e.g. CMMS" : `Link ${index + 1}`} /></label>
          <label>URL<input inputMode="url" maxLength={1000} value={link.url} onChange={event => updateLink(index, { url: event.target.value })} placeholder={index === 0 ? "cmms.sugidigital.org" : "https://example.com"} /></label>
          <button type="button" className="mr-group-link-move" disabled={index === 0} onClick={() => moveLinkUp(index)} aria-label={`Move link ${index + 1} up`} title="Move up">↑</button>
        </div>)}
      </fieldset>
      <label>Find projects to combine<input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search project name or department…" /></label>
      <div className="mr-group-selection-heading"><strong>Choose projects</strong><span>{selected.size} selected</span></div>
      <div className="mr-group-project-picker">{portfolio.filter(item => `${item.name} ${item.project_no} ${item.department_name}`.toLowerCase().includes(search.toLowerCase())).map(item => {
        const assignedElsewhere = item.group_id != null && item.group_id !== editing;
        const parentName = assignedElsewhere ? groups.find(group => group.id === item.group_id)?.name : null;
        return <label key={item.id} className={assignedElsewhere ? "is-unavailable" : ""}><input type="checkbox" aria-label={`Include ${item.name}`} checked={selected.has(item.id)} disabled={assignedElsewhere} onChange={event => setSelected(previous => { const next = new Set(previous); event.target.checked ? next.add(item.id) : next.delete(item.id); return next; })} /><span><strong>{item.name}</strong><small>{item.project_no} · {item.department_name}{parentName ? ` · Already in ${parentName}` : ""}</small></span></label>;
      })}</div>
      <p className="mr-table-note">A project can belong to one group. Ungrouping returns its projects to the individual overview and removes the group's system links.</p>
      <div className="mr-group-form-actions">
        <button className="button button-primary" disabled={!name.trim() || !selected.size}>{editing ? "Save group" : "Create group"}</button>
        {focused && editingGroup && <button type="button" className={`button button-secondary${confirmUngroup === editingGroup.id ? " is-confirming" : ""}`} onClick={() => ungroup(editingGroup)}>{ungroupLabel(editingGroup)}</button>}
        {!focused && editing && <button type="button" className="button button-secondary" onClick={reset}>Create another group</button>}
      </div>
    </form>
  </PortfolioDialog>;
}
