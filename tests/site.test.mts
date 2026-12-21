import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { guideImage, guidePath, guides, guidesHub } from "../apps/web/src/lib/guides.ts";
import { pricingOnSale, publicPages, shareImage, siteUrl, teamPrice } from "../apps/web/src/lib/site.ts";

const web = fileURLToPath(new URL("../apps/web", import.meta.url));
const pages = [...Object.values(publicPages), guidesHub, ...guides.map((guide) => ({ ...guide, path: guidePath(guide.slug) }))];
const guideBody = (slug: string) => readFileSync(join(web, "src/guides", `${slug}.md`), "utf8");

test("while the plan is on sale, the pricing page's title and description name the price and fit search results", () => {
  const { title, description } = pricingOnSale;
  assert.ok(title.length >= 45 && title.length <= 60, `title: ${title.length}`);
  assert.ok(description.length >= 150 && description.length <= 160, `description: ${description.length}`);
  for (const text of [title, description]) assert.ok(text.includes(`$${teamPrice.monthly.amount}`), text);
  assert.ok(description.includes(`$${teamPrice.yearly.amount}`), "the description names the yearly price");
  for (const page of pages) assert.ok(page.title !== title && page.description !== description, page.path);
});

test("the yearly plan costs less than twelve months", () => {
  assert.ok(teamPrice.yearly.amount < teamPrice.monthly.amount * 12);
  assert.equal(teamPrice.yearly.saving, `$${teamPrice.monthly.amount * 12 - teamPrice.yearly.amount}`);
});

test("every public page has its own title and description, short enough for search results", () => {
  for (const page of pages) {
    assert.ok(page.title.length >= 45 && page.title.length <= 60, `${page.path} title: ${page.title.length}`);
    assert.ok(page.description.length >= 150 && page.description.length <= 160, `${page.path} description: ${page.description.length}`);
  }
  assert.equal(new Set(pages.map((page) => page.title)).size, pages.length);
  assert.equal(new Set(pages.map((page) => page.description)).size, pages.length);
});

test("only the listed pages can be indexed", () => {
  const files = readdirSync(join(web, "src/pages"), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".astro"));
  const indexed = files
    .filter((file) => /<(Base|LegalPage)[^>]*(publicPages|guidesHub|\bpath=)/.test(readFileSync(join(web, "src/pages", file), "utf8")))
    .map((file) => file.replaceAll("\\", "/"));
  const listed = Object.values(publicPages).map((page) => (page.path === "/" ? "index.astro" : `${page.path.slice(1)}.astro`));
  // The guides page, and one route for every guide in the list.
  assert.deepEqual(indexed.sort(), [...listed, "guides/index.astro", "guides/[slug].astro"].sort());
});

test("every guide has a body, and every body is a listed guide", () => {
  const files = readdirSync(join(web, "src/guides")).filter((file) => file.endsWith(".md"));
  assert.deepEqual(files.map((file) => file.slice(0, -3)).sort(), guides.map((guide) => guide.slug).sort());
  assert.equal(new Set(guides.map((guide) => guide.slug)).size, guides.length);
  for (const guide of guides) {
    assert.match(guide.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, guide.slug);
    for (const day of [guide.published, guide.checked]) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)), `${guide.slug}: ${day}`);
    assert.ok(guide.checked >= guide.published, `${guide.slug}: checked before it was published`);
    assert.ok(!/^#\s/m.test(guideBody(guide.slug)), `${guide.slug}: the page gives the H1, so the body starts at H2`);
  }
});

test("guides link only to pages that exist, and each links to at least two other guides", () => {
  const known = new Set(["/", "/login", ...pages.map((page) => page.path)]);
  for (const guide of guides) {
    const links = [...guideBody(guide.slug).matchAll(/\]\((\/[^)\s#]*)(#[^)\s]*)?\)/g)].map((match) => match[1]);
    for (const link of links) assert.ok(known.has(link), `${guide.slug} links to ${link}, which isn't a page`);
    const others = new Set(links.filter((link) => link.startsWith("/guides/") && link !== guidePath(guide.slug)));
    assert.ok(others.size >= 2, `${guide.slug} links to ${others.size} other guides`);
  }
});

test("the share image exists at the size the tags give", () => {
  const png = readFileSync(join(web, "public", shareImage.path));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [shareImage.width, shareImage.height]);
  for (const icon of ["favicon.ico", "favicon.svg", "apple-touch-icon.png"]) assert.ok(existsSync(join(web, "public", icon)), icon);
});

test("every guide has its own share image at the size the tags give", () => {
  for (const guide of guides) {
    const image = guideImage(guide.slug);
    const file = join(web, "public", image.path);
    assert.ok(existsSync(file), `${guide.slug}: run node --experimental-strip-types scripts/guide-images.mjs`);
    const png = readFileSync(file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [image.width, image.height], guide.slug);
  }
});

test("addresses use the site's own address, and the request's when none is set", () => {
  const request = new URL("http://localhost:4321/docs");
  assert.equal(siteUrl("/pricing", "https://example.com", request), "https://example.com/pricing");
  assert.equal(siteUrl("/pricing", undefined, request), "http://localhost:4321/pricing");
});

test("connect commands install for every repo and carry the token", async () => {
  const { connectCommands } = await import("../apps/web/src/lib/commands.ts");
  const commands = connectCommands("https://x.test/mcp", "rly_abc");
  assert.ok(commands.claude.includes("--scope user"));
  assert.ok(commands.claude.includes("Bearer rly_abc"));
  assert.ok(commands.codex.includes('http_headers = { Authorization = "Bearer rly_abc" }'));
});

test("connect prompts install Versolle and set up the repo's project in the same session", async () => {
  const { connectPrompts, connectCommands } = await import("../apps/web/src/lib/commands.ts");
  const prompts = connectPrompts("https://x.test/mcp", "rly_abc");
  const commands = connectCommands("https://x.test/mcp", "rly_abc");
  assert.ok(prompts.claude.includes(commands.claude), "the Claude Code prompt runs the install command");
  assert.ok(prompts.codex.includes(commands.codex), "the Codex prompt writes the config block");
  for (const [agent, prompt] of [["Claude Code", prompts.claude], ["Codex", prompts.codex]]) {
    assert.ok(prompt.includes('"name":"open_project"'), `${agent}: calls open_project now`);
    assert.ok(prompt.includes(`"clientInfo":{"name":"${agent}"}`), `${agent}: names itself so the page turns green`);
    assert.ok(prompt.includes("write_context"), `${agent}: fills the new project's context page`);
    assert.ok(prompt.includes(`"create": true`), `${agent}: creates a project for a repo with no remote`);
  }
});

test("sign-in commands add the server with no token, and the docs say both ways", async () => {
  const { signInCommands } = await import("../apps/web/src/lib/commands.ts");
  const commands = signInCommands("https://x.test/mcp");
  assert.ok(commands.claude.includes("--scope user"));
  assert.ok(commands.claude.endsWith("https://x.test/mcp"));
  assert.equal(commands.codex, '[mcp_servers.relay]\nurl = "https://x.test/mcp"');
  for (const text of Object.values(commands)) assert.ok(!/bearer|rly_|header/i.test(text), text);
  assert.match(publicPages.docs.description, /signing in/);
  assert.match(readFileSync(join(web, "src/components/site/DocsPage.tsx"), "utf8"), /id: "sign-in"/);
});
