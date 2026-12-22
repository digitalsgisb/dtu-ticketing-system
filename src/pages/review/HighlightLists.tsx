import { useState, type FormEvent } from "react";
import { api, json } from "../../api";
import { Modal } from "../../components/UI";
import type { AttentionData, Highlight, Highlights } from "./attention";
import type { SaveAttention } from "./NeedsAttention";

const kinds = [["wins", "Wins"], ["concerns", "Concerns"]] as const;
type Kind = typeof kinds[number][0];
type Suggestions = Record<Kind, Highlight[]>;

/** The month's top 3 wins and concerns inside the banner: suggested by the app until someone edits them. */
export function HighlightLists({ month, saved, suggestions, save, onOpen }: { month: string; saved: Highlights; suggestions: Suggestions; save: SaveAttention; onOpen: (id: number) => void }) {
  const [draft, setDraft] = useState<Highlights | null>(null);
  const shown = (kind: Kind) => saved[kind] ?? suggestions[kind].slice(0, 3);
  const submit = (next: Highlights) => {
    setDraft(null);
    const write = (highlights: Highlights) => (data: AttentionData) => ({ ...data, highlights });
    void save({ apply: write(next), undo: write(saved), request: () => api("/api/staff/monthly-review/highlights", json("PUT", { month, ...next })), failure: "The wins and concerns were not saved", retry: () => setDraft(next) });
  };
  return <div className="rv-highlights">
    {kinds.map(([kind, title]) => <div key={kind} className={`is-${kind}`}><h3>{title}</h3>
      {shown(kind).length ? <ol>{shown(kind).map((item, index) => <li key={index}>{item.projectId ? <button onClick={() => onOpen(item.projectId!)}>{item.text}</button> : item.text}</li>)}</ol> : <p>{kind === "wins" ? "None yet this month" : "None right now"}</p>}</div>)}
    <button className="rv-highlights-edit" onClick={() => setDraft(saved)}>Edit</button>
    {draft && <HighlightEditor start={draft} suggestions={suggestions} onSave={submit} onClose={() => setDraft(null)} />}
  </div>;
}

function HighlightEditor({ start, suggestions, onSave, onClose }: { start: Highlights; suggestions: Suggestions; onSave: (next: Highlights) => void; onClose: () => void }) {
  // null means "use the suggestions", so an untouched list keeps following the month.
  const [lists, setLists] = useState(start);
  const rows = (kind: Kind) => { const list = lists[kind] ?? suggestions[kind].slice(0, 3); return [0, 1, 2].map(index => list[index] ?? { text: "", projectId: null }); };
  const edit = (kind: Kind, index: number, text: string) => setLists(current => ({ ...current, [kind]: rows(kind).map((row, at) => at !== index ? row
    : { text, projectId: suggestions[kind].find(item => item.text === text)?.projectId ?? (text ? row.projectId : null) }) }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const clean = (kind: Kind) => lists[kind] && rows(kind).map(row => ({ ...row, text: row.text.trim() })).filter(row => row.text);
    onSave({ wins: clean("wins"), concerns: clean("concerns") });
  };
  return <Modal title="Wins and concerns" onClose={onClose}>
    <form className="form-stack rv-editor" onSubmit={submit}>
      {kinds.map(([kind, title]) => <fieldset key={kind} className="rv-highlight-fields"><legend>{title}</legend>
        {rows(kind).map((row, index) => <input key={index} aria-label={`${title.slice(0, -1)} ${index + 1}`} maxLength={160} list={`rv-suggest-${kind}`} value={row.text} onChange={event => edit(kind, index, event.target.value)} />)}
        <datalist id={`rv-suggest-${kind}`}>{suggestions[kind].slice(0, 12).map(item => <option key={item.text} value={item.text} />)}</datalist>
        {lists[kind] && <button type="button" className="rv-reset" onClick={() => setLists(current => ({ ...current, [kind]: null }))}>Use suggestions</button>}
      </fieldset>)}
      <div className="rv-editor-actions"><button className="button button-primary">Save changes</button><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button></div>
    </form>
  </Modal>;
}
