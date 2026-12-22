import assert from "node:assert/strict";
import { test } from "node:test";
import { TOOL_DEFS } from "../apps/web/src/lib/mcp-tools.ts";
import { claudeLink, startPrompt } from "../apps/web/src/lib/start-link.ts";

const ticket = { id: "wrk_1", title: "Add PDF export" };

test("the message names the ticket, its link, the tools and the repo", () => {
  assert.equal(
    startPrompt(ticket, "https://github.com/acme/app", "https://versolle.com"),
    [
      "Work on this Versolle ticket: Add PDF export",
      "https://versolle.com/app/work/wrk_1",
      "",
      "If this folder isn't acme/app, stop and tell me before you do anything else.",
      "Call open_project for this repo, then claim_work with that link. Follow the rules and the latest handoff it returns.",
    ].join("\n"),
  );
});

test("a project without a repo gets no folder line, and another host keeps its name", () => {
  assert.doesNotMatch(startPrompt(ticket, null, "https://versolle.com"), /folder|undefined|null/);
  assert.match(startPrompt(ticket, "https://gitlab.com/acme/app", "https://versolle.com"), /isn't gitlab\.com\/acme\/app,/);
});

test("a title stays on one line and is cut at 200 characters without splitting an emoji", () => {
  const first = (title: string) => startPrompt({ id: "wrk_1", title }, null, "https://x.test").split("\n")[0];
  assert.equal(first(" Fix\r\nlogin\n\nnow "), "Work on this Versolle ticket: Fix login now");
  assert.equal(first("a".repeat(200)), `Work on this Versolle ticket: ${"a".repeat(200)}`);
  const cut = first(`${"a".repeat(199)}🚀🚀`);
  assert.equal(cut, `Work on this Versolle ticket: ${"a".repeat(199)}🚀…`);
  assert.doesNotThrow(() => claudeLink(cut));
});

test("the link carries only the message, unchanged", () => {
  const prompt = startPrompt({ id: "wrk_1", title: `"A&B" #1 100% + é 🚀` }, null, "https://my-copy.test");
  const url = new URL(claudeLink(prompt));
  assert.equal(url.origin + url.pathname, "https://claude.ai/code/new");
  assert.deepEqual([...url.searchParams.keys()], ["q"]);
  assert.equal(url.searchParams.get("q"), prompt);
  assert.doesNotMatch(url.search, /\+/); // Claude's docs ask for %20, not +
  assert.match(prompt, /https:\/\/my-copy\.test\/app\/work\/wrk_1/);
});

test("the message only names tools agents have", () => {
  const names = TOOL_DEFS.map((tool) => tool.name);
  for (const tool of ["open_project", "claim_work"]) {
    assert.ok(names.includes(tool) && startPrompt(ticket, null, "https://x.test").includes(tool));
  }
});
