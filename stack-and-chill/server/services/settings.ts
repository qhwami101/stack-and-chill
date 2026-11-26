/**
 * Platform settings and feature flags. Every key has a zod schema and a default, so a bad write is rejected and a missing
 * row falls back safely. Secrets (SMTP credentials, audit key, DB path) are environment-only and have no key here.
 */
import { z } from "zod";
import type { Db } from "../db";
import { jsonOrNull, nowIso } from "../lib/util";

const url = z.string().max(2048).refine((s) => s === "" || /^https?:\/\//i.test(s), "Must be an http(s) URL");

export const SETTINGS = {
  app_name: { schema: z.string().trim().min(1).max(40), def: "Stack & Chill", pub: true, label: "Application name" },
  tagline: { schema: z.string().trim().max(120), def: "Where tech people build, share and ship.", pub: true, label: "Tagline" },
  default_theme: { schema: z.enum(["light", "dark", "system"]), def: "system", pub: true, label: "Default theme" },
  default_accent: { schema: z.enum(["indigo", "teal", "rose", "amber", "green"]), def: "indigo", pub: true, label: "Default accent colour" },
  logo_media_id: { schema: z.string().max(64), def: "", pub: true, label: "Logo (media id)" },
  favicon_media_id: { schema: z.string().max(64), def: "", pub: true, label: "Favicon (media id)" },
  registration_open: { schema: z.boolean(), def: true, pub: true, label: "Registration open" },
  require_email_verification: { schema: z.boolean(), def: true, pub: true, label: "Require e-mail verification before posting" },
  password_min_length: { schema: z.number().int().min(8).max(64), def: 10, pub: true, label: "Minimum password length" },
  session_idle_hours: { schema: z.number().int().min(1).max(24 * 30), def: 24 * 7, pub: false, label: "Session idle timeout (hours)" },
  session_max_days: { schema: z.number().int().min(1).max(90), def: 30, pub: false, label: "Session maximum lifetime (days)" },
  admin_mfa_required: { schema: z.boolean(), def: false, pub: false, label: "Require two-factor authentication for administrators" },
  admin_elevation_minutes: { schema: z.number().int().min(5).max(240), def: 30, pub: false, label: "Admin step-up window (minutes)" },
  tech_name_change_cooldown_days: { schema: z.number().int().min(0).max(365), def: 30, pub: true, label: "Tech Name change cooldown (days)" },
  tech_name_hold_days: { schema: z.number().int().min(0).max(365), def: 30, pub: false, label: "Days a released Tech Name stays reserved for its previous owner" },
  extra_reserved_names: { schema: z.array(z.string().regex(/^[a-z][a-z0-9_]{2,19}$/)).max(500), def: [] as string[], pub: false, label: "Additional reserved Tech Names" },
  upload_max_bytes: { schema: z.number().int().min(10_000).max(25_000_000), def: 5_000_000, pub: true, label: "Maximum upload size (bytes)" },
  upload_allowed_types: { schema: z.array(z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"])).min(1), def: ["image/png", "image/jpeg", "image/webp", "image/gif"], pub: true, label: "Allowed upload types" },
  rate_post_per_10min: { schema: z.number().int().min(1).max(1000), def: 20, pub: false, label: "Posts per user per 10 minutes" },
  rate_comment_per_10min: { schema: z.number().int().min(1).max(1000), def: 60, pub: false, label: "Comments per user per 10 minutes" },
  rate_message_per_min: { schema: z.number().int().min(1).max(1000), def: 30, pub: false, label: "Messages per user per minute" },
  rate_api_per_min: { schema: z.number().int().min(30).max(10_000), def: 600, pub: false, label: "API requests per client per minute" },
  max_accounts_per_email: { schema: z.number().int().min(1).max(10), def: 3, pub: false, label: "Accounts allowed per e-mail address" },
  rate_auth_per_15min: { schema: z.number().int().min(3).max(1000), def: 20, pub: false, label: "Auth attempts per IP per 15 minutes" },
  community_creation: { schema: z.enum(["everyone", "verified", "admins"]), def: "everyone", pub: true, label: "Who may create communities" },
  community_min_account_age_days: { schema: z.number().int().min(0).max(365), def: 0, pub: false, label: "Minimum account age to create a community (days)" },
  reports_auto_hide_threshold: { schema: z.number().int().min(0).max(100), def: 0, pub: false, label: "Open reports that auto-hide a post pending review (0 = off)" },
  retention_deleted_content_days: { schema: z.number().int().min(0).max(365), def: 30, pub: false, label: "Days soft-deleted content is kept before purge" },
  retention_request_log_days: { schema: z.number().int().min(1).max(365), def: 14, pub: false, label: "Days request logs are kept" },
  deletion_grace_days: { schema: z.number().int().min(0).max(90), def: 7, pub: true, label: "Account deletion grace period (days)" },
  maintenance_mode: { schema: z.boolean(), def: false, pub: true, label: "Maintenance mode (read-only for non-admins)" },
  maintenance_message: { schema: z.string().trim().max(300), def: "Stack & Chill is in maintenance. Please check back soon.", pub: true, label: "Maintenance message" },
  terms_url: { schema: url, def: "", pub: true, label: "Terms of service URL" },
  privacy_url: { schema: url, def: "", pub: true, label: "Privacy policy URL" },
  notify_defaults: { schema: z.object({ follow: z.boolean(), reaction: z.boolean(), comment: z.boolean(), mention: z.boolean(), message: z.boolean(), community: z.boolean() }), def: { follow: true, reaction: true, comment: true, mention: true, message: true, community: true }, pub: false, label: "Default notification preferences" },
} as const;

export type SettingKey = keyof typeof SETTINGS;
type Val<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]["schema"]>;

export const FLAG_DEFAULTS: Record<string, { enabled: boolean; description: string }> = {
  communities: { enabled: true, description: "Communities (create, join, post)." },
  messaging: { enabled: true, description: "Direct messages." },
  uploads: { enabled: true, description: "Image uploads." },
  code_sharing: { enabled: true, description: "Code snippet posts." },
  reposts: { enabled: true, description: "Reposts with commentary." },
};

export class Settings {
  private cache = new Map<string, unknown>();
  private flags = new Map<string, boolean>();
  constructor(private db: Db) { this.reload(); }

  reload() {
    this.cache.clear(); this.flags.clear();
    for (const r of this.db.all<{ key: string; value: string }>("SELECT key, value FROM settings")) this.cache.set(r.key, jsonOrNull(r.value, undefined));
    for (const [k, f] of Object.entries(FLAG_DEFAULTS)) this.flags.set(k, f.enabled);
    for (const r of this.db.all<{ key: string; enabled: number }>("SELECT key, enabled FROM feature_flags")) this.flags.set(r.key, r.enabled === 1);
  }

  get<K extends SettingKey>(key: K): Val<K> {
    const def = SETTINGS[key];
    if (!this.cache.has(key)) return def.def as Val<K>;
    const parsed = def.schema.safeParse(this.cache.get(key));
    return (parsed.success ? parsed.data : def.def) as Val<K>;
  }

  /** Validate and store. Returns the previous and new values for the audit trail. */
  set(key: string, value: unknown, actorId: string | null): { key: SettingKey; before: unknown; after: unknown } {
    if (!(key in SETTINGS)) throw new SettingsError(`Unknown setting "${key}".`);
    const k = key as SettingKey;
    const parsed = SETTINGS[k].schema.safeParse(value);
    if (!parsed.success) throw new SettingsError(`Invalid value for "${key}": ${parsed.error.issues[0]?.message ?? "invalid"}`);
    const before = this.get(k);
    this.db.run("INSERT INTO settings(key, value, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at", k, JSON.stringify(parsed.data), actorId, nowIso());
    this.cache.set(k, parsed.data);
    return { key: k, before, after: parsed.data };
  }

  all(publicOnly: boolean): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, d] of Object.entries(SETTINGS)) if (!publicOnly || d.pub) out[k] = this.get(k as SettingKey);
    return out;
  }
  describe() { return Object.entries(SETTINGS).map(([key, d]) => ({ key, label: d.label, public: d.pub, value: this.get(key as SettingKey) })); }

  flag(key: string): boolean { return this.flags.get(key) ?? false; }
  allFlags() { return Object.entries(FLAG_DEFAULTS).map(([key, d]) => ({ key, description: d.description, enabled: this.flag(key) })); }
  setFlag(key: string, enabled: boolean, actorId: string | null) {
    if (!(key in FLAG_DEFAULTS)) throw new SettingsError(`Unknown feature flag "${key}".`);
    const before = this.flag(key);
    this.db.run("INSERT INTO feature_flags(key, enabled, description, updated_by, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at", key, enabled ? 1 : 0, FLAG_DEFAULTS[key]!.description, actorId, nowIso());
    this.flags.set(key, enabled);
    return { before, after: enabled };
  }
}

export class SettingsError extends Error {}
