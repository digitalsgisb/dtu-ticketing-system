import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { ErrorNotice, Loading } from "../components/UI";
import { useLiveRefresh } from "../live";
import { currentMonth, type Report } from "./MonthlyReview";
import { DigitalTree } from "./review/DigitalTree";
import { treeData, treeItems } from "./review/departments";
import { ProjectPanel } from "./review/ProjectPanel";
import "./review/review.css";

/** The festive version of the Digital Tree, with the same departments, projects and editing. */
export function ChristmasTreePage() {
  const month = currentMonth();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [panel, setPanel] = useState<{ id: number; order: number[] } | null>(null);
  const load = async () => { try { setReport(await api<Report>(`/api/staff/monthly-review?month=${month}`)); setError(""); } catch (err) { setError((err as Error).message); } };
  useEffect(() => { document.title = "Christmas Tree · DTU"; void load(); return () => { document.title = "DTU Control Centre"; }; }, []);
  useLiveRefresh(load);
  const items = useMemo(() => treeItems(report, true), [report]), data = useMemo(() => treeData(report), [report]);
  const label = new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00+08:00`));
  return <div className="rv">
    <header className="rv-head"><div className="rv-title"><h1>Christmas tree</h1></div></header>
    <ErrorNotice message={error} />
    {report ? <DigitalTree look="christmas" month={month} monthLabel={label} items={items} data={data} onOpenProject={(id, order) => setPanel({ id, order })} onReload={load} /> : !error && <Loading />}
    {panel && <ProjectPanel id={panel.id} order={panel.order} month={month} onSelect={id => setPanel(current => current && { ...current, id })} onClose={() => setPanel(null)} />}
  </div>;
}
