// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { MonthlyReviewPage, type Item } from "../src/pages/MonthlyReview";
import { flagProjects, healthOf, reviewDay, suggestWins } from "../src/pages/review/attention";
import { toDay } from "../src/pages/review/model";

vi.mock("../src/auth", () => ({ useAuth: () => ({ user: { id: 1, role: "admin" } }) }));
vi.mock("../src/api", async original => ({ ...await original<typeof import("../src/api")>(), api: vi.fn() }));
const base = { department_name: "HR", reporting_category: "Software", created_at: "2026-03-01 00:00:00", snapshot_at: "2026-05-30 00:00:00" };
const day = toDay("2026-05-31");
const make = (id: number, name: string, patch: Partial<Item>): Item => ({ ...base, id, name, status: "in_progress", progress: 50, ...patch });
// Half of the time between these dates has passed by 31 May.
const halfway = { start_date: "2026-05-01", due_date: "2026-06-30" };

it("judges a project against its dates", () => {
  const level = (patch: Partial<Item>) => { const { level: result, label } = healthOf(make(1, "A", patch), day); return `${result}: ${label}`; };
  expect(level({ ...halfway, progress: 41 })).toBe("green: On plan");
  expect(level({ ...halfway, progress: 40 })).toBe("amber: 10 behind");
  expect(level({ ...halfway, progress: 25 })).toBe("amber: 25 behind");
  expect(level({ ...halfway, progress: 24 })).toBe("red: 26 behind");
  expect(level({ ...halfway, progress: 90, status: "on_hold" })).toBe("amber: On hold");
  expect(level({ due_date: "2026-05-30", progress: 99, status: "on_hold" })).toBe("red: Past due");
  expect(level({ due_date: "2026-05-31", progress: 99 })).toBe("grey: No dates");
  expect(level({ start_date: "2026-05-31", due_date: "2026-05-31", progress: 100 })).toBe("green: On plan");
  expect(level({})).toBe("grey: No dates");
  expect(level({ due_date: "2026-01-01", status: "complete_monitoring" })).toBe("green: Done");
  expect(level({ start_date: "2026-07-01", due_date: "2026-08-01", status: "planned", progress: 0 })).toBe("green: On plan");
  expect(reviewDay("2026-05", toDay("2026-05-10"))).toBe(toDay("2026-05-10"));
  expect(reviewDay("2026-05", toDay("2026-09-10"))).toBe(day);
});

it("flags projects that need help, most urgent first", () => {
  const items = [make(1, "Fine", halfway), make(2, "Held", { status: "on_hold" }), make(3, "Quiet", { snapshot_at: "2026-05-01 00:00:00" }), make(4, "Late", { due_date: "2026-05-30" }),
    make(5, "Unused", { status: "completed", snapshot_at: "2026-03-01 00:00:00" }), make(6, "Slow", { ...halfway, progress: 10 }), make(7, "Dropped", { status: "cancelled", due_date: "2026-01-01" }), make(8, "Planned", { status: "planned", snapshot_at: undefined })];
  const users = (project_id: number, department_id: number, active_users: number) => ({ project_id, department_id, active_users, target_users: 10, month: "2026-05", previous_active: null, previous_target: null });
  const flags = flagProjects(items, [users(5, 1, 6), users(5, 2, 3), users(1, 1, 5)], [{ project_id: 2, need: "Server", owner_name: "IT", due_date: null }], day);
  expect(flags.map(flag => [flag.item.name, flag.level, flag.reasons])).toEqual([
    ["Late", "red", ["1 day past due"]], ["Slow", "red", ["40 points behind plan"]],
    ["Held", "amber", ["On hold"]], ["Quiet", "amber", ["No update for 30 days"]], ["Unused", "amber", ["9 of 20 users active"]]]);
  expect(flags[2].note?.need).toBe("Server");
});

it("suggests finished projects before the biggest gains", () => {
  const wins = suggestWins([make(1, "Small", { baseline_progress: 45 }), make(2, "Big", { baseline_progress: 10 }), make(3, "Ended", { status: "completed", progress: 100, baseline_progress: 95, baseline_status: "in_progress" }), make(4, "Long done", { status: "completed", progress: 100, baseline_progress: 100, baseline_status: "completed" })]);
  expect(wins.map(win => win.text)).toEqual(["Ended is finished", "Big went from 10% to 50%", "Small went from 45% to 50%"]);
});

