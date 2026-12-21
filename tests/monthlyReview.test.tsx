// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MonthlyReviewPage, type Item } from "../src/pages/MonthlyReview";
import { api } from "../src/api";
import { GroupEditorHost } from "../src/components/ProjectGroups";
import { resetGroupEditing } from "../src/groupEditing";
import { isoWeek, progressRows, roadmapBands, toDay, weekRange, type RoadmapItem } from "../src/pages/review/model";

vi.mock("../src/auth", () => ({ useAuth: () => ({ user: { id: 1, role: "admin" } }) }));
vi.mock("../src/api", async original => ({ ...await original<typeof import("../src/api")>(), api: vi.fn() }));
const base = { department_name: "DTU", reporting_category: "Software", created_at: "2026-09-01" };
const projects: Item[] = [
  { ...base, id: 1, name: "Hayari Hattoo", group_id: 10, progress: 60, baseline_progress: 40, month_updates: 2, status: "in_progress", next_action: "Train the second team", owner_name: "Aina" },
  { ...base, id: 2, name: "Red Tag", group_id: 10, progress: 80, baseline_progress: 70, month_updates: 1, status: "on_hold", owner_name: "Farid" },
  { ...base, id: 3, name: "Energy dashboard", progress: 100, baseline_progress: 100, month_updates: 0, status: "complete_monitoring" },
  { ...base, id: 4, name: "Old idea", progress: 0, status: "cancelled" },
  { ...base, id: 5, name: "New portal", progress: 10, is_new: 1, month_updates: 1, status: "in_progress" }
];
const live: Item[] = [
  { ...projects[0], start_date: "2026-11-02", due_date: "2027-01-29" },
  { ...projects[1] },
  { ...projects[2] },
  { ...base, id: 6, name: "Future portal", progress: 0, status: "planned", start_date: "2027-01-04", due_date: "2027-02-12" },
  { ...projects[4] }
];
const groups = [{ id: 10, name: "Safety Digital", summary: "", project_ids: [1, 2] }];
const roadmap: RoadmapItem[] = [
  { id: 1, title: "Integrate System Monitor", note: "", start_date: "2026-12-07", end_date: "2027-01-15", state: "planned", project_id: null, group_id: null },
  { id: 2, title: "Red Tag go-live", note: "With the safety team", start_date: "2027-01-20", end_date: null, state: "planned", project_id: 2, group_id: null }
];
const report = () => structuredClone({ month: "2026-12", projects, currentProjects: live.filter(item => ["in_progress", "on_hold", "complete_monitoring"].includes(item.status!)), portfolio: live, plans: [], requests: [], requestPortfolio: [], groups, roadmap });
const detail = { project: { id: 1, name: "Hayari Hattoo", project_no: "PRJ-1", status: "in_progress", progress: 60, owner_name: "Aina", department_name: "DTU", group_name: "Safety Digital" },
  updates: [{ id: 9, body: "Second team now using it", next_action: "Train the third team", progress: 60, status: "in_progress", created_at: "2026-12-10 02:00:00", images: [{ id: 33 }] },
    { id: 8, body: "Pilot finished", progress: 40, status: "in_progress", created_at: "2026-11-20 02:00:00", images: [] }] };
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  vi.mocked(api).mockReset().mockImplementation(async (url: string) => url.startsWith("/api/staff/projects/") ? { ...structuredClone(detail), project: { ...detail.project, id: Number(url.split("/").pop()) } } : report());
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); resetGroupEditing(); }); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function render(view = "progress") {
  await act(async () => root.render(<MemoryRouter initialEntries={[`/monthly-review?month=2026-12&view=${view}`]}><MonthlyReviewPage /><GroupEditorHost /></MemoryRouter>));
  await flush();
}
const button = (text: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text || item.getAttribute("aria-label") === text);
async function click(text: string, scope: ParentNode = document) { const target = button(text, scope); expect(target, text).toBeTruthy(); await act(async () => target!.click()); await flush(); }
const type = (input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => act(async () => {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});

it("shows only the four review tabs and sends old links to the tab that holds their content", async () => {
  await render("plans");
  expect([...host.querySelectorAll(".rv-tabs button")].map(tab => tab.firstChild?.textContent)).toEqual(["Progress", "Working on now", "Roadmap", "Requests"]);
  expect(host.querySelector(".rv-tabs .is-active")?.textContent).toContain("Roadmap");
  expect(host.textContent).not.toContain("All categories");
});

it("lists portfolios first with their average, opens them into projects, and leaves cancelled work out", async () => {
  await render();
  const rows = () => [...host.querySelectorAll(".rv-table tbody .rv-row")].map(row => row.querySelector("th")?.textContent);
  expect(rows()[0]).toContain("Safety Digital");
  expect(host.textContent).not.toContain("Old idea");
  const portfolio = host.querySelector(".rv-row.is-portfolio")!;
  expect(portfolio.textContent).toContain("70%");
  expect(portfolio.textContent).toContain("+15");
  await click("Safety Digital");
  expect(rows().slice(1, 3).map(name => name?.replace("New", ""))).toEqual(["Red Tag", "Hayari Hattoo"]);
  expect(host.textContent).toContain("Train the second team");
});

it("filters to projects updated this month, new projects included", async () => {
  await render();
  const filter = [...host.querySelectorAll<HTMLInputElement>(".rv-switch input")][0];
  await act(async () => filter.click());
  expect(host.textContent).toContain("New portal");
  expect(host.textContent).not.toContain("Energy dashboard");
});

it("opens a project's updates this month in a side panel and steps to the next project", async () => {
  await render();
  await click("Energy dashboard");
  const panel = document.querySelector(".rv-panel")!;
  expect(panel).not.toBeNull();
  expect(panel.textContent).toContain("Second team now using it");
  expect(panel.textContent).toContain("1 update this month");
  expect(panel.textContent).not.toContain("Pilot finished");
  expect(panel.querySelector('img[src="/api/staff/projects/progress-images/33"]')).not.toBeNull();
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" })));
  await flush();
  expect(vi.mocked(api).mock.calls.filter(([url]) => String(url).startsWith("/api/staff/projects/")).map(([url]) => url)).toEqual(["/api/staff/projects/3", "/api/staff/projects/5"]);
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(document.querySelector(".rv-panel")).toBeNull();
});

it("shows only work in progress or on hold, on hold first, with monitoring folded away", async () => {
  await render("now");
  const names = () => [...host.querySelectorAll(".rv-work h3")].map(title => title.textContent);
  expect(names()).toEqual(["Red Tag", "Hayari Hattoo", "New portal"]);
  expect(host.querySelector(".rv-tabs .is-active span")?.textContent).toBe("3");
  await click("1 in monitoring");
  expect(names()).toContain("Energy dashboard");
});

it("places roadmap items and dated projects in portfolio bands", async () => {
  await render("roadmap");
  const bands = [...host.querySelectorAll(".rv-gantt-band")].map(band => [band.querySelector(".rv-gantt-band-title")?.textContent, [...band.querySelectorAll(".rv-gantt-title")].map(title => title.textContent)]);
  expect(bands).toEqual([["Safety Digital", ["Hayari Hattoo", "Red Tag go-live"]], ["Individual projects", ["Future portal"]], ["Other plans", ["Integrate System Monitor"]]]);
  expect(host.querySelector(".rv-milestone")?.getAttribute("aria-label")).toContain("Red Tag go-live");
  expect(host.querySelector(".rv-gantt-bar.is-project")).not.toBeNull();
  expect(host.textContent).toContain("1 project in progress or planned has no start or due date");
});

it("adds a roadmap item at once and takes it back with an edit option when the server refuses", async () => {
  let refuse = true;
  vi.mocked(api).mockImplementation(async (url: string, options?: RequestInit) => {
    if (url === "/api/staff/monthly-review/roadmap" && options?.method === "POST") {
      if (refuse) throw new Error("Server unavailable");
      return { id: 50, ...JSON.parse(String(options.body)), start_date: "2026-12-14", end_date: "2026-12-31", note: "", state: "planned", project_id: null, group_id: null, title: "Launch day" };
    }
    return report();
  });
  await render("roadmap");
  await act(async () => host.querySelector<HTMLInputElement>(".rv-switch input")!.click());
  await click("Add item");
  const dialog = document.querySelector<HTMLElement>(".rv-editor")!;
  await type(dialog.querySelector("input")!, "Launch day");
  await type(dialog.querySelectorAll<HTMLInputElement>("input[type=date]")[0], "2026-12-14");
  await type(dialog.querySelectorAll<HTMLInputElement>("input[type=date]")[1], "2026-12-31");
  let resolve!: () => void;
  const gate = new Promise<void>(done => { resolve = done; });
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (url, options) => { if (options?.method === "POST") await gate; return original(url, options); });
  await act(async () => button("Add to roadmap")!.click());
  expect([...host.querySelectorAll(".rv-gantt-title")].map(title => title.textContent)).toContain("Launch day");
  expect(host.querySelector(".rv-gantt-row.is-pending")).not.toBeNull();
  await act(async () => { resolve(); await gate; });
  await flush();
  expect([...host.querySelectorAll(".rv-gantt-title")].map(title => title.textContent)).not.toContain("Launch day");
  expect(document.querySelector(".pg-toast")?.textContent).toContain("Launch day was not added");
  refuse = false;
  await click("Edit again");
  await click("Add to roadmap");
  expect(host.querySelector(".rv-gantt-row.is-pending")).toBeNull();
  expect([...host.querySelectorAll(".rv-gantt-title")].map(title => title.textContent)).toContain("Launch day");
});

it("builds week columns from the start of last month to the end of the month after next", () => {
  const range = weekRange("2026-12");
  expect(new Date(range.start * 86_400_000).toISOString().slice(0, 10)).toBe("2026-10-26");
  expect(new Date(range.end * 86_400_000).toISOString().slice(0, 10)).toBe("2027-02-28");
  expect(range.weeks).toHaveLength(18);
  expect(isoWeek(toDay("2026-12-28"))).toBe(53);
  expect(isoWeek(toDay("2027-01-04"))).toBe(1);
});

it("averages a portfolio's change over the projects that have a baseline", () => {
  const { portfolios, singles } = progressRows(projects.filter(item => item.status !== "cancelled"), groups);
  expect(portfolios[0]).toMatchObject({ name: "Safety Digital", progress: 70, change: 15, updates: 3 });
  expect(singles.map(row => row.name)).toEqual(["Energy dashboard", "New portal"]);
  expect(roadmapBands([], live, groups).undated).toBe(1);
});
