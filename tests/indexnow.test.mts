import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { changedUrls, findKey } from "../scripts/indexnow.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts", "indexnow.mjs");

test("the first deploy submits every page in the sitemap", () => {
  assert.deepEqual(changedUrls(null, { "https://a.test/": "1", "https://a.test/docs": "2" }), ["https://a.test/", "https://a.test/docs"]);
});

test("later deploys submit only pages that changed, were added or were removed", () => {
  const before = { "https://a.test/": "1", "https://a.test/docs": "2", "https://a.test/old": "3" };
  const after = { "https://a.test/": "1", "https://a.test/docs": "changed", "https://a.test/new": "4" };
  assert.deepEqual(changedUrls(before, after), ["https://a.test/docs", "https://a.test/new", "https://a.test/old"]);
  assert.deepEqual(changedUrls(after, after), []);
});

test("the key is the public file named after what it holds", () => {
  const key = findKey(join(root, "apps/web/public"));
  assert.match(key ?? "", /^[a-f0-9]{32}$/);
  assert.equal(readFileSync(join(root, "apps/web/public", `${key}.txt`), "utf8").trim(), key);

  const dir = mkdtempSync(join(tmpdir(), "relay-indexnow-"));
  try {
    assert.equal(findKey(dir), null);
    writeFileSync(join(dir, "0123456789abcdef0123456789abcdef.txt"), "something else");
    assert.equal(findKey(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a deploy submits the pages whose live content changed, with the site's key", async () => {
  const pages: Record<string, string> = { "/": "home", "/pricing": "pricing", "/docs": "docs" };
  const submissions: unknown[] = [];
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/indexnow") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        submissions.push(JSON.parse(body));
        res.writeHead(202).end();
      });
      return;
    }
    if (req.url === "/sitemap.xml") {
      const locs = Object.keys(pages).map((path) => `<url><loc>${site}${path}</loc></url>`);
      res.writeHead(200, { "content-type": "application/xml" }).end(`<urlset>${locs.join("")}</urlset>`);
      return;
    }
    const page = pages[req.url ?? ""];
    if (page === undefined) res.writeHead(404).end("not found");
    else res.writeHead(200, { "content-type": "text/html" }).end(page);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = mkdtempSync(join(tmpdir(), "relay-indexnow-"));
  const saved = join(dir, "before.json");
  const run = (mode: string) =>
    promisify(execFile)(process.execPath, [script, mode, saved], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PUBLIC_APP_URL: site, INDEXNOW_ENDPOINT: `${site}/indexnow`, INDEXNOW_WAIT_SECONDS: "0" },
    });

  try {
    await run("before");
    pages["/docs"] = "new docs";
    const { stdout } = await run("after");
    assert.match(stdout, /Submitted 1 address/);
    const key = findKey(join(root, "apps/web/public"));
    assert.deepEqual(submissions, [
      { host: new URL(site).host, key, keyLocation: `${site}/${key}.txt`, urlList: [`${site}/docs`] },
    ]);

    await run("before");
    const unchanged = await run("after");
    assert.match(unchanged.stdout, /No public page changed/);
    assert.equal(submissions.length, 1);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
