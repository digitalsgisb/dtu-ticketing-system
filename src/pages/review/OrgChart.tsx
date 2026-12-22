import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { humanize } from "../../api";
import { CrownIcon, DepartmentIcon, DoneIcon } from "./departmentIcons";
import { byDivision, shortName, type Branch } from "./departments";

type Line = { id: number; path: string };
const spoken = ({ department, projects }: Branch) => `${department.name}, ${projects.length} ${projects.length === 1 ? "project" : "projects"}, ${department.champion_name ? `champion ${department.champion_name}` : "no champion yet"}`;

const detail = (item: Branch["projects"][number]["item"]) => `${humanize(item.status)}${item.progress == null ? "" : `, ${item.progress}%`}`;

/**
 * The company's organisation chart, with a wall of blocks under each department: one per project, in its status
 * colour, so a busy department shows at a glance. Pointing at a block names the project. Opening a department slides the chart to keep it beside the screen.
 */
export function OrgChart({ branches, selectedId, register, onPick, onOpenProject }: { branches: Branch[]; selectedId: number | null; register: (id: number, element: HTMLElement | null) => void; onPick: (id: number) => void; onOpenProject: (id: number, order: number[]) => void }) {
  const chart = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [shift, setShift] = useState(0);
  const divisions = useMemo(() => byDivision(branches), [branches]);
  const [tip, setTip] = useState<{ name: string; detail: string; side: CSSProperties; y: number } | null>(null);
  const rows = Math.max(1, ...branches.map(branch => Math.ceil(branch.projects.length / 2)));
  const shape = divisions.map(division => division.branches.map(branch => branch.department.id).join()).join("|");

  // Lines are measured from the boxes, so they always meet them whatever the size of the screen.
  useLayoutEffect(() => {
    const host = chart.current;
    if (!host) return;
    const measure = () => {
      // Offsets ignore the entrance animation; a moving parent can still become an offsetParent, so add up to the chart.
      const box = (element: HTMLElement) => {
        let left = 0, top = 0;
        for (let at: HTMLElement | null = element; at && at !== host; at = at.offsetParent as HTMLElement | null) { left += at.offsetLeft; top += at.offsetTop; }
        return { x: left + element.offsetWidth / 2, top, bottom: top + element.offsetHeight };
      };
      const root = box(host.querySelector<HTMLElement>(".oc-root")!);
      setLines([...host.querySelectorAll<HTMLElement>(".oc-division")].flatMap(group => {
        const head = box(group.querySelector<HTMLElement>(".oc-head")!), first = (root.bottom + head.top) / 2;
        return [...group.querySelectorAll<HTMLElement>(".oc-card")].map(card => { const end = box(card), second = (head.bottom + end.top) / 2; return { id: Number(card.dataset.id), path: `M${root.x} ${root.bottom}V${first}H${head.x}V${second}H${end.x}V${end.top}` }; });
      }));
      const card = selectedId === null ? null : host.querySelector<HTMLElement>(`.oc-card[data-id="${selectedId}"]`), stage = host.offsetParent as HTMLElement | null;
      const screen = stage?.querySelector<HTMLElement>(".dt-screen");
      // Slide only as far as needed: never past the chart's own left or right edge.
      const free = card && screen ? stage!.clientWidth - screen.offsetWidth - host.offsetLeft * 2 : 0;
      setShift(card && free ? Math.min(0, Math.max(free - host.offsetWidth, free / 2 - box(card).x)) : 0);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(host);
    return () => observer?.disconnect();
  }, [shape, selectedId]);

  const point = (block: HTMLElement, name = "", detail = "") => {
    const host = chart.current!.getBoundingClientRect(), at = block.getBoundingClientRect();
    // The label opens towards the middle of the chart, so it never runs off either side.
    const fromLeft = at.left - host.left < host.width / 2;
    setTip({ name, detail, side: fromLeft ? { left: at.left - host.left } : { right: host.right - at.right }, y: at.top - host.top });
  };

  let order = 0;
  return <div ref={chart} className="oc" style={{ "--rows": rows, transform: shift ? `translate3d(${shift}px, 0, 0)` : undefined } as CSSProperties}>
    <svg className="oc-lines" aria-hidden="true">
      {lines.map(line => <path key={line.id} d={line.path} pathLength={1} />)}
      {lines.filter(line => line.id === selectedId).map(line => <path key={`on-${line.id}`} className="is-on" d={line.path} pathLength={1} />)}
    </svg>
    <div className="oc-root"><img src="/sugihara-mark.png" alt="" /><strong>Sugihara Grand Industries</strong></div>
    <div className="oc-divisions">{divisions.map(division => <section key={division.name || "direct"} className={`oc-division${selectedId !== null && !division.branches.some(branch => branch.department.id === selectedId) ? " is-faded" : ""}`} aria-label={division.name || "Other departments"} style={{ flexGrow: division.branches.length }}>
      <div className={`oc-head${division.name ? "" : " is-line"}`}>{division.name}</div>
      <ul>{division.branches.map(branch => {
        const { department, projects } = branch, at = order++;
        return <li key={department.id} className={selectedId === null || selectedId === department.id ? "" : "is-faded"} style={{ "--at": at } as CSSProperties}>
          <button type="button" ref={element => register(department.id, element)} data-id={department.id} className={`oc-card${projects.length ? "" : " is-bare"}${selectedId === department.id ? " is-open" : ""}`} aria-label={spoken(branch)} aria-expanded={selectedId === department.id} onClick={() => onPick(department.id)}>
            <span className={`oc-icon${department.champion_name ? " has-champion" : ""}`}>{department.champion_name && <CrownIcon />}<DepartmentIcon code={department.code} /></span>
            <span className="oc-name">{shortName(department)}</span>
            <span className="oc-count">{projects.length ? <><b>{projects.length}</b> {projects.length === 1 ? "project" : "projects"}</> : "None yet"}</span>
          </button>
          {projects.length > 0 && <ol className="oc-projects">{projects.map(({ item, tone }, index) => <li key={item.id} style={{ "--row": index } as CSSProperties}>
            <button type="button" className={`is-${tone}`} aria-label={`${item.name}, ${detail(item)}`}
              onMouseEnter={event => point(event.currentTarget, item.name, detail(item))} onMouseLeave={() => setTip(null)} onFocus={event => point(event.currentTarget, item.name, detail(item))} onBlur={() => setTip(null)}
              onClick={() => { setTip(null); onOpenProject(item.id, projects.map(project => project.item.id)); }}>{tone === "done" && <DoneIcon monitoring={item.status === "complete_monitoring"} />}</button></li>)}</ol>}
        </li>;
      })}</ul>
    </section>)}</div>
    {tip && <div className="oc-tip" aria-hidden="true" style={{ ...tip.side, top: tip.y }}><strong>{tip.name}</strong><span>{tip.detail}</span></div>}
  </div>;
}
