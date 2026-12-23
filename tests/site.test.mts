import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { guideImage, guidePath, guides, guidesHub, relatedGuides } from "../apps/web/src/lib/guides.ts";
import { httpsRedirect } from "../apps/web/src/lib/https.ts";
import { pricingOnSale, publicPages, shareImage, siteUrl, teamPrice } from "../apps/web/src/lib/site.ts";
import { useCaseImage, useCasePath, useCases, useCasesHub } from "../apps/web/src/lib/use-cases.ts";

const web = fileURLToPath(new URL("../apps/web", import.meta.url));
const pages = [...Object.values(publicPages), guidesHub, ...guides.map((guide) => ({ ...guide, path: guidePath(guide.slug) })), useCasesHub, ...useCases.map((item) => ({ ...item, path: useCasePath(item.slug) }))];
const guideBody = (slug: string) => readFileSync(join(web, "src/guides", `${slug}.md`), "utf8");
const useCaseBody = (slug: string) => readFileSync(join(web, "src/use-cases", `${slug}.md`), "utf8");
const known = new Set(["/", "/login", ...pages.map((page) => page.path)]);
const siteLinks = (body: string) => [...body.matchAll(/\]\((\/[^)\s#]*)(#[^)\s]*)?\)/g)].map((match) => match[1]);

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
    .filter((file) => /<(Base|LegalPage|Article)[^>]*(publicPages|guidesHub|useCasesHub|\bpath=)/.test(readFileSync(join(web, "src/pages", file), "utf8")))
    .map((file) => file.replaceAll("\\", "/"));
  const listed = Object.values(publicPages).map((page) => (page.path === "/" ? "index.astro" : `${page.path.slice(1)}.astro`));
  // The guides and use cases pages, and one route for every page in each list.
  assert.deepEqual(indexed.sort(), [...listed, "guides/index.astro", "guides/[slug].astro", "use-cases/index.astro", "use-cases/[slug].astro"].sort());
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
  for (const guide of guides) {
    const links = siteLinks(guideBody(guide.slug));
    for (const link of links) assert.ok(known.has(link), `${guide.slug} links to ${link}, which isn't a page`);
    const others = new Set(links.filter((link) => link.startsWith("/guides/") && link !== guidePath(guide.slug)));
    assert.ok(others.size >= 2, `${guide.slug} links to ${others.size} other guides`);
  }
});

test("related guides are three others of the same kind, and every guide is one of them somewhere", () => {
  const linked = new Set<string>();
  for (const guide of guides) {
    const related = relatedGuides(guide.slug);
    assert.equal(related.length, 3, guide.slug);
    for (const item of related) {
      assert.equal(item.kind, guide.kind, guide.slug);
      assert.notEqual(item.slug, guide.slug);
      linked.add(item.slug);
    }
  }
  assert.equal(linked.size, guides.length);
});

test("every use case has a body, a share image and links that exist", () => {
  const files = readdirSync(join(web, "src/use-cases")).filter((file) => file.endsWith(".md"));
  assert.deepEqual(files.map((file) => file.slice(0, -3)).sort(), useCases.map((item) => item.slug).sort());
  for (const item of useCases) {
    const body = useCaseBody(item.slug);
    assert.ok(!/^#\s/m.test(body.replace(/```[\s\S]*?```/g, "")), `${item.slug}: the page gives the H1, so the body starts at H2`);
    assert.ok(item.checked >= item.published, `${item.slug}: checked before it was published`);
    for (const link of siteLinks(body)) assert.ok(known.has(link), `${item.slug} links to ${link}, which isn't a page`);
    assert.ok(item.guides.length && item.guides.every((slug) => known.has(guidePath(slug))), `${item.slug}: its guides exist`);
    const image = useCaseImage(item.slug);
    const file = join(web, "public", image.path);
    assert.ok(existsSync(file), `${item.slug}: run node --experimental-strip-types scripts/guide-images.mjs`);
    const png = readFileSync(file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [image.width, image.height], item.slug);
  }
});

test("plain http goes to https on the site's own host, and nowhere else", () => {
  const site = "https://example.com";
  assert.equal(httpsRedirect("http://example.com/docs?a=1", site), "https://example.com/docs?a=1");
  assert.equal(httpsRedirect("https://example.com/docs", site), undefined);
  assert.equal(httpsRedirect("http://preview.workers.dev/docs", site), undefined);
  assert.equal(httpsRedirect("http://localhost:4321/docs", "http://localhost:4321"), undefined);
  assert.equal(httpsRedirect("http://localhost:4321/docs", undefined), undefined);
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

test("the privacy page says GitHub access is used to see merges, and that the workspace shares the result", () => {
  const access = readFileSync(join(web, "src/legal/privacy.md"), "utf8").split(/\r?\n\r?\n/).find((part) => part.startsWith("**Your GitHub access.**")) ?? "";
  assert.match(access, /whether[^.]*pull requests?[^.]*\bmerged\b/i);
  assert.match(access, /(everyone|members)[^.]*workspace[^.]*\b(see|sees|share)\b|shared[^.]*(everyone|members)[^.]*workspace/i);
});

test("the always-allow rule names the server the connect commands add, and both pages show it", async () => {
  const { ALLOW_IN_CLAUDE_CODE, connectCommands, signInCommands } = await import("../apps/web/src/lib/commands.ts");
  const [rule] = JSON.parse(ALLOW_IN_CLAUDE_CODE).permissions.allow;
  const server = rule.match(/^mcp__(.+)__\*$/)?.[1];
  for (const { claude } of [connectCommands("https://x.test/mcp"), signInCommands("https://x.test/mcp")]) {
    assert.ok(claude.includes(` ${server} https://x.test/mcp`), claude);
  }
  const read = (path: string) => readFileSync(join(web, path), "utf8");
  assert.match(read("src/app/screens/ConnectScreen.tsx"), /href="\/docs#always-allow"/);
  assert.match(read("src/components/site/DocsPage.tsx"), /id: "always-allow"/);
  assert.match(read("src/pages/docs.astro"), /code=\{ALLOW_IN_CLAUDE_CODE\}/);
});

test("the ticket page's setup link points at a section the docs have", () => {
  const read = (path: string) => readFileSync(join(web, path), "utf8");
  const section = read("src/app/screens/WorkScreen.tsx").match(/href="\/docs#([\w-]+)"/)?.[1];
  assert.equal(section, "start-from-phone");
  assert.ok(read("src/components/site/DocsPage.tsx").includes(`id: "${section}"`));
});

test("Google's outside-link tracking never sees the Start link, which holds the ticket's title", () => {
  const link = readFileSync(join(web, "src/app/screens/WorkScreen.tsx"), "utf8").match(/<a href=\{claudeLink\(prompt\)\}[^\n]*/)?.[0] || "";
  assert.match(link, /onClick=\{\(event\) => \{ event\.stopPropagation\(\);/);
  assert.match(link, /onAuxClick=\{\(event\) => event\.stopPropagation\(\)\}/);
});

test("Start and Claim ignore a click that comes right after a refresh moved them", () => {
  const page = readFileSync(join(web, "src/app/screens/WorkScreen.tsx"), "utf8");
  assert.match(page.match(/<a href=\{claudeLink\(prompt\)\}[^\n]*/)?.[0] || "", /if \(tooSoonAfterChange\(event, changedAt\.current\)\) event\.preventDefault\(\); else track\(/);
  assert.match(page.match(/<Button[^\n]*"Take over"[^\n]*/)?.[0] || "", /if \(!tooSoonAfterChange\(event, changedAt\.current\)\) held \? setTakingOver\(held\) : void claim\(\)/);
});

test("the privacy page lists every action the app records", () => {
  assert.match(readFileSync(join(web, "src/legal/privacy.md"), "utf8"), /starting a ticket in Claude/);
});

test("the app tells people their GitHub access is used to see merges", () => {
  const read = (path: string) => readFileSync(join(web, path), "utf8");
  const notice = read("src/app/MergeNotice.tsx");
  assert.match(notice, /Versolle uses the GitHub access/);
  assert.doesNotMatch(notice, /\bsoon\b|\bwill\b/i);
  assert.match(notice, /href="\/privacy"/);
  assert.match(read("src/app/Shell.tsx"), /<MergeNotice /);
});
