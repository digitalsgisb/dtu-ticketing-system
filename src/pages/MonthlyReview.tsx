import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { RequestOverviewTable, RequestStageFilter } from "../components/RequestDashboard";
import { ErrorNotice } from "../components/UI";
import { applyDefinitionOverrides, applyGroupOverrides, openGroupEditor, useGroupEditing } from "../groupEditing";
import { useLiveRefresh } from "../live";
import { MonthlyRequestDetails } from "./MonthlyRequestDetails";
import type { ProjectGroup } from "./MonthlyReviewPortfolio";
import "./monthly-review.css";
import { flagProjects, healthOf, reviewDay, suggestConcerns, suggestWins, type AttentionData } from "./review/attention";
import { DigitalTree } from "./review/DigitalTree";
import { treeData, treeItems, type TreeData } from "./review/departments";
import { HighlightLists } from "./review/HighlightLists";
import { NeedsAttention } from "./review/NeedsAttention";
import { useSavedCopy } from "./review/useSavedCopy";
import { change as gainOf, type RoadmapItem } from "./review/model";
import { ProgressTab, WorkingNow } from "./review/ProgressTab";
import { ProjectPanel } from "./review/ProjectPanel";
import { Roadmap } from "./review/Roadmap";
import "./review/review.css";

export type Item = { id: number; created_project_id?: number | null; project_status?: string | null; project_progress?: number | null; photos?: { id: number; created_at: string; body?: string }[]; group_id?: number | null; links?: { id: number; title: string; url: string }[]; project_no?: string; request_no?: string; name?: string; title?: string; description?: string;
  department_name: string; reporting_category: string; owner_name?: string; requester_name?: string; status: string | null;
  progress: number | null; baseline_progress?: number | null; baseline_status?: string | null; current_update?: string; next_action?: string;
  desired_outcome?: string; due_date?: string; target_date?: string; start_date?: string; image_id?: number;
  month_updates?: number; is_new?: number; snapshot_at?: string; progress_updated_at?: string | null; created_at: string };
export type Report = { portfolio: Item[]; groups: ProjectGroup[]; month: string; projects: Item[]; currentProjects: Item[]; plans: Item[]; requests: Item[]; requestPortfolio?: Item[]; roadmap?: RoadmapItem[] } & Partial<TreeData> & Partial<AttentionData>;
export const currentMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
const tabs = [["tree", "Digital Tree"], ["progress", "Progress"], ["now", "Working on now"], ["roadmap", "Roadmap"], ["attention", "Needs attention"], ["requests", "Requests"]] as const;
type Tab = typeof tabs[number][0];
/** Older links used other view names; send them to the tab that now holds that content. */
const tabFor = (view: string | null): Tab => view === null || view === "tree" ? "tree" : view === "now" || view === "current" ? "now" : view === "roadmap" || view === "plans" ? "roadmap" : view === "requests" || view === "attention" ? view : "progress";

