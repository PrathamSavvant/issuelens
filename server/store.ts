import { summarize } from './insights.ts';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Mode, RecentRun, Report, Run, Status, Timeline } from './contracts.ts';

export function createStore(filename: string) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, owner TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS runs_owner_updated ON runs(owner, json_extract(body, '$.updatedAt') DESC);`);
  const read = db.prepare('SELECT body FROM runs WHERE id = ? AND owner = ?');
  const insert = db.prepare('INSERT INTO runs (id, owner, status, body) VALUES (?, ?, ?, ?)');
  const update = db.prepare('UPDATE runs SET status = ?, body = ? WHERE id = ? AND owner = ? AND status = ?');

  function get(id: string, owner: string): Run | null {
    const row = read.get(id, owner);
    return row ? JSON.parse(String(row.body)) as Run : null;
  }

  function change(id: string, owner: string, from: Status[], mutate: (current: Run) => void) {
    const run = get(id, owner);
    if (!run || !from.includes(run.status)) return null;
    const previous = run.status;
    mutate(run);
    run.updatedAt = new Date().toISOString();
    return update.run(run.status, JSON.stringify(run), id, owner, previous).changes ? run : null;
  }

  function event(run: Run, item: Omit<Timeline, 'at'>) { run.events.push({ ...item, at: new Date().toISOString() }); }

  function create(owner: string, issue: number, mode: Mode, report?: Report, github?: Pick<Run, 'repository' | 'localChecks' | 'writable'>): Run {
    const now = new Date().toISOString();
    const run: Run = { id: randomUUID(), issue, mode, status: 'queued', createdAt: now, updatedAt: now, events: [], proposal: null, action: null };
    if (github) Object.assign(run, github);
    if (report) run.report = report;
    insert.run(run.id, owner, run.status, JSON.stringify(run));
    return run;
  }

  function recent(owner: string): RecentRun[] {
    const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
    return db.prepare(`SELECT body FROM runs WHERE owner = ? AND json_extract(body, '$.updatedAt') >= ?
      ORDER BY json_extract(body, '$.updatedAt') DESC, rowid DESC LIMIT 20`).all(owner, cutoff).map(row => {
        const run = JSON.parse(String(row.body)) as Run;
        const { id, issue, mode, repository, status, updatedAt } = run;
        const source = run.proposal?.evidence.find(e => 'state' in e && e.number === issue);
        const title = run.report?.title || source?.title || (run.report ? 'Custom report' : 'Issue #' + issue);
        return { id, issue, mode, repository, status, updatedAt, title };
      });
  }

  function analytics(owner: string) {
    const now = Date.now();
    const since = new Date(now - 6 * 86400000).toISOString().slice(0, 10);
    function* records() {
      const rows = db.prepare(`SELECT body FROM runs WHERE owner = ? AND json_extract(body, '$.createdAt') >= ?
        ORDER BY json_extract(body, '$.createdAt') DESC, rowid DESC`).iterate(owner, since);
      for (const row of rows) yield JSON.parse(String(row.body)) as Run;
    }
    return summarize(records(), now);
  }

  function recover() {
    const interrupted = db.prepare("SELECT id, owner FROM runs WHERE status IN ('queued', 'running', 'applying')").all();
    for (const row of interrupted) change(String(row.id), String(row.owner), ['queued', 'running', 'applying'], run => {
      if (run.status === 'applying') {
        run.status = 'review';
        event(run, { kind: 'error', title: 'Label write interrupted', detail: 'Review and approve again to reconcile the exact label.' });
      } else {
        run.status = 'failed';
        event(run, { kind: 'error', title: 'Investigation interrupted', detail: 'The server restarted. Start a fresh investigation to continue.' });
      }
    });
    db.prepare("DELETE FROM runs WHERE status NOT IN ('queued', 'running', 'applying') AND json_extract(body, '$.updatedAt') < ?").run(new Date(Date.now() - 7 * 86400000).toISOString());
  }

  return { get, recent, analytics, create, change, event, recover, close: () => db.close() };
}