let root: Root, host: HTMLDivElement, server: any, refuse: string | null;
const sent = () => vi.mocked(api).mock.calls.filter(call => call[1]).map(call => [(call[1] as RequestInit).method, String(call[0]).replace("/api/staff/monthly-review", ""), JSON.parse(String((call[1] as RequestInit).body ?? "null"))]);
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
  const projects = [make(1, "Red Tag", { status: "on_hold", owner_name: "Farid" }), make(2, "Andon", { baseline_progress: 20 })];
  refuse = null;
  server = { month: "2026-05", projects, portfolio: projects, currentProjects: projects, plans: [], requests: [], groups: [], roadmap: [], attention: [{ id: 4, kind: "issue", need: "Weak Wi-Fi", project_id: 2, owner_name: "IT", due_date: "2026-05-02" }], attentionNotes: [], highlights: { wins: null, concerns: null } };
  vi.mocked(api).mockReset().mockImplementation(async (url: string, options?: RequestInit) => { if (!options) return structuredClone(server); if (refuse) throw new Error(refuse); return {}; });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const render = async (view: string) => { await act(async () => root.render(<MemoryRouter initialEntries={[`/monthly-review?month=2026-05&view=${view}`]}><MonthlyReviewPage /></MemoryRouter>)); await flush(); };
const click = async (text: string) => { const target = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === text || item.getAttribute("aria-label") === text); expect(target, text).toBeTruthy(); await act(async () => target!.click()); await flush(); };
const field = (label: string) => (document.querySelector(`[aria-label="${label}"]`) ?? [...document.querySelectorAll("[role=dialog] label")].find(item => item.firstChild?.textContent === label)?.querySelector("input, select")) as HTMLInputElement;
const type = (label: string, value: string) => act(async () => { const input = field(label); expect(input, label).toBeTruthy();
  Object.getOwnPropertyDescriptor(input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
const tab = () => host.querySelector(".rv-tabs .is-active")!.textContent;

it("adds, solves and refuses items without waiting for the server", async () => {
  await render("attention");
  expect(tab()).toBe("Needs attention2");
  expect(host.querySelector(".rv-by .is-late")).toBeTruthy();
  await click("Add item");
  await type("What do you need?", "Approve 5 tablets"); await type("Project", "2"); await type("Owner", "Mr Tan"); await type("By", "2026-06-10");
  server.attention.push({ id: 5, kind: "decision", need: "Approve 5 tablets", project_id: 2, owner_name: "Mr Tan", due_date: "2026-06-10" });
  await act(async () => document.querySelector<HTMLFormElement>("[role=dialog] form")!.requestSubmit()); await flush();
  expect(sent()).toEqual([["POST", "/attention", { need: "Approve 5 tablets", ownerName: "Mr Tan", dueDate: "2026-06-10", month: "2026-05", kind: "decision", projectId: 2 }]]);
  expect(host.querySelector(".rv-attention")!.textContent).toContain("Approve 5 tabletsAndonMr Tan");
  expect(tab()).toBe("Needs attention3");

  refuse = "Offline";
  await click("Weak Wi-Fi"); await click("Mark as solved");
  expect(host.textContent).toContain("Weak Wi-Fi");
  refuse = null; server.attention.shift();
  await click("Weak Wi-Fi"); await click("Mark as solved");
  expect(sent().at(-1)).toEqual(["PATCH", "/attention/4", { resolvedMonth: "2026-05" }]);
  expect(host.textContent).not.toContain("Weak Wi-Fi");
});

it("keeps what a flagged project needs", async () => {
  await render("attention");
  await click("What Red Tag needs");
  await type("What do you need?", "Safety to sign off");
  server.attentionNotes = [{ project_id: 1, need: "Safety to sign off", owner_name: "", due_date: null }];
  await act(async () => document.querySelector<HTMLFormElement>("[role=dialog] form")!.requestSubmit()); await flush();
  expect(sent()).toEqual([["PUT", "/attention/projects/1", { need: "Safety to sign off", ownerName: "", dueDate: null, month: "2026-05" }]]);
  expect(host.textContent).toContain("Safety to sign offFarid");
});

it("suggests wins and concerns in the Progress banner and keeps edits", async () => {
  await render("progress");
  const list = (kind: string) => [...host.querySelectorAll(`.rv-highlights .is-${kind} li`)].map(item => item.textContent);
  expect(list("wins")).toEqual(["Andon went from 20% to 50%"]);
  expect(list("concerns")).toEqual(["Weak Wi-Fi", "Red Tag: on hold"]);
  expect([...host.querySelectorAll(".rv-plan")].map(item => item.textContent)).toEqual(expect.arrayContaining(["On hold", "No dates"]));
  await click("Edit");
  await type("Win 1", "Andon doubled in a month");
  server.highlights.wins = [{ text: "Andon doubled in a month", projectId: 2 }];
  await act(async () => document.querySelector<HTMLFormElement>("[role=dialog] form")!.requestSubmit()); await flush();
  expect(sent()).toEqual([["PUT", "/highlights", { month: "2026-05", wins: [{ text: "Andon doubled in a month", projectId: 2 }], concerns: null }]]);
  expect(list("wins")).toEqual(["Andon doubled in a month"]);
  expect(list("concerns")).toHaveLength(2);
});
