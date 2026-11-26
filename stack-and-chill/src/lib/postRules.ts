/**
 * Post validation rules. Shared by the composer (instant feedback) and the server (authoritative: it re-runs these
 * on every request and never trusts the client's verdict).
 */
import type { CodePayload, MemePayload, PostKind, ProjectPayload } from "../data/types";
import { isLang } from "./highlight";
import { safeHref } from "./format";

export const LIMITS = { body: 2000, title: 80, code: 20000, tags: 5, caption: 120, alt: 300, panels: 4, project: 300, url: 2048, images: 4 } as const;
export const POST_KINDS: readonly PostKind[] = ["text", "code", "meme", "project", "question", "link"];
const TAG_RE = /^[a-z][a-z0-9_]{0,29}$/;

/** Lowercase, strip a leading #, drop malformed tags and duplicates. Malformed tags are dropped, not errors. */
export function cleanTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().replace(/^#/, "").toLowerCase()).filter((t) => TAG_RE.test(t)))];
}

export interface NewPostInput {
  kind: PostKind;
  body: string;
  tags: string[];
  code?: Omit<CodePayload, "revision"> & { revision?: number };
  project?: ProjectPayload;
  link?: { url: string; title: string };
  meme?: MemePayload;
  mediaCount?: number;
}

export function validateNewPost(n: NewPostInput): string | null {
  if (!POST_KINDS.includes(n.kind)) return "Unknown post type.";
  if (typeof n.body !== "string" || n.body.length > LIMITS.body) return `Post is too long (max ${LIMITS.body} characters).`;
  if (!Array.isArray(n.tags) || cleanTags(n.tags).length > LIMITS.tags) return `Use at most ${LIMITS.tags} tags.`;
  if (n.kind === "code") {
    if (!n.code || typeof n.code.source !== "string" || !n.code.source.trim()) return "Add some code to share.";
    if (!n.code.title?.trim()) return "Give your snippet a title.";
    if (n.code.title.length > LIMITS.title) return `Title is too long (max ${LIMITS.title}).`;
    if (n.code.source.length > LIMITS.code) return "Snippet is too large (max 20,000 characters).";
    if (!isLang(n.code.language)) return "Choose a supported language.";
    if ((n.code.description ?? "").length > LIMITS.body) return "Description is too long.";
  } else if (n.kind === "link") {
    if (!n.link || typeof n.link.url !== "string" || n.link.url.length > LIMITS.url || safeHref(n.link.url) === null) return "Enter a valid http(s) link.";
    if ((n.link.title ?? "").length > LIMITS.title * 2) return "Link title is too long.";
  } else if (n.kind === "project") {
    if (!n.project?.name?.trim()) return "Name your project.";
    if (n.project.name.length > LIMITS.title || (n.project.summary ?? "").length > LIMITS.project) return "Project details are too long.";
    if ((n.project.stack ?? []).length > 8) return "List at most 8 technologies.";
    if (n.project.repo && (n.project.repo.length > LIMITS.url || safeHref(n.project.repo) === null)) return "Enter a valid http(s) repository link.";
  } else if (n.kind === "meme") {
    const hasImage = (n.mediaCount ?? 0) > 0;
    const panels = n.meme?.panels ?? [];
    if (panels.length > LIMITS.panels) return `Use 1 to ${LIMITS.panels} panels.`;
    if (!hasImage && panels.length === 0) return `Use 1 to ${LIMITS.panels} panels or attach an image.`;
    if (!hasImage && panels.every((p) => !p.caption.trim())) return "Add a caption to at least one panel.";
    if (panels.some((p) => p.caption.length > LIMITS.caption)) return `Captions are limited to ${LIMITS.caption} characters.`;
    if (!n.meme?.alt?.trim()) return "Add alt text so everyone can enjoy the meme.";
    if (n.meme.alt.length > LIMITS.alt) return "Alt text is too long.";
  } else if (!n.body.trim() && !(n.mediaCount ?? 0)) {
    return "Write something first.";
  }
  if ((n.mediaCount ?? 0) > LIMITS.images) return `Attach at most ${LIMITS.images} images.`;
  return null;
}

/** Shared by client and server so the two can never disagree. */
export const REPORT_REASONS = ["spam", "abuse", "misinformation", "malicious-code", "impersonation", "other"] as const;
