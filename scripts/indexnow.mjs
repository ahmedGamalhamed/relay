// Tells the search engines that use IndexNow (Bing, Yandex, Naver, Seznam, Yep) which public pages a deploy changed.
// Google doesn't use IndexNow: it reads the sitemap.
// scripts/deploy.mjs runs it twice, around the deploy in Cloudflare's build:
//   node scripts/indexnow.mjs before <file>   reads the live pages in the sitemap and saves what they say
//   node scripts/indexnow.mjs after <file>    reads them again once deployed and submits the ones whose words
//                                             changed, and those that appeared or went away
// It needs PUBLIC_APP_URL, and does nothing without a key file in apps/web/public: a .txt file whose name is the key
// and which holds only the key. A failed submission warns but doesn't fail the build, because the deploy already happened.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC_DIR = fileURLToPath(new URL("../apps/web/public", import.meta.url));

export function findKey(dir) {
  for (const file of readdirSync(dir)) {
    const match = /^([a-zA-Z0-9-]{8,128})\.txt$/.exec(file);
    if (match && readFileSync(join(dir, file), "utf8").trim() === match[1]) return match[1];
  }
  return null;
}

// Each address in `after` that is new or reads differently, plus each address in `before` that is gone.
// With nothing from before (the site wasn't up yet), every page is new.
export function changedUrls(before, after) {
  if (!before) return Object.keys(after).sort();
  const urls = Object.keys(after).filter((url) => before[url] !== after[url]);
  urls.push(...Object.keys(before).filter((url) => !(url in after)));
  return urls.sort();
}

// What a page says to a reader: its title, description and main text. The rest of the HTML is shared by every page, so
// comparing all of it would submit the whole site each time a build renames the stylesheet or the menu changes.
export function pageWords(html) {
  const plain = html.replace(/<!--.*?-->/gs, " ").replace(/<(script|style|template)\b.*?<\/\1\s*>/gis, " ");
  const title = /<title[^>]*>(.*?)<\/title>/is.exec(plain)?.[1] ?? "";
  const description = /<meta\s+name="description"\s+content="([^"]*)"/i.exec(plain)?.[1] ?? "";
  const main = /<main\b[^>]*>(.*)<\/main>/is.exec(plain)?.[1] ?? plain;
  // An attribute can hold a ">", so a tag ends at the first one outside quotes.
  const text = main.replace(/<(?:"[^"]*"|'[^']*'|[^"'>])*>/g, " ");
  return [title, description, text].map((part) => part.replace(/\s+/g, " ").trim()).join("\n");
}

async function read(url) {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  return { ok: res.ok, status: res.status, body: await res.text() };
}

// What each public page says right now, by address, or null when the sitemap can't be read.
async function snapshot(appUrl) {
  const sitemap = await read(new URL("/sitemap.xml", appUrl)).catch(() => null);
  if (!sitemap?.ok) return null;
  const urls = [...sitemap.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) => match[1]);
  const pages = {};
  for (const url of urls) {
    const page = await read(url).catch((error) => ({ ok: false, status: String(error), body: "" }));
    pages[url] = page.ok ? createHash("sha256").update(pageWords(page.body)).digest("hex") : `status ${page.status}`;
  }
  return pages;
}

async function submit(appUrl, key, urlList) {
  const site = new URL(appUrl);
  const res = await fetch(process.env.INDEXNOW_ENDPOINT || "https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: site.host, key, keyLocation: new URL(`/${key}.txt`, site).href, urlList }),
    signal: AbortSignal.timeout(30_000),
  });
  // 200 and 202 both mean accepted; 202 means the key is still being checked.
  if (res.status !== 200 && res.status !== 202) throw new Error(`IndexNow answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

async function main(mode, file) {
  const appUrl = process.env.PUBLIC_APP_URL;
  const key = findKey(PUBLIC_DIR);
  if (!key) return console.log("No IndexNow key file in apps/web/public, so nothing is submitted.");
  if (!appUrl) throw new Error("PUBLIC_APP_URL isn't set.");

  if (mode === "before") {
    writeFileSync(file, JSON.stringify(await snapshot(appUrl)));
    return console.log("Read the live public pages.");
  }
  if (mode !== "after") throw new Error(`Usage: node scripts/indexnow.mjs before|after <file>`);

  let before = null;
  try {
    before = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    console.log("Nothing was saved before the deploy, so every public page counts as changed.");
  }
  // The new version takes a few seconds to reach every Cloudflare location.
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.INDEXNOW_WAIT_SECONDS ?? 30) * 1000));
  const after = await snapshot(appUrl);
  if (!after) throw new Error(`Couldn't read ${new URL("/sitemap.xml", appUrl).href} after the deploy.`);

  const urls = changedUrls(before, after);
  if (!urls.length) return console.log("No public page changed, so nothing was submitted.");
  await submit(appUrl, key, urls);
  console.log(`Submitted ${urls.length} address${urls.length === 1 ? "" : "es"} to IndexNow:\n${urls.join("\n")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2], process.argv[3]).catch((error) => {
    // A warning in the build log rather than a failure: the deploy has already gone out.
    console.log(`Warning: IndexNow not submitted. ${error.message}`);
  });
}
