import { test } from "node:test";
import assert from "node:assert/strict";
import { detectLanguage, tokenize } from "../src/lib/highlight";
import { WATERMARK, memeSvg, watermarkCode, wrapCaption } from "../src/lib/watermark";
import { extractTags, parseRich, safeHref, timeAgo } from "../src/lib/format";
import { applyReaction } from "../src/lib/postOps";
import { defaultsFor, sanitizeAvatar, CATEGORIES } from "../src/lib/avatarParts";
import { matchRoute } from "../src/lib/router";
import type { Post } from "../src/data/types";

test("copied code carries the watermark in the right comment syntax", () => {
  assert.equal(watermarkCode("x = 1", "python"), `# ${WATERMARK}\nx = 1`);
  assert.equal(watermarkCode("a {}", "css"), `/* ${WATERMARK} */\na {}`);
  assert.equal(watermarkCode("SELECT 1", "sql"), `-- ${WATERMARK}\nSELECT 1`);
  assert.ok(watermarkCode("fn main() {}", "rust").startsWith(`// ${WATERMARK}`));
  assert.equal(watermarkCode('{"a":1}', "json"), '{"a":1}', "JSON must stay valid, so no comment is injected");
});
test("downloaded meme SVG contains the watermark and escapes user text", () => {
  const svg = memeSvg({ panels: [{ caption: `<script>alert(1)</script> "x" & 'y'`, mood: "smug" }], alt: `"><img src=x onerror=alert(1)>`, author: "a" });
  assert.ok(svg.includes(WATERMARK));
  assert.ok(!svg.includes("<script"), "script tag must be escaped");
  assert.ok(!/onerror=alert/.test(svg.replace(/&quot;|&gt;|&lt;/g, "")) || !svg.includes("<img"), "no raw img element");
  assert.ok(!svg.includes("<img"));
});
test("caption wrapping caps at three lines", () => {
  assert.ok(wrapCaption("one two three four five six seven eight nine ten eleven twelve thirteen").length <= 3);
});
test("tokenizer returns text only and preserves source exactly", () => {
  const src = `const a = "<img src=x onerror=1>"; // hi\nfunction f(x) { return x + 1 }`;
  const out = tokenize(src, "typescript").map((l) => l.map((t) => t.v).join("")).join("\n");
  assert.equal(out, src);
  assert.equal(tokenize("x", "no-such-language").length, 1);
});
test("language detection is conservative", () => {
  assert.equal(detectLanguage('{"a": 1}'), "json");
  assert.equal(detectLanguage("package main\nfunc main() {}"), "go");
  assert.equal(detectLanguage("hello there friend"), null);
});
test("safeHref only allows http(s)", () => {
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,<script>1</script>"), null);
  assert.equal(safeHref("//evil.example"), null);
  assert.ok(safeHref("https://example.com/a?b=1")?.startsWith("https://example.com"));
});
test("rich text parser emits data, never HTML", () => {
  const parts = parseRich(`<b>hi</b> **bold** #tag @user_1 https://a.example \`c\``);
  assert.ok(parts.every((p) => ["text", "bold", "em", "code", "tag", "mention", "link"].includes(p.t)));
  assert.equal(parts.find((p) => p.t === "text")?.v.includes("<b>"), true, "markup stays as inert text");
  assert.deepEqual(extractTags("#Go #go #rust nope"), ["go", "rust"]);
});
test("timeAgo buckets", () => {
  const now = Date.parse("2026-10-26T12:00:00Z");
  assert.equal(timeAgo("2026-10-26T11:59:30Z", now), "now");
  assert.equal(timeAgo("2026-10-26T11:30:00Z", now), "30m");
  assert.equal(timeAgo("2026-10-26T06:00:00Z", now), "6h");
});
const base: Post = { id: "p", author: { id: "u", techName: "u_name", displayName: "U", verified: false, avatar: defaultsFor("neutral") }, kind: "text", createdAt: "", body: "", tags: [], visibility: "public", reactions: { like: 2, fire: 0, mind: 0, bug: 0 }, myReaction: null, comments: 0, reposts: 0, bookmarked: false, reposted: false, mine: false, media: [] };
test("applyReaction: one reaction per user, toggle off, switch", () => {
  const a = applyReaction(base, "like");
  assert.deepEqual([a.reactions.like, a.myReaction], [3, "like"]);
  const b = applyReaction(a, "like");
  assert.deepEqual([b.reactions.like, b.myReaction], [2, null]);
  const c = applyReaction(a, "fire");
  assert.deepEqual([c.reactions.like, c.reactions.fire, c.myReaction], [2, 1, "fire"]);
  assert.equal(applyReaction({ ...base, reactions: { like: 0, fire: 0, mind: 0, bug: 0 }, myReaction: "like" }, "fire").reactions.like, 0, "never negative");
});
test("avatar sanitiser clamps bad input and keeps presentation a starting point only", () => {
  const bad = sanitizeAvatar({ presentation: "x", hair: 999, skin: -1, eyes: 1.5, face: "2", glasses: 2 });
  assert.equal(bad.presentation, "neutral");
  assert.equal(bad.hair, defaultsFor("neutral").hair);
  assert.equal(bad.glasses, 2);
  for (const c of CATEGORIES) assert.ok(bad[c.key] >= 0 && bad[c.key] < c.options.length);
  assert.deepEqual(sanitizeAvatar(null), defaultsFor("neutral"));
  assert.notEqual(defaultsFor("masculine").hair, defaultsFor("feminine").hair);
});
test("router matches known routes and rejects malformed Tech Names", () => {
  assert.equal(matchRoute("/u/ByteWizard").params.techName, "ByteWizard");
  assert.equal(matchRoute("/u/a b").name, "notfound");
  assert.equal(matchRoute("/post/p1").name, "post");
  assert.equal(matchRoute("/snippet/p1").name, "post");
  assert.equal(matchRoute("/admin/audit").params.section, "audit");
  assert.equal(matchRoute("/nope").name, "notfound");
});
