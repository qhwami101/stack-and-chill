import type { Core } from "../core";
import { HttpError, forbidden } from "../lib/util";
import type { Authed } from "./auth";

/**
 * Gate for any action that creates or changes content or relationships.
 * Order matters: the most specific, actionable reason is reported.
 */
export function assertCanWrite(core: Core, a: Authed): void {
  const u = a.user;
  if (u.status === "suspended") throw forbidden("Your account is suspended. You can read your notices and file an appeal.");
  if (u.status === "restricted") throw forbidden(`Your account is restricted${u.restrictedUntil ? ` until ${u.restrictedUntil.slice(0, 10)}` : ""}. You can read but not post.`);
  if (!u.techName) throw new HttpError(403, "Choose a Tech Name first.", "needs_tech_name");
  if (core.settings.get("require_email_verification") && !u.emailVerified) throw new HttpError(403, "Verify your e-mail address to do that.", "verify_email");
}
