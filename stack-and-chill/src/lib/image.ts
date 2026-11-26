/**
 * Phone photos are often 4–12 MB, more than the server accepts. Shrink big ones in the browser first (longest edge 2048, WebP, orientation
 * applied) so people don't hit a "too large" wall. Small files and animated GIFs go up untouched. Any failure falls back to the original,
 * and the server still re-encodes and validates everything.
 */
export async function prepareImage(file: File, maxEdge = 2048): Promise<File> {
  const small = file.size <= 1_500_000;
  if (file.type === "image/gif" || (small && /^image\/(png|jpeg|webp)$/.test(file.type))) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k)); const h = Math.max(1, Math.round(bmp.height * k));
    const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d"); if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, w, h); bmp.close();
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/webp", 0.86));
    if (blob && blob.type === "image/webp" && blob.size < file.size) return new File([blob], file.name.replace(/\.\w+$/, "") + ".webp", { type: "image/webp" });
  } catch { /* not decodable here (for example HEIC in Chrome): send the original and let the server explain */ }
  return file;
}
