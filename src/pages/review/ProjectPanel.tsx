import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api, formatDate } from "../../api";
import { statusLabel, statusTone } from "./model";

type Update = { id: number; body: string; next_action?: string; progress: number | null; status: string | null; created_at: string; images: { id: number }[] };
type Detail = { project: { id: number; name: string; project_no: string; status: string; progress: number; owner_name?: string; department_name: string; group_name?: string | null }; updates: Update[] };

/** UTC timestamp from SQLite → YYYY-MM in Malaysia time. */
const malaysiaMonth = (value: string) => new Date(Date.parse(`${value.replace(" ", "T")}${/Z|[+-]\d\d:?\d\d$/.test(value) ? "" : "Z"}`) + 8 * 3_600_000).toISOString().slice(0, 7);

function ProgressLine({ updates }: { updates: Update[] }) {
  const points = [...updates].reverse().filter(update => update.progress != null);
  if (points.length < 2) return null;
  const width = 320, height = 64;
  const x = (index: number) => 6 + (index / (points.length - 1)) * (width - 12);
  const y = (value: number) => height - 6 - (value / 100) * (height - 12);
  const path = points.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(point.progress!).toFixed(1)}`).join(" ");
  return <figure className="rv-line"><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Progress over time, from ${points[0].progress}% to ${points[points.length - 1].progress}%`}>
    <line x1="6" x2={width - 6} y1={y(100)} y2={y(100)} className="rv-line-guide" /><line x1="6" x2={width - 6} y1={y(0)} y2={y(0)} className="rv-line-guide" />
    <path d={path} />{points.map((point, index) => <circle key={point.id} cx={x(index)} cy={y(point.progress!)} r={index === points.length - 1 ? 4 : 2.5}><title>{`${formatDate(point.created_at)} · ${point.progress}%`}</title></circle>)}
  </svg><figcaption><span>{formatDate(points[0].created_at)}</span><span>{formatDate(points[points.length - 1].created_at)}</span></figcaption></figure>;
}

export function ProjectPanel({ id, month, order, onSelect, onClose }: { id: number; month: string; order: number[]; onSelect: (id: number) => void; onClose: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const closeButton = useRef<HTMLButtonElement>(null);
  const keys = useRef({ onClose, onSelect, order, id }); keys.current = { onClose, onSelect, order, id };
  useEffect(() => {
    let live = true; setError("");
    api<Detail>(`/api/staff/projects/${id}`).then(next => { if (live) setDetail(next); }).catch(err => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, [id]);
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const key = (event: KeyboardEvent) => {
      const { onClose, onSelect, order, id } = keys.current;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); onClose(); }
      const at = order.indexOf(id);
      if (event.key === "ArrowDown" && at >= 0 && at < order.length - 1) { event.preventDefault(); onSelect(order[at + 1]); }
      if (event.key === "ArrowUp" && at > 0) { event.preventDefault(); onSelect(order[at - 1]); }
    };
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("keydown", key, true); queueMicrotask(() => { if (previous?.isConnected) previous.focus(); }); };
  }, []);
  const project = detail?.project.id === id ? detail.project : null;
  const updates = project ? detail!.updates : [];
  const thisMonth = updates.filter(update => malaysiaMonth(update.created_at) === month);
  const shown = thisMonth.length ? thisMonth : updates.slice(0, 3);
  const at = order.indexOf(id);
  const portfolio = project?.group_name;
  return createPortal(<div className="rv-panel-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <aside className="rv-panel" role="dialog" aria-modal="true" aria-label={project ? `${project.name} progress` : "Project progress"}>
      <header className="rv-panel-head">
        <div className="rv-panel-nav">
          <button disabled={at <= 0} onClick={() => onSelect(order[at - 1])} aria-label="Previous project">↑</button>
          <button disabled={at < 0 || at >= order.length - 1} onClick={() => onSelect(order[at + 1])} aria-label="Next project">↓</button>
          {at >= 0 && <span>{at + 1} of {order.length}</span>}
        </div>
        <button ref={closeButton} className="rv-panel-close" onClick={onClose} aria-label="Close project progress">×</button>
      </header>
      {error && !project ? <p className="rv-panel-empty">{error}</p> : !project ? <div className="rv-panel-loading" aria-label="Loading project"><i /><i /><i /></div> : <div className="rv-panel-body">
        {portfolio && <p className="rv-panel-portfolio">{portfolio}</p>}
        <h2>{project.name}</h2>
        <p className="rv-panel-meta">{project.owner_name || "No owner"}</p>
        <div className="rv-panel-progress">
          <strong>{project.progress}%</strong>
          <span className={`rv-status is-${statusTone(project.status)}`}>{statusLabel(project.status)}</span>
        </div>
        <div className={`rv-bar is-${statusTone(project.status)}`}><i style={{ width: `${project.progress}%` }} /></div>
        <ProgressLine updates={updates} />
        <h3>{thisMonth.length ? `${thisMonth.length} ${thisMonth.length === 1 ? "update" : "updates"} this month` : updates.length ? "Latest updates" : "No updates yet"}</h3>
        <ol className="rv-updates">{shown.map(update => <li key={update.id}>
          <div className="rv-update-head"><time>{formatDate(update.created_at)}</time>{update.progress != null && <span>{update.progress}%</span>}</div>
          {update.body && <p>{update.body}</p>}
          {update.next_action && <p className="rv-update-next"><span>Next</span>{update.next_action}</p>}
          {update.images.length > 0 && <div className="rv-update-photos">{update.images.map(image => <a key={image.id} href={`/api/staff/projects/progress-images/${image.id}`} data-photo={`${project.name}, ${formatDate(update.created_at)}`} target="_blank" rel="noreferrer"><img src={`/api/staff/projects/progress-images/${image.id}`} alt={`Photo from the ${formatDate(update.created_at)} update`} loading="lazy" decoding="async" /></a>)}</div>}
        </li>)}</ol>
        <Link className="rv-panel-link" to={`/projects/${project.id}`}>Open the full project</Link>
      </div>}
    </aside>
  </div>, document.body);
}
