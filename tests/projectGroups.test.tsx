// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { groupProjectItems, flattenProjectGroups } from "../src/projectGroups";
import { GroupedProjectCollection, ProjectGroupSummary } from "../src/components/ProjectGroups";
import { resetGroupEditing, saveGroup, ungroupGroup } from "../src/groupEditing";
import { DashboardProjectSearch, searchDashboardProjects } from "../src/components/DashboardProjectSearch";
import type { Item } from "../src/pages/MonthlyReview";
import { ProjectsPage } from "../src/pages/Projects";
import { api } from "../src/api";
const viewer = vi.hoisted(() => ({ id: 7, role: "member", name: "Member" }));
vi.mock("../src/auth", () => ({ useAuth: () => ({ user: viewer }) }));
vi.mock("../src/i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../src/api", async original => ({ ...await original<typeof import("../src/api")>(), api: vi.fn() }));
const projects = [
  { id: 1, name: "Hayari Hattoo", project_no: "P-01", group_id: 10, group_name: "Safety Digital", group_total: 2, progress: 40, status: "in_progress", department_name: "Safety", owner_id: 7, owner_name: "Member" },
  { id: 2, name: "Red Tag", project_no: "P-02", group_id: 10, group_name: "Safety Digital", group_total: 2, progress: 80, status: "on_hold", department_name: "Engineering", owner_id: 8 },
  { id: 3, name: "Energy", project_no: "P-03", progress: 100, status: "completed", department_name: "DTU", owner_id: 7 }
];
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  viewer.role = "member"; sessionStorage.clear(); localStorage.clear(); vi.mocked(api).mockReset().mockImplementation(async url => url.endsWith("/users") ? [] : projects);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); resetGroupEditing(); }); host.remove(); vi.unstubAllGlobals(); });
it("groups only visible members and preserves unknown progress", () => {
  expect(groupProjectItems(projects)[0]).toMatchObject({ progress: 60, status: "mixed", group: { total: 2 } });
  expect(groupProjectItems([projects[0]])[0]).toMatchObject({ progress: 40, status: "in_progress" });
  expect(groupProjectItems([{ ...projects[0], progress: null }])[0].progress).toBeNull();
  expect(flattenProjectGroups([projects[2], projects[0], projects[1]]).map(p => p.id)).toEqual([1, 2, 3]);
});
it("shows a group's first system link as its main Open action and the rest as chips", async () => {
  const links = [{ id: 1, title: "CMMS", url: "https://cmms.sugidigital.org/" }, { id: 2, title: "Admin", url: "https://cmms.sugidigital.org/admin" }];
  const [entry] = groupProjectItems(projects.slice(0, 2).map(project => ({ ...project, group_links: links })));
  await act(async () => root.render(<MemoryRouter><ProjectGroupSummary entry={entry} /></MemoryRouter>));
  const primary = host.querySelector<HTMLAnchorElement>(".pg-system-primary")!;
  expect(primary.textContent).toContain("Open CMMS");
  expect(primary.textContent).toContain("cmms.sugidigital.org");
  expect(primary.getAttribute("href")).toBe("https://cmms.sugidigital.org/");
  expect(primary.target).toBe("_blank");
  expect([...host.querySelectorAll(".pg-system-chip")].map(chip => chip.textContent)).toEqual(["Admin"]);
  await act(async () => root.render(<MemoryRouter><ProjectGroupSummary entry={groupProjectItems(projects.slice(0, 2))[0]} /></MemoryRouter>));
  expect(host.querySelector(".pg-systems")).toBeNull();
});
it("shows a group edit immediately, keeps it while confirming, and rolls it back when the server refuses", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(api).mockImplementation(url => url.includes("/groups/") ? new Promise((_, fail) => { reject = fail; }) : Promise.resolve(projects));
  const view = () => <MemoryRouter><GroupedProjectCollection projects={projects} gridClassName="grid" renderProject={project => <p>{project.name}</p>} /></MemoryRouter>;
  await act(async () => root.render(view()));
  expect(host.querySelector(".pg-card h3")?.textContent).toBe("Safety Digital");
  let pending!: Promise<boolean>;
  await act(async () => { pending = saveGroup({ id: 10, name: "Safety Platform", summary: "", project_ids: [1, 2, 3], links: [{ title: "Safety", url: "https://safety.example.com/" }] }); });
  expect(host.querySelector(".pg-card h3")?.textContent).toBe("Safety Platform");
  expect(host.querySelector(".pg-card")?.classList.contains("is-saving")).toBe(true);
  expect(host.querySelector(".pg-card")?.textContent).toContain("Energy");
  expect(host.querySelector(".pg-system-primary")?.textContent).toContain("Open Safety");
  expect(host.querySelector(".pg-individuals")).toBeNull();
  await act(async () => { reject(new Error("Server unavailable")); await pending; });
  expect(host.querySelector(".pg-card h3")?.textContent).toBe("Safety Digital");
  expect(host.querySelector(".pg-card")?.classList.contains("is-saving")).toBe(false);
  expect(host.querySelector(".pg-individuals")?.textContent).toContain("Energy");
});
it("removes an ungrouped group from view immediately and keeps it gone once confirmed", async () => {
  let resolve!: () => void;
  vi.mocked(api).mockImplementation(url => url.includes("/groups/") ? new Promise(done => { resolve = () => done({ ok: true }); }) : Promise.resolve(projects));
  await act(async () => root.render(<MemoryRouter><GroupedProjectCollection projects={projects} gridClassName="grid" renderProject={project => <p>{project.name}</p>} /></MemoryRouter>));
  let pending!: Promise<boolean>;
  await act(async () => { pending = ungroupGroup({ id: 10, name: "Safety Digital" }); });
  expect(host.querySelector(".pg-card")).toBeNull();
  await act(async () => { resolve(); await pending; });
  expect(vi.mocked(api).mock.calls.some(([url, options]) => url === "/api/staff/monthly-review/groups/10" && options?.method === "DELETE")).toBe(true);
});
it("searches project identifiers, departments, owners, and parent names without case sensitivity", () => {
  expect(searchDashboardProjects(projects, " safety DIGITAL ").map(p => p.id)).toEqual([1, 2]);
  expect(searchDashboardProjects(projects, "p-02 engineer").map(p => p.id)).toEqual([2]);
  expect(searchDashboardProjects(projects, "member").map(p => p.id)).toEqual([1]);
  expect(searchDashboardProjects(projects, "")).toEqual([]);
});
it("shows immediate dashboard results and opens a project directly", async () => {
  await act(async () => root.render(<MemoryRouter><Routes><Route path="/" element={<DashboardProjectSearch />} /><Route path="/projects/:id" element={<p>Project details opened</p>} /></Routes></MemoryRouter>));
  const input = host.querySelector("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Safety Digital"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(host.querySelectorAll(".dps-results li")).toHaveLength(2);
  await act(async () => (host.querySelector('.dps-results a') as HTMLAnchorElement).click());
  expect(host.textContent).toContain("Project details opened");
});
it("shows a portfolio as a card that opens as its own view, with each project's team", async () => {
  const withTeam = projects.map(project => project.id === 2 ? { ...project, team: [{ id: 8, name: "Owner", owner: true }, { id: 7, name: "Member", owner: false }] } : project);
  vi.mocked(api).mockImplementation(async url => url.endsWith("/users") ? [] : withTeam);
  await act(async () => root.render(<MemoryRouter><ProjectsPage /></MemoryRouter>));
  const card = host.querySelector(".pg-card")!;
  expect(card.querySelector("h3")?.textContent).toBe("Safety Digital");
  expect(card.textContent).toContain("60%");
  expect(host.querySelectorAll(".project-card")).toHaveLength(1);
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  await act(async () => (host.querySelector('[aria-label="Open Safety Digital"]') as HTMLButtonElement).click());
  expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0 }));
  expect(host.querySelector(".pg-card")).toBeNull();
  expect(host.querySelector(".pf-header h1")?.textContent).toBe("Safety Digital");
  expect(host.querySelectorAll(".project-card")).toHaveLength(2);
  expect(host.textContent).toContain("You're on this");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "← All projects")!.click());
  expect(host.querySelector(".pg-card")).not.toBeNull();
  expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 640 }));
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});

