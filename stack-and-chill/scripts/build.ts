import { build, context } from "esbuild";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const watch = process.argv.includes("--watch");
mkdirSync("public", { recursive: true });

const options = {
  entryPoints: { app: "src/main.tsx" },
  bundle: true,
  format: "esm" as const,
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  target: "es2022",
  outdir: "public",
  jsx: "automatic" as const,
  minify: !watch,
  sourcemap: watch,
  loader: { ".css": "css" as const },
  logLevel: "info" as const,
};

// No inline scripts or styles anywhere: the server's CSP forbids them.
const html = `<!doctype html>
<html lang="en" data-theme="system">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="description" content="Stack &amp; Chill: a social network for the global tech community.">
<title>Stack &amp; Chill</title>
<meta property="og:title" content="Stack &amp; Chill">
<meta property="og:description" content="A social network for the global tech community.">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary">
<link rel="stylesheet" href="/app.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="theme-color" content="#4f46e5">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
</head>
<body>
<div id="root"></div>
<noscript>Stack &amp; Chill needs JavaScript to run.</noscript>
<script type="module" src="/app.js"></script>
</body>
</html>
`;
writeFileSync("public/index.html", html);
writeFileSync(
  "public/favicon.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#4f46e5"/><path d="M8 22 16 9l8 13h-4.2L16 15.6 12.2 22z" fill="#fff"/></svg>`,
);

// Install-to-home-screen assets: icons rendered from one SVG (the </> mark), and the service worker.
mkdirSync("public/icons", { recursive: true });
const mark = (pad: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#4f46e5"/><g transform="translate(${pad} ${pad}) scale(${(512 - 2 * pad) / 512})" fill="none" stroke="#fff" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"><path d="M176 176 96 256l80 80M336 176l80 80-80 80M290 140 222 372"/></g></svg>`;
const rounded = (svg: string) => Buffer.from(svg.replace('<rect width="512" height="512"', '<rect width="512" height="512" rx="112"'));
await sharp(rounded(mark(40))).resize(192, 192).png().toFile("public/icons/icon-192.png");
await sharp(rounded(mark(40))).resize(512, 512).png().toFile("public/icons/icon-512.png");
await sharp(Buffer.from(mark(110))).resize(512, 512).png().toFile("public/icons/maskable-512.png");   // full-bleed: the OS applies its own mask
await sharp(Buffer.from(mark(60))).resize(180, 180).png().toFile("public/icons/apple-touch-icon.png");
copyFileSync("static/sw.js", "public/sw.js");

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
