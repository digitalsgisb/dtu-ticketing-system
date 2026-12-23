// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MonthlyReviewPage, type Item } from "../src/pages/MonthlyReview";
import { api } from "../src/api";
import { GroupEditorHost } from "../src/components/ProjectGroups";
import { resetGroupEditing } from "../src/groupEditing";
import { dateRange, fromDay, portfolioPlan, monthWeek, monthWeeks, monthsOver, progressRows, projectPhases, roadmapBands, toDay, weekRange, type RoadmapItem } from "../src/pages/review/model";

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

it("shows the six review tabs and sends old links to the tab that holds their content", async () => {
  await render("plans");
  expect([...host.querySelectorAll(".rv-tabs button")].map(tab => tab.firstChild?.textContent)).toEqual(["Digital Tree", "Progress", "Working on now", "Roadmap", "Needs attention", "Requests"]);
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

it("puts work under its department in the chart's order, with unplaced work last", async () => {
  const department = (id: number, code: string, name: string) => ({ id, code, name, tier: 1, subtitle: "", champion_name: null, champion_photo: null });
  vi.mocked(api).mockImplementation(async () => ({ ...report(), adoption: [], departments: [department(1, "HR", "Human Resource"), department(2, "PROD1", "Roll Making"), department(3, "SHE", "SHE")],
    projectDepartments: [{ project_id: 1, department_id: 2, used_by: [3] }, { project_id: 2, department_id: 1, used_by: [] }] }));
  await render("now");
  expect([...host.querySelectorAll(".rv-work-departments > section")].map(section => [section.querySelector("h2")!.textContent, [...section.querySelectorAll("h3")].map(title => title.textContent)])).toEqual([
    ["Roll Making1", ["Hayari Hattoo"]], ["HR1", ["Red Tag"]], ["No department1", ["New portal"]]]);
});

it("places roadmap items and dated projects in portfolio bands", async () => {
  await render("roadmap");
  const bands = [...host.querySelectorAll(".rv-gantt-band")].map(band => [(band.querySelector(".rv-fold > span") ?? band.querySelector(".rv-gantt-band-title"))?.firstChild?.textContent, [...band.querySelectorAll(".rv-gantt-title")].map(title => title.textContent)]);
  expect(bands).toEqual([["Safety Digital", ["Hayari Hattoo", "Red Tag go-live"]], ["Individual projects", ["Future portal"]], ["Other plans", ["Integrate System Monitor"]]]);
  expect(host.querySelector(".rv-milestone")?.getAttribute("aria-label")).toContain("Red Tag go-live");
  expect(host.querySelector(".rv-gantt-bar.is-project")).not.toBeNull();
  expect(host.textContent).toContain("3 projects need a start or end date");
});

it("shows a project's status and latest update while its bar is pointed at", async () => {
  vi.mocked(api).mockImplementation(async () => ({ ...report(), portfolio: live.map(project => project.id === 1 ? { ...project, current_update: "Third team is trained" } : project) }));
  await render("roadmap");
  const bar = host.querySelector<HTMLElement>('.rv-gantt-bar[aria-label^="Hayari Hattoo"]')!;
  expect(bar.getAttribute("aria-label")).toContain("In progress");
  await act(async () => { bar.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  expect(host.querySelector(".rv-tip")!.textContent).toMatch(/Hayari Hattoo.*In progress.*Third team is trained/);
  await act(async () => { bar.closest(".rv-gantt-row")!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })); });
  expect(host.querySelector(".rv-tip")).toBeNull();
});

it("leaves out projects that ended before the weeks shown, and counts them", async () => {
  const old = { ...base, id: 40, name: "Long finished", status: "completed", start_date: "2025-07-01", due_date: "2026-06-30" };
  vi.mocked(api).mockImplementation(async () => ({ ...report(), portfolio: [...live, old] }));
  await render("roadmap");
  expect([...host.querySelectorAll(".rv-gantt-title")].map(title => title.textContent)).not.toContain("Long finished");
  expect(host.textContent).toContain("1 item is outside these weeks");
  expect(dateRange(toDay("2025-07-01"), toDay("2026-06-30"))).toMatch(/2025 – .*2026$/);
  expect(dateRange(toDay("2026-11-11"), toDay("2026-11-30"))).not.toContain("2026");
});

it("shows finished and on-hold projects on the roadmap too, but not cancelled ones", () => {
  const dates = { start_date: "2026-11-02", due_date: "2026-11-20" };
  const all = ["planned", "in_progress", "on_hold", "completed", "complete_monitoring", "prototype", "cancelled"].map((status, index) => ({ ...base, id: 20 + index, name: status, status, ...dates }));
  const { bands, undated } = roadmapBands([], [...all, { ...base, id: 30, name: "Backwards", status: "planned", start_date: "2026-11-20", due_date: "2026-11-02" }], []);
  expect(bands.flatMap(band => band.bars.map(bar => bar.title)).sort()).toEqual(["complete_monitoring", "completed", "in_progress", "on_hold", "planned", "prototype"]);
  expect(undated).toBe(1);
});

it("fills in many project dates at once, and puts them back when the server refuses", async () => {
  let refuse = true;
  vi.mocked(api).mockImplementation(async (url: string, options?: RequestInit) => { if (options?.method === "PUT") { if (refuse) throw new Error("Server unavailable"); return { ok: true }; } return report(); });
  await render("roadmap");
  const titles = () => [...host.querySelectorAll(".rv-gantt-title")].map(title => title.textContent);
  const field = (label: string) => document.querySelector<HTMLInputElement>(`.rv-dates [aria-label="${label}"]`)!;
  await click("Add dates");
  await type(field("Start of Red Tag"), "2026-12-20"); await type(field("End of Red Tag"), "2026-12-01");
  expect(document.querySelector(".rv-dates [role=alert]")).not.toBeNull(); expect(button("Save 1 change")!.disabled).toBe(true);
  await type(field("End of Red Tag"), "2026-12-31"); await type(field("Start of New portal"), "2026-12-01");
  await click("Save 2 changes");
  expect(titles()).not.toContain("Red Tag"); expect(document.querySelector(".pg-toast")?.textContent).toContain("The dates were not saved");
  refuse = false;
  await click("Edit again"); expect(field("Start of Red Tag").value).toBe("2026-12-20");
  await click("Save 2 changes"); expect(titles()).toContain("Red Tag");
  const sent = vi.mocked(api).mock.calls.filter(([, options]) => options?.method === "PUT").at(-1)!;
  expect(JSON.parse(String(sent[1]!.body)).dates).toEqual(expect.arrayContaining([{ projectId: 2, startDate: "2026-12-20", dueDate: "2026-12-31", actualStart: null, actualEnd: null }, { projectId: 5, startDate: "2026-12-01", dueDate: null, actualStart: null, actualEnd: null }]));
});

it("draws each project's plan over its actual dates, with work under way running up to today", () => {
  const dates = { start_date: "2026-11-02", due_date: "2026-11-20", actual_start: "2026-11-09" }, today = toDay("2026-12-10");
  const span = (from: string, to: string) => ({ start: toDay(from), end: toDay(to) });
  const project = (id: number, status: string, more = {}) => ({ ...base, id, name: status, status, ...dates, ...more });
  const { bands } = roadmapBands([], [project(50, "in_progress"), project(51, "completed", { actual_end: "2026-11-27" }), project(52, "completed"), project(53, "on_hold", { start_date: null, due_date: null })], [], today);
  const bar = (id: number) => bands[0].bars.find(entry => entry.project?.id === id)!;
  expect(bar(50)).toMatchObject({ planned: span("2026-11-02", "2026-11-20"), actual: span("2026-11-09", "2026-12-10"), ...span("2026-11-02", "2026-12-10") });
  expect(bar(51).actual).toEqual(span("2026-11-09", "2026-11-27"));
  expect(bar(52).actual).toBeUndefined();
  expect(bar(53).planned).toBeUndefined(); expect(bar(53).actual).toEqual(span("2026-11-09", "2026-12-10"));
});

it("estimates a portfolio's phases from its projects, with two weeks for handover, around any saved dates", () => {
  const group = { ...groups[0], phase1_date: null, phase2_date: null, phase3_date: null };
  const plan = (saved: object = {}, start = "2026-09-01", end = "2026-12-23") => portfolioPlan({ ...group, ...saved }, [{ ...base, id: 60, group_id: group.id, status: "completed", start_date: start, due_date: end }]).phases.map(phase => `${fromDay(phase.start)} ${fromDay(phase.end)}`);
  expect(plan()).toEqual(["2026-09-01 2026-09-20", "2026-09-21 2026-11-09", "2026-11-10 2026-12-09", "2026-12-10 2026-12-23"]);
  expect(plan({ phase3_date: "2026-12-23" }).at(-1)).toBe("2026-12-23 2027-01-05");
  expect(plan({ phase2_date: "2026-09-10" }).slice(0, 3)).toEqual(["2026-09-01 2026-09-09", "2026-09-10 2026-09-10", "2026-09-10 2026-12-09"]);
  expect(plan({}, "2026-12-07", "2026-12-14").at(-1)).toBe("2026-12-13 2026-12-14");
  expect(portfolioPlan(group, []).phases).toEqual([]);
  // Its own start wins over its first project's, and both dates are enough without any dated project.
  expect(plan({ start_date: "2026-08-03" })[0]).toMatch(/^2026-08-03 /);
  expect(portfolioPlan({ ...group, start_date: "2026-08-03", due_date: "2026-12-13" }, []).span).toEqual({ start: toDay("2026-08-03"), end: toDay("2026-12-13") });
  expect(portfolioPlan({ ...group, start_date: "2026-08-03" }, []).span).toBeUndefined();
  // A due date ends the portfolio, whether its projects finish before or after it.
  expect(plan({ due_date: "2027-01-31" }).at(-1)).toBe("2027-01-18 2027-01-31");
  expect(plan({ due_date: "2026-12-13" }).at(-1)).toBe("2026-11-30 2026-12-13");
  expect(portfolioPlan({ ...group, due_date: "2026-12-13" }, [{ ...base, id: 60, group_id: group.id, status: "completed", start_date: "2026-09-01", due_date: "2026-12-23" }]).over).toBe(10);
});

it("sets a portfolio's due date, moves its estimated phases and saves only what changed", async () => {
  vi.mocked(api).mockImplementation(async (_url: string, options?: RequestInit) => options?.method === "PUT" ? { ok: true } : report());
  await render("roadmap"); await click("Add dates");
  const field = (label: string) => document.querySelector<HTMLInputElement>(`.rv-dates [aria-label="${label} of Safety Digital"]`)!;
  expect(field("Due date").value).toBe("");
  await type(field("Due date"), "2020-01-01");
  expect(document.querySelector(".rv-dates [role=alert]")?.textContent).toContain("before the portfolio starts"); expect(button("Save 1 change")!.disabled).toBe(true);
  await type(field("Due date"), "2027-03-31"); expect(field("Start of phase 4").value).toBe("2027-03-18");
  await click("Save 1 change");
  const sent = vi.mocked(api).mock.calls.filter(([, options]) => options?.method === "PUT").at(-1)!;
  expect(JSON.parse(String(sent[1]!.body))).toEqual({ dates: [], phases: [{ groupId: groups[0].id, dates: [null, null, null], dueDate: "2027-03-31" }], projectPhases: [] });
  expect(host.querySelector(".rv-portfolio-bar")!.getAttribute("aria-label")).toMatch(/phase 4 Handover 18 Mar . 31 Mar/);
});

it("counts weeks inside the month holding most of their days", () => {
  expect(["2026-11-01", "2026-11-02", "2026-11-30", "2026-12-23", "2026-12-28", "2027-01-03", "2027-01-04", "2027-01-31", "2027-02-28"].map(day => monthWeek(toDay(day)))).toEqual(["Oct W5", "Nov W1", "Dec W1", "Dec W4", "Dec W5", "Dec W5", "Jan W1", "Jan W4", "Feb W4"]);
  expect(monthsOver(weekRange("2026-12").weeks).map(entry => [entry.label, entry.weeks])).toEqual([["Oct", 1], ["November 2026", 4], ["December 2026", 5], ["January 2027", 4], ["February 2027", 4]]);
  const weeks = (start: string, end: string) => monthWeeks({ start: toDay(start), end: toDay(end) });
  expect(weeks("2027-01-04", "2027-02-15")).toBe("Jan W1 – Feb W3"); expect(weeks("2026-12-01", "2027-01-15")).toBe("Dec W1 2026 – Jan W2 2027");
  expect(weeks("2027-01-04", "2027-01-08")).toBe("Jan W1");
});

it("estimates a single project's phases inside its plan, around any saved dates", () => {
  const single = { ...base, id: 70, group_id: null, status: "in_progress", start_date: "2026-12-01", due_date: "2027-01-15" };
  const plan = (saved: object = {}) => projectPhases({ ...single, ...saved })?.map(phase => `${fromDay(phase.start)} ${fromDay(phase.end)}`);
  expect(plan()).toEqual(["2026-12-01 2026-12-06", "2026-12-07 2026-12-22", "2026-12-23 2027-01-01", "2027-01-02 2027-01-15"]);
  expect(plan({ phase2_date: "2026-12-28" })?.[2]).toBe("2026-12-28 2027-01-01");
  expect(plan({ start_date: null })).toBeUndefined();
  const bars = roadmapBands([], [single, { ...single, id: 71, group_id: groups[0].id }], [groups[0]]).bands.flatMap(band => band.bars);
  expect(bars.map(bar => [bar.project!.id, bar.phases?.length])).toEqual([[71, undefined], [70, 4]]);
});

it("saves a single project's phase and keeps the others estimated", async () => {
  const single = { ...base, id: 70, name: "Camera OCR", group_id: null, status: "in_progress", start_date: "2026-12-01", due_date: "2027-01-15" };
  vi.mocked(api).mockImplementation(async (_url: string, options?: RequestInit) => { const data = report(); return options?.method === "PUT" ? { ok: true } : { ...data, portfolio: [...data.portfolio, single] }; });
  await render("roadmap"); await click("Add dates");
  const field = (label: string) => document.querySelector<HTMLInputElement>(`.rv-dates [aria-label="${label} of Camera OCR"]`)!;
  expect(field("Start of phase 4").value).toBe("2027-01-02");
  await type(field("End"), "2027-01-31"); expect(field("Start of phase 4").value).toBe("2027-01-18");
  await type(field("Start of phase 3"), "2027-03-01"); expect(document.querySelector(".rv-dates [role=alert]")?.textContent).toContain("between the planned start and end");
  await type(field("Start of phase 3"), "2027-01-04"); await click("Save 2 changes");
  const sent = JSON.parse(String(vi.mocked(api).mock.calls.filter(([, options]) => options?.method === "PUT").at(-1)![1]!.body));
  expect(sent.projectPhases).toEqual([{ projectId: 70, dates: [null, "2027-01-04", null] }]); expect(sent.dates).toHaveLength(1);
});

it("shows a portfolio's completion and phases in weeks when its bar is clicked", async () => {
  // The newest update speaks for the portfolio, with the photos sent along with it.
  const news = (update: string, date: string) => ({ current_update: update, progress_updated_at: date, photos: [{ id: 7, created_at: date, body: "Third team is trained" }, { id: 8, created_at: date, body: "Something older" }] });
  vi.mocked(api).mockImplementation(async () => { const data = report(), group = data.groups[0].id; let index = 0; return { ...data, portfolio: data.portfolio.map((project: any) => project.group_id !== group ? project : { ...project, ...(index++ ? news("Third team is trained", "2026-12-10 02:00:00") : news("Old news", "2026-11-01 02:00:00")) }) }; });
  await render("roadmap");
  const bar = host.querySelector<HTMLElement>(".rv-portfolio-bar")!, shown = () => host.querySelector(".rv-tip");
  await act(async () => { bar.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 300 })); }); expect(shown()).toBeNull();
  await act(async () => bar.click());
  const tip = shown()!.textContent!;
  expect(tip).toMatch(/^×Safety Digital\d+%complete\d+ of \d+ projects? finished/); expect(tip).toMatch(/4Handover[A-Z][a-z]+ W[1-4]/); expect(tip).toContain("Third team is trained"); expect(tip).not.toContain("Old news");
  expect([...host.querySelectorAll(".rv-tip img")].map(image => image.getAttribute("src"))).toEqual(["/api/staff/projects/progress-images/7"]);
  await act(async () => bar.click()); expect(shown()).toBeNull();
  await act(async () => bar.click()); await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); }); expect(shown()).toBeNull();
  await act(async () => bar.click()); await act(async () => { host.querySelector(".rv-fold")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); }); expect(shown()).toBeNull();
});

