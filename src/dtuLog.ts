export type LogSeverity = "stable" | "minor" | "issue" | "down";

export type LogEntry = {
  id: number;
  project_id: number;
  log_date: string;
  severity: LogSeverity;
  summary: string;
  action_taken: string;
  resolved: boolean;
  resolved_at: string | null;
  resolved_by_name: string | null;
  author_user_id: number | null;
  author_name: string;
  created_at: string;
};

export type LogSinceUpdate = {
  since: string | null;
  total: number;
  days: number;
  stable: number;
  minor: number;
  issue: number;
  down: number;
  open: number;
  highlights: LogEntry[];
};

export type ProjectLog = {
  today: string;
  earliestDate: string;
  days: Array<{ date: string; severity: LogSeverity | null; count: number }>;
  entries: LogEntry[];
  open: LogEntry[];
  sinceLastUpdate: LogSinceUpdate;
};

export const severities: Array<{ value: LogSeverity; label: string }> = [
  { value: "stable", label: "Stable" },
  { value: "minor", label: "Minor" },
  { value: "issue", label: "Issue" },
  { value: "down", label: "Down" }
];

export const severityLabel = (value: LogSeverity) => severities.find(item => item.value === value)?.label ?? value;

/** Plain-date formatting that never shifts a YYYY-MM-DD across a time zone boundary. */
export function formatLogDay(date: string, today?: string, style: "short" | "long" = "short") {
  if (today && date === today) return "Today";
  if (today && date === shiftDay(today, -1)) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    weekday: style === "long" ? "long" : "short",
    day: "numeric",
    month: "short"
  }).format(new Date(`${date}T00:00:00Z`));
}

/** Clock time for a server UTC timestamp ("YYYY-MM-DD HH:MM:SS"). */
export function formatLogTime(value: string) {
  const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
}

export function shiftDay(date: string, offset: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

/** One readable line a progress update can carry, built from the log since the last update. */
export function logSummaryLine(since: LogSinceUpdate) {
  if (!since.total) return "";
  const counts = (["stable", "minor", "issue", "down"] as const)
    .filter(severity => since[severity])
    .map(severity => `${since[severity]} ${severityLabel(severity).toLowerCase()}`)
    .join(", ");
  const notes = since.highlights.map(entry => {
    const action = entry.action_taken ? `; ${entry.action_taken}` : "";
    return `${entry.summary}${action} (${entry.resolved ? "resolved" : "still open"})`;
  });
  return [`System log over ${since.days} day${since.days === 1 ? "" : "s"}: ${counts}.`, ...notes.map(note => `- ${note}`)].join("\n");
}
