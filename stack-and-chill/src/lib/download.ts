import { memeSvg, type MemeSvgInput } from "./watermark";

/** Clipboard write with a textarea fallback for contexts where the async API is blocked (e.g. non-HTTPS, some webviews). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch { return false; }
  }
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Rasterise the watermarked meme SVG to a PNG and trigger a download. The watermark is part of the pixels. */
export async function downloadMemePng(m: MemeSvgInput, filename: string): Promise<void> {
  const svg = memeSvg(m);
  const img = new Image();
  img.decoding = "async";
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("Couldn't render image")); img.src = svgDataUrl(svg); });
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = (img.naturalWidth || 440) * scale;
  canvas.height = (img.naturalHeight || 190) * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("Couldn't create image");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.replace(/[^\w.-]+/g, "_");
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