export function MonthlyReviewPage() {
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.get("month") || "") ? params.get("month")! : currentMonth();
  const tab = tabFor(params.get("view"));
  const [loadedData, setData] = useState<Report | null>(null);
  const { overrides } = useGroupEditing();
  // Pending portfolio edits show here immediately, before the server confirms them.
  const data = loadedData && overrides.size ? { ...loadedData, portfolio: applyGroupOverrides(loadedData.portfolio ?? [], overrides), projects: applyGroupOverrides(loadedData.projects ?? [], overrides), currentProjects: applyGroupOverrides(loadedData.currentProjects ?? [], overrides), groups: applyDefinitionOverrides(loadedData.groups, overrides) ?? [] } : loadedData;
  const [error, setError] = useState("");
  const [presenting, setPresenting] = useState(false);
  const [panel, setPanel] = useState<{ id: number; order: number[] } | null>(null);
  const [requestId, setRequestId] = useState<number | null>(null);
  const [requestStage, setRequestStage] = useState("");
  const generation = useRef(0);
  const presentButton = useRef<HTMLButtonElement>(null);
  const selectedMonth = useRef(month);
  selectedMonth.current = month;
  const load = async () => {
    const request = ++generation.current;
    try {
      const next = await api<Report>(`/api/staff/monthly-review?month=${selectedMonth.current}`);
      if (request === generation.current) { setData(next); setError(""); }
    } catch (err) { if (request === generation.current) setError((err as Error).message); }
  };
  useEffect(() => { void load(); return () => { generation.current++; }; }, [month]);
  useLiveRefresh(load);
  useEffect(() => { document.title = "Monthly Review · DTU"; return () => { document.title = "DTU Control Centre"; }; }, []);
  useEffect(() => {
    if (!presenting) return;
    document.body.classList.add("monthly-presenting");
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector("[role=dialog]")) setPresenting(false); };
    // Leaving full screen any other way (F11, holding Esc) ends the presentation too.
    const left = () => { if (!document.fullscreenElement) setPresenting(false); };
    window.addEventListener("keydown", key); document.addEventListener("fullscreenchange", left);
    return () => { document.body.classList.remove("monthly-presenting"); window.removeEventListener("keydown", key); document.removeEventListener("fullscreenchange", left);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      presentButton.current?.focus(); };
  }, [presenting]);
  /** Present in full screen. A browser that refuses still gets the presentation inside its window. */
  const present = async () => {
    setPresenting(true);
    try {
      await document.documentElement.requestFullscreen();
      // Keeps Esc for closing a department first; without it the browser would leave full screen straight away.
      await (navigator as Navigator & { keyboard?: { lock?: (keys: string[]) => Promise<void> } }).keyboard?.lock?.(["Escape"]);
    } catch { /* Not supported or not allowed. */ }
  };
  // One underline that slides to the chosen tab.
  const tabBar = useRef<HTMLElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const bar = tabBar.current;
    if (!bar) return;
    const place = () => { const active = bar.querySelector<HTMLElement>(".is-active"); if (active) setIndicator({ left: active.offsetLeft, width: active.offsetWidth }); };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(bar);
    return () => observer?.disconnect();
  }, [tab, data?.month, presenting]);
  const change = (key: string, value: string) => setParams(previous => { const next = new URLSearchParams(previous); next.set(key, value); return next; }, { replace: key === "view" });

  const label = new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00+08:00`));
  const ready = data?.month === month;
  const groups = data?.groups ?? [];
  const requests = data?.requestPortfolio ?? data?.requests ?? [];
  const working = (data?.currentProjects ?? []).filter(item => item.status === "in_progress" || item.status === "on_hold").length;
  // Banner figures: the month at a glance, from each project's last update before month end.
  const reviewed = (data?.projects ?? []).filter(item => item.status !== "cancelled");
  const touched = reviewed.filter(item => item.month_updates || item.is_new).length;
  const recorded = reviewed.filter(item => item.progress != null);
  const average = recorded.length ? Math.round(recorded.reduce((sum, item) => sum + item.progress!, 0) / recorded.length) : null;
  const gains = reviewed.map(gainOf).filter((value): value is number => value !== null);
  const gain = gains.length ? Math.round(gains.reduce((sum, value) => sum + value, 0) / gains.length) : null;
  const branchItems = useMemo(() => treeItems(data, month === currentMonth()), [loadedData, overrides, month]);
  const branchData = useMemo(() => treeData(loadedData), [loadedData]);
  const day = reviewDay(month);
  const health = useMemo(() => new Map(branchItems.map(item => [item.id, healthOf(item, day)])), [branchItems, day]);
  const savedAttention = useMemo<AttentionData>(() => ({ attention: loadedData?.attention ?? [], attentionNotes: loadedData?.attentionNotes ?? [], highlights: loadedData?.highlights ?? { wins: null, concerns: null } }), [loadedData]);
  const [attention, saveAttention] = useSavedCopy(savedAttention, load);
  const flags = useMemo(() => flagProjects(branchItems, branchData.adoption, attention.attentionNotes, day), [branchItems, branchData, attention, day]);
  const suggestions = useMemo(() => ({ wins: suggestWins(branchItems), concerns: suggestConcerns(attention.attention, flags) }), [branchItems, attention, flags]);
  const open = (id: number, order: number[]) => setPanel({ id, order });

  return <div className={`rv${presenting ? " is-presenting" : ""}`}>
    <div className="rv-backdrop" aria-hidden="true"><i /><i /><i /></div>
    <header className="rv-head">
      <div className="rv-title">
        <h1>Monthly review</h1>
        <label className="rv-month"><span className="sr-only">Reporting month</span><input aria-label="Reporting month" type="month" min="2000-01" max="2099-12" value={month} onChange={event => event.target.value && change("month", event.target.value)} /></label>
      </div>
      <div className="rv-actions">
        {!presenting && <button className="button button-secondary" disabled={!ready} onClick={() => openGroupEditor(null)}>Manage portfolios</button>}
        {presenting ? <button className="button button-secondary" onClick={() => setPresenting(false)}>Exit presentation</button>
          : <button ref={presentButton} className="button button-primary" disabled={!ready} onClick={() => void present()}>Present</button>}
      </div>
    </header>
    {ready && tab !== "tree" && <section className="rv-banner" aria-label={`${label} at a glance`}>
      <div className="rv-banner-copy">
        <span>{label}</span>
        <h2>{touched} of {reviewed.length} projects updated</h2>
      </div>
      <div className="rv-banner-figure">
        <small>Average progress</small>
        <strong>{average == null ? "—" : `${average}%`}</strong>
        <div className="rv-banner-bar"><i style={{ width: `${average ?? 0}%` }} /></div>
        {gain !== null && <span>{gain ? `${gain > 0 ? "+" : ""}${gain} since last month` : "No change since last month"}</span>}
      </div>
      {tab === "progress" && <HighlightLists key={month} month={month} saved={attention.highlights} suggestions={suggestions} save={saveAttention} onOpen={id => open(id, [id])} />}
    </section>}
    <nav ref={tabBar} className="rv-tabs" aria-label="Review sections">{tabs.map(([value, title]) => <button key={value} aria-current={tab === value ? "page" : undefined} className={tab === value ? "is-active" : ""} onClick={() => change("view", value)}>
      {title}{value === "now" && ready ? <span>{working}</span> : value === "attention" && ready ? <span>{attention.attention.length + flags.length}</span> : value === "requests" && ready ? <span>{requests.length}</span> : null}
    </button>)}{indicator && <i className="rv-tab-indicator" aria-hidden="true" style={{ transform: `translateX(${indicator.left}px)`, width: indicator.width }} />}</nav>
    <ErrorNotice message={ready ? error : ""} />
    <main className="rv-content" key={`${tab}-${month}`}>
      {!ready ? error ? <div className="rv-empty"><p>The review for {label} could not be loaded: {error}</p><button className="button button-secondary" onClick={() => void load()}>Try again</button></div>
        : <div className="rv-skeleton" aria-label="Loading review"><i /><i /><i /><i /><i /></div>
      : tab === "tree" ? <DigitalTree month={month} monthLabel={label} items={branchItems} data={branchData} onOpenProject={open} onReload={load} />
      : tab === "progress" ? <ProgressTab items={data!.projects} health={health} groups={groups} onOpen={open} />
      : tab === "now" ? <WorkingNow items={data!.currentProjects} groups={groups} onOpen={open} />
      : tab === "roadmap" ? <Roadmap month={month} items={data!.roadmap ?? []} projects={data!.portfolio ?? []} groups={groups} onOpenProject={open} />
      : tab === "attention" ? <NeedsAttention month={month} day={day} items={attention.attention} flags={flags} projects={data!.portfolio ?? []} save={saveAttention} onOpen={open} />
      : <section className="rv-section rv-requests" aria-label="Requests">
          <RequestStageFilter items={requests} value={requestStage} onChange={setRequestStage} />
          <RequestOverviewTable items={requests.filter(item => !requestStage || item.status === requestStage)} onOpen={setRequestId} onProject={id => open(id, [id])} showCategory={false} />
        </section>}
    </main>
    {panel && <ProjectPanel id={panel.id} order={panel.order} month={month} onSelect={id => setPanel(current => current && { ...current, id })} onClose={() => setPanel(null)} />}
    {requestId !== null && <MonthlyRequestDetails id={requestId} portfolio={data?.portfolio ?? []} onProject={id => { setRequestId(null); open(id, [id]); }} onClose={() => setRequestId(null)} />}
  </div>;
}
