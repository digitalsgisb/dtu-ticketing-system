// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MonthlyReviewPage, type Item } from "../src/pages/MonthlyReview";
import { api } from "../src/api";
import { GroupEditorHost } from "../src/components/ProjectGroups";
import { resetGroupEditing } from "../src/groupEditing";
import { buildBranches, byPortfolio, type TreeData } from "../src/pages/review/departments";

vi.mock("../src/auth", () => ({ useAuth: () => ({ user: { id: 1, role: "admin" } }) }));
vi.mock("../src/api", async original => ({ ...await original<typeof import("../src/api")>(), api: vi.fn() }));
// jsdom has no WebGL, which is also how a computer without 3D behaves: the Christmas tree must fall back to its tiles.
const item = (id: number, name: string, progress: number, status = "in_progress"): Item => ({ id, name, progress, status, department_name: "DTU", reporting_category: "Software", created_at: "2026-09-01", current_update: `${name} news` });
const projects = [item(1, "OEE", 60), item(2, "Red Tag", 20, "on_hold"), item(3, "Old idea", 5, "cancelled"), item(4, "Kanban", 0, "planned")];
const department = (id: number, code: string, name: string, champion_name: string | null = null) => ({ id, code, name, tier: id === 3 ? 3 : 1, subtitle: "", champion_name, champion_photo: null });
const tree: TreeData = {
  departments: [department(1, "PROD1", "Production 1"), department(2, "SHE", "SHE", "Sara"), department(3, "BD", "Business Development")],
  projectDepartments: [{ project_id: 1, department_id: 1, used_by: [] }, { project_id: 2, department_id: 2, used_by: [1] }, { project_id: 3, department_id: 1, used_by: [] }, { project_id: 4, department_id: null, used_by: [] }],
  adoption: [{ project_id: 1, department_id: 1, month: "2026-12", active_users: 18, target_users: 24, previous_active: 12, previous_target: 24 }]
};
let root: Root, host: HTMLDivElement, refuse = false, saved: TreeData;
const sent = () => vi.mocked(api).mock.calls.filter(call => call[1]?.method).map(([url, options]) => [options!.method, url.replace("/api/staff/monthly-review", ""), JSON.parse(String(options!.body))]);
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null); vi.spyOn(console, "error").mockImplementation(() => undefined);
  sessionStorage.clear(); refuse = false; saved = structuredClone(tree);
  vi.mocked(api).mockReset().mockImplementation(async (_url, options) => {
    if (options?.method) { if (refuse) throw new Error("Server is busy"); return {}; }
    return structuredClone({ month: "2026-12", projects, currentProjects: [], portfolio: [], plans: [], requests: [], groups: [], roadmap: [], ...saved });
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); resetGroupEditing(); }); host.remove(); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
async function render() {
  await act(async () => root.render(<MemoryRouter initialEntries={["/monthly-review?month=2026-12"]}><MonthlyReviewPage /><GroupEditorHost /></MemoryRouter>));
  await vi.waitFor(() => expect(host.querySelector(".dt-stage.is-chart")).toBeTruthy(), 5000); await flush();
}
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(entry => entry.textContent?.trim() === text || entry.getAttribute("aria-label")?.startsWith(text));
async function click(text: string) { expect(button(text), text).toBeTruthy(); await act(async () => button(text)!.click()); }
const set = (label: string, value: string) => act(async () => { const input = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!; const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value); input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
const press = (key: string) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const screen = () => document.querySelector(".dt-screen")?.textContent ?? "";

it("hangs shared projects on every department using them but averages only the ones a department owns", () => {
  const { branches, unplaced } = buildBranches(tree, projects);
  expect(branches.map(branch => [branch.department.code, branch.projects.map(project => project.item.name), branch.average, branch.adoption, branch.adoptionChange])).toEqual([
    ["PROD1", ["OEE", "Red Tag"], 60, 75, 25], ["SHE", ["Red Tag"], 20, null, null], ["BD", [], null, null, null]]);
  expect(unplaced.map(entry => entry.name)).toEqual(["Kanban"]);
});

it("lists a department's projects under their portfolios, those outside one last", () => {
  const { branches } = buildBranches(tree, projects.map((project, index) => ({ ...project, group_id: index === 0 ? null : 4 })));
  const [first] = branches;
  expect(byPortfolio(first.projects, [{ id: 4, name: "Safety" }, { id: 5, name: "Empty" }]).map(group => [group.name, group.average, group.projects.map(project => project.item.name)])).toEqual([["Safety", 20, ["Red Tag"]], ["Individual projects", 60, ["OEE"]]]);
});

it("opens on the organisation chart and moves between departments with the keyboard", async () => {
  await render();
  expect(host.querySelector("h2")?.textContent).toBe("December 2026");
  expect(button("Production 1, 2 projects, no champion yet")).toBeTruthy();
  expect([...host.querySelectorAll(".oc-division")].map(group => [group.querySelector(".oc-head")!.textContent, [...group.querySelectorAll(".oc-name")].map(name => name.textContent)])).toEqual([["Manufacturing", ["Production 1", "SHE"]], ["", ["BD"]]]);
  expect([...host.querySelectorAll(".oc-division > ul > li")].map(entry => entry.querySelectorAll(".oc-projects li").length)).toEqual([2, 1, 0]);
  expect(host.querySelector(".oc-card.is-bare")!.textContent).toBe("BDNone yet");
  // Finished work wears a tick, and a screen while it is still being monitored.
  expect([...host.querySelectorAll(".dt-legend li")].map(entry => entry.textContent)).toEqual(["In progress 1", "On hold 1", "Planned 0", "Completed 0", "Monitoring 0", "Prototype 0"]);
  // Blocks carry no name; pointing at one shows it, and only a department with a champion wears a crown.
  const block = host.querySelector<HTMLElement>(".oc-projects button")!;
  expect(block.textContent).toBe(""); expect(host.querySelectorAll(".oc .dt-crown")).toHaveLength(1);
  await act(async () => block.focus()); expect(host.querySelector(".oc-tip")!.textContent).toBe("OEEIn Progress, 60%");
  await act(async () => block.blur()); expect(host.querySelector(".oc-tip")).toBeNull();
  await click("Production 1");
  expect(screen()).toContain("No champion yet"); expect(screen()).toContain("18 of 24 users (75%)"); expect(screen()).toContain("Shared by SHE"); expect(screen()).toContain("OEE news");
  await press("ArrowRight"); expect(screen()).toContain("Sara");
  await press("ArrowRight"); expect(screen()).toContain("DTU has no project here yet.");
  await press("ArrowRight"); expect(screen()).toContain("Production 1");
  await press("Escape"); expect(screen()).toBe("");
});

it("frames the projects of one portfolio together and still shows each one", async () => {
  const members = [item(5, "Station 1", 100, "completed"), item(6, "Station 2", 40), item(7, "Checklist", 50)].map((entry, index) => ({ ...entry, group_id: index < 2 ? 8 : 9 }));
  projects.push(...members); tree.projectDepartments.push(...members.map(entry => ({ project_id: entry.id, department_id: 1, used_by: [] }))); saved = structuredClone(tree);
  const groups = [{ id: 8, name: "RFID", project_ids: [5, 6], links: [] }, { id: 9, name: "Safety", project_ids: [7], links: [] }];
  vi.mocked(api).mockImplementation(async () => structuredClone({ month: "2026-12", projects, currentProjects: [], portfolio: [], plans: [], requests: [], groups, roadmap: [], ...saved }));
  try {
    await render();
    // A portfolio with one project here needs no frame.
    const walls = [...host.querySelector(".oc-projects")!.querySelectorAll("ol")];
    expect(walls.map(wall => [wall.getAttribute("aria-label"), wall.querySelectorAll("li").length])).toEqual([[null, 3], ["RFID", 2]]);
    await act(async () => walls[1].querySelector("button")!.focus());
    expect(host.querySelector(".oc-tip")!.textContent).toBe("Station 2In Progress, 40%RFID: 1 of 2 done");
    // Pointing at the border itself names the portfolio.
    await act(async () => { walls[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(host.querySelector(".oc-tip")!.textContent).toBe("RFID1 of 2 done");
    await act(async () => { walls[1].dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })); });
    expect(host.querySelector(".oc-tip")).toBeNull();
  } finally { projects.splice(-3); tree.projectDepartments.splice(-3); }
});

it("marks completed work with a tick and monitored work with a tick on a screen", async () => {
  const finished = [item(5, "Label", 100, "completed"), item(6, "Scale", 100, "complete_monitoring"), item(7, "Gate", 100, "complete_monitoring")];
  projects.push(...finished); tree.projectDepartments.push(...finished.map(entry => ({ project_id: entry.id, department_id: 3, used_by: [] }))); saved = structuredClone(tree);
  try {
    await render();
    expect([...host.querySelectorAll(".oc .dt-done")].map(icon => icon.classList.contains("is-screen")).sort()).toEqual([false, true, true]);
    expect(host.querySelector(".dt-legend")!.textContent).toContain("Completed 1Monitoring 2");
  } finally { projects.splice(-3); tree.projectDepartments.splice(-3); }
});

it("presents in full screen and leaves both together", async () => {
  let full: Element | null = null;
  const change = () => document.dispatchEvent(new Event("fullscreenchange"));
  const leave = vi.fn(async () => { full = null; change(); });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => full });
  Object.assign(document, { exitFullscreen: leave });
  document.documentElement.requestFullscreen = vi.fn(async () => { full = document.documentElement; change(); });
  await render();
  const presenting = () => Boolean(host.querySelector(".rv.is-presenting"));
  await click("Present"); await flush(); expect(presenting()).toBe(true); expect(full).toBeTruthy();
  // Esc closes the department first, then the presentation.
  await click("Production 1"); await press("Escape"); expect(screen()).toBe(""); expect(presenting()).toBe(true);
  await press("Escape"); await flush(); expect(presenting()).toBe(false); expect(leave).toHaveBeenCalledTimes(1);
  await click("Present"); await flush(); await act(async () => { full = null; change(); }); expect(presenting()).toBe(false);
  // A browser that refuses full screen still presents.
  document.documentElement.requestFullscreen = vi.fn(async () => { throw new TypeError("not allowed"); });
  await click("Present"); await flush(); expect(presenting()).toBe(true);
});

