/**
 * Tech Name rules. Shared by client (instant feedback) and server (authoritative).
 * Normalisation must be identical everywhere so uniqueness can't be bypassed with case or Unicode tricks.
 */
export const TECH_NAME_MIN = 3;
export const TECH_NAME_MAX = 20;

/** Names that could imply staff or system authority, or collide with routes. Compared on the normalised form. */
export const RESERVED = new Set([
  "admin", "administrator", "root", "system", "support", "staff", "moderator", "mod", "security", "official",
  "ascend", "stackchill", "stackandchill", "stack_chill", "techverse", "help", "api", "null", "undefined", "me", "settings", "explore", "messages",
  "notifications", "avatar", "login", "logout", "register", "signup", "u", "c", "snippet", "post", "onboarding",
  "verify", "reset", "communities", "community", "search", "media", "ws", "static", "assets", "legal", "terms", "privacy",
]);

/** Authority words that may not appear as a whole `_`-separated segment (blocks "ascend_official9", "the_admin", "staff_kofi"). */
const AUTHORITY = ["admin", "administrator", "staff", "ascend", "stackchill", "techverse", "moderator", "mod", "support", "official", "security", "system", "root"];

export interface TechNameCheck {
  valid: boolean;
  normalized: string;
  reason?: string;
}

export function normalizeTechName(input: string): string {
  return input.normalize("NFKC").trim().toLowerCase();
}

/**
 * Confusable "skeleton": two names with the same skeleton look alike (ByteWizard / Byte_Wizard / 8yteWlzard).
 * Stored in a UNIQUE column so look-alike impersonation is refused by the database, not only by application code.
 */
export function techNameSkeleton(input: string): string {
  return normalizeTechName(input)
    .replace(/_/g, "")
    .replace(/rn/g, "m").replace(/vv/g, "w")
    .replace(/[0]/g, "o").replace(/[1il]/g, "l").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/8/g, "b");
}

export function validateTechName(input: string): TechNameCheck {
  const raw = input.normalize("NFKC").trim();
  const normalized = raw.toLowerCase();
  if (raw.length < TECH_NAME_MIN) return { valid: false, normalized, reason: `Use at least ${TECH_NAME_MIN} characters.` };
  if (raw.length > TECH_NAME_MAX) return { valid: false, normalized, reason: `Use at most ${TECH_NAME_MAX} characters.` };
  // ASCII only on purpose: blocks homoglyph impersonation (Cyrillic "а" vs Latin "a") and invisible characters.
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(raw)) {
    return { valid: false, normalized, reason: "Start with a letter; use only letters, numbers and underscores." };
  }
  if (/__/.test(raw)) return { valid: false, normalized, reason: "No double underscores." };
  const segments = normalized.split("_").map((s) => s.replace(/\d+$/, ""));
  const skel = techNameSkeleton(raw);
  const reserved =
    RESERVED.has(normalized) ||
    segments.some((s) => AUTHORITY.includes(s)) ||
    /^(admin|staff|ascend|stackchill|stackandchill|techverse|moderator)\d*$/.test(normalized) ||
    [...RESERVED].some((r) => r.length >= 4 && skel === techNameSkeleton(r));
  if (reserved) return { valid: false, normalized, reason: "That name is reserved." };
  return { valid: true, normalized };
}
