import { app } from "./app.js";
import { config } from "./config.js";
import { db, seedDatabase } from "./db.js";
import { placeProjectsByName } from "./departments.js";
import { notify } from "./services.js";
import { malaysiaDate } from "./time.js";
import { iotMonitor } from "./iotMonitor.js";

await seedDatabase();
placeProjectsByName();
iotMonitor.start();

const server = app.listen(config.port, "0.0.0.0", () => {
  console.log(`DTU Control Centre listening on http://0.0.0.0:${config.port}`);
});

const deadlineTimer = setInterval(() => {
  const today = malaysiaDate();
  const reminderEnd = malaysiaDate(3);
  const users = db.prepare("SELECT id FROM users WHERE active = 1").all() as { id: number }[];
  for (const user of users) {
    const items = db.prepare(`
      SELECT w.id, w.ticket_no, w.title, w.due_date FROM work_items w
      JOIN work_item_assignees a ON a.work_item_id = w.id
      WHERE a.user_id = ? AND w.status NOT IN ('resolved','closed')
        AND w.due_date BETWEEN ? AND ?
        AND NOT EXISTS (
          SELECT 1 FROM notifications n WHERE n.user_id = ? AND n.type = 'deadline'
            AND n.link = '/tickets/' || w.id AND date(n.created_at, '+8 hours') = ?
        )
    `).all(user.id, today, reminderEnd, user.id, today) as { id: number; ticket_no: string; title: string; due_date: string }[];
    for (const item of items) notify(user.id, "deadline", `${item.ticket_no} is due soon`, `${item.title} · ${item.due_date}`, `/tickets/${item.id}`);
  }
}, 60 * 60 * 1000);
deadlineTimer.unref();

function shutdown() {
  iotMonitor.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
