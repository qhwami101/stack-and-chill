/**
 * Fixed-window rate limiter persisted in SQLite so limits survive restarts and are shared by every process using the DB.
 * (A multi-node deployment should move this to Redis; the interface is `hit()` only.)
 */
import type { Db } from "../db";
import { tooMany } from "../lib/util";

export class RateLimiter {
  constructor(private db: Db, private now: () => number = Date.now) {}

  /** Count one event. Returns whether it is within `limit` for the current window. */
  hit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number; remaining: number } {
    const t = this.now();
    return this.db.tx(() => {
      const row = this.db.get<{ count: number; window_start: number }>("SELECT count, window_start FROM rate_limits WHERE key = ?", key);
      if (!row || t - row.window_start >= windowMs) {
        this.db.run("INSERT INTO rate_limits(key, count, window_start) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET count=1, window_start=excluded.window_start", key, 1, t);
        return { ok: true, retryAfterSec: 0, remaining: limit - 1 };
      }
      const count = row.count + 1;
      this.db.run("UPDATE rate_limits SET count = ? WHERE key = ?", count, key);
      return { ok: count <= limit, retryAfterSec: Math.max(1, Math.ceil((row.window_start + windowMs - t) / 1000)), remaining: Math.max(0, limit - count) };
    });
  }

  /** Throw 429 when over the limit. */
  enforce(key: string, limit: number, windowMs: number, message?: string) {
    const r = this.hit(key, limit, windowMs);
    if (!r.ok) throw tooMany(message, r.retryAfterSec);
  }

  purge(olderThanMs = 3_600_000): number {
    return this.db.run("DELETE FROM rate_limits WHERE ? - window_start > ?", this.now(), olderThanMs).changes;
  }
}