it("opens each card's own system, falls back to its group's, and offers to add one when neither exists", async () => {
  const groupLinks = [{ id: 5, title: "CMMS", url: "https://cmms.sugidigital.org/" }];
  vi.mocked(api).mockImplementation(async url => url === "/api/staff/projects" ? [
    { ...projects[0], links: [{ id: 9, title: "Hattoo", url: "https://hattoo.example.com/" }], group_links: groupLinks },
    { ...projects[1], links: [], group_links: groupLinks },
    { ...projects[2], links: [] }
  ] : []);
  await act(async () => root.render(<MemoryRouter><ProjectsPage /></MemoryRouter>));
  const grouping = host.querySelector<HTMLSelectElement>('[aria-label="Project grouping"]')!;
  await act(async () => { grouping.value = "individual"; grouping.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(host.querySelector(".project-card-quick-update")).toBeNull();
  const cards = [...host.querySelectorAll(".project-card")];
  const action = (name: string) => cards.find(card => card.textContent?.includes(name))!;
  expect(action("Hayari Hattoo").querySelector(".pg-system-primary")?.getAttribute("href")).toBe("https://hattoo.example.com/");
  expect(action("Red Tag").querySelector(".pg-system-primary")?.textContent).toContain("Open CMMS");
  expect(action("Energy").querySelector('a.project-card-system-empty[href="/projects/3#system-links"]')).not.toBeNull();
});
it("edits a portfolio's start and due date from its own page", async () => {
  const saved: unknown[] = [];
  let refuse = true;
  vi.mocked(api).mockImplementation(async (url, options) => {
    if (options?.method === "PATCH") { saved.push([url, JSON.parse(String(options.body))]); if (refuse) throw new Error("No network"); return { ok: true }; }
    return url === "/api/staff/projects" ? projects.map(project => ({ ...project, start_date: "2026-10-05", due_date: "2026-11-27" })) : [];
  });
  await act(async () => root.render(<MemoryRouter initialEntries={["/projects?group=10"]}><ProjectsPage /></MemoryRouter>));
  // Everyone sees the dates; only leads and admins can change them.
  expect(host.querySelector(".pf-dates")?.textContent).not.toContain("Edit dates");
  viewer.role = "lead";
  await act(async () => root.render(<MemoryRouter key="lead" initialEntries={["/projects?group=10"]}><ProjectsPage /></MemoryRouter>));
  const dates = () => [...host.querySelectorAll(".pf-dates dd")].map(item => item.textContent);
  const before = dates();
  expect(before.join()).toMatch(/2026.*2026/);
  const press = (label: string) => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === label)!.click());
  const type = (index: number, value: string) => act(async () => { const input = document.querySelectorAll<HTMLInputElement>('.modal input[type="date"]')[index];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await press("Edit dates");
  await type(0, "2027-02-01"); await type(1, "2027-01-01");
  expect([...document.querySelectorAll("button")].find(button => button.textContent === "Save dates")!.disabled).toBe(true);
  await type(0, "2026-09-01"); await press("Save dates");
  expect(saved).toEqual([["/api/staff/monthly-review/groups/10/dates", { startDate: "2026-09-01", dueDate: "2027-01-01" }]]);
  expect(dates()).toEqual(before);
  refuse = false;
  await press("Edit dates"); await type(1, "2027-01-01"); await press("Save dates");
  expect(saved.at(-1)).toEqual(["/api/staff/monthly-review/groups/10/dates", { startDate: null, dueDate: "2027-01-01" }]);
  expect(dates()[0]).toBe(before[0]);
  expect(dates()[1]).toContain("2027");
});
it("opens group and search links as filtered project lists", async () => {
  await act(async () => root.render(<MemoryRouter initialEntries={["/projects?group=10&search=red"]}><ProjectsPage /></MemoryRouter>));
  expect(host.querySelectorAll(".project-card")).toHaveLength(1);
  expect(host.querySelector(".project-card")?.textContent).toContain("Red Tag");
  expect(host.querySelector(".pf-numbers")?.textContent).toContain("60%");
});
