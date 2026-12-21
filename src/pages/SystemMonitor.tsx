import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ExternalIcon } from "../components/Icons";

export const SYSTEM_MONITOR_SITE = "https://system-monitor.sugidigital.org";

type Envelope<T> = { data: T; fetchedAt: string; stale: boolean };
type Health = "healthy" | "warning" | "critical";
type Device = {
  id: string; name: string; host?: string; status: "online" | "unstable" | "unreachable" | string; category: string;
  checked_at?: string; last_successful_at?: string | null; metrics_stale?: boolean; health: Health | string;
  consecutive_failures?: number; issues?: Array<string | { message?: string }>;
  metrics?: { cpu_percent?: number; ram_percent?: number; ram_total_mb?: number; ram_used_mb?: number; disk_percent?: number; disk_total_gb?: number; disk_free_gb?: number; temperature_c?: number; uptime_seconds?: number; hostname?: string; services?: Record<string, string> } | null;
};
type Summary = { total: number; online: number; unstable: number; unreachable: number; healthy: number; warning: number; critical: number; last_collection?: string; collecting?: boolean };
type Incident = { id: string; source: string; source_id: string; name: string; message: string; category: string; severity: "critical" | "warning" | string; first_detected_at?: string; last_observed_at?: string };
type Application = { id: string; name: string; type: string; status: "up" | "down" | "pending" | "maintenance" | string; response_ms: number | null };
type Applications = { connected: boolean; summary: { total: number; up: number; down: number; average_response_ms?: number }; applications: Application[] };
type Alert = { id: string; device_name: string; type: "warning" | "critical" | "recovery" | string; message: string; timestamp: string; source: string };
type HistoryPoint = { timestamp: string; cpu_percent: number | null; ram_percent: number | null; temperature_c: number | null; status: string };

const usePoll = <T,>(path: string, everyMs: number) => {
  const [state, setState] = useState<{ value: Envelope<T> | null; error: string }>({ value: null, error: "" });
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const value = await api<Envelope<T>>(path);
          if (alive) setState({ value, error: "" });
        } catch (error) {
          if (alive) setState(previous => ({ value: previous.value, error: (error as Error).message }));
        }
      }
      if (alive) timer = setTimeout(() => void run(), everyMs);
    };
    void run();
    const wake = () => { if (document.visibilityState === "visible") { clearTimeout(timer); void run(); } };
    document.addEventListener("visibilitychange", wake);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [path, everyMs]);
  return state;
};

function useNow(everyMs = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(timer); }, [everyMs]);
  return now;
}

