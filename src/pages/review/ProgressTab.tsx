import { Fragment, useState } from "react";
import { formatDate } from "../../api";
import type { Item } from "../MonthlyReview";
import type { ProjectGroup } from "../MonthlyReviewPortfolio";
import { change, progressRows, statusLabel, statusMix, statusTone, toneLabel, type ProgressRow } from "./model";

const Change = ({ value }: { value: number | null }) => value === null ? <span className="rv-change is-none">—</span>
  : <span className={`rv-change${value > 0 ? " is-up" : value < 0 ? " is-down" : ""}`}>{value > 0 ? "+" : ""}{value}</span>;
export const Progress = ({ value, tone }: { value: number | null; tone: string }) => <div className="rv-progress">
  <div className={`rv-bar is-${tone}`}><i style={{ width: `${value ?? 0}%` }} /></div><strong>{value == null ? "—" : `${value}%`}</strong>
</div>;

/** Every project except cancelled ones, portfolios first; a click opens the project's progress panel. */
export function ProgressTab({ items, groups, onOpen }: { items: Item[]; groups: ProjectGroup[]; onOpen: (id: number, order: number[]) => void }) {
  const [onlyUpdated, setOnlyUpdated] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const all = items.filter(item => item.status !== "cancelled");
  const updated = all.filter(item => item.month_updates || item.is_new);
  const shown = onlyUpdated ? updated : all;
  const { portfolios, singles } = progressRows(shown, groups);
  const recorded = shown.filter(item => item.progress != null);
  const average = recorded.length ? Math.round(recorded.reduce((sum, item) => sum + item.progress!, 0) / recorded.length) : null;
  const changes = shown.map(change).filter((value): value is number => value !== null);
  const gain = changes.length ? Math.round(changes.reduce((sum, value) => sum + value, 0) / changes.length) : null;
  const updates = shown.reduce((sum, item) => sum + (item.month_updates ?? 0), 0);
  // The panel's up/down keys follow the table's order, expanded or not.
  const order = [...portfolios.flatMap(row => row.members), ...singles.flatMap(row => row.members)].map(item => item.id);
  const allOpen = portfolios.length > 0 && portfolios.every(row => open.has(row.key));
  const toggle = (key: string) => setOpen(current => { const next = new Set(current); next.has(key) ? next.delete(key) : next.add(key); return next; });

  const projectRow = (item: Item, child: boolean) => <tr key={item.id} className={`rv-row${child ? " is-child" : ""}`} onClick={() => onOpen(item.id, order)}>
    <th scope="row"><button className="rv-name" onClick={event => { event.stopPropagation(); onOpen(item.id, order); }}>{item.name}</button>{item.is_new ? <span className="rv-new">New</span> : null}</th>
    <td className="rv-owner">{item.owner_name || "—"}</td>
    <td><Progress value={item.progress} tone={statusTone(item.status)} /></td>
    <td><Change value={change(item)} /></td>
    <td><span className={`rv-status is-${statusTone(item.status)}`}>{statusLabel(item.status)}</span></td>
    <td className="rv-next">{item.next_action || <span className="rv-quiet">No next step</span>}</td>
  </tr>;
  const portfolioRow = (row: ProgressRow) => {
    const expanded = open.has(row.key);
    return <Fragment key={row.key}>
      <tr className={`rv-row is-portfolio${expanded ? " is-open" : ""}`} onClick={() => toggle(row.key)}>
        <th scope="row"><button className="rv-name" aria-expanded={expanded} onClick={event => { event.stopPropagation(); toggle(row.key); }}><span className="rv-caret" aria-hidden="true" />{row.name}</button><span className="rv-count">{row.members.length} {row.members.length === 1 ? "project" : "projects"}</span></th>
        <td className="rv-owner" />
        <td><Progress value={row.progress} tone="portfolio" /></td>
        <td><Change value={row.change} /></td>
        <td><span className="rv-mix">{statusMix(row.members).map(({ tone, count }) => <span key={tone} className={`is-${tone}`} title={`${count} ${toneLabel[tone].toLowerCase()}`} aria-label={`${count} ${toneLabel[tone].toLowerCase()}`}>{count}</span>)}</span></td>
        <td className="rv-next rv-quiet">{row.updates ? `${row.updates} ${row.updates === 1 ? "update" : "updates"} this month` : "No updates this month"}</td>
      </tr>
      {expanded && row.members.map(member => projectRow(member, true))}
    </Fragment>;
  };

  return <section className="rv-section" aria-label="Progress">
    <div className="rv-summary">
      <p><strong>{average == null ? "—" : `${average}%`}</strong> average progress</p>
      <p><strong>{gain == null ? "—" : `${gain > 0 ? "+" : ""}${gain}`}</strong> average change this month</p>
      <p><strong>{updates}</strong> {updates === 1 ? "update" : "updates"} published</p>
      <div className="rv-summary-tools">
        <label className="rv-switch"><input type="checkbox" checked={onlyUpdated} onChange={event => setOnlyUpdated(event.target.checked)} />Updated this month ({updated.length})</label>
        {portfolios.length > 0 && <button className="rv-text-button" onClick={() => setOpen(allOpen ? new Set() : new Set(portfolios.map(row => row.key)))}>{allOpen ? "Collapse all" : "Expand all"}</button>}
      </div>
    </div>
    {shown.length ? <div className="rv-table-wrap"><table className="rv-table">
      <colgroup><col className="rv-col-name" /><col className="rv-col-owner" /><col className="rv-col-progress" /><col className="rv-col-change" /><col className="rv-col-status" /><col /></colgroup>
      <thead><tr><th scope="col">Project</th><th scope="col">Owner</th><th scope="col">Progress</th><th scope="col" title="Percentage points since the end of last month">Change</th><th scope="col">Status</th><th scope="col">Next step</th></tr></thead>
      {portfolios.length > 0 && <tbody><tr className="rv-band"><th colSpan={6}>Portfolios</th></tr>{portfolios.map(portfolioRow)}</tbody>}
      {singles.length > 0 && <tbody><tr className="rv-band"><th colSpan={6}>Individual projects</th></tr>{singles.map(row => projectRow(row.members[0], false))}</tbody>}
    </table></div> : <p className="rv-empty">No project was updated this month. Switch off "Updated this month" to see every project.</p>}
    <p className="rv-footnote">Progress is each project's last update before the month ended. Change is percentage points since the end of last month; a portfolio shows the average of its projects.</p>
  </section>;
}

