/**
 * Watermark rules from the spec: "(@stackchill)" on copied code and on downloaded pictures. A visible corner mark is also
 * drawn over code and meme cards on screen. NOTE: an operating-system screenshot cannot be intercepted by a web page,
 * so the on-screen corner mark is the only thing that can appear in one. This is a deterrent, not DRM.
 */
import { commentSyntax } from "./highlight";

export const WATERMARK = "(@stackchill)";

/** Prefix copied code with a language-appropriate comment line so it survives pasting into a file. */
export function watermarkCode(source: string, lang: string): string {
  const syn = commentSyntax(lang);
  if (!syn) return source; // JSON has no comments; adding one would make the copy invalid.
  const [open, close] = syn;
  return `${open} ${WATERMARK}${close}\n${source}`;
}

export interface MemeSvgInput {
  panels: { caption: string; mood: string }[];
  alt: string;
  author: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

const FACE: Record<string, string> = { smug: "M26 62q14 10 28 0", panic: "M30 66q10-12 20 0", tired: "M28 64h24", calm: "M26 60q14 8 28 0" };

/** Wrap caption text into at most 3 short lines for the fixed-size panel. */
export function wrapCaption(text: string, max = 16): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + " " + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}

/** Meme as a standalone SVG string. Every user-supplied string is escaped; the watermark sits in the top-left corner. */
export function memeSvg(m: MemeSvgInput): string {
  const w = 220;
  const total = w * m.panels.length;
  const panels = m.panels.map((p, i) => {
    const x = i * w;
    const lines = wrapCaption(p.caption).map((l, j) => `<text x="${x + w / 2}" y="${126 + j * 18}" text-anchor="middle" font-size="14" font-weight="600" fill="#16161a">${esc(l)}</text>`).join("");
    return `<g><rect x="${x}" y="0" width="${w}" height="190" fill="${i % 2 ? "#ece9e2" : "#f4f3f0"}"/>` +
      `<circle cx="${x + w / 2}" cy="64" r="30" fill="#e8b98f"/><circle cx="${x + w / 2 - 10}" cy="56" r="3" fill="#16161a"/><circle cx="${x + w / 2 + 10}" cy="56" r="3" fill="#16161a"/>` +
      `<path transform="translate(${x + w / 2 - 40} 0)" d="${FACE[p.mood] ?? FACE.calm}" stroke="#16161a" stroke-width="3" fill="none" stroke-linecap="round"/>${lines}</g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="190" viewBox="0 0 ${total} 190" role="img" aria-label="${esc(m.alt)}">` +
    panels + `<text x="10" y="18" font-size="12" font-weight="700" fill="#16161a" fill-opacity="0.7" font-family="system-ui,sans-serif">${WATERMARK}</text></svg>`;
}
