/**
 * Database access boundary. `node:sqlite` is synchronous, which makes transactions simple and race-free inside one
 * process; the UNIQUE/CHECK/FK constraints in the migrations are the real invariants and also protect against other writers.
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Row = Record<string, unknown>;
export type Param = string | number | bigint | null | Uint8Array;

export class Db {
  readonly raw: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  private depth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s); }
    return s;
  }
  all<T = Row>(sql: string, ...params: Param[]): T[] { return this.stmt(sql).all(...params) as T[]; }
  get<T = Row>(sql: string, ...params: Param[]): T | undefined { return this.stmt(sql).get(...params) as T | undefined; }
  run(sql: string, ...params: Param[]): { changes: number; lastInsertRowid: number | bigint } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
  }
  exec(sql: string) { this.raw.exec(sql); }

  /** Run `fn` atomically. BEGIN IMMEDIATE takes the write lock up front so check-then-write sequences can't interleave. Nested calls use savepoints. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      const name = `sp${this.depth}`;
      this.raw.exec(`SAVEPOINT ${name}`);
      this.depth++;
      try { const r = fn(); this.raw.exec(`RELEASE ${name}`); return r; }
      catch (e) { this.raw.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); throw e; }
      finally { this.depth--; }
    }
    this.raw.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try { const r = fn(); this.raw.exec("COMMIT"); return r; }
    catch (e) { try { this.raw.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; }
    finally { this.depth = 0; }
  }

  close() { this.cache.clear(); this.raw.close(); }
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/** Apply `NNN_name.sql` files in order, each in its own transaction, recording them in schema_migrations. */
export function migrate(db: Db): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set(db.all<{ name: string }>("SELECT name FROM schema_migrations").map((r) => r.name));
  const applied: string[] = [];
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const rebuild = sql.startsWith("-- migrate:no-fk");   // table rebuilds need foreign keys off, and that pragma is a no-op inside a transaction
    if (rebuild) db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.tx(() => {
        db.exec(sql);
        if (rebuild) { const bad = db.all("PRAGMA foreign_key_check"); if (bad.length) throw new Error(`Migration ${file} would break ${bad.length} foreign key(s)`); }
        db.run("INSERT INTO schema_migrations(name, applied_at) VALUES (?, ?)", file, new Date().toISOString());
      });
    } finally { if (rebuild) db.exec("PRAGMA foreign_keys = ON"); }
    applied.push(file);
  }
  return applied;
}