/** Projects in delivery: on hold first, then in progress; monitoring folded into one line. */
export function WorkingNow({ items, groups, onOpen }: { items: Item[]; groups: ProjectGroup[]; onOpen: (id: number, order: number[]) => void }) {
  const [showMonitoring, setShowMonitoring] = useState(false);
  const active = items.filter(item => item.status === "on_hold" || item.status === "in_progress")
    .sort((a, b) => Number(b.status === "on_hold") - Number(a.status === "on_hold") || (b.progress ?? 0) - (a.progress ?? 0));
  const monitoring = items.filter(item => item.status === "complete_monitoring");
  const order = [...active, ...(showMonitoring ? monitoring : [])].map(item => item.id);
  const groupName = (id?: number | null) => groups.find(group => group.id === id)?.name;
  const card = (item: Item) => <li key={item.id}><button className={`rv-work is-${statusTone(item.status)}`} onClick={() => onOpen(item.id, order)}>
    <div className="rv-work-head">
      <div><h3>{item.name}</h3><p>{item.owner_name || "No owner"}{groupName(item.group_id) ? ` · ${groupName(item.group_id)}` : ""}</p></div>
      <span className={`rv-status is-${statusTone(item.status)}`}>{statusLabel(item.status)}</span>
    </div>
    <Progress value={item.progress} tone={statusTone(item.status)} />
    <dl>
      <div><dt>Latest</dt><dd>{item.current_update || <span className="rv-quiet">No update yet</span>}</dd></div>
      <div><dt>Next</dt><dd>{item.next_action || <span className="rv-quiet">No next step</span>}</dd></div>
    </dl>
    {item.progress_updated_at && <time className="rv-work-date">Updated {formatDate(item.progress_updated_at)}</time>}
  </button></li>;
  return <section className="rv-section" aria-label="Working on now">
    <div className="rv-summary">
      <p><strong>{active.filter(item => item.status === "in_progress").length}</strong> in progress</p>
      <p><strong>{active.filter(item => item.status === "on_hold").length}</strong> on hold</p>
    </div>
    {active.length ? <ul className="rv-work-list">{active.map(card)}</ul> : <p className="rv-empty">Nothing is in progress or on hold right now.</p>}
    {monitoring.length > 0 && <div className="rv-monitoring">
      <button className="rv-text-button" aria-expanded={showMonitoring} onClick={() => setShowMonitoring(value => !value)}><span className="rv-caret" aria-hidden="true" />{monitoring.length} in monitoring</button>
      {showMonitoring && <ul className="rv-work-list is-compact">{monitoring.map(card)}</ul>}
    </div>}
  </section>;
}
