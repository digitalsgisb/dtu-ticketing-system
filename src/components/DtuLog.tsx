import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, json } from "../api";
import { formatLogDay, formatLogTime, severities, severityLabel, shiftDay, type LogEntry, type LogSeverity, type ProjectLog } from "../dtuLog";
import { useLiveRefresh } from "../live";
import "./dtu-log.css";

type Draft = { severity: LogSeverity | null; summary: string; actionTaken: string; resolved: boolean };
const emptyDraft: Draft = { severity: null, summary: "", actionTaken: "", resolved: true };

function readDraft(key: string): Draft {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    return saved && typeof saved === "object" ? { ...emptyDraft, ...saved } : emptyDraft;
  } catch { return emptyDraft; }
}

function writeDraft(key: string, draft: Draft) {
  try {
    if (draft.severity && draft.severity !== "stable" || draft.summary || draft.actionTaken) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch { /* storage can be unavailable; the draft simply is not kept */ }
}

type Confirmation = { entry: LogEntry; text: string };

const severityRank: Record<LogSeverity, number> = { stable: 0, minor: 1, issue: 2, down: 3 };
const utcStamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const needsFollowUp = (entry: LogEntry) => entry.severity !== "stable" && !entry.resolved;

/** The log as it will look once the server has this entry: in the list, on its day, and in "Still open" if unresolved. */
function withEntry(log: ProjectLog, entry: LogEntry): ProjectLog {
  return {
    ...log,
    entries: [entry, ...log.entries],
    open: needsFollowUp(entry) ? [entry, ...log.open] : log.open,
    days: log.days.map(day => day.date !== entry.log_date ? day : {
      ...day,
      count: day.count + 1,
      severity: !day.severity || severityRank[entry.severity] > severityRank[day.severity] ? entry.severity : day.severity
    })
  };
}

function withoutEntry(log: ProjectLog, entry: LogEntry): ProjectLog {
  return {
    ...log,
    entries: log.entries.filter(item => item.id !== entry.id),
    open: log.open.filter(item => item.id !== entry.id),
    days: log.days.map(day => {
      if (day.date !== entry.log_date) return day;
      const rest = log.entries.filter(item => item.id !== entry.id && item.log_date === day.date);
      return { ...day, count: Math.max(0, day.count - 1), severity: rest.length ? rest.reduce<LogSeverity>((worst, item) => severityRank[item.severity] > severityRank[worst] ? item.severity : worst, "stable") : day.count > 1 ? day.severity : null };
    })
  };
}

export function DtuLog({ projectId, canLog, user, embedded = false }: { projectId: number; canLog: boolean; user: { id: number; role: string; name?: string } | null; embedded?: boolean }) {
  const draftKey = `dtu-log-draft-${projectId}`;
  const [log, setLog] = useState<ProjectLog | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft>(() => readDraft(draftKey));
  const [logDate, setLogDate] = useState<string | null>(null);
  const [focusDay, setFocusDay] = useState<string | null>(null);
  // Entries appear the moment they are logged; refreshes wait until the server has caught up.
  const pending = useRef(0);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const fetchLog = useCallback(() => api<ProjectLog>(`/api/staff/projects/${projectId}/logs`).then(next => { if (Array.isArray(next?.days)) setLog(next); }).catch(e => setError(e.message)), [projectId]);
  const load = useCallback(() => pending.current ? Promise.resolve() : fetchLog(), [fetchLog]);
  useLiveRefresh(load);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => writeDraft(draftKey, draft), [draftKey, draft]);
  useEffect(() => {
    if (!confirmation) return;
    const timer = window.setTimeout(() => setConfirmation(null), 8000);
    return () => window.clearTimeout(timer);
  }, [confirmation]);

  const today = log?.today ?? "";
  const targetDate = logDate ?? today;
  const composing = Boolean(draft.severity && draft.severity !== "stable") || (draft.severity === "stable" && Boolean(draft.summary));
  const visibleEntries = useMemo(() => (log?.entries ?? []).filter(entry => !focusDay || entry.log_date === focusDay), [log, focusDay]);
  const groupedEntries = useMemo(() => {
    const groups = new Map<string, LogEntry[]>();
    for (const entry of visibleEntries) groups.set(entry.log_date, [...(groups.get(entry.log_date) ?? []), entry]);
    return [...groups.entries()];
  }, [visibleEntries]);

  const shell = embedded ? "dtu-log is-embedded" : "panel dtu-log";
  if (!log) return <section className={shell} aria-busy="true">{!embedded && <div className="panel-heading"><div><span className="eyebrow">System stability</span><h2>DTU log</h2></div></div>}{error ? <p className="dtu-log-error">{error}</p> : <div className="dtu-log-strip is-loading" />}</section>;

  const dateOptions = Array.from({ length: 1 + Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${log.earliestDate}T00:00:00Z`)) / 86_400_000) }, (_, index) => shiftDay(today, -index));
  const todayDay = log.days.at(-1);
  const relativeDay = targetDate === today ? "today" : targetDate === shiftDay(today, -1) ? "yesterday" : `on ${formatLogDay(targetDate)}`;

  const submit = async (severity: LogSeverity, note: Draft = draft) => {
    setError("");
    const resolved = severity === "stable" ? true : note.resolved;
    const temp: LogEntry = { id: -Date.now(), project_id: projectId, log_date: targetDate, severity, summary: note.summary.trim(), action_taken: note.actionTaken.trim(), resolved,
      resolved_at: null, resolved_by_name: null, author_user_id: user?.id ?? null, author_name: user?.name ?? "You", created_at: utcStamp() };
    setLog(current => current && withEntry(current, temp));
    setDraft(emptyDraft);
    setConfirmation({ entry: temp, text: `${severityLabel(severity)} logged ${relativeDay}` });
    pending.current++;
    try {
      const { entry } = await api<{ entry: LogEntry }>(`/api/staff/projects/${projectId}/logs`, json("POST", {
        severity, summary: note.summary, actionTaken: note.actionTaken, resolved, logDate: targetDate
      }));
      setLog(current => current && { ...current, entries: current.entries.map(item => item.id === temp.id ? entry : item), open: current.open.map(item => item.id === temp.id ? entry : item) });
      setConfirmation(current => current?.entry.id === temp.id ? { ...current, entry } : current);
      pending.current--;
      await fetchLog();
    } catch (err) {
      pending.current--;
      setLog(current => current && withoutEntry(current, temp));
      setConfirmation(current => current?.entry.id === temp.id ? null : current);
      if (severity !== "stable" || note.summary) setDraft({ ...note, severity });
      setError(`Not logged. ${(err as Error).message}`);
    }
  };

  const choose = (severity: LogSeverity) => {
    setConfirmation(null);
    if (severity === "stable" && !composing) return void submit("stable", emptyDraft);
    setDraft(current => ({ ...current, severity, resolved: severity === "stable" || severity === "minor" ? true : current.severity === severity ? current.resolved : false }));
    requestAnimationFrame(() => noteRef.current?.focus());
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (draft.severity && canSave) void submit(draft.severity);
  };
  const canSave = Boolean(draft.severity) && (draft.severity === "stable" || draft.summary.trim().length >= 3);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canSave && draft.severity) { event.preventDefault(); void submit(draft.severity); }
    if (event.key === "Escape") { event.stopPropagation(); setDraft(current => ({ ...current, severity: null })); }
  };

  /** Take an entry off the screen at once and put it back if the server keeps it. */
  const dropEntry = async (entry: LogEntry) => {
    setLog(current => current && withoutEntry(current, entry));
    pending.current++;
    try { await api(`/api/staff/logs/${entry.id}`, { method: "DELETE" }); pending.current--; await fetchLog(); }
    catch (err) { pending.current--; setLog(current => current && withEntry(current, entry)); setError(`Not removed. ${(err as Error).message}`); }
  };
  const undo = async () => {
    if (!confirmation || confirmation.entry.id < 0) return;
    const { entry } = confirmation;
    setConfirmation(null);
    await dropEntry(entry);
  };
  const setResolved = async (entry: LogEntry, resolved: boolean) => {
    setLog(current => current && ({
      ...current,
      entries: current.entries.map(item => item.id === entry.id ? { ...item, resolved } : item),
      open: resolved ? current.open.filter(item => item.id !== entry.id) : current.open
    }));
    pending.current++;
    try { await api(`/api/staff/logs/${entry.id}`, json("PATCH", { resolved })); }
    catch (err) { setError((err as Error).message); }
    finally { pending.current--; void fetchLog(); }
  };
  const remove = async (entry: LogEntry) => {
    if (!window.confirm(`Remove this ${severityLabel(entry.severity).toLowerCase()} entry from ${formatLogDay(entry.log_date, today)}? This can't be undone.`)) return;
    await dropEntry(entry);
  };
  const pickDay = (date: string) => {
    const next = focusDay === date ? null : date;
    setFocusDay(next);
    if (canLog) setLogDate(next && next >= log.earliestDate ? next : null);
  };
  const canRemove = (entry: LogEntry) => Boolean(user && (entry.author_user_id === user.id || user.role === "admin"));

  return <section className={shell} id="dtu-log">
    <div className={embedded ? "dtu-log-top" : "panel-heading"}>
      {!embedded && <div><span className="eyebrow">System stability</span><h2>DTU log</h2></div>}
      <p className="dtu-log-today">{todayDay?.severity ? <><i className={`dtu-dot is-${todayDay.severity}`} />Today: {severityLabel(todayDay.severity)}{todayDay.count > 1 ? `, ${todayDay.count} entries` : ""}</> : "Not logged today"}</p>
    </div>

    <div className="dtu-log-strip" role="group" aria-label="Last 14 days. Choose a day to see its entries.">
      {log.days.map(day => <button
        type="button"
        key={day.date}
        className={`dtu-day is-${day.severity ?? "empty"}${day.date === today ? " is-today" : ""}${focusDay === day.date ? " is-focused" : ""}`}
        aria-pressed={focusDay === day.date}
        aria-label={`${formatLogDay(day.date, today, "long")}: ${day.severity ? `${severityLabel(day.severity)}, ${day.count} ${day.count === 1 ? "entry" : "entries"}` : "nothing logged"}`}
        title={`${formatLogDay(day.date, today)} · ${day.severity ? severityLabel(day.severity) : "Not logged"}`}
        onClick={() => pickDay(day.date)}
      ><i /></button>)}
    </div>
    <div className="dtu-log-strip-scale"><span>{formatLogDay(log.days[0].date)}</span><span>Today</span></div>

    {canLog && <form className={`dtu-log-composer${composing ? " is-open" : ""}`} onSubmit={save} onKeyDown={onKeyDown}>
      <div className="dtu-log-question">
        <h3>How did it run {relativeDay}?</h3>
        <label className="dtu-log-date"><span className="dtu-sr-only">Log date</span>
          <select value={targetDate} onChange={event => setLogDate(event.target.value === today ? null : event.target.value)}>
            {dateOptions.map(date => <option key={date} value={date}>{formatLogDay(date, today)}</option>)}
          </select>
        </label>
      </div>
      <div className="dtu-severity-picker" role="group" aria-label="How the system ran">
        {severities.map(option => <button
          type="button"
          key={option.value}
          className={`dtu-severity is-${option.value}${draft.severity === option.value && composing ? " is-selected" : ""}`}
          aria-pressed={draft.severity === option.value && composing}
          onClick={() => choose(option.value)}
        ><i className={`dtu-dot is-${option.value}`} /><strong>{option.label}</strong>{option.value === "stable" && !composing && <small>One tap</small>}</button>)}
      </div>

      <div className="dtu-log-note" aria-hidden={!composing} inert={!composing ? true : undefined}>
        <div className="dtu-log-note-inner">
          <label><span>What happened?</span>
            <textarea ref={noteRef} rows={2} maxLength={1000} value={draft.summary} onChange={event => setDraft({ ...draft, summary: event.target.value })} placeholder={draft.severity === "stable" ? "Optional" : "e.g. Gateway offline 20 min"} />
          </label>
          {draft.severity !== "stable" && <label><span>Action taken <em>Optional</em></span>
            <textarea rows={1} maxLength={1000} value={draft.actionTaken} onChange={event => setDraft({ ...draft, actionTaken: event.target.value })} placeholder="e.g. Restarted gateway" />
          </label>}
          <div className="dtu-log-note-actions">
            {draft.severity !== "stable" && <label className="dtu-resolved-toggle"><input type="checkbox" checked={draft.resolved} onChange={event => setDraft({ ...draft, resolved: event.target.checked })} /><span>Resolved</span></label>}
            <button type="button" className="button button-secondary" onClick={() => setDraft({ ...draft, severity: null })}>Cancel</button>
            <button className="button button-primary" disabled={!canSave}>Save</button>
          </div>
        </div>
      </div>
    </form>}

    <div className="dtu-log-feedback" aria-live="polite">
      {confirmation && <p className="dtu-log-confirmation"><span>{confirmation.text}</span><button type="button" disabled={confirmation.entry.id < 0} onClick={() => void undo()}>Undo</button></p>}
      {error && <p className="dtu-log-error">{error}</p>}
    </div>

    {!focusDay && log.open.length > 0 && <div className="dtu-log-open">
      <h3>Still open <span>{log.open.length}</span></h3>
      <ul>{log.open.map(entry => <EntryRow key={entry.id} entry={entry} today={today} showDate canResolve={canLog} canRemove={canRemove(entry)} onResolve={setResolved} onRemove={remove} />)}</ul>
    </div>}

    <div className="dtu-log-history">
      {focusDay && <p className="dtu-log-filter"><span>{formatLogDay(focusDay, today, "long")}</span><button type="button" onClick={() => pickDay(focusDay)}>Show all</button></p>}
      {groupedEntries.length
        ? groupedEntries.map(([date, entries]) => <section key={date} className="dtu-log-day">
          <h4>{formatLogDay(date, today, "long")}</h4>
          <ul>{entries.map(entry => <EntryRow key={entry.id} entry={entry} today={today} canResolve={canLog} canRemove={canRemove(entry)} onResolve={setResolved} onRemove={remove} />)}</ul>
        </section>)
        : <p className="dtu-log-empty">{focusDay ? "Nothing logged." : "No entries in 30 days."}</p>}
    </div>
  </section>;
}

function EntryRow({ entry, today, showDate, canResolve, canRemove, onResolve, onRemove }: {
  entry: LogEntry; today: string; showDate?: boolean; canResolve: boolean; canRemove: boolean;
  onResolve: (entry: LogEntry, resolved: boolean) => void; onRemove: (entry: LogEntry) => void;
}) {
  const needsResolving = entry.severity !== "stable";
  return <li className={`dtu-entry is-${entry.severity}${needsResolving && !entry.resolved ? " is-open" : ""}${entry.id < 0 ? " is-pending" : ""}`}>
    <i className={`dtu-dot is-${entry.severity}`} aria-hidden="true" />
    <div className="dtu-entry-body">
      <p><strong>{severityLabel(entry.severity)}</strong>{entry.summary ? ` · ${entry.summary}` : ""}</p>
      {entry.action_taken && <p className="dtu-entry-action">Action: {entry.action_taken}</p>}
      <small>{entry.author_name}{showDate ? `, ${formatLogDay(entry.log_date, today)}` : ""} at {formatLogTime(entry.created_at)}{needsResolving && entry.resolved && entry.resolved_by_name ? `, resolved by ${entry.resolved_by_name}` : ""}</small>
    </div>
    {entry.id > 0 && <div className="dtu-entry-actions">
      {needsResolving && canResolve && (entry.resolved
        ? <button type="button" onClick={() => onResolve(entry, false)}>Reopen</button>
        : <button type="button" className="is-primary" onClick={() => onResolve(entry, true)}>Resolve</button>)}
      {canRemove && <button type="button" onClick={() => onRemove(entry)} aria-label={`Remove ${severityLabel(entry.severity)} entry`}>Remove</button>}
    </div>}
  </li>;
}
