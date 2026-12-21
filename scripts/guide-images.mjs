// Draws each guide's share image from apps/web/art/guide-share.html with headless Chrome, into
// apps/web/public/<guideImage(slug).path>. Run it after adding a guide or changing a guide's heading:
//   node --experimental-strip-types scripts/guide-images.mjs
// Set CHROME to Chrome's or Edge's path if it isn't in the usual place.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { guideImage, guides } from "../apps/web/src/lib/guides.ts";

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
for (const guide of guides) {
  const image = guideImage(guide.slug);
  const out = join(web, "public", image.path);
  mkdirSync(dirname(out), { recursive: true });
  const url = new URL(template);
  url.search = new URLSearchParams({ title: guide.h1, kind: guide.kind }).toString();
  execFileSync(chrome, [
    "--headless",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    "--virtual-time-budget=5000",
    `--window-size=${image.width},${image.height}`,
    `--screenshot=${out}`,
    url.href,
  ], { stdio: "ignore" });
  console.log(`${image.path}  ${guide.h1}`);
}
