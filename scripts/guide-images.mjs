// Draws each guide's and use case's share image from apps/web/art/guide-share.html with headless Chrome, into
// apps/web/public, at the address the page's tags give. Run it after adding a page or changing its heading. It draws the
// ones that are missing, so existing pictures don't change; name slugs to draw those again:
//   node --experimental-strip-types scripts/guide-images.mjs [slug ...]
// Set CHROME to Chrome's or Edge's path if it isn't in the usual place.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { guideImage, guides } from "../apps/web/src/lib/guides.ts";
import { useCaseImage, useCases } from "../apps/web/src/lib/use-cases.ts";

const web = fileURLToPath(new URL("../apps/web", import.meta.url));
const candidates = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const chrome = candidates.find((path) => existsSync(path));
if (!chrome) throw new Error("No Chrome found. Set CHROME to its path.");

const template = pathToFileURL(join(web, "art/guide-share.html"));
const pages = [
  ...guides.map((guide) => ({ ...guide, image: guideImage(guide.slug) })),
  ...useCases.map((item) => ({ ...item, kind: "use-case", image: useCaseImage(item.slug) })),
];
const only = process.argv.slice(2);
for (const { slug, h1, kind, image } of pages) {
  const out = join(web, "public", image.path);
  if (only.length ? !only.includes(slug) : existsSync(out)) continue;
  mkdirSync(dirname(out), { recursive: true });
  const url = new URL(template);
  url.search = new URLSearchParams({ title: h1, kind }).toString();
  execFileSync(chrome, [
    "--headless",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    "--virtual-time-budget=5000",
    `--window-size=${image.width},${image.height}`,
    `--screenshot=${out}`,
    url.href,
  ], { stdio: "ignore" });
  console.log(`${image.path}  ${h1}`);
}
