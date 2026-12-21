import { Router } from "express";

/**
 * Read-only bridge to the DTU System Monitor (Uptime Kuma + agentless SSH collector).
 * Staff browsers only ever talk to this server; the monitor's address stays configurable here.
 */
export const systemMonitorUrl = (process.env.SYSTEM_MONITOR_URL || "https://system-monitor.sugidigital.org").replace(/\/+$/, "");

const freshForMs = 5_000;
const historyFreshForMs = 60_000;
const ranges = new Set(["1h", "6h", "24h", "7d"]);

type Cached = { data: unknown; fetchedAt: number };
const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<Cached>>();

export type MonitorFetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
let fetcher: MonitorFetch = (url, init) => fetch(url, init);
/** Tests swap the network for a stub. */
export function setSystemMonitorFetch(next: MonitorFetch | null) { fetcher = next ?? ((url, init) => fetch(url, init)); cache.clear(); inFlight.clear(); }

async function load(path: string, freshFor: number, timeoutMs: number) {
  const cached = cache.get(path);
  if (cached && Date.now() - cached.fetchedAt < freshFor) return { ...cached, stale: false };
  let pending = inFlight.get(path);
  if (!pending) {
    pending = (async () => {
      const response = await fetcher(`${systemMonitorUrl}/api${path}`, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`System monitor answered ${response.status}`);
      const entry = { data: await response.json(), fetchedAt: Date.now() };
      cache.set(path, entry);
      return entry;
    })().finally(() => inFlight.delete(path));
    inFlight.set(path, pending);
  }
  try {
    return { ...(await pending), stale: false };
  } catch (error) {
    // Keep showing the last good readings, clearly marked, rather than an empty screen.
    if (cached) return { ...cached, stale: true };
    throw error;
  }
}

function trimNotifications(data: unknown) {
  return Array.isArray(data) ? data.slice(0, 60) : [];
}

export const systemMonitorRouter = Router();

const send = (path: string, options: { freshFor?: number; timeoutMs?: number; shape?: (data: unknown) => unknown } = {}) =>
  async (_req: unknown, res: import("express").Response) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const result = await load(path, options.freshFor ?? freshForMs, options.timeoutMs ?? 12_000);
      res.json({ data: options.shape ? options.shape(result.data) : result.data, fetchedAt: new Date(result.fetchedAt).toISOString(), stale: result.stale });
    } catch {
      res.status(502).json({ error: "The system monitor could not be reached. Check that it is running and that this server can reach it." });
    }
  };

systemMonitorRouter.get("/summary", send("/summary"));
systemMonitorRouter.get("/devices", send("/devices"));
systemMonitorRouter.get("/incidents", send("/incidents"));
systemMonitorRouter.get("/applications", send("/applications", { freshFor: 15_000, timeoutMs: 25_000 }));
systemMonitorRouter.get("/notifications", send("/notifications", { freshFor: 15_000, shape: trimNotifications }));
systemMonitorRouter.get("/devices/:id/history", (req, res) => {
  const id = String(req.params.id);
  const range = typeof req.query.range === "string" && ranges.has(req.query.range) ? req.query.range : "24h";
  if (!/^[a-z0-9_-]{1,64}$/i.test(id)) return void res.status(400).json({ error: "Unknown device" });
  return send(`/devices/${encodeURIComponent(id)}/history?range=${range}`, { freshFor: historyFreshForMs, timeoutMs: 20_000 })(req, res);
});
