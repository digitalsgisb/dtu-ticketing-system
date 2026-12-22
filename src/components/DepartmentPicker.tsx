import { useEffect, useState } from "react";
import { api } from "../api";
import "./owner-picker.css";

type Department = { id: number; name: string; takes_projects?: number };
export type DepartmentChoice = { departmentId: number | null; departmentName: string; usedBy: number[] };

/** Pick the department that owns a project, then any others that use it too. */
export function DepartmentPicker({ value, onChange, label }: { value: DepartmentChoice; onChange: (value: DepartmentChoice) => void; label: string }) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => { let live = true; api<Department[]>("/api/staff/departments").then(next => { if (live) setDepartments(next.filter(item => item.takes_projects !== 0)); }).catch(() => { if (live) setFailed(true); }); return () => { live = false; }; }, []);
  const others = departments.filter(item => item.id !== value.departmentId && !value.usedBy.includes(item.id));
  const name = (id: number) => departments.find(item => item.id === id)?.name ?? "…";
  // A project typed before the list existed keeps its old name until someone picks a department for it.
  const typedOnly = !value.departmentId && value.departmentName;
  return <>
    <label>{label}<select required={!typedOnly} value={value.departmentId ?? ""} onChange={event => {
      const id = Number(event.target.value);
      if (id) onChange({ departmentId: id, departmentName: name(id), usedBy: value.usedBy.filter(item => item !== id) });
    }}>
      <option value="">{typedOnly ? `${value.departmentName} (not on the list)` : "Choose department"}</option>
      {departments.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>{failed && <small role="alert">The department list could not be loaded. Close this and try again.</small>}</label>
    <fieldset className="owner-picker">
      <legend>Also used by</legend>
      <div className="owner-picker-row">
        {value.usedBy.map(id => <span className="owner-chip" key={id}><span>{name(id)}</span>
          <button type="button" aria-label={`Remove ${name(id)}`} onClick={() => onChange({ ...value, usedBy: value.usedBy.filter(item => item !== id) })}>×</button></span>)}
        {others.length > 0 && <select aria-label="Add a department that also uses this project" value="" onChange={event => { const id = Number(event.target.value); if (id) onChange({ ...value, usedBy: [...value.usedBy, id] }); }}>
          <option value="">{value.usedBy.length ? "+ Add department" : "No other department"}</option>
          {others.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>}
      </div>
    </fieldset>
  </>;
}
