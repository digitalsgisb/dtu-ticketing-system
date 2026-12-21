import "./owner-picker.css";

type User = { id: number; name: string; active?: number | boolean };

/** Choose one or more project owners. The first one chosen is the lead; the order is kept. */
export function OwnerPicker({ users, value, onChange, label = "Owners" }: { users: User[]; value: number[]; onChange: (ids: number[]) => void; label?: string }) {
  const byId = new Map(users.map(user => [user.id, user]));
  const remaining = users.filter(user => user.active && !value.includes(user.id));
  return <fieldset className="owner-picker">
    <legend>{label}</legend>
    <div className="owner-picker-row">
      {value.map((id, index) => <span className="owner-chip" key={id}>
        <span>{byId.get(id)?.name ?? "Unknown"}</span>{index === 0 && value.length > 1 && <small>Lead</small>}
        <button type="button" aria-label={`Remove ${byId.get(id)?.name ?? "owner"}`} onClick={() => onChange(value.filter(item => item !== id))}>×</button>
      </span>)}
      {remaining.length > 0 && <select aria-label="Add owner" value="" onChange={event => { const id = Number(event.target.value); if (id) onChange([...value, id]); }}>
        <option value="">{value.length ? "+ Add owner" : "Choose owners"}</option>
        {remaining.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
      </select>}
      {!value.length && !remaining.length && <span className="owner-picker-empty">No staff to choose</span>}
    </div>
  </fieldset>;
}
