import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import "./owner-picker.css";

type User = { id: number; name: string; active?: number | boolean };
/** A staff account by its id, or just a name for someone without an account. */
export type Owner = number | string;

export const ownerPeople = (owners: Owner[], users: User[]) => owners.flatMap<{ id: Owner; name: string }>(owner =>
  typeof owner === "string" ? [{ id: owner, name: owner }] : users.filter(user => user.id === owner).map(({ id, name }) => ({ id, name })));

/** Choose or type one or more project owners. The first one is the lead; the order is kept. */
export function OwnerPicker({ users, value, onChange, label = "Owners" }: { users: User[]; value: Owner[]; onChange: (owners: Owner[]) => void; label?: string }) {
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLFieldSetElement>(null);
  const nameOf = (owner: Owner) => typeof owner === "string" ? owner : users.find(user => user.id === owner)?.name ?? "Unknown";
  const remaining = users.filter(user => user.active && !value.includes(user.id));
  const addTyped = () => {
    const name = typed.replace(/\s+/g, " ").trim(), same = (other: string) => other.toLowerCase() === name.toLowerCase();
    if (name.length < 2) return;
    setTyped("");
    // Typing the name of someone who has an account picks the account.
    if (!value.some(owner => same(nameOf(owner)))) onChange([...value, remaining.find(user => same(user.name))?.id ?? name]);
  };
  // Saving straight after typing must not lose the name, so add it just before the form is sent.
  const latest = useRef(addTyped);
  latest.current = addTyped;
  useEffect(() => {
    const form = field.current?.closest("form");
    const beforeSave = () => flushSync(() => latest.current());
    form?.addEventListener("submit", beforeSave, true);
    return () => form?.removeEventListener("submit", beforeSave, true);
  }, []);
  return <fieldset className="owner-picker" ref={field}>
    <legend>{label}</legend>
    <div className="owner-picker-row">
      {value.map((owner, index) => <span className="owner-chip" key={owner}>
        <span>{nameOf(owner)}</span>{index === 0 && value.length > 1 && <small>Lead</small>}
        <button type="button" aria-label={`Remove ${nameOf(owner)}`} onClick={() => onChange(value.filter(item => item !== owner))}>×</button>
      </span>)}
      {remaining.length > 0 && <select aria-label="Add owner" value="" onChange={event => { const id = Number(event.target.value); if (id) onChange([...value, id]); }}>
        <option value="">{value.length ? "+ Add staff" : "Choose staff"}</option>
        {remaining.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
      </select>}
      <span className="owner-picker-name">
        <input aria-label="Owner without an account" placeholder="or type a name" maxLength={80} value={typed} onChange={event => setTyped(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && typed.trim()) { event.preventDefault(); addTyped(); } }} />
        {typed.trim().length > 1 && <button type="button" onClick={addTyped}>Add</button>}
      </span>
    </div>
  </fieldset>;
}