export function ago(value: string | null | undefined, now: number) {
  if (!value) return "never";
  const seconds = Math.max(0, Math.round((now - Date.parse(value)) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

function duration(from: string | undefined, now: number) {
  if (!from) return "";
  const minutes = Math.max(0, Math.round((now - Date.parse(from)) / 60000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  const days = Math.floor(minutes / 1440);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

function uptime(seconds?: number) {
  if (!seconds && seconds !== 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  return days ? `${days}d ${hours}h` : `${hours}h ${Math.floor(seconds % 3600 / 60)}m`;
}

/** One word for what a device is doing, in the order an engineer would act on it. */
export function deviceState(device: Pick<Device, "status" | "health" | "metrics_stale">): "down" | "critical" | "warning" | "healthy" {
  if (device.status === "unreachable") return "down";
  if (device.health === "critical") return "critical";
  if (device.health === "warning" || device.status === "unstable" || device.metrics_stale) return "warning";
  return "healthy";
}
const stateLabel = { down: "Unreachable", critical: "Critical", warning: "Warning", healthy: "Healthy" } as const;
const stateRank = { down: 0, critical: 1, warning: 2, healthy: 3 } as const;

const pct = (value?: number | null) => typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
const meterTone = (value: number | null, warn = 80, crit = 90) => value === null ? "" : value >= crit ? " is-crit" : value >= warn ? " is-warn" : "";

export function SystemMonitorPage() {
  const now = useNow();
  const summary = usePoll<Summary>("/api/staff/system-monitor/summary", 15_000);
  const devices = usePoll<Device[]>("/api/staff/system-monitor/devices", 15_000);
  const incidents = usePoll<{ incidents: Incident[] }>("/api/staff/system-monitor/incidents", 15_000);
  const apps = usePoll<Applications>("/api/staff/system-monitor/applications", 30_000);
  const alerts = usePoll<Alert[]>("/api/staff/system-monitor/notifications", 30_000);
  const [selected, setSelected] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const tab = tabs.some(([key]) => key === params.get("tab")) ? params.get("tab")! : "overview";

  const deviceList = devices.value?.data ?? [];
  const sorted = useMemo(() => [...deviceList].sort((left, right) => stateRank[deviceState(left)] - stateRank[deviceState(right)] || left.name.localeCompare(right.name)), [deviceList]);
  const byCategory = useMemo(() => {
    const groups = new Map<string, Device[]>();
    for (const device of deviceList) groups.set(device.category, [...(groups.get(device.category) ?? []), device]);
    return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
  }, [deviceList]);
  const services = useMemo(() => deviceList.flatMap(device => Object.entries(device.metrics?.services ?? {}).map(([name, value]) => ({ device, name: name.replace(/\.service$/, ""), running: value === "active", value })))
    .sort((left, right) => Number(left.running) - Number(right.running) || left.device.name.localeCompare(right.device.name) || left.name.localeCompare(right.name)), [deviceList]);
  const serviceGroups = useMemo(() => {
    const groups = new Map<string, { device: Device; items: typeof services; running: number }>();
    for (const item of services) {
      const group = groups.get(item.device.id) ?? { device: item.device, items: [], running: 0 };
      group.items.push(item); if (item.running) group.running += 1;
      groups.set(item.device.id, group);
    }
    return [...groups.values()].sort((left, right) => (left.items.length - left.running ? 0 : 1) - (right.items.length - right.running ? 0 : 1) || left.device.name.localeCompare(right.device.name));
  }, [services]);
  const healthy = deviceList.filter(device => deviceState(device) === "healthy").length;
  const appList = apps.value?.data.applications ?? [];
  const appsUp = appList.filter(app => app.status === "up").length;
  const openIncidents = [...(incidents.value?.data.incidents ?? [])].sort((left, right) => (left.severity === "critical" ? 0 : 1) - (right.severity === "critical" ? 0 : 1) || Date.parse(left.first_detected_at ?? "") - Date.parse(right.first_detected_at ?? ""));
  const unreachable = !devices.value && Boolean(devices.error);
  const stale = devices.value?.stale || (devices.value && devices.error);
  const lastCollection = summary.value?.data.last_collection ?? devices.value?.fetchedAt;
  const detail = deviceList.find(device => device.id === selected) ?? null;
  const counts: Record<string, number | undefined> = { overview: openIncidents.length, devices: deviceList.length, services: services.length, applications: appList.length, alerts: alerts.value?.data.length };
  const show = (key: string) => setParams(previous => { const next = new URLSearchParams(previous); key === "overview" ? next.delete("tab") : next.set("tab", key); return next; }, { replace: true });
  const loading = (value: unknown, error: string) => !value ? <p className="sm-muted">{error ? "Unavailable" : "Loading…"}</p> : null;

  return <div className="sm-page">
    <header className="sm-head">
      <h1>System monitor</h1>
      <div className="sm-head-actions">
        <span className={`sm-live${unreachable ? " is-off" : stale ? " is-stale" : ""}`}><i aria-hidden="true" />{unreachable ? "Offline" : ago(lastCollection, now)}</span>
        <a className="sm-open" href={SYSTEM_MONITOR_SITE} target="_blank" rel="noreferrer">Full monitor <ExternalIcon /></a>
      </div>
    </header>

    <section className="sm-stats" aria-label="Summary">
      <Stat icon="devices" label="Devices OK" value={devices.value ? `${healthy}/${deviceList.length}` : "—"} tone={healthy < deviceList.length ? "warn" : "ok"} onClick={() => show("devices")} />
      <Stat icon="incidents" label="Open incidents" value={incidents.value ? String(openIncidents.length) : "—"} tone={openIncidents.some(item => item.severity === "critical") ? "crit" : openIncidents.length ? "warn" : "ok"} onClick={() => show("overview")} />
      <Stat icon="services" label="Services up" value={devices.value ? `${services.filter(item => item.running).length}/${services.length}` : "—"} tone={services.some(item => !item.running) ? "warn" : "ok"} onClick={() => show("services")} />
      <Stat icon="apps" label="Apps up" value={apps.value ? `${appsUp}/${appList.length}` : "—"} tone={appsUp < appList.length ? "crit" : "ok"} onClick={() => show("applications")} />
      <Stat icon="response" label="Avg response" value={apps.value?.data.summary.average_response_ms != null ? `${apps.value.data.summary.average_response_ms.toFixed(1)} ms` : "—"} tone="ok" onClick={() => show("applications")} />
    </section>
    {unreachable && <p className="sm-error">Monitor unreachable at {SYSTEM_MONITOR_SITE.replace("https://", "")}.</p>}

    <SlidingTabs active={tab} counts={counts} onChange={show} />
    <div className="sm-tab-panel" key={tab}>

    {tab === "overview" && <div className="sm-overview">
      <section className="sm-glass">
        <h2>Incidents</h2>
        {loading(incidents.value, incidents.error) ?? (openIncidents.length === 0 ? <p className="sm-clear">None open</p>
          : <ol className="sm-rows">{openIncidents.map(incident => {
            const device = deviceList.find(item => item.id === incident.source_id);
            const body = <><span className={`sm-sev is-${incident.severity}`}>{incident.severity === "critical" ? "Critical" : "Warning"}</span>
              <span className="sm-row-copy"><strong>{incident.name}</strong><span>{incident.message}</span></span>
              <span className="sm-row-num" title={incident.first_detected_at ? new Date(incident.first_detected_at).toLocaleString("en-MY") : undefined}>{duration(incident.first_detected_at, now)}</span></>;
            return <li key={incident.id}>{device ? <button type="button" onClick={() => setSelected(device.id)}>{body}</button> : <div>{body}</div>}</li>;
          })}</ol>)}
      </section>
      <section className="sm-glass">
        <h2>By category</h2>
        {loading(devices.value, devices.error) ?? <table className="sm-table">
          <thead><tr><th>Category</th><th>Healthy</th><th>Issues</th></tr></thead>
          <tbody>{byCategory.map(([name, members]) => { const ok = members.filter(device => deviceState(device) === "healthy").length; return <tr key={name}>
            <td>{name}</td><td>{ok}/{members.length}</td><td className={ok < members.length ? "is-bad" : ""}>{members.length - ok}</td>
          </tr>; })}</tbody>
        </table>}
      </section>
    </div>}

    {tab === "devices" && <section className="sm-glass sm-devices">
      {loading(devices.value, devices.error) ?? <div className="sm-scroll"><table className="sm-device-table">
        <thead><tr><th>Device</th><th>Connection</th><th>Health</th><th>CPU</th><th>RAM</th><th>Disk</th><th>Temp</th><th>Uptime</th><th>Failures</th><th><span className="sr-only">Open</span></th></tr></thead>
        <tbody>{sorted.map(device => <DeviceRow key={device.id} device={device} onOpen={() => setSelected(device.id)} />)}</tbody>
      </table></div>}
    </section>}

    {tab === "services" && (loading(devices.value, devices.error) ?? <div className="sm-service-groups">{serviceGroups.map(group => <section className="sm-glass sm-service-group" key={group.device.id}>
      <button type="button" className="sm-service-head" onClick={() => setSelected(group.device.id)}>
        <span><strong>{group.device.name}</strong><small>{group.device.category}</small></span>
        <b className={group.running < group.items.length ? "is-bad" : "is-ok"}>{group.running}/{group.items.length}</b>
      </button>
      <ul>{group.items.map(item => <li key={item.name} className={item.running ? "is-ok" : "is-bad"}><i aria-hidden="true" /><span>{item.name}</span><small>{item.running ? "Running" : item.value}</small></li>)}</ul>
    </section>)}</div>)}

    {tab === "applications" && <section className="sm-glass">
      {loading(apps.value, apps.error) ?? <table className="sm-table">
        <thead><tr><th>Application</th><th>Status</th><th>Response</th></tr></thead>
        <tbody>{[...appList].sort((left, right) => Number(left.status === "up") - Number(right.status === "up") || left.name.localeCompare(right.name)).map(app => <tr key={app.id}>
          <td>{app.name}</td><td className={app.status === "up" ? "is-ok" : "is-bad"}>{app.status === "up" ? "Up" : app.status === "down" ? "Down" : app.status}</td><td>{app.response_ms != null ? `${app.response_ms} ms` : "—"}</td>
        </tr>)}</tbody>
      </table>}
    </section>}

    {tab === "alerts" && <section className="sm-glass">
      {loading(alerts.value, alerts.error) ?? <table className="sm-table">
        <thead><tr><th>Device</th><th>Alert</th><th>When</th></tr></thead>
        <tbody>{alerts.value!.data.map(alert => <tr key={alert.id}>
          <td>{alert.device_name}</td><td className={alert.type === "recovery" ? "is-ok" : alert.type === "critical" ? "is-bad" : "is-warn"}>{alert.message}</td><td><time dateTime={alert.timestamp}>{ago(alert.timestamp, now)}</time></td>
        </tr>)}</tbody>
      </table>}
    </section>}

    </div>

    {detail && <DeviceDrawer device={detail} now={now} onClose={() => setSelected(null)} />}
  </div>;
}

/** Tabs whose underline physically slides to the chosen tab on the page's ease-in-out curve. */
function SlidingTabs({ active, counts, onChange }: { active: string; counts: Record<string, number | undefined>; onChange: (key: string) => void }) {
  const nav = useRef<HTMLElement | null>(null);
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const button = nav.current?.querySelector<HTMLElement>(`[data-tab="${active}"]`);
      if (button) setBar(previous => previous && previous.left === button.offsetLeft && previous.width === button.offsetWidth ? previous : { left: button.offsetLeft, width: button.offsetWidth });
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (nav.current) observer?.observe(nav.current);
    return () => observer?.disconnect();
  }, [active, counts]);
  return <nav ref={nav} className="sm-tabs" aria-label="Monitor sections">
    {tabs.map(([key, title]) => <button type="button" key={key} data-tab={key} aria-pressed={active === key} className={active === key ? "active" : ""} onClick={() => onChange(key)}>{title}{counts[key] !== undefined && <span>{counts[key]}</span>}</button>)}
    {bar && <i className="sm-tab-bar" aria-hidden="true" style={{ width: bar.width, transform: `translateX(${bar.left}px)` }} />}
  </nav>;
}

const tabs = [["overview", "Overview"], ["devices", "Devices"], ["services", "Services"], ["applications", "Applications"], ["alerts", "Alerts"]] as const;

type StatIcon = "devices" | "incidents" | "services" | "apps" | "response";

/** Small live glyphs: each moves the way its subject does (a blinking server, a turning gear, a heartbeat, a signal). */
const statIcons: Record<StatIcon, React.ReactNode> = {
  devices: <><rect x="4" y="4" width="16" height="6.5" rx="1.8" /><rect x="4" y="13.5" width="16" height="6.5" rx="1.8" /><circle className="sm-ico-led" cx="7.6" cy="7.25" r="1.05" /><circle className="sm-ico-led is-late" cx="7.6" cy="16.75" r="1.05" /><path d="M11.5 7.25h5M11.5 16.75h5" /></>,
  incidents: <><circle className="sm-ico-ring" cx="12" cy="12" r="8" /><path d="M12 7.6v5.2" /><circle cx="12" cy="16.2" r=".6" className="sm-ico-fill" /></>,
  services: <g className="sm-ico-spin"><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2.6M12 17.9v2.6M3.5 12h2.6M17.9 12h2.6M6 6l1.8 1.8M16.2 16.2L18 18M6 18l1.8-1.8M16.2 7.8L18 6" /></g>,
  apps: <path className="sm-ico-beat" pathLength="100" d="M2.5 12.5h4.2l2-4.5 3.2 9 2.4-6.2 1.6 1.7h5.6" />,
  response: <><path className="sm-ico-bar" d="M6 18v-3" /><path className="sm-ico-bar is-2" d="M10 18v-6" /><path className="sm-ico-bar is-3" d="M14 18V9" /><path className="sm-ico-bar is-4" d="M18 18V6" /></>
};

function Stat({ icon, label, value, tone, onClick }: { icon: StatIcon; label: string; value: string; tone: "ok" | "warn" | "crit"; onClick: () => void }) {
  return <button type="button" className={`sm-stat is-${tone}`} onClick={onClick}>
    <svg className={`sm-stat-icon is-${icon}`} viewBox="0 0 24 24" aria-hidden="true">{statIcons[icon]}</svg>
    <strong>{value}</strong><span>{label}</span>
  </button>;
}

function Meter({ label, value, detail, warn, crit }: { label: string; value: number | null; detail?: string; warn?: number; crit?: number }) {
  return <div className={`sm-meter${meterTone(value, warn, crit)}`}>
    <strong>{value === null ? "—" : `${value}%`}</strong><span>{label}</span>
    {detail && <small>{detail}</small>}
  </div>;
}

/** An address that copies itself on click, with a brief "Copied" confirmation; never opens the row it sits in. */
function CopyText({ text, className = "" }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try { await navigator.clipboard.writeText(text); }
    catch {
      const field = Object.assign(document.createElement("textarea"), { value: text });
      document.body.append(field); field.select(); document.execCommand("copy"); field.remove();
    }
    setCopied(true); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setCopied(false), 1400);
  };
  return <button type="button" className={`sm-copy ${className}${copied ? " is-copied" : ""}`} onClick={copy} aria-label={`Copy ${text}`} title="Copy">
    <span>{text}</span>
    <svg viewBox="0 0 16 16" aria-hidden="true">{copied ? <path d="M3.5 8.5l3 3 6-7" /> : <><rect x="5" y="5" width="8" height="8" rx="1.6" /><path d="M10.5 3.5V3a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v5.5a1 1 0 0 0 1 1h.5" /></>}</svg>
    <em aria-live="polite">{copied ? "Copied" : ""}</em>
  </button>;
}

const connectionLabel: Record<string, string> = { online: "Online", unstable: "Unstable", unreachable: "Unreachable" };

function DeviceRow({ device, onOpen }: { device: Device; onOpen: () => void }) {
  const state = deviceState(device);
  const metrics = state === "down" ? null : device.metrics;
  const failures = device.consecutive_failures ?? 0;
  const usage = (value: number | null, warn = 80, crit = 90) => value === null ? <td className="sm-dash">—</td>
    : <td className={`sm-usage${meterTone(value, warn, crit)}`}><strong>{value}%</strong><i><b style={{ width: `${Math.min(100, value)}%` }} /></i></td>;
  const temperature = pct(metrics?.temperature_c);
  return <tr className={`is-${state}`} onClick={onOpen}>
    <td><strong className="sm-device-name">{device.name}</strong>{device.host ? <CopyText text={device.host} className="sm-device-host" /> : <small className="sm-device-host">{device.category}</small>}</td>
    <td><span className={`sm-conn is-${device.status}`}><i aria-hidden="true" />{connectionLabel[device.status] ?? device.status}</span></td>
    <td><span className={`sm-badge is-${state === "down" ? "critical" : state}`} data-phone={state === "down" ? "Offline" : undefined}>{state === "down" ? "Critical" : stateLabel[state]}</span></td>
    {usage(pct(metrics?.cpu_percent))}{usage(pct(metrics?.ram_percent))}{usage(pct(metrics?.disk_percent))}
    <td className={temperature === null ? "sm-dash" : `sm-temp${meterTone(temperature, 70, 80)}`}>{temperature === null ? "—" : `${temperature}°C`}</td>
    <td className={metrics ? "" : "sm-dash"}>{metrics ? uptime(metrics.uptime_seconds) : "—"}</td>
    <td className={failures ? "sm-fail" : "sm-dim"}>{failures.toLocaleString()}</td>
    <td><button type="button" className="sm-row-open" aria-label={`Open ${device.name}`} onClick={event => { event.stopPropagation(); onOpen(); }}>›</button></td>
  </tr>;
}

const rangeMs: Record<string, number> = { "1h": 3_600_000, "6h": 21_600_000, "24h": 86_400_000, "7d": 604_800_000 };
const chartTime = (value: number, range: string) => new Intl.DateTimeFormat("en-MY", range === "7d"
  ? { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" }
  : { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" }).format(value);

/** Nearest sample to a moment, by binary search over the time-sorted points. */
function nearestIndex(times: number[], target: number) {
  let low = 0, high = times.length - 1;
  while (low < high) { const middle = (low + high) >> 1; if (times[middle] < target) low = middle + 1; else high = middle; }
  return low > 0 && target - times[low - 1] < times[low] - target ? low - 1 : low;
}

type ChartFrame = { start: number; end: number; times: number[] };

/** A history line on a real time axis: gaps stay gaps, and the hovered moment is shared by every chart in the drawer. */
function Spark({ points, frame, pick, max, tone, unit, hover, onHover }: { points: HistoryPoint[]; frame: ChartFrame; pick: (point: HistoryPoint) => number | null; max: number; tone: string; unit: string; hover: number | null; onHover: (index: number | null) => void }) {
  const width = 320, height = 56;
  const [inside, setInside] = useState(false);
  const span = Math.max(1, frame.end - frame.start);
  const x = (time: number) => (time - frame.start) / span * width;
  const y = (value: number) => height - Math.min(Math.max(value, 0), max) / max * height;
  const steps = frame.times.slice(1).map((time, index) => time - frame.times[index]).sort((left, right) => left - right);
  const gap = (steps[steps.length >> 1] ?? 60_000) * 3;
  const segments: string[][] = [];
  let current: string[] = [];
  points.forEach((point, index) => {
    const value = pick(point);
    if (value === null || (index > 0 && frame.times[index] - frame.times[index - 1] > gap)) { if (current.length) segments.push(current); current = []; }
    if (value !== null) current.push(`${x(frame.times[index]).toFixed(1)},${y(value).toFixed(1)}`);
  });
  if (current.length) segments.push(current);
  if (!segments.some(segment => segment.length > 1)) return <div className="sm-spark-empty">No data</div>;
  const hovered = hover !== null ? pick(points[hover]) : null;
  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const target = frame.start + (event.clientX - box.left) / box.width * span;
    onHover(nearestIndex(frame.times, target));
  };
  const left = hover !== null ? x(frame.times[hover]) / width * 100 : 0;
  return <div className="sm-spark-wrap" onPointerMove={move} onPointerDown={move} onPointerEnter={() => setInside(true)} onPointerLeave={() => { setInside(false); onHover(null); }}>
    <svg className={`sm-spark ${tone}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {segments.map((segment, index) => {
        const first = segment[0].split(",")[0], last = segment[segment.length - 1].split(",")[0];
        return <g key={index}><polygon points={`${first},${height} ${segment.join(" ")} ${last},${height}`} className="sm-spark-fill" /><polyline points={segment.join(" ")} className="sm-spark-line" /></g>;
      })}
    </svg>
    {hover !== null && <>
      <i className="sm-spark-cursor" style={{ left: `${left}%` }} />
      {hovered !== null && <i className={`sm-spark-dot ${tone}`} style={{ left: `${left}%`, top: `${y(hovered) / height * 100}%` }} />}
      {inside && <span className={`sm-spark-tip${left > 55 ? " is-left" : ""}`} style={{ left: `${left}%` }}><b>{hovered === null ? "No data" : `${Math.round(hovered * 10) / 10}${unit}`}</b>{chartTime(frame.times[hover], points.length && frame.end - frame.start > 86_400_000 * 2 ? "7d" : "1h")}</span>}
    </>}
  </div>;
}

function DeviceDrawer({ device, now, onClose }: { device: Device; now: number; onClose: () => void }) {
  const [range, setRange] = useState("24h");
  const [history, setHistory] = useState<HistoryPoint[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const historyCache = useRef(new Map<string, HistoryPoint[]>());
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const state = deviceState(device);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    closeButton.current?.focus();
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") closeRef.current(); };
    window.addEventListener("keydown", close);
    const returnTo = opener.current;
    return () => { window.removeEventListener("keydown", close); (returnTo as HTMLElement | null)?.focus?.(); };
  }, []);
  useEffect(() => {
    let alive = true;
    const key = `${device.id}:${range}`;
    setHover(null); setHistoryError(false);
    const cached = historyCache.current.get(key);
    if (cached) { setHistory(cached); return; }
    setHistoryLoading(true);
    api<Envelope<{ data: HistoryPoint[] }>>(`/api/staff/system-monitor/devices/${encodeURIComponent(device.id)}/history?range=${range}`)
      .then(result => {
        if (!alive) return;
        const all = [...(result.data.data ?? [])].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
        const step = Math.max(1, Math.ceil(all.length / 360));
        const sampled = all.filter((_, index) => index % step === 0);
        historyCache.current.set(key, sampled); setHistory(sampled);
      })
      .catch(() => { if (alive) setHistoryError(true); })
      .finally(() => { if (alive) setHistoryLoading(false); });
    return () => { alive = false; };
  }, [device.id, range]);
  const metrics = device.metrics;
  const services = Object.entries(metrics?.services ?? {}).sort(([, left], [, right]) => Number(left === "active") - Number(right === "active"));
  const issues = (device.issues ?? []).map(issue => typeof issue === "string" ? issue : issue.message ?? "").filter(Boolean);
  const frame: ChartFrame | null = history ? { start: now - rangeMs[range], end: now, times: history.map(point => Date.parse(point.timestamp)) } : null;
  const charts = [
    { label: "CPU", pick: (point: HistoryPoint) => point.cpu_percent, max: 100, unit: "%", tone: "is-cpu" },
    { label: "RAM", pick: (point: HistoryPoint) => point.ram_percent, max: 100, unit: "%", tone: "is-ram" },
    { label: "Temp", pick: (point: HistoryPoint) => point.temperature_c, max: 90, unit: "°C", tone: "is-temp" }
  ];
  const peak = (pick: (point: HistoryPoint) => number | null) => { const value = history?.map(pick).filter((item): item is number => typeof item === "number"); return value?.length ? Math.round(Math.max(...value)) : null; };
  return createPortal(<div className="sm-drawer-backdrop" onClick={onClose}>
    <aside className="sm-drawer" role="dialog" aria-modal="true" aria-labelledby="sm-drawer-title" onClick={event => event.stopPropagation()}>
      <header>
        <div><span className="sm-device-cat">{device.category}</span><h2 id="sm-drawer-title">{device.name}</h2><span className={`sm-state is-${state}`}><i aria-hidden="true" />{stateLabel[state]}</span></div>
        <button ref={closeButton} type="button" className="sm-drawer-close" onClick={onClose} aria-label="Close device details">×</button>
      </header>
      {issues.length > 0 && <ul className="sm-issues">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
      {state !== "down" && metrics && <div className="sm-meters sm-meters-large">
        <Meter label="CPU" value={pct(metrics.cpu_percent)} />
        <Meter label="RAM" value={pct(metrics.ram_percent)} detail={metrics.ram_used_mb && metrics.ram_total_mb ? `${(metrics.ram_used_mb / 1024).toFixed(1)} of ${(metrics.ram_total_mb / 1024).toFixed(1)} GB` : undefined} />
        <Meter label="Disk" value={pct(metrics.disk_percent)} detail={metrics.disk_free_gb != null ? `${metrics.disk_free_gb.toFixed(1)} GB free` : undefined} />
      </div>}
      <section className="sm-history">
        <div className="sm-history-head"><h3>History</h3><div className="sm-range" role="group" aria-label="History range">{["1h", "6h", "24h", "7d"].map(value => <button type="button" key={value} aria-pressed={range === value} onClick={() => setRange(value)}>{value}</button>)}</div></div>
        {historyError ? <p className="sm-muted">Unavailable</p> : !history || !frame ? <p className="sm-muted">Loading…</p> : <div className={`sm-charts${historyLoading ? " is-loading" : ""}`}>
          {charts.map(chart => {
            const shown = hover !== null ? chart.pick(history[hover]) : null;
            return <div className="sm-spark-row" key={chart.label}><span>{chart.label} <b>{hover !== null ? shown === null ? "—" : `${Math.round(shown)}${chart.unit}` : (() => { const top = peak(chart.pick); return top === null ? "—" : `max ${top}${chart.unit}`; })()}</b></span>
              <Spark points={history} frame={frame} pick={chart.pick} max={chart.max} tone={chart.tone} unit={chart.unit} hover={hover} onHover={setHover} /></div>;
          })}
          <div className="sm-chart-axis"><span>{chartTime(frame.start, range)}</span><span>Now</span></div>
        </div>}
      </section>
      {services.length > 0 && <section className="sm-services"><h3>Services</h3><ul>{services.map(([name, value]) => <li key={name} className={value === "active" ? "is-active" : "is-stopped"}><i aria-hidden="true" />{name.replace(/\.service$/, "")}<small>{value === "active" ? "Running" : value}</small></li>)}</ul></section>}
      <dl className="sm-facts">
        <div><dt>Address</dt><dd className="sm-mono">{device.host ? <CopyText text={device.host} /> : "—"}</dd></div>
        <div><dt>Hostname</dt><dd className="sm-mono">{metrics?.hostname ?? "—"}</dd></div>
        <div><dt>Uptime</dt><dd>{uptime(metrics?.uptime_seconds)}</dd></div>
        <div><dt>Last seen</dt><dd>{ago(device.last_successful_at, now)}</dd></div>
      </dl>
    </aside>
  </div>, document.body);
}
