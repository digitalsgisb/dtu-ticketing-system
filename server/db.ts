import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import argon2 from "argon2";
import { config, paths } from "./config.js";
import { departmentCodeFor, departmentList } from "./departmentList.js";
import { malaysiaYear } from "./time.js";

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(paths.uploads, { recursive: true });
fs.mkdirSync(paths.backups, { recursive: true });

export const db = new Database(paths.database);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
CREATE TABLE IF NOT EXISTS counters (
  name TEXT NOT NULL,
  year INTEGER NOT NULL DEFAULT 0,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (name, year)
);

CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  email TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','lead','member')),
  language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en','ms')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ip_address TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  blocked_until TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_no TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  department_name TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  requester_email TEXT NOT NULL,
  requester_phone TEXT,
  current_problem TEXT NOT NULL,
  desired_outcome TEXT NOT NULL,
  expected_users INTEGER,
  urgency TEXT NOT NULL CHECK(urgency IN ('low','medium','high','critical')),
  target_date TEXT,
  public_origin TEXT,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','triage','needs_information','approved','rejected')),
  triage_notes TEXT,
  created_project_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  department_id INTEGER REFERENCES departments(id),
  department_name TEXT NOT NULL,
  owner_id INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','in_progress','on_hold','complete_monitoring','prototype','completed','cancelled')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high','critical')),
  start_date TEXT,
  due_date TEXT,
  progress INTEGER NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
  qr_token TEXT NOT NULL UNIQUE,
  source_request_id INTEGER REFERENCES project_requests(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS work_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_no TEXT NOT NULL UNIQUE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK(type IN ('task','issue')),
  completion_mode TEXT NOT NULL DEFAULT 'individual' CHECK(completion_mode IN ('individual','group')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high','critical')),
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','triaged','assigned','in_progress','waiting','resolved','closed')),
  assignee_id INTEGER REFERENCES users(id),
  reporter_name TEXT,
  reporter_department TEXT,
  reporter_email TEXT,
  reporter_phone TEXT,
  due_date TEXT,
  resolved_at TEXT,
  source TEXT NOT NULL DEFAULT 'staff' CHECK(source IN ('staff','qr','import')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS work_item_assignees (
  work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  completed_at TEXT,
  completion_comment_id INTEGER,
  PRIMARY KEY (work_item_id, user_id)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_item_id INTEGER REFERENCES work_items(id) ON DELETE CASCADE,
  project_request_id INTEGER REFERENCES project_requests(id) ON DELETE CASCADE,
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  public_visible INTEGER NOT NULL DEFAULT 0,
  is_completion INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(work_item_id IS NOT NULL OR project_request_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_item_id INTEGER REFERENCES work_items(id) ON DELETE CASCADE,
  project_request_id INTEGER REFERENCES project_requests(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  public_visible INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  next_action TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('planned','in_progress','on_hold','complete_monitoring','prototype','completed','cancelled')),
  progress INTEGER NOT NULL CHECK(progress BETWEEN 0 AND 100),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_update_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_update_id INTEGER NOT NULL REFERENCES project_updates(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  project_request_id INTEGER REFERENCES project_requests(id) ON DELETE SET NULL,
  project_update_id INTEGER REFERENCES project_updates(id) ON DELETE SET NULL,
  handover_url TEXT NOT NULL,
  message TEXT NOT NULL,
  handed_over_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  handed_over_by_name TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  email_sent INTEGER NOT NULL DEFAULT 0,
  email_error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS showcase_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  token TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT 'Systems built by DTU',
  intro TEXT NOT NULL DEFAULT 'A quick look at the digital tools created for our teams.',
  pc_eyebrow TEXT NOT NULL DEFAULT 'DTU · Digital solutions',
  show_pdf_export INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS showcase_projects (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  visible INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  title_override TEXT,
  summary_override TEXT,
  category TEXT NOT NULL DEFAULT '',
  image_mode TEXT NOT NULL DEFAULT 'latest' CHECK(image_mode IN ('latest','custom','none')),
  custom_image_name TEXT,
  custom_image_stored_name TEXT UNIQUE,
  custom_image_mime_type TEXT,
  custom_image_size INTEGER,
  detail_overview TEXT,
  story_eyebrow TEXT,
  story_title TEXT,
  overview_label TEXT,
  challenge_label TEXT,
  solution_label TEXT,
  functions_label TEXT,
  problem_statement TEXT,
  solution_description TEXT,
  features_text TEXT,
  impact_statement TEXT,
  contribution TEXT,
  technologies_text TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS showcase_project_gallery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_image_id INTEGER REFERENCES project_update_images(id) ON DELETE CASCADE,
  custom_image_name TEXT,
  custom_image_stored_name TEXT UNIQUE,
  custom_image_mime_type TEXT,
  custom_image_size INTEGER,
  caption TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(source_image_id IS NOT NULL OR custom_image_stored_name IS NOT NULL),
  UNIQUE(project_id, source_image_id)
);

CREATE TABLE IF NOT EXISTS showcase_story_images (
  project_id INTEGER NOT NULL REFERENCES showcase_projects(project_id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK(slot IN ('overview', 'challenge', 'solution')),
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(project_id, slot)
);

CREATE TABLE IF NOT EXISTS public_tracking_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  work_item_id INTEGER REFERENCES work_items(id) ON DELETE CASCADE,
  project_request_id INTEGER REFERENCES project_requests(id) ON DELETE CASCADE,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(work_item_id IS NOT NULL OR project_request_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('projects','tickets')),
  payload_json TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  committed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_work_status ON work_items(status);
CREATE INDEX IF NOT EXISTS idx_work_assignee ON work_items(assignee_id);
CREATE INDEX IF NOT EXISTS idx_work_project ON work_items(project_id);
CREATE INDEX IF NOT EXISTS idx_project_status ON projects(status);
CREATE INDEX IF NOT EXISTS idx_project_updates_project ON project_updates(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_update_images_update ON project_update_images(project_update_id);
CREATE INDEX IF NOT EXISTS idx_project_handovers_project ON project_handovers(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_links_project ON project_links(project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_showcase_projects_order ON showcase_projects(visible, sort_order);
CREATE INDEX IF NOT EXISTS idx_showcase_gallery_project ON showcase_project_gallery(project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_events(entity_type, entity_id);
`);

function ensureColumn(table: string, column: string, definition: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some(item => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function tableDefinition(table: string) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined;
  return row?.sql ?? "";
}

/**
 * SQLite can't change a CHECK, so the table is rebuilt from its own definition with the status added. Every column,
 * row, index and trigger is carried over; if a row or a link to it would be lost, nothing changes.
 */
function ensureStatusAllowsPrototype(table: "projects" | "project_updates") {
  const before = tableDefinition(table);
  if (before.includes("'prototype'")) return;
  const copy = `__${table}_prototype`;
  const sql = before.replace("'complete_monitoring',", "'complete_monitoring','prototype',").replace(new RegExp(`^CREATE TABLE\\s+["'\\[\`]?${table}["'\\]\`]?`, "i"), `CREATE TABLE ${copy}`);
  if (!sql.includes("'prototype'") || !sql.startsWith(`CREATE TABLE ${copy}`)) throw new Error(`Could not add the prototype status to ${table}`);
  const rows = (name: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n;
  const brokenLinks = () => (db.pragma("foreign_key_check") as unknown[]).length;
  db.pragma("foreign_keys = OFF");
  db.pragma("legacy_alter_table = ON");
  try {
    db.transaction(() => {
      const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') AND sql IS NOT NULL").all(table) as { sql: string }[];
      const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(table) as { seq: number } | undefined;
      const count = rows(table), broken = brokenLinks();
      db.exec(sql);
      db.exec(`INSERT INTO ${copy} SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${copy} RENAME TO ${table};`);
      extras.forEach(extra => db.exec(extra.sql));
      if (sequence) {
        db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(table);
        db.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES (?, ?)").run(table, sequence.seq);
      }
      if (rows(table) !== count || brokenLinks() > broken) throw new Error(`Adding the prototype status to ${table} would have lost records`);
    })();
  } finally {
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }
}

function ensureProjectStatusCheckAllowsMonitoring() {
  const needsProjects = !tableDefinition("projects").includes("'complete_monitoring'");
  const needsUpdates = !tableDefinition("project_updates").includes("'complete_monitoring'");
  if (!needsProjects && !needsUpdates) return;

  db.pragma("foreign_keys = OFF");
  db.pragma("legacy_alter_table = ON");
  try {
    db.transaction(() => {
      if (needsProjects) {
        db.exec(`
          ALTER TABLE projects RENAME TO __projects_status_migration_old;
          CREATE TABLE projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_no TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            department_id INTEGER REFERENCES departments(id),
            department_name TEXT NOT NULL,
            owner_id INTEGER REFERENCES users(id),
            status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','in_progress','on_hold','complete_monitoring','completed','cancelled')),
            priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high','critical')),
            start_date TEXT,
            due_date TEXT,
            progress INTEGER NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
            qr_token TEXT NOT NULL UNIQUE,
            source_request_id INTEGER REFERENCES project_requests(id),
            current_update TEXT NOT NULL DEFAULT '',
            next_action TEXT NOT NULL DEFAULT '',
            progress_updated_at TEXT,
            progress_updated_by INTEGER REFERENCES users(id),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          INSERT INTO projects(
            id, project_no, name, description, department_id, department_name, owner_id, status, priority,
            start_date, due_date, progress, qr_token, source_request_id, current_update, next_action,
            progress_updated_at, progress_updated_by, created_at, updated_at
          )
          SELECT id, project_no, name, description, department_id, department_name, owner_id, status, priority,
            start_date, due_date, progress, qr_token, source_request_id, current_update, next_action,
            progress_updated_at, progress_updated_by, created_at, updated_at
          FROM __projects_status_migration_old;
          DROP TABLE __projects_status_migration_old;
        `);
      }
      if (needsUpdates) {
        db.exec(`
          ALTER TABLE project_updates RENAME TO __project_updates_status_migration_old;
          CREATE TABLE project_updates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            author_name TEXT NOT NULL,
            body TEXT NOT NULL,
            next_action TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL CHECK(status IN ('planned','in_progress','on_hold','complete_monitoring','completed','cancelled')),
            progress INTEGER NOT NULL CHECK(progress BETWEEN 0 AND 100),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          INSERT INTO project_updates(id, project_id, author_user_id, author_name, body, next_action, status, progress, created_at)
          SELECT id, project_id, author_user_id, author_name, body, next_action, status, progress, created_at
          FROM __project_updates_status_migration_old;
          DROP TABLE __project_updates_status_migration_old;
        `);
      }
    })();
  } finally {
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_project_status ON projects(status);
    CREATE INDEX IF NOT EXISTS idx_project_updates_project ON project_updates(project_id, created_at DESC);
  `);
}

ensureColumn("projects", "current_update", "TEXT NOT NULL DEFAULT ''");
ensureColumn("projects", "reporting_category", "TEXT NOT NULL DEFAULT 'Other'");
ensureColumn("project_requests", "reporting_category", "TEXT NOT NULL DEFAULT 'Other'");
ensureColumn("projects", "next_action", "TEXT NOT NULL DEFAULT ''");
ensureColumn("projects", "progress_updated_at", "TEXT");
ensureColumn("projects", "progress_updated_by", "INTEGER REFERENCES users(id)");
ensureColumn("project_updates", "next_action", "TEXT NOT NULL DEFAULT ''");
ensureColumn("comments", "is_completion", "INTEGER NOT NULL DEFAULT 0");
const needsAssigneeCompletionMigration = !(db.prepare("PRAGMA table_info(work_item_assignees)").all() as { name: string }[])
  .some(column => column.name === "completed_at");
ensureColumn("work_item_assignees", "completed_at", "TEXT");
ensureColumn("work_item_assignees", "completion_comment_id", "INTEGER");
ensureColumn("work_items", "completion_mode", "TEXT NOT NULL DEFAULT 'individual' CHECK(completion_mode IN ('individual','group'))");
// Issues previously always completed once for the whole team. Preserve that
// behavior when enabling configurable completion methods for existing records.
db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
db.transaction(() => {
  const migration = "issue_completion_modes";
  if (!db.prepare("SELECT name FROM schema_migrations WHERE name = ?").get(migration)) {
    db.exec("UPDATE work_items SET completion_mode = 'group' WHERE type = 'issue'");
    db.prepare("INSERT INTO schema_migrations(name) VALUES (?)").run(migration);
  }
})();
ensureColumn("project_requests", "public_origin", "TEXT");
ensureColumn("showcase_projects", "detail_overview", "TEXT");
ensureColumn("showcase_projects", "category", "TEXT NOT NULL DEFAULT ''");
ensureColumn("showcase_settings", "show_pdf_export", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("showcase_settings", "pc_eyebrow", "TEXT NOT NULL DEFAULT 'DTU · Digital solutions'");
ensureColumn("showcase_projects", "story_eyebrow", "TEXT");
ensureColumn("showcase_projects", "story_title", "TEXT");
ensureColumn("showcase_projects", "overview_label", "TEXT");
ensureColumn("showcase_projects", "challenge_label", "TEXT");
ensureColumn("showcase_projects", "solution_label", "TEXT");
ensureColumn("showcase_projects", "functions_label", "TEXT");
ensureColumn("showcase_projects", "problem_statement", "TEXT");
ensureColumn("showcase_projects", "solution_description", "TEXT");
ensureColumn("showcase_projects", "features_text", "TEXT");
ensureColumn("showcase_projects", "impact_statement", "TEXT");
ensureColumn("showcase_projects", "contribution", "TEXT");
ensureColumn("showcase_projects", "technologies_text", "TEXT");
ensureProjectStatusCheckAllowsMonitoring();
db.exec(`CREATE TABLE IF NOT EXISTS project_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
ensureColumn("projects", "group_id", "INTEGER REFERENCES project_groups(id) ON DELETE SET NULL");
// A portfolio has one QR code for every project in it, so it carries its own public token.
ensureColumn("project_groups", "qr_token", "TEXT");
// When a portfolio starts its later phases: develop, user testing, handover. Research, the first, starts with its first project.
for (const phase of [1, 2, 3]) ensureColumn("project_groups", `phase${phase}_date`, "TEXT");
// When the portfolio starts and should be finished; without them it starts with its first project and ends with its last.
ensureColumn("project_groups", "start_date", "TEXT");
ensureColumn("project_groups", "due_date", "TEXT");
// start_date and due_date are the plan; these are when the work really started and finished.
ensureColumn("projects", "actual_start", "TEXT");
ensureColumn("projects", "actual_end", "TEXT");
// The same later phases for a project outside a portfolio. Empty ones are estimated from its plan.
for (const phase of [1, 2, 3]) ensureColumn("projects", `phase${phase}_date`, "TEXT");
ensureStatusAllowsPrototype("projects");
ensureStatusAllowsPrototype("project_updates");
{
  const missing = db.prepare("SELECT id FROM project_groups WHERE qr_token IS NULL").all() as { id: number }[];
  const setToken = db.prepare("UPDATE project_groups SET qr_token = ? WHERE id = ?");
  missing.forEach(({ id }) => setToken.run(crypto.randomBytes(18).toString("base64url"), id));
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_project_groups_qr_token ON project_groups(qr_token)");
db.exec("CREATE INDEX IF NOT EXISTS idx_projects_group ON projects(group_id)");
// Several owners per project; projects.owner_id stays as the first (lead) owner.
db.exec(`CREATE TABLE IF NOT EXISTS project_owners (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, user_id)
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_project_owners_user ON project_owners(user_id)");
// Bring single owners (older rows, and projects made from approved requests) into the owners list.
db.exec(`INSERT OR IGNORE INTO project_owners(project_id, user_id, sort_order)
  SELECT p.id, p.owner_id, -1 FROM projects p WHERE p.owner_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM project_owners po WHERE po.project_id = p.id AND po.user_id = p.owner_id)`);
// Owners without an account, such as the employee who built a system for their own department.
db.exec(`CREATE TABLE IF NOT EXISTS project_owner_names (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, name)
)`);
// Roadmap items shown on the Monthly review timeline; typed by hand, optionally linked to a project or a portfolio.
db.exec(`CREATE TABLE IF NOT EXISTS roadmap_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL,
  end_date TEXT,
  state TEXT NOT NULL DEFAULT 'planned' CHECK(state IN ('planned','in_progress','done')),
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  group_id INTEGER REFERENCES project_groups(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
// Digital Tree: where each department sits, its champion, who else uses a project, and monthly adoption.
ensureColumn("departments", "tree_tier", "INTEGER");
ensureColumn("departments", "sort_order", "INTEGER NOT NULL DEFAULT 100");
ensureColumn("departments", "subtitle", "TEXT NOT NULL DEFAULT ''");
ensureColumn("departments", "champion_name", "TEXT");
ensureColumn("departments", "champion_photo", "TEXT");
ensureColumn("departments", "champion_photo_type", "TEXT");
db.exec(`CREATE TABLE IF NOT EXISTS project_departments (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, department_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS project_adoption (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  active_users INTEGER NOT NULL,
  target_users INTEGER,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, department_id, month)
)`);
// Needs attention: issues and decisions people add, what a flagged project needs, and the banner's edited wins and concerns.
db.exec(`CREATE TABLE IF NOT EXISTS attention_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('issue','decision')),
  need TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  month TEXT NOT NULL,
  resolved_month TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
db.exec(`CREATE TABLE IF NOT EXISTS attention_notes (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  need TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, month)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS project_group_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES project_groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_project_group_links_group ON project_group_links(group_id, sort_order)");
db.exec(`CREATE TABLE IF NOT EXISTS dtu_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  log_date TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('stable','minor','issue','down')),
  summary TEXT NOT NULL DEFAULT '',
  action_taken TEXT NOT NULL DEFAULT '',
  resolved INTEGER NOT NULL DEFAULT 1 CHECK(resolved IN (0, 1)),
  resolved_at TEXT,
  resolved_by_name TEXT,
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_dtu_logs_project_date ON dtu_logs(project_id, log_date DESC, created_at DESC)");
db.exec("CREATE INDEX IF NOT EXISTS idx_dtu_logs_open ON dtu_logs(project_id, resolved)");
db.exec("CREATE INDEX IF NOT EXISTS idx_work_item_assignees_user ON work_item_assignees(user_id, work_item_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)");
db.exec("INSERT OR IGNORE INTO work_item_assignees(work_item_id, user_id) SELECT id, assignee_id FROM work_items WHERE assignee_id IS NOT NULL");
if (needsAssigneeCompletionMigration) {
  db.transaction(() => {
    db.exec(`UPDATE work_item_assignees AS a SET completion_comment_id = (
      SELECT c.id FROM comments c JOIN work_items w ON w.id = c.work_item_id
      WHERE c.work_item_id = a.work_item_id AND c.author_user_id = a.user_id AND c.is_completion = 1
        AND w.status IN ('resolved', 'closed') ORDER BY c.id DESC LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM comments c JOIN work_items w ON w.id = c.work_item_id
      WHERE c.work_item_id = a.work_item_id AND c.author_user_id = a.user_id AND c.is_completion = 1
        AND w.status IN ('resolved', 'closed')
    )`);
    db.exec(`UPDATE work_item_assignees SET completed_at =
      (SELECT created_at FROM comments WHERE id = completion_comment_id)
      WHERE completion_comment_id IS NOT NULL`);
    db.exec(`UPDATE work_item_assignees AS a SET completed_at = (
      SELECT COALESCE(w.resolved_at, w.updated_at) FROM work_items w WHERE w.id = a.work_item_id
    ) WHERE completed_at IS NULL AND EXISTS (
      SELECT 1 FROM work_items w WHERE w.id = a.work_item_id AND w.status IN ('resolved', 'closed')
    ) AND (SELECT COUNT(*) FROM work_item_assignees other WHERE other.work_item_id = a.work_item_id) = 1`);
    db.exec(`UPDATE work_items SET status = 'in_progress', resolved_at = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE type = 'task' AND completion_mode = 'individual' AND status IN ('resolved', 'closed')
        AND EXISTS (SELECT 1 FROM work_item_assignees a WHERE a.work_item_id = work_items.id AND a.completed_at IS NULL)`);
  })();
}

function ensureShowcaseSettings() {
  db.prepare(`
    INSERT OR IGNORE INTO showcase_settings(id, token) VALUES (1, ?)
  `).run(crypto.randomBytes(24).toString("base64url"));
}

ensureShowcaseSettings();

export function nextIdentifier(kind: "REQ" | "PRJ" | "TKT") {
  const year = kind === "PRJ" ? 0 : malaysiaYear();
  const row = db.prepare("SELECT value FROM counters WHERE name = ? AND year = ?").get(kind, year) as { value: number } | undefined;
  const next = (row?.value ?? 0) + 1;
  db.prepare(`
    INSERT INTO counters(name, year, value) VALUES(?, ?, ?)
    ON CONFLICT(name, year) DO UPDATE SET value = excluded.value
  `).run(kind, year, next);
  if (kind === "PRJ") return `PRJ-${String(next).padStart(4, "0")}`;
  return `${kind}-${year}-${String(next).padStart(kind === "TKT" ? 6 : 4, "0")}`;
}

/** Add any missing department and give each its place on the tree. A department already set up in Admin keeps its name. */
function seedDepartments() {
  // DTU was off the tree for a while; clearing its tier lets the list below put it back.
  db.prepare("UPDATE departments SET tree_tier = NULL WHERE code = 'DTU' AND tree_tier = 0").run();
  // These two were first listed as Production 1 and Production 2. A name changed by hand in Admin is left alone.
  for (const [code, before, name] of [["PROD1", "Production 1", "Roll Making"], ["PROD2", "Production 2", "Conversion"]]) {
    const renamed = db.prepare("UPDATE OR IGNORE departments SET name = ?, subtitle = ? WHERE code = ? AND name = ?").run(name, before, code, before).changes;
    if (renamed) db.prepare("UPDATE projects SET department_name = ? WHERE department_name = ? AND department_id = (SELECT id FROM departments WHERE code = ?)").run(name, before, code);
  }
  // Tier 0 keeps a department off the tree and out of the project lists. Left over from before the fixed list: "Production" could be Production 1 or 2, and "Management" is not a department.
  db.prepare("UPDATE departments SET tree_tier = 0 WHERE tree_tier IS NULL AND lower(trim(name)) IN ('production', 'management')").run();
  departmentList.forEach((item, index) => {
    const rows = db.prepare("SELECT id, name, code, tree_tier FROM departments").all() as { id: number; name: string; code: string; tree_tier: number | null }[];
    const known = rows.find(row => row.code.toUpperCase() === item.code) ?? rows.find(row => row.name.toLowerCase() === item.name.toLowerCase() || departmentCodeFor(row.name) === item.code);
    if (!known) db.prepare("INSERT INTO departments(name, code, subtitle, tree_tier, sort_order) VALUES (?, ?, ?, ?, ?)").run(item.name, item.code, item.subtitle, item.tier, index);
    else if (known.tree_tier === null) db.prepare("UPDATE departments SET code = ?, subtitle = ?, tree_tier = ?, sort_order = ? WHERE id = ?").run(item.code, item.subtitle, item.tier, index, known.id);
  });
}

export async function seedDatabase() {
  seedDepartments();
  const count = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
  if (count.count === 0) {
    if (config.isProduction && ["ChangeMe123!", "REPLACE_WITH_A_LONG_TEMPORARY_PASSWORD"].includes(config.initialAdminPassword)) {
      throw new Error("Set a private INITIAL_ADMIN_PASSWORD in /etc/dtu-control.env before the first production start");
    }
    const hash = await argon2.hash(config.initialAdminPassword, { type: argon2.argon2id });
    db.prepare(`
      INSERT INTO users(username, name, email, password_hash, role, must_change_password)
      VALUES (?, 'DTU Administrator', NULL, ?, 'admin', 1)
    `).run(config.initialAdminUsername, hash);
  }
}

export function resetDatabaseForTests() {
  if (process.env.NODE_ENV !== "test") return;
  for (const table of [
    "attention_items", "attention_notes", "project_adoption", "project_departments", "roadmap_items", "showcase_story_images", "showcase_project_gallery", "showcase_projects", "showcase_settings", "project_handovers", "project_update_images", "project_updates", "project_links", "attachments", "comments", "notifications", "audit_events", "public_tracking_tokens",
    "dtu_logs", "push_subscriptions", "work_item_assignees", "work_items", "projects", "project_group_links", "project_groups", "project_requests", "sessions", "login_attempts",
    "import_batches", "users", "departments", "counters"
  ]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  ensureShowcaseSettings();
}
