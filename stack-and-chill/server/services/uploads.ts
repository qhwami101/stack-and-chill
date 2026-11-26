/**
 * Image uploads. The client's filename and Content-Type are never trusted: type is decided by magic bytes, the image is fully
 * decoded and RE-ENCODED to WebP (drops EXIF/GPS, scripts and polyglot payloads), pixel count and size are capped, and files are
 * stored under random ids. SVG and video are refused. Served with nosniff and a sandbox CSP from /media/:id.
 */
import { postVisible } from "./visibility";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Core } from "../core";
import { HOUR, badRequest, forbidden, newId, notFound, nowIso } from "../lib/util";
import type { Authed } from "./auth";
import { assertCanWrite } from "./guards";

export type Sniffed = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | null;
export function sniff(b: Buffer): Sniffed {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (b.length >= 6 && (b.toString("ascii", 0, 6) === "GIF87a" || b.toString("ascii", 0, 6) === "GIF89a")) return "image/gif";
  return null;
}

const keyPath = (core: Core, key: string) => join(core.cfg.uploadDir, key.slice(0, 2), key);

export async function saveUpload(core: Core, authed: Authed, body: Buffer, opts: { alt: string; purpose: "post" | "branding"; forMessage?: boolean; avatar?: boolean }): Promise<{ id: string; url: string; width: number; height: number; alt: string }> {
  assertCanWrite(core, authed);
  if (!core.settings.flag("uploads")) throw forbidden("Uploads are switched off.");
  const me = authed.user.id;
  core.limiter.enforce(`upload:${me}`, 30, HOUR, "You've uploaded a lot recently. Try again later.");
  const max = core.settings.get("upload_max_bytes");
  if (body.length === 0) throw badRequest("No file received.");
  if (body.length > max) throw badRequest(`That file is too large (max ${Math.floor(max / 1e6)} MB).`, "too_large");
  const type = sniff(body);
  if (!type) throw badRequest("Unsupported file type. Upload a PNG, JPEG, WebP or GIF image. (iPhone HEIC photos: choose “Most Compatible” in Camera settings, or share as JPEG.)", "bad_type");
  if (!core.settings.get("upload_allowed_types").includes(type)) throw badRequest("That image type isn't allowed on this platform.", "bad_type");
  const alt = opts.alt.trim().slice(0, 300);
  if (opts.purpose === "post" && !opts.forMessage && !opts.avatar && !alt) throw badRequest("Add alt text describing the image.", "alt_required");
  let out: { data: Buffer; info: { width: number; height?: number } };
  try {
    out = await sharp(body, { limitInputPixels: 40_000_000, animated: type === "image/gif", failOn: "error" })
      .rotate().resize(opts.avatar ? { width: 512, height: 512, fit: "cover" } : { width: 2048, height: 2048, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
  } catch { throw badRequest("That image couldn't be read. It may be corrupt.", "bad_image"); }
  const id = newId(); const key = `${id}.webp`;
  const path = keyPath(core, key);
  mkdirSync(join(core.cfg.uploadDir, key.slice(0, 2)), { recursive: true });
  writeFileSync(path, out.data, { mode: 0o640 });
  core.db.run("INSERT INTO post_media(id, owner_id, purpose, storage_key, mime, bytes, width, height, alt, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", id, me, opts.purpose, key, "image/webp", out.data.length, out.info.width, out.info.height ?? 0, alt, nowIso());
  return { id, url: `/media/${id}`, width: out.info.width, height: out.info.height ?? 0, alt };
}

/** Serve a stored image. Unattached uploads are visible to their owner only; attached ones follow the owning post's visibility; branding is public. */
export function readMedia(core: Core, viewerId: string | null, id: string): { data: Buffer; mime: string } {
  const m = core.db.get<{ storage_key: string; mime: string; owner_id: string; post_id: string | null; purpose: string; removed_at: string | null }>("SELECT storage_key, mime, owner_id, post_id, purpose, removed_at FROM post_media WHERE id = ?", id);
  if (!m || m.removed_at) throw notFound();
  const isAvatar = !!core.db.get("SELECT 1 AS x FROM avatar_photos WHERE media_id = ?", id);
  if (m.purpose !== "branding" && !isAvatar) {
    if (m.post_id === null) {
      if (m.owner_id !== viewerId) {
        // An image sent in a chat is readable by the people in that conversation (and nobody else).
        const ok = viewerId !== null && core.db.get("SELECT 1 AS x FROM message_media mm JOIN messages g ON g.id = mm.message_id JOIN conversation_participants p ON p.conversation_id = g.conversation_id AND p.user_id = ? WHERE mm.media_id = ? AND g.seq > p.hidden_before_seq", viewerId, id);
        if (!ok) throw notFound();
      }
    }
    else {
      // Same rule as the post itself (followers-only, private communities, blocks, removal), so a leaked media URL reveals nothing extra.
      const vis = postVisible(viewerId);
      const ok = core.db.get(`SELECT 1 AS x FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ? AND ${vis.sql}`, m.post_id, ...vis.params);
      if (!ok && m.owner_id !== viewerId) throw notFound();
    }
  }
  const p = keyPath(core, m.storage_key);
  if (!existsSync(p)) throw notFound();
  return { data: readFileSync(p), mime: m.mime };
}

export function removeMedia(core: Core, authed: Authed, id: string): void {
  const r = core.db.run("UPDATE post_media SET removed_at = ? WHERE id = ? AND owner_id = ? AND post_id IS NULL AND removed_at IS NULL", nowIso(), id, authed.user.id);
  if (r.changes === 0) throw notFound("That upload can't be removed.");
}

export function purgeMediaFiles(core: Core, rows: { storage_key: string }[]) {
  for (const r of rows) { try { unlinkSync(keyPath(core, r.storage_key)); } catch { /* already gone */ } }
}
