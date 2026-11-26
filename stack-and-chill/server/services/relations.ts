import type { Db } from "../db";

export const isBlockedEitherWay = (db: Db, a: string, b: string): boolean =>
  !!db.get("SELECT 1 AS x FROM user_blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1", a, b, b, a);

export const isFollowing = (db: Db, follower: string, followee: string): boolean =>
  !!db.get("SELECT 1 AS x FROM follows WHERE follower_id = ? AND followee_id = ?", follower, followee);

/** SQL fragment: hide rows whose author (column `col`) is blocked by or blocking `?` (viewer id, passed twice). Use with viewerId twice. */
export const NOT_BLOCKED = (col: string) =>
  `NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = ${col}) OR (b.blocker_id = ${col} AND b.blocked_id = ?))`;
