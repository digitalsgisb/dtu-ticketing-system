import { DashboardProjectSearch } from "../components/DashboardProjectSearch";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, formatDate } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Loading } from "../components/UI";
import { useI18n } from "../i18n";
import { useLiveRefresh } from "../live";
import { PendingWorkList } from "../components/WorkItems";
const DashboardFactoryMaps = lazy(() => import("./DashboardFactoryMaps"));

const mapsPreferenceKey = "dtu-dashboard-maps";

function initialMapsVisible() {
  try {
    const saved = localStorage.getItem(mapsPreferenceKey);
    if (saved === "shown" || saved === "hidden") return saved === "shown";
  } catch { /* fall through to the screen-size default */ }
  return typeof window.matchMedia !== "function" || !window.matchMedia("(max-width: 760px)").matches;
}

type LedgerRow = { to: string; tone: "ok" | "warn" | "crit"; num: number | string; text: string; note?: string };

/** Plant status from the System monitor; quietly absent when the monitor can't be reached. */
function PlantRow() {
  const [summary, setSummary] = useState<{ total: number; healthy: number; unreachable: number } | null>(null);
  const [apps, setApps] = useState<{ down: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void api<{ data: { total: number; healthy: number; unreachable: number } }>("/api/staff/system-monitor/summary").then(result => alive && setSummary(result.data)).catch(() => undefined);
      void api<{ data: { summary: { down: number } } }>("/api/staff/system-monitor/applications").then(result => alive && setApps(result.data.summary)).catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  if (!summary) return null;
  const tone = summary.unreachable ? "crit" : summary.healthy < summary.total || apps?.down ? "warn" : "ok";
  return <li><LedgerLink row={{ to: "/system-monitor", tone, num: `${summary.healthy}/${summary.total}`, text: "devices healthy", note: apps?.down ? `${apps.down} app down` : undefined }} /></li>;
}

function LedgerLink({ row }: { row: LedgerRow }) {
  return <Link to={row.to} className={`is-${row.tone}`}><strong>{row.num}</strong><span>{row.text}{row.note && <em>{row.note}</em>}</span></Link>;
}

export function DashboardPage() {
  const { user } = useAuth();
  const { t } = useI18n();
  const [data, setData] = useState<any>(null);
  const [showMaps, setShowMaps] = useState(initialMapsVisible);
  const toggleMaps = () => setShowMaps(current => {
    try { localStorage.setItem(mapsPreferenceKey, current ? "hidden" : "shown"); } catch { /* preference is optional */ }
    return !current;
  });
  const load = () => api("/api/staff/dashboard").then(setData);
  useEffect(() => { void load(); }, []);
  useLiveRefresh(load);
  if (!data) return <Loading />;
  const today = new Intl.DateTimeFormat("en-MY", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kuala_Lumpur" }).format(new Date());
  const firstName = user?.name.split(" ")[0] ?? "there";
  const role = user?.role ?? "member";
  const roleContent = {
    admin: {
      primary: { to: "/admin", label: "Manage control centre" },
      secondary: { to: "/wallboard", label: "Launch wallboard ↗", external: true }
    },
    lead: {
      primary: { to: "/briefing", label: "Open progress briefing" },
      secondary: { to: "/requests", label: "Review project requests", external: false }
    },
    member: {
      primary: { to: "/tickets?queue=mine", label: "Open my work queue" },
      secondary: { to: "/projects", label: "Projects", external: false }
    }
  }[role];
  const upcoming = role === "member" ? data.myUpcoming : data.upcoming;

  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kuala_Lumpur" }).format(new Date()));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const stats = data.stats;
  const ledger: LedgerRow[] = role === "member" ? [
    { to: "/tickets?queue=mine", tone: stats.personalOpen ? "warn" : "ok", num: stats.personalOpen, text: "open tasks" },
    { to: "/tickets?queue=mine", tone: stats.personalOverdue ? "crit" : "ok", num: stats.personalOverdue, text: "overdue" },
    { to: "/projects", tone: "ok", num: stats.ownedProjects, text: "projects you own" },
    { to: "/notifications", tone: stats.unreadNotifications ? "warn" : "ok", num: stats.unreadNotifications, text: "unread alerts" }
  ] : [
    { to: "/tickets", tone: stats.overdue ? "crit" : "ok", num: stats.overdue, text: "overdue" },
    { to: "/tickets", tone: stats.openIssues ? "warn" : "ok", num: stats.openIssues, text: "open issues" },
    { to: "/requests", tone: stats.untriaged ? "warn" : "ok", num: stats.untriaged, text: "requests to triage" },
    { to: "/projects", tone: "ok", num: stats.activeProjects, text: "active projects" }
  ];

  return (
    <div className="dashboard-page">
      <section className="welcome" aria-labelledby="welcome-title">
        <div className="hero-grid-lines" />
        <div className="welcome-copy">
          <p className="welcome-date"><span className="live-beacon" />{today}</p>
          <h1 id="welcome-title">{greeting},{" "}<br />{firstName}.</h1>
          <div className="welcome-actions">
            <Link to={roleContent.primary.to} className="button button-hero">{roleContent.primary.label}</Link>
            <Link to={roleContent.secondary.to} target={roleContent.secondary.external ? "_blank" : undefined} className="hero-text-link">{roleContent.secondary.label}</Link>
          </div>
        </div>
        <div className="welcome-today">
          <h2>Today</h2>
          <ul>
            {ledger.map(row => <li key={row.text}><LedgerLink row={row} /></li>)}
            <PlantRow />
          </ul>
        </div>
      </section>
      <DashboardProjectSearch />
      <div className="dashboard-grid">
        <section className="panel panel-span-2">
          <div className="panel-heading"><div><span className="eyebrow">Personal queue · Pending</span><h2>{t("myWork")}</h2></div><Link to="/tickets?queue=mine" className="text-link">View all & completed →</Link></div>
          {data.myWork.length ? <PendingWorkList items={data.myWork} user={user} /> : <Empty body="Assigned work will appear here." />}
        </section>
        {role !== "member" && <section className="panel">
          <div className="panel-heading"><div><span className="eyebrow">Capacity</span><h2>{t("workload")}</h2></div></div>
          <div className="workload-list">
            {data.workload.map((item: any) => {
              const max = Math.max(...data.workload.map((w: any) => w.count), 1);
              return <div key={item.id} className="workload-row"><div><span>{item.name}</span><strong>{item.count}</strong></div><div className="bar"><i style={{ width: `${Math.max(5, item.count / max * 100)}%` }} /></div></div>;
            })}
          </div>
        </section>}
        <section className="panel panel-span-2">
          <div className="panel-heading"><div><span className="eyebrow">Schedule</span><h2>{t("upcoming")}</h2></div></div>
          {upcoming.length ? <div className="compact-table">
            {upcoming.map((item: any) => <Link to={`/tickets/${item.id}`} key={item.id} className="compact-row">
              <div><strong>{item.ticket_no}</strong><span>{item.title}</span></div>
              <span className="muted">{item.project_name || "General"}</span><Badge value={item.priority} kind="priority" /><span className={item.due_date && new Date(item.due_date) < new Date() ? "date-overdue" : ""}>{formatDate(item.due_date)}</span>
            </Link>)}
          </div> : <Empty />}
        </section>
        {role !== "member" && <section className="panel">
          <div className="panel-heading"><div><span className="eyebrow">Trace</span><h2>{t("recentActivity")}</h2></div></div>
          <div className="timeline">{data.activity.map((event: any) => <div className="timeline-item" key={event.id}><i /><div><strong>{event.actor_name}</strong><span>{event.action.replaceAll("_", " ")}</span><small>{formatDate(event.created_at, true)}</small></div></div>)}</div>
        </section>}
      </div>
      <div className="dashboard-maps-bar"><div><span className="eyebrow">Our plants</span><strong>Factory maps</strong></div><button type="button" className="button button-secondary" aria-expanded={showMaps} onClick={toggleMaps}>{showMaps ? "Hide factory maps" : "Show factory maps"}</button></div>
      {showMaps && <Suspense fallback={<div className="dashboard-maps-loading" role="status">Loading factory maps…</div>}><DashboardFactoryMaps /></Suspense>}
    </div>
  );
}
