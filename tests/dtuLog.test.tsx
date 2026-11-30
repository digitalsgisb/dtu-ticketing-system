// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DtuLog } from "../src/components/DtuLog";
import { ProgressUpdate } from "../src/pages/ProjectDetail";
import { logSummaryLine, type ProjectLog } from "../src/dtuLog";
import { api } from "../src/api";

vi.mock("../src/i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../src/api", async importOriginal => ({ ...await importOriginal<typeof import("../src/api")>(), api: vi.fn() }));

const today = "2026-11-30";
const days = Array.from({ length: 14 }, (_, index) => ({ date: `2026-11-${String(17 + index).padStart(2, "0")}`, severity: null, count: 0 }));
const emptySince = { since: null, total: 0, days: 0, stable: 0, minor: 0, issue: 0, down: 0, open: 0, highlights: [] };
const baseLog = (): ProjectLog => ({ today, earliestDate: "2026-11-23", days: days.map(day => ({ ...day })), entries: [], open: [], sinceLastUpdate: { ...emptySince } });
const entry = (overrides: Record<string, unknown> = {}) => ({
  id: 9, project_id: 42, log_date: today, severity: "stable", summary: "", action_taken: "", resolved: true, resolved_at: null,
  resolved_by_name: null, author_user_id: 7, author_name: "Team Member", created_at: "2026-11-30 01:00:00", ...overrides
});

let root: Root;
let host: HTMLDivElement;
let posted: any[];

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal("URL", class extends URL { static revokeObjectURL = vi.fn(); });
  localStorage.clear();
  posted = [];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (url, options) => {
    if (options?.method === "POST") {
      const body = JSON.parse(String(options.body));
      posted.push(body);
      return { entry: entry({ severity: body.severity, summary: body.summary }) };
    }
    if (options?.method === "DELETE") return { ok: true };
    return baseLog();
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent?.includes(name)) as HTMLButtonElement;
const render = (node: React.ReactNode) => act(async () => root.render(node));

describe("DTU log", () => {
  it("logs a stable day with one tap and lets the person undo it", async () => {
    await render(<DtuLog projectId={42} canLog user={{ id: 7, role: "member" }} />);
    expect(host.textContent).toContain("How did it run today?");
    await act(async () => button("Stable").click());
    expect(posted).toEqual([expect.objectContaining({ severity: "stable", logDate: today, resolved: true })]);
    expect(host.textContent).toContain("Stable logged today");
    await act(async () => button("Undo").click());
    expect(api).toHaveBeenCalledWith("/api/staff/logs/9", { method: "DELETE" });
  });

  it("opens a note for problems and only saves once it says what happened", async () => {
    await render(<DtuLog projectId={42} canLog user={{ id: 7, role: "member" }} />);
    await act(async () => button("Issue").click());
    const form = host.querySelector("form.dtu-log-composer")!;
    expect(form.classList.contains("is-open")).toBe(true);
    expect(button("Save").disabled).toBe(true);
    const note = host.querySelector("textarea")!;
    expect(document.activeElement).toBe(note);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Gateway dropped readings");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(JSON.parse(localStorage.getItem("dtu-log-draft-42")!).summary).toBe("Gateway dropped readings");
    await act(async () => { note.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })); });
    expect(posted).toEqual([expect.objectContaining({ severity: "issue", summary: "Gateway dropped readings", resolved: false })]);
    expect(localStorage.getItem("dtu-log-draft-42")).toBeNull();
  });

  it("hides the composer from people who cannot log", async () => {
    await render(<DtuLog projectId={42} canLog={false} user={null} />);
    expect(host.querySelector("form")).toBeNull();
    expect(host.textContent).toContain("No entries in 30 days.");
  });
});

describe("progress update shortcuts", () => {
  it("fills the update from the last planned step and the DTU log", async () => {
    vi.mocked(api).mockImplementation(async () => ({
      ...baseLog(),
      sinceLastUpdate: { ...emptySince, total: 3, days: 3, stable: 2, issue: 1, open: 1, highlights: [entry({ severity: "issue", summary: "Gateway dropped readings", resolved: false })] }
    }));
    const project = { id: 42, project_no: "PRJ-42", name: "Delivery project", status: "in_progress", progress: 25, next_action: "Install the line 3 gateway" };
    await render(<ProgressUpdate project={project} onClose={() => undefined} onSaved={() => undefined} />);
    const update = document.querySelector<HTMLTextAreaElement>(".progress-update-fields textarea")!;
    expect(document.activeElement).toBe(update);
    await act(async () => [...document.querySelectorAll("button")].find(item => item.textContent === "Mark done")!.click());
    await act(async () => [...document.querySelectorAll("button")].find(item => item.textContent === "Add")!.click());
    expect(update.value).toBe("Done: Install the line 3 gateway\nSystem log over 3 days: 2 stable, 1 issue.\n- Gateway dropped readings (still open)");
    expect([...document.querySelectorAll("button")].filter(item => item.textContent === "Added")).toHaveLength(2);
  });

  it("writes nothing when the log is empty", () => {
    expect(logSummaryLine(emptySince)).toBe("");
  });
});
