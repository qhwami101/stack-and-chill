import type { Db } from "../db";
import { defaultsFor, sanitizeAvatar } from "../../src/lib/avatarParts";
import type { AvatarConfig, Presentation } from "../../src/data/types";
import { badRequest, conflict, jsonOrNull, newId, nowIso } from "../lib/util";

export function createDefaultAvatar(db: Db, userId: string, presentation: Presentation = "neutral") {
  db.run("INSERT OR IGNORE INTO avatar_configs(user_id, config, updated_at) VALUES (?,?,?)", userId, JSON.stringify(defaultsFor(presentation)), nowIso());
}

export function getAvatar(db: Db, userId: string): AvatarConfig {
  const r = db.get<{ config: string }>("SELECT config FROM avatar_configs WHERE user_id = ?", userId);
  return sanitizeAvatar(jsonOrNull(r?.config, null));
}

/** Attach an uploaded picture (already stored by saveUpload). Replaces and retires any earlier one. */
export function setPhoto(db: Db, userId: string, mediaId: string | null): AvatarConfig {
  const old = db.get<{ media_id: string }>("SELECT media_id FROM avatar_photos WHERE user_id = ?", userId);
  if (old) { db.run("UPDATE post_media SET removed_at = ? WHERE id = ?", nowIso(), old.media_id); db.run("DELETE FROM avatar_photos WHERE user_id = ?", userId); }
  const cfg = getAvatar(db, userId); delete cfg.photo;
  if (mediaId) {
    if (!db.get("SELECT 1 AS x FROM post_media WHERE id = ? AND owner_id = ? AND post_id IS NULL AND removed_at IS NULL", mediaId, userId)) throw badRequest("That image isn't yours to use.");
    db.run("INSERT INTO avatar_photos(media_id, user_id, created_at) VALUES (?,?,?)", mediaId, userId, nowIso());
    cfg.photo = mediaId;
  }
  db.run("INSERT INTO avatar_configs(user_id, config, updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET config=excluded.config, updated_at=excluded.updated_at", userId, JSON.stringify(cfg), nowIso());
  return cfg;
}

/** The server re-validates every index against the option tables; a client can't store out-of-range or unknown fields. */
export function saveAvatar(db: Db, userId: string, input: unknown): AvatarConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw badRequest("Invalid avatar.");
  const clean = sanitizeAvatar(input);
  delete clean.photo;                                   // the picture is managed only by setPhoto; the studio can't forge or drop it
  const keep = getAvatar(db, userId).photo; if (keep) clean.photo = keep;
  db.run("INSERT INTO avatar_configs(user_id, config, updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET config=excluded.config, updated_at=excluded.updated_at", userId, JSON.stringify(clean), nowIso());
  return clean;
}

const MAX_PRESETS = 12;
export function listPresets(db: Db, userId: string) {
  return db.all<{ id: string; name: string; config: string }>("SELECT id, name, config FROM avatar_presets WHERE user_id = ? ORDER BY created_at DESC", userId)
    .map((r) => ({ id: r.id, name: r.name, config: sanitizeAvatar(jsonOrNull(r.config, null)) }));
}
export function addPreset(db: Db, userId: string, name: unknown, config: unknown) {
  const n = typeof name === "string" ? name.trim() : "";
  if (!n || n.length > 30) throw badRequest("Give the preset a short name (up to 30 characters).");
  return db.tx(() => {
    const count = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM avatar_presets WHERE user_id = ?", userId)?.c ?? 0;
    if (count >= MAX_PRESETS) throw conflict(`You can keep up to ${MAX_PRESETS} presets. Delete one first.`, "limit");
    const id = newId();
    try { db.run("INSERT INTO avatar_presets(id, user_id, name, config, created_at) VALUES (?,?,?,?,?)", id, userId, n, JSON.stringify(sanitizeAvatar(config)), nowIso()); }
    catch (e) { if (e instanceof Error && /UNIQUE/.test(e.message)) throw conflict("You already have a preset with that name."); throw e; }
    return { id, name: n, config: sanitizeAvatar(config) };
  });
}
export function deletePreset(db: Db, userId: string, id: string): boolean {
  return db.run("DELETE FROM avatar_presets WHERE id = ? AND user_id = ?", id, userId).changes > 0; // ownership in the WHERE clause
}
