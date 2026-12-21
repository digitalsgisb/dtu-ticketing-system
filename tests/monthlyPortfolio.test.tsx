// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MonthlyReviewPage, type Item } from "../src/pages/MonthlyReview";
import { type ProjectGroup } from "../src/pages/MonthlyReviewPortfolio";
import { api } from "../src/api";
import { GroupEditorHost } from "../src/components/ProjectGroups";
import { resetGroupEditing } from "../src/groupEditing";

vi.mock("../src/auth", () => ({ useAuth: () => ({ user: { id: 1, role: "admin" } }) }));
vi.mock("../src/api", async original => ({ ...await original<typeof import("../src/api")>(), api: vi.fn() }));
const children: Item[] = [
  { id: 1, name: "Hayari Hattoo", project_no: "PRJ-1", description: "Report safety observations", current_update: "Pilot running", next_action: "Review feedback", progress: 40, status: "in_progress", department_name: "Safety", reporting_category: "Software", group_id: 10, created_at: "2026-10-01", links: [] },
  { id: 2, name: "Red Tag", project_no: "PRJ-2", description: "Track unsafe equipment", progress: 80, status: "on_hold", department_name: "Engineering", reporting_category: "IoT", photos: [{ id: 12, created_at: "2026-10-20", body: "Safety pilot evidence" }], group_id: 10, created_at: "2026-10-01", links: [{ id: 1, title: "Red Tag system", url: "https://example.com/red-tag" }, { id: 2, title: "Unsafe legacy link", url: "javascript:alert(1)" }] },
  { id: 3, name: "Energy dashboard", project_no: "PRJ-3", progress: 100, status: "completed", department_name: "DTU", reporting_category: "IoT", group_id: null, created_at: "2026-10-01", links: [] }
];
const groups: ProjectGroup[] = [{ id: 10, name: "Safety Digital", summary: "Digital tools for safer work", project_ids: [1, 2] }];
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  const report = { month: "2026-10", portfolio: structuredClone(children), groups: structuredClone(groups), projects: [], currentProjects: children.slice(0, 2), plans: [], requests: [] };
  // The shared group editor loads the staff project list, which carries group names and links.
  const staffProjects = children.map(child => ({ ...child, group_name: child.group_id ? "Safety Digital" : null, group_summary: child.group_id ? "Digital tools for safer work" : null, group_links: [] }));
  vi.mocked(api).mockReset().mockImplementation(async url => url === "/api/staff/projects" ? structuredClone(staffProjects) : url.includes("/groups") ? { id: 10 } : structuredClone(report));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); resetGroupEditing(); }); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
async function settle() { await act(async () => vi.advanceTimersByTime(170)); }
async function render() { await act(async () => root.render(<MemoryRouter initialEntries={["/monthly-review?view=portfolio&month=2026-10"]}><MonthlyReviewPage /><GroupEditorHost /></MemoryRouter>)); await settle(); }
async function click(label: string, scope: ParentNode = document) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === label || item.getAttribute("aria-label") === label);
  expect(button).toBeTruthy(); await act(async () => { button!.focus(); button!.click(); }); await settle();
}

it("edits group membership without changing any project details", async () => {
  await render(); await click("Manage portfolios");
  const dialog = document.querySelector<HTMLElement>('[data-review-dialog]')!;
  await click("Edit group Safety Digital", dialog);
  const redTag = dialog.querySelector<HTMLInputElement>('[aria-label="Include Red Tag"]')!;
  const energy = dialog.querySelector<HTMLInputElement>('[aria-label="Include Energy dashboard"]')!;
  await act(async () => { redTag.click(); energy.click(); });
  await click("Save group", dialog);
  const call = vi.mocked(api).mock.calls.find(([url, options]) => url.endsWith('/groups/10') && options?.method === 'PATCH')!;
  expect(JSON.parse(String(call[1]?.body))).toEqual({ name: "Safety Digital", summary: "Digital tools for safer work", projectIds: [1, 3], links: Array.from({ length: 4 }, () => ({ title: "", url: "" })) });
  expect(document.querySelector(".pg-toast")?.textContent).toContain("Safety Digital saved");
  expect(children[0].progress).toBe(40);
});

it("saves ordered group system links, with the first link as the main system", async () => {
  await render(); await click("Manage portfolios");
  const dialog = document.querySelector<HTMLElement>('[data-review-dialog]')!;
  await click("Edit group Safety Digital", dialog);
  const type = async (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const rows = [...dialog.querySelectorAll<HTMLElement>(".mr-group-link-row")];
  expect(rows).toHaveLength(4);
  const [firstTitle, firstUrl] = [...rows[0].querySelectorAll("input")];
  const [secondTitle, secondUrl] = [...rows[1].querySelectorAll("input")];
  await type(firstTitle, "Admin"); await type(firstUrl, "cmms.example.com/admin");
  await type(secondTitle, "CMMS"); await type(secondUrl, "cmms.example.com");
  await click("Move link 2 up", dialog);
  await click("Save group", dialog);
  const call = vi.mocked(api).mock.calls.find(([url, options]) => url.endsWith('/groups/10') && options?.method === 'PATCH')!;
  expect(JSON.parse(String(call[1]?.body)).links.slice(0, 2)).toEqual([{ title: "CMMS", url: "cmms.example.com" }, { title: "Admin", url: "cmms.example.com/admin" }]);
});
