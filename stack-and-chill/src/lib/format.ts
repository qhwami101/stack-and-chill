export function timeAgo(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

export type RichPart =
  | { t: "text"; v: string }
  | { t: "bold"; v: string }
  | { t: "em"; v: string }
  | { t: "code"; v: string }
  | { t: "tag"; v: string }
  | { t: "mention"; v: string }
  | { t: "link"; v: string };

/**
 * Tiny allow-list "markdown": **bold**, *italic*, `code`, #tags, @mentions, bare http(s) links.
 * Returns data, never HTML, so rendering is plain React text nodes and cannot inject markup.
 */
export function parseRich(input: string): RichPart[] {
  const parts: RichPart[] = [];
  const re = /(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(`[^`\n]+`)|(#[A-Za-z][A-Za-z0-9_]{0,29})|(@[A-Za-z][A-Za-z0-9_]{2,19})|(https?:\/\/[^\s<>"']+)/g;
  let last = 0;
  for (const m of input.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) parts.push({ t: "text", v: input.slice(last, i) });
    const s = m[0];
    if (m[1]) parts.push({ t: "bold", v: s.slice(2, -2) });
    else if (m[2]) parts.push({ t: "em", v: s.slice(1, -1) });
    else if (m[3]) parts.push({ t: "code", v: s.slice(1, -1) });
    else if (m[4]) parts.push({ t: "tag", v: s.slice(1) });
    else if (m[5]) parts.push({ t: "mention", v: s.slice(1) });
    else parts.push({ t: "link", v: s });
    last = i + s.length;
  }
  if (last < input.length) parts.push({ t: "text", v: input.slice(last) });
  return parts;
}

/** Only http(s) URLs may become links; anything else (javascript:, data:) is rendered as plain text. */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch { return null; }
}

export function extractTags(text: string): string[] {
  return [...new Set([...text.matchAll(/#([A-Za-z][A-Za-z0-9_]{0,29})/g)].map((m) => (m[1] ?? "").toLowerCase()))].slice(0, 5);
}
