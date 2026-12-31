import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { guideImage, guidePath, guides, guidesHub, relatedGuides } from "../apps/web/src/lib/guides.ts";
import { httpsRedirect } from "../apps/web/src/lib/https.ts";
import { pricingOnSale, publicPages, shareImage, siteUrl, teamPrice } from "../apps/web/src/lib/site.ts";
import { SERVER_INSTRUCTIONS, TOOL_DEFS } from "../apps/web/src/lib/mcp-tools.ts";
import { boardAction } from "../apps/web/src/app/board/keys.ts";
import { firstPrefs } from "../apps/web/src/app/board/prefs.ts";
import { hasRoom } from "../apps/web/src/app/board/open-ticket.ts";
import { MOST } from "../apps/web/src/app/board/selection.ts";
import { boardKeys } from "../apps/web/src/lib/board-keys.ts";
import { SENT } from "./support/sent-fields.mts";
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

test("the always-allow rules cover the plugin and the server the connect commands add, and both pages show them", async () => {
  const { ALLOW_IN_CLAUDE_CODE, connectCommands, signInCommands } = await import("../apps/web/src/lib/commands.ts");
  const [plugin, server] = JSON.parse(ALLOW_IN_CLAUDE_CODE).permissions.allow.map((rule: string) => rule.match(/^mcp__(.+)__\*$/)?.[1]);
  const [name] = connectCommands("https://x.test/mcp").claudePlugin.match(/\w+(?=@)/)!;
  assert.equal(plugin, `plugin_${name}_${server}`);
  for (const both of ["mcp__plugin_versolle_relay__*", "mcp__relay__*"]) {
    assert.ok(readFileSync(join(web, "src/components/site/DocsPage.tsx"), "utf8").includes(`"${both}"`), both);
  }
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
  const section = read("src/app/TicketView.tsx").match(/href="\/docs#([\w-]+)"/)?.[1];
  assert.equal(section, "start-from-phone");
  assert.ok(read("src/components/site/DocsPage.tsx").includes(`id: "${section}"`));
});

