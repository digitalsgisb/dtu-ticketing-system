import express from "express";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { setSystemMonitorFetch, systemMonitorRouter } from "../server/systemMonitor.js";
import { deviceState } from "../src/pages/SystemMonitor";

const app = express().use("/monitor", systemMonitorRouter);
const reply = (body: unknown, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 503, json: async () => body });
afterEach(() => { setSystemMonitorFetch(null); vi.useRealTimers(); });

it("passes monitor readings through without caching in the browser", async () => {
  const fetcher = vi.fn(() => reply({ total: 17, healthy: 12 }));
  setSystemMonitorFetch(fetcher);
  const response = await request(app).get("/monitor/summary");
  expect(response.status).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  expect(response.body).toMatchObject({ data: { total: 17, healthy: 12 }, stale: false });
  expect(fetcher.mock.calls[0][0]).toMatch(/\/api\/summary$/);
});

it("keeps showing the last good readings, marked stale, when the monitor stops answering", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  let up = true;
  setSystemMonitorFetch(() => up ? reply([{ id: "abb2" }]) : Promise.reject(new Error("offline")));
  expect((await request(app).get("/monitor/devices")).body.stale).toBe(false);
  up = false;
  vi.setSystemTime(Date.now() + 60_000);
  const response = await request(app).get("/monitor/devices");
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ data: [{ id: "abb2" }], stale: true });
});

it("explains the problem when the monitor has never answered, and rejects unknown device ids", async () => {
  setSystemMonitorFetch(() => reply({}, false));
  const response = await request(app).get("/monitor/incidents");
  expect(response.status).toBe(502);
  expect(response.body.error).toContain("could not be reached");
  expect((await request(app).get("/monitor/devices/..%2Fsecret/history")).status).toBe(400);
});

it("trims alerts to the newest sixty", async () => {
  setSystemMonitorFetch(() => reply(Array.from({ length: 500 }, (_, index) => ({ id: String(index) }))));
  expect((await request(app).get("/monitor/notifications")).body.data).toHaveLength(60);
});

it("ranks a device by what an engineer should act on first", () => {
  expect(deviceState({ status: "unreachable", health: "critical" })).toBe("down");
  expect(deviceState({ status: "online", health: "critical" })).toBe("critical");
  expect(deviceState({ status: "online", health: "healthy", metrics_stale: true })).toBe("warning");
  expect(deviceState({ status: "online", health: "healthy" })).toBe("healthy");
});