it("saves only what changed, shows it at once, and puts it back when the server refuses", async () => {
  await render(); await click("Production 1"); await click("Edit");
  await act(async () => { const input = document.querySelector<HTMLInputElement>(".dt-field input")!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Aina"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await set("Active users of Red Tag", "3"); await click("Save");
  expect(screen()).toContain("Add a target for Red Tag"); expect(sent()).toEqual([]);
  await set("Target users of Red Tag", "6");
  saved.departments[0].champion_name = "Aina";
  await act(async () => { button("Save")!.click(); });
  expect(screen()).toContain("Aina"); await flush();
  expect(sent()).toEqual([["PATCH", "/departments/1", { championName: "Aina" }], ["PUT", "/adoption", { projectId: 2, departmentId: 1, month: "2026-12", activeUsers: 3, targetUsers: 6 }]]);
  refuse = true; await click("Edit"); await set("Active users of OEE", "20"); await click("Save"); await flush();
  expect(screen()).toContain("18 of 24 users"); expect(document.body.textContent).toContain("Server is busy");
  await click("Edit again"); expect(document.querySelector<HTMLInputElement>('[aria-label="Active users of OEE"]')!.value).toBe("20");
});

it("lets projects without a department be placed from the tree", async () => {
  await render(); await click("1 not placed");
  expect(screen()).toContain("Typed as “DTU”");
  saved.projectDepartments[3].department_id = 3;
  await set("Department for Kanban", "3"); await flush();
  expect(sent()).toEqual([["PUT", "/projects/4/department", { departmentId: 3 }]]);
  expect(button("1 not placed")).toBeUndefined(); expect(button("Business Development, 1 project")).toBeTruthy();
});

it("keeps the Christmas tree on its own page with the same departments", async () => {
  const { ChristmasTreePage } = await import("../src/pages/ChristmasTree");
  await act(async () => root.render(<MemoryRouter><ChristmasTreePage /></MemoryRouter>));
  await vi.waitFor(() => expect(host.querySelector(".dt-stage.is-christmas.is-tiles")).toBeTruthy(), 5000);
  await click("SHE"); expect(screen()).toContain("Sara"); expect(screen()).toContain("Red Tag news");
});
