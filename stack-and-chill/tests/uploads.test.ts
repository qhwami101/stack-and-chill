import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { boot, signup, type Harness } from "./helpers";

let h: Harness;
before(async () => { h = await boot(); });
after(async () => { await h.close(); });
const up = async (c: { req: Function }, body: Buffer, q = "?alt=test", ct?: string) => (c as any).req("POST", `/api/uploads${q}`, undefined, { raw: body, headers: ct === undefined ? {} : { "content-type": ct } });
const solid = (w: number, hgt: number, fmt: "png" | "jpeg" | "webp", extra = {}) => sharp({ create: { width: w, height: hgt, channels: 4, background: { r: 200, g: 60, b: 90, alpha: 1 }, ...extra } })[fmt]().toBuffer();
const noise = (w: number, hgt: number) => sharp(Buffer.from(Array.from({ length: w * hgt * 3 }, () => Math.floor(Math.random() * 256))), { raw: { width: w, height: hgt, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();

describe("image uploads", () => {
  test("png, jpeg, webp all accepted and re-encoded to webp; declared type is ignored (empty / wrong / octet-stream)", async () => {
    const u = await signup(h, "zed_up1");
    for (const [buf, ct] of [[await solid(64, 64, "png"), "image/png"], [await solid(64, 64, "jpeg"), ""], [await solid(64, 64, "webp"), "text/plain"], [await solid(64, 64, "png"), "application/octet-stream"]] as [Buffer, string][]) {
      const r = await up(u.c, buf, "?alt=x", ct); assert.equal(r.status, 200, r.text); assert.equal(r.json.width, 64);
      const m = await u.c.get(r.json.url); assert.equal(m.status, 200); assert.equal(m.headers.get("content-type"), "image/webp");
    }
  });
  test("EXIF rotation is applied and metadata is stripped", async () => {
    const u = await signup(h, "zed_up2");
    const tall = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#09f" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const r = await up(u.c, tall); assert.equal(r.status, 200); assert.deepEqual([r.json.width, r.json.height], [100, 200], "rotated upright");
    const stored = await sharp(await u.c.bin(r.json.url)).metadata(); assert.equal(stored.exif, undefined);
  });
  test("animated GIF keeps its frames; big images are scaled down to 2048", async () => {
    const u = await signup(h, "zed_up3");
    const frames = await sharp(Buffer.concat([await sharp({ create: { width: 20, height: 20, channels: 3, background: "red" } }).raw().toBuffer(), await sharp({ create: { width: 20, height: 20, channels: 3, background: "blue" } }).raw().toBuffer()]), { raw: { width: 20, height: 40, channels: 3, pageHeight: 20 } }).gif({ loop: 0, delay: [100, 100] }).toBuffer();
    const g = await up(u.c, frames); assert.equal(g.status, 200, g.text);
    assert.equal((await sharp(await u.c.bin(g.json.url), { animated: true }).metadata()).pages, 2);
    const big = await up(u.c, await solid(4000, 3000, "jpeg")); assert.equal(big.status, 200); assert.equal(big.json.width, 2048);
  });
  test("rejects: svg, html, text named .png, truncated png, empty body, too large, pixel bomb", async () => {
    const u = await signup(h, "zed_up4");
    const expect = async (b: Buffer, status: number, code?: string) => { const r = await up(u.c, b, "?alt=x", "image/png"); assert.equal(r.status, status, `${code}: ${r.text}`); if (code) assert.equal(r.json.error.code, code); };
    await expect(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 400, "bad_type");
    await expect(Buffer.from("<html><script>alert(1)</script>"), 400, "bad_type");
    await expect(Buffer.from("just text"), 400, "bad_type");
    await expect((await solid(300, 300, "png")).subarray(0, 60), 400, "bad_image");
    await expect(Buffer.alloc(0), 400);
    await expect(await noise(2400, 2400), 400, "too_large");   // ~6 MB
    await expect(await solid(8000, 8000, "png"), 400, "bad_image");   // 64 MP exceeds the decode limit
  });
  test("alt text is required for posts but not for chat photos or avatars; remove works; other users can't read an unattached upload", async () => {
    const a = await signup(h, "zed_up5"); const b = await signup(h, "zed_up6");
    assert.equal((await up(a.c, await solid(30, 30, "png"), "")).json.error.code, "alt_required");
    assert.equal((await up(a.c, await solid(30, 30, "png"), "?for=message")).status, 200);
    const r = await up(a.c, await solid(30, 30, "png"), "?alt=mine");
    assert.equal((await b.c.get(r.json.url)).status, 404, "private until attached");
    assert.equal((await a.c.del(`/api/uploads/${r.json.id}`)).status, 200); assert.equal((await a.c.get(r.json.url)).status, 404);
  });
  test("a post with an image is visible with its media to others", async () => {
    const a = await signup(h, "zed_up7"); const b = await signup(h, "zed_up8");
    const m = (await up(a.c, await solid(120, 80, "png"), "?alt=a red rectangle")).json;
    const p = await a.c.post("/api/posts", { kind: "text", body: "with a picture", mediaIds: [m.id] }); assert.equal(p.status, 200, p.text);
    assert.equal((await b.c.get(m.url)).status, 200, "public post media readable");
    const got = (await b.c.get(`/api/posts/${p.json.id}`)).json; assert.equal(got.media?.[0]?.alt, "a red rectangle");
  });
});