it("shows a portfolio as one bar with its phases and folds its projects away", async () => {
  const phases = { phase1_date: "2026-11-30", phase2_date: "2026-12-31", phase3_date: "2027-01-31" };
  vi.mocked(api).mockImplementation(async () => { const data = report(); return { ...data, groups: data.groups.map((group: object) => ({ ...group, ...phases })) }; });
  await render("roadmap");
  const row = () => host.querySelector(".is-portfolio")!;
  expect([...row().querySelectorAll(".rv-phase")].map(mark => mark.textContent)).toEqual(["Phase 1Research", "Phase 2Develop", "Phase 3User testing", "Phase 4Handover"]);
  expect(row().querySelector(".rv-portfolio-bar")!.getAttribute("aria-label")).toMatch(/phase 4 Handover 31 Jan . 13 Feb/);
  expect(row().textContent).not.toContain("%"); expect(host.querySelectorAll(".rv-fold-body .rv-phase").length % 4).toBe(0);
  const titles = () => [...host.querySelectorAll(".rv-gantt-title")].map(title => title.textContent);
  expect(titles()).toContain("Hayari Hattoo");
  await act(async () => row().querySelector<HTMLButtonElement>(".rv-fold")!.click());
  expect(row().querySelector(".rv-fold")!.getAttribute("aria-expanded")).toBe("false");
  // Folded rows stay in the page so they can animate, but can't be reached.
  const reachable = () => [...host.querySelectorAll(".rv-gantt-title")].filter(title => !title.closest("[inert]")).map(title => title.textContent);
  expect(reachable()).not.toContain("Hayari Hattoo"); expect(reachable()).toContain("Future portal");
  await act(async () => row().querySelector<HTMLButtonElement>(".rv-fold")!.click());
  expect(reachable()).toContain("Hayari Hattoo");
  // One button for every portfolio: it collapses until all are closed, then opens them again.
  const all = () => host.querySelector<HTMLButtonElement>(".rv-fold-all")!, open = () => [...host.querySelectorAll(".rv-fold:not(:disabled)")].filter(fold => fold.getAttribute("aria-expanded") === "true").length;
  const every = open(); expect(every).toBeGreaterThan(0); expect(all().textContent).toBe("Collapse all");
  await act(async () => all().click()); expect(open()).toBe(0); expect(all().textContent).toBe("Expand all");
  await act(async () => all().click()); expect(open()).toBe(every);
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
});

it("averages a portfolio's change over the projects that have a baseline", () => {
  const { portfolios, singles } = progressRows(projects.filter(item => item.status !== "cancelled"), groups);
  expect(portfolios[0]).toMatchObject({ name: "Safety Digital", progress: 70, change: 15, updates: 3 });
  expect(singles.map(row => row.name)).toEqual(["Energy dashboard", "New portal"]);
  expect(roadmapBands([], live, groups).undated).toBe(3);
});