test("Google's outside-link tracking never sees the Start link, which holds the ticket's title", () => {
  const link = readFileSync(join(web, "src/app/TicketView.tsx"), "utf8").match(/<a href=\{claudeLink\(prompt\)\}[^\n]*/)?.[0] || "";
  assert.match(link, /onClick=\{\(event\) => \{ event\.stopPropagation\(\);/);
  assert.match(link, /onAuxClick=\{\(event\) => event\.stopPropagation\(\)\}/);
});

test("Start and Claim ignore a click that comes right after a refresh moved them", () => {
  const page = readFileSync(join(web, "src/app/TicketView.tsx"), "utf8");
  assert.match(page.match(/<a href=\{claudeLink\(prompt\)\}[^\n]*/)?.[0] || "", /if \(tooSoonAfterChange\(event, changedAt\.current\)\) event\.preventDefault\(\); else track\(/);
  assert.match(page.match(/<Button[^\n]*"Take over"[^\n]*/)?.[0] || "", /if \(!tooSoonAfterChange\(event, changedAt\.current\)\) held \? setTakingOver\(held\) : void claim\(\)/);
});

test("the privacy page lists every action the app records", () => {
  assert.match(readFileSync(join(web, "src/legal/privacy.md"), "utf8"), /starting a ticket in Claude/);
});

const repo = (path: string) => readFileSync(join(web, "../..", path), "utf8").replaceAll("\r\n", "\n");
const section = (text: string, heading: string) => {
  const from = text.indexOf(`\n## ${heading}\n`);
  assert.ok(from >= 0, `no section "${heading}"`);
  return text.slice(from + 1).split(/\n## /)[0];
};

/** The paragraph or list entry of a text that says something. */
const saying = (text: string, words: RegExp) => text.split(/\n+/).find((line) => words.test(line)) ?? "";

test("the privacy page names everything the Claude Code plugin sends, what its reports never hold, and how long it is kept", () => {
  const privacy = repo("apps/web/src/legal/privacy.md");
  const plugin = section(privacy, "The Claude Code plugin");
  for (const [field, words] of Object.entries(SENT)) assert.match(plugin, words, `${field} isn't explained`);
  const never = saying(plugin, /reports never/);
  for (const kept of ["your code", "diffs", "command output", "conversations", "environment variables", "any other command"]) assert.ok(never.includes(kept), kept);
  // The plugin's tools send what Claude writes, and that can hold any of these.
  for (const written of ["notes", "tasks", "handoffs", "whatever Claude writes"]) assert.ok(never.includes(written), written);
  assert.match(saying(plugin, /subject lines/), /other people's commits that you pull in\. For a commit that was made in the folder itself, it also sends when that was and on which branch/);
  assert.match(repo("apps/web/src/components/site/DocsPage.tsx"), /which of those commits were made in that folder, when and on which branch/);
  assert.match(plugin, /`pnpm test --token`/);
  assert.match(section(privacy, "How long we keep it"), /once 30 days have passed since its last report/);
  const rights = section(privacy, "Your choices and rights");
  assert.match(rights, /including what the Claude Code plugin reported/);
  assert.match(rights, /still use[^.]* stays, with your name on it\. That includes what the plugin reported/);
  // "Everything in them" has one exception, and the statements in docs/DEPLOY.md do the same.
  assert.match(rights, /Only published requests to Versolle stay/);
  assert.match(rights, /nothing that says who sent them/);
  assert.match(saying(section(privacy, "Who in your workspace sees what"), /plugin/), /how and when a session stopped/);
});

test("the privacy page says what stays on the computer, and for how long", () => {
  const plugin = section(repo("apps/web/src/legal/privacy.md"), "The Claude Code plugin");
  assert.match(saying(plugin, /copies of changed files/), /stops the plugin halfway, they stay in your computer's temporary folder/);
  assert.match(saying(plugin, /30 days/), /a week.*30 days after the session was last active.*next Claude Code session that starts with the plugin/);
});

test("every page that says what the plugin sends also says what it sends from a repo you haven't added, and that Claude can add one", () => {
  const plugin = section(repo("apps/web/src/legal/privacy.md"), "The Claude Code plugin");
  const start = saying(plugin, /Repositories you haven't added/);
  // What a start holds. The script's test checks that nothing else goes out.
  for (const words of ["the computer's name", "the agent's name", "the plugin's version", "id for the session", "how it started", "the time", "address of the git remote", "hash of the folder's path"]) {
    assert.ok(start.includes(words), words);
  }
  assert.match(start, /branch, commits, file names and checks aren't sent/);
  assert.match(plugin, /ids of the task and of the claim, and the subagent's id/);
  assert.match(plugin, /any other repository that session works in/);
  const pages = ["apps/web/src/components/site/DocsPage.tsx", "apps/web/src/components/site/HomePage.tsx", "apps/web/src/app/screens/ConnectScreen.tsx", "apps/web/src/use-cases/client-projects.md", "README.md", "docs/SELF_HOST.md"];
  for (const file of pages) {
    const words = saying(repo(file), /repo you haven't added/);
    for (const fact of ["session started", "address", "your computer's name", "ids"]) assert.ok(words.includes(fact), `${file}: ${fact}`);
    assert.doesNotMatch(repo(file), /every git repo/, file);
  }
  for (const text of [plugin, repo(pages[0]), repo(pages[3])]) {
    assert.match(text, /Claude can add a repo(sitory)? too/);
    // Turning the plugin off stops neither of these.
    assert.match(text, /Codex[^.]* can still add (it|the repo)/);
    assert.match(text, /connected (Claude Code|it) (without the plugin|with <InlineCode>claude mcp add)/);
  }
});

test("the docs say how to turn off a connection without the plugin, and where that isn't enough", () => {
  const off = saying(repo("apps/web/src/components/site/DocsPage.tsx"), /If you also connected Claude Code/);
  for (const words of ["in a terminal in that repo", "/mcp", "In the Claude desktop app and in cloud sessions, this may not turn off a claude.ai connection", "claude.ai's connector settings"]) assert.ok(off.includes(words), words);
  assert.match(repo("apps/web/src/use-cases/client-projects.md"), /\[turn that connection off there too\]\(\/docs#plugin-off\)/);
});

test("the docs name the test commands that the plugin recognizes, and no other", async () => {
  const { parseChecks, TESTS } = await import("../packages/agent-plugin/src/checks.mjs");
  const { testCommands, testScripts } = await import("../apps/web/src/lib/commands.ts");
  const read = (command: string) => parseChecks(command, { cwd: "/r", root: "/r", exists: () => false }).map(({ kind, full }: { kind: string; full: boolean }) => [kind, full]);
  for (const command of [...testCommands, ...testScripts.map((name) => `${name} test`)]) assert.deepEqual(read(command), [["test", true]], command);
  const tools = (commands: string[]) => [...new Set(commands.map((command) => command.split(" ")[0]))].sort();
  assert.deepEqual(tools([...testCommands, ...testScripts]), tools(TESTS));
  const docs = repo("apps/web/src/components/site/DocsPage.tsx");
  assert.ok(docs.includes("testCommands") && docs.includes("testScripts"));
  for (const other of ["bundle exec rspec", "pnpm exec playwright test"]) {
    assert.deepEqual(read(other), [], other);
    assert.ok(docs.includes(other), other);
  }
});

test("the trimming example on the privacy page is what the plugin does", async () => {
  const { parseChecks } = await import("../packages/agent-plugin/src/checks.mjs");
  const [, typed, shown] = repo("apps/web/src/legal/privacy.md").match(/`([^`]+)` is sent as `([^`]+)`/) ?? [];
  assert.deepEqual(parseChecks(typed, { cwd: "/r", root: "/r", exists: () => false }).map((check: { shown: string }) => check.shown), [shown]);
});

test("the commands for the plugin are the same everywhere, and nothing shows the old one alone", async () => {
  const { connectCommands, pluginNeeds } = await import("../apps/web/src/lib/commands.ts");
  const { claudePlugin, updatePlugin, claude } = connectCommands("https://versolle.com/mcp");
  const readme = repo("README.md");
  for (const line of [...claudePlugin.split("\n"), ...updatePlugin.split("\n"), pluginNeeds]) assert.ok(readme.includes(line), line);
  const own = connectCommands("https://your-host/mcp");
  const selfHost = repo("docs/SELF_HOST.md");
  for (const command of [own.claudePlugin, own.claude]) assert.ok(selfHost.includes(command.replaceAll("your-host", "<your-host>")), command);
  assert.ok(!readme.includes(claude));
  assert.match(repo("apps/web/src/components/site/AgentTabs.tsx"), /commands\.claudePlugin/);
  const docs = repo("apps/web/src/pages/docs.astro");
  for (const name of ["claudePlugin", "removeOld", "claude", "updatePlugin", "turnOffHere"]) assert.ok(docs.includes(`commands.${name}}`), name);
  for (const guide of guides) assert.ok(!/(one|same) `claude mcp add` command/.test(guideBody(guide.slug)), guide.slug);
});

test("the docs say what the plugin's words mean, which checks count and what it can't do", () => {
  const docs = repo("apps/web/src/components/site/DocsPage.tsx");
  for (const id of ["claude-code", "proof", "plugin-updates", "plugin-privacy", "plugin-off", "plugin-limits", "help"]) assert.ok(docs.includes(`id: "${id}"`), id);
  for (const words of ["Verified", "Unverified", "No proof recorded", "Checks that prove a task", "Require proof before a task is built", "worktree", "mcp__plugin_versolle_relay", "HTTPS_PROXY", "/reload-plugins"]) {
    assert.ok(docs.includes(words), words);
  }
  for (const id of ["plugin-privacy", "plugin-off"]) assert.ok(repo("apps/web/src/app/screens/ConnectScreen.tsx").includes(`href="/docs#${id}"`), `the Connect page links to ${id}`);
  const settings = repo("apps/web/src/app/screens/RepoScreen.tsx");
  for (const label of ["Checks that prove a task", "Require proof before a task is built"]) assert.ok(settings.includes(label), label);
});

test("the pages say that the plugin adds no repo by itself, and how to add a repo", () => {
  const connect = repo("apps/web/src/app/screens/ConnectScreen.tsx");
  assert.ok(connect.includes("In a repo that Versolle doesn't know yet, ask Claude to track the work there, and it adds the repo."));
  assert.ok(connect.includes("A new repo is added when you ask Claude to track work there."));
  for (const file of ["README.md", "apps/web/src/components/site/DocsPage.tsx"]) {
    assert.ok(repo(file).includes("In a repo that isn't in Versolle yet, the plugin adds nothing. Claude adds the repo when you ask it to track work there."), file);
  }
});

test("the handoff guide installs a skill that this repo has, and links to its file", () => {
  const guide = repo("apps/web/src/guides/claude-code-handoff.md");
  const [, name] = guide.match(/skills add ahmedGamalhamed\/relay --skill ([a-z-]+) /)!;
  assert.match(repo(`skills/${name}/SKILL.md`), new RegExp(`^---\\r?\\nname: ${name}\\r?\\ndescription: .{1,1024}\\r?\\n---`));
  assert.ok(guide.includes(`https://github.com/ahmedGamalhamed/relay/blob/main/skills/${name}/SKILL.md`));
  assert.ok(guide.includes("## Install the handoff skill") && guide.includes("(#install-the-handoff-skill)"));
});

test("every tool that the docs, the README and the skill name exists, and every button and column that the docs name is in the app", () => {
  const known = new Set(TOOL_DEFS.map((tool) => tool.name));
  const docs = repo("apps/web/src/components/site/DocsPage.tsx");
  const routine = docs.slice(docs.indexOf("const routine"), docs.indexOf("];", docs.indexOf("const routine")));
  const named = [
    ...[...routine.matchAll(/\[("[a-z_]+"(?:, "[a-z_]+")*)\]/g)].flatMap(([, list]) => JSON.parse(`[${list}]`) as string[]),
    ...["README.md", "skills/relay/SKILL.md"].flatMap((file) => [...repo(file).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, name]) => name)).filter((name) => name !== "event_id"),
  ];
  assert.ok(named.length > 20);
  for (const name of named) assert.ok(known.has(name), name);
  const app = ["SettingsScreen", "TeamSettings", "TeamScreen", "RepoScreen"].map((file) => repo(`apps/web/src/app/screens/${file}.tsx`)).join("");
  for (const label of ["Edit columns", "New team", "Team for new tickets"]) assert.ok(docs.includes(label) && app.includes(label), label);
});

test("the docs show the app's own list of the board's keys, and it has every key that works there and no other", () => {
  assert.ok(repo("apps/web/src/components/site/DocsPage.tsx").includes("<BoardKeys />"));
  assert.ok(repo("apps/web/src/app/board/KeyList.tsx").includes("<BoardKeys />"));
  for (const file of ["components/site/DocsPage.tsx", "app/board/KeyList.tsx"]) assert.ok(repo(`apps/web/src/${file}`).includes("{keysOnSelected}"), file);
  const signs: Record<string, string> = { "↑": "ArrowUp", "↓": "ArrowDown", "←": "ArrowLeft", "→": "ArrowRight" };
  const does = (together: string[]) => {
    const key = together.at(-1)!;
    return boardAction({ key: signs[key] ?? key, code: "", altKey: together.includes("Alt"), shiftKey: together.includes("Shift"), ctrlKey: together.includes("Ctrl"), metaKey: false });
  };
  const others: string[] = [];
  const actions = new Set<string>();
  for (const together of boardKeys.flatMap(([keys]) => keys)) {
    const action = does(together);
    if (action) actions.add(action);
    else others.push(together.join("+"));
  }
  // The message with Undo and the app's frame listen for these two.
  assert.deepEqual(others, ["Ctrl+Z", "C"]);
  const type = repo("apps/web/src/app/board/keys.ts").split("export type Action =")[1].split(";")[0];
  assert.deepEqual([...actions].sort(), [...type.matchAll(/"(\w+)"/g)].map(([, name]) => name).sort());
});

test("the docs and the README say that agents get Next in the board's order, and that every plan has the board", () => {
  const docs = repo("apps/web/src/components/site/DocsPage.tsx");
  assert.match(docs, /id: "board"/);
  assert.match(docs, /every plan, free included/);
  assert.ok(docs.includes(`up to ${MOST} tickets at once`) && repo("README.md").includes(`change up to ${MOST} at once`));
  const stays = Number(repo("apps/web/src/app/Message.tsx").match(/^const STAYS = ([\d_]+);$/m)![1].replaceAll("_", ""));
  assert.ok(docs.includes(`press Undo for ${stays / 1000} seconds`));
  const wide = Number(docs.match(/opens beside the board, if the window is at least ([\d,]+) pixels wide/)![1].replace(",", ""));
  assert.deepEqual([hasRoom(wide - 1), hasRoom(wide)], [false, true]);
  for (const text of [docs, repo("README.md")]) assert.match(text, /agents get Next in (that|the same) order/);
  assert.match(repo("README.md"), /versolle\.com\/docs#board/);
  // Both would be new promises.
  for (const text of [docs, repo("README.md")]) assert.doesNotMatch(text, /Linear|Jira/);
});

test("the privacy page says what the app keeps in the browser, and what takes it away", () => {
  const privacy = repo("apps/web/src/legal/privacy.md");
  const kept = section(privacy, "What the app keeps in your browser");
  const display = saying(kept, /How you like your boards/);
  // Every setting that is kept for a board, in the page's words.
  const words: Record<string, RegExp> = { layout: /layout/, order: /order/, rows: /\brows\b/, show: /what cards show/, collapsed: /rows you closed/, column: /the column you last looked at/ };
  assert.deepEqual([...Object.keys(firstPrefs({ shared: true, manyRepos: false })), "column"].sort(), Object.keys(words).sort());
  for (const [name, said] of Object.entries(words)) assert.match(display, said, name);
  assert.match(display, /Signing out in Settings removes/);
  assert.match(display, /Changing, joining or wiping a workspace, or a session that expires, doesn't/);
  assert.match(saying(kept, /Where you were on a board/), /typed in Find.*Each tab keeps its own, until you sign out in Settings, or change, join or wipe a workspace, in that tab.*can bring it back/);
  assert.match(saying(kept, /Text you haven't sent/), /only in the open page.*what you type in a form.*close or reload the page, or when you sign out in Settings, or change, join or wipe a workspace, in that tab.*the app asks first/);
  assert.match(saying(kept, /Small reminders/), /not the token.*can bring that id back/);
  // Blocking also writes the reason in a comment, which stays, so it isn't only there while the task is blocked.
  assert.match(saying(privacy, /^\*\*Your workspace\.\*\*/), /place in its column and the reason given for a blocked task\./);
  assert.match(saying(privacy, /^\*\*How the site is used\.\*\*/), /type in Find or Search is sent to Versolle in a request's address/);
  // What a library keeps can't be found by reading our code. Firebase uses IndexedDB (seen in a browser with 13.5.1).
  assert.match(section(privacy, "Cookies"), /Paddle and Firebase may set their own cookies, or use your browser's storage\..*when an owner opens Settings/s);
  assert.match(section(privacy, "Cookies"), /`relay_oauth_next` holds the address of the page to return to, which can include what you typed in Find/);
  assert.match(saying(kept, /Firebase's sign-in/), /create an account or reset a password.*Signing out doesn't remove/);
  // Anything else that starts to use the browser's storage has to be told here as well.
  const app = join(web, "src/app");
  const using = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && /\b(local|session)Storage\./.test(readFileSync(join(app, file), "utf8")));
  // RequestReview is only for whoever runs Versolle. The notices are the ones that people close.
  const told = ["board/prefs.ts", "board/spots.ts", "MergeNotice.tsx", "screens/ConnectScreen.tsx", "screens/lists.tsx", "screens/RequestReview.tsx"];
  for (const file of told) assert.ok(using.some((one) => one.replaceAll("\\", "/") === file), `${file} keeps nothing any more`);
  for (const file of using) assert.ok(told.includes(file.replaceAll("\\", "/")), `${file} keeps something in the browser that the policy may not name`);
});

test("the app's pages keep their address out of the Referer header, which the server's logs have", () => {
  // The address can have what was typed in Find, or an invite's secret. Astro's pages can't run here, so this reads the line that sets the header.
  for (const page of ["app/[...slug]", "login", "invite/[token]"]) {
    const [, top] = repo(`apps/web/src/pages/${page}.astro`).split(/^---$/m);
    assert.match(top, /^Astro\.response\.headers\.set\("referrer-policy", "strict-origin"\);$/m, page);
  }
});

test("everything that signs out or changes the workspace lets go of what the tab kept", () => {
  // Every route that writes the session's cookie, so that a new one has to be added here.
  const routes = repo("apps/web/src/lib/api.ts").split(/\n  if \((?=route)/).filter((route) => /(?:create|clear)SessionCookie\(/.test(route));
  const names = routes.map((route) => [...route.split("\n")[0].matchAll(/"([a-z/-]+)"/g)].map(([, name]) => name).join(" "));
  // Signing in keeps it: after a session that ended, the same person comes back to the same place.
  assert.deepEqual(names, ["auth/dev", "auth/firebase", "auth/github/callback", "auth/logout", "invites/ /accept", "workspaces/switch"]);
  const calls: [file: string, call: string, forget: string][] = [
    ["screens/SettingsScreen.tsx", 'api("auth/logout"', "forgetAll();"],
    ["Shell.tsx", 'api("workspaces/switch"', "forgetAll();"],
    ["screens/entry.tsx", "request(`invites/${token}/accept`", "forgetAll();"],
    // The page and the session stay after this one, but not what was typed for the old tickets.
    ["screens/SettingsScreen.tsx", 'api("workspace/wipe"', "forgetWiped();"],
  ];
  for (const [file, call, forget] of calls) {
    const after = repo(`apps/web/src/app/${file}`).split(call);
    assert.equal(after.length, 2, `${call} is in ${file} once`);
    assert.ok(after[1].split("\n")[1].trim().startsWith(forget), `${call} is followed by ${forget}`);
  }
});

test("no text says that a verdict is about the code as it is now", () => {
  for (const file of ["README.md", ".claude-plugin/marketplace.json", "packages/agent-plugin/.claude-plugin/plugin.json", "apps/web/src/lib/commands.ts", "apps/web/src/app/screens/ConnectScreen.tsx", "apps/web/src/components/site/DocsPage.tsx"]) {
    assert.doesNotMatch(repo(file), /passed on the current code/, file);
  }
});

test("the docs say what may be added to a listed chain, as the plugin counts it", async () => {
  const { parseChecks } = await import("../packages/agent-plugin/src/checks.mjs");
  const chain = "pnpm build && pnpm test";
  const words = saying(repo("apps/web/src/components/site/DocsPage.tsx"), /Put a chain such as/);
  for (const part of [chain, "as listed from the repo's root", "with nothing added except", "cd</InlineCode> to that root before it", "2>&1", "after it"]) assert.ok(words.includes(part), part);
  const isListed = (command: string) => parseChecks(command, { cwd: "/r", root: "/r", listed: [chain] }).some(({ kind }: { kind: string }) => kind === "listed");
  for (const command of [chain, `cd /r && ${chain}`, `${chain} 2>&1`]) assert.ok(isListed(command), command);
  assert.ok(!isListed(`${chain} && echo ok`));
});

test("the skill starts a session the way the server's instructions do", () => {
  const unless = "unless a Versolle brief is already in this session";
  assert.ok(SERVER_INSTRUCTIONS.includes(unless));
  assert.ok(repo("skills/relay/SKILL.md").split("\n").find((line) => line.startsWith("1. "))!.includes(unless));
  const search = "Search with list_work before create_work, so you don't add a duplicate.";
  assert.ok(SERVER_INSTRUCTIONS.includes(search));
  assert.ok(repo("skills/relay/SKILL.md").replaceAll("`", "").includes(search));
});

test("the steps to delete an account name every table that holds a workspace's data", () => {
  const steps = section(repo("docs/DEPLOY.md"), "Delete an account");
  const tables = [...repo("apps/web/src/db/schema.ts").matchAll(/sqliteTable\("(\w+)", \{([\s\S]*?)\n\}\)/g)];
  const own = tables.filter(([, , columns]) => /"(workspace_id|work_item_id|user_id)"/.test(columns)).map(([, name]) => name);
  assert.ok(own.includes("agent_runs") && own.includes("run_checks") && own.includes("comments"));
  for (const name of [...own, "users", "workspaces"]) assert.ok(steps.includes(`\`${name}\``), name);
  // A session that still runs could report in between, and nobody would clear that again.
  const position = (name: string) => steps.indexOf(`\`${name}\``);
  for (const name of own.filter((name) => !["api_tokens", "oauth_codes"].includes(name))) assert.ok(position("api_tokens") < position(name), name);
  assert.ok(steps.includes("(#delete-a-workspaces-requests)"));
  // An open board or a new Worker makes the first team again while its workspace is there, and an invite can add a member.
  for (const gone of ["members", "invites", "workspaces"]) {
    for (const name of ["teams", "team_keys", "team_members", "board_columns"]) assert.ok(position(gone) < position(name), `${gone} before ${name}`);
  }
});

test("the app tells people their GitHub access is used to see merges", () => {
  const read = (path: string) => readFileSync(join(web, path), "utf8");
  const notice = read("src/app/MergeNotice.tsx");
  assert.match(notice, /Versolle uses the GitHub access/);
  assert.doesNotMatch(notice, /\bsoon\b|\bwill\b/i);
  assert.match(notice, /href="\/privacy"/);
  assert.match(read("src/app/Shell.tsx"), /<MergeNotice /);
});
