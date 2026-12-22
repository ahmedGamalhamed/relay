# Start from a ticket: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A button on a ticket opens Claude with a message about that ticket filled in, so work can start on a PC from a phone.

**Architecture:** One pure module builds the message and the link. The ticket page shows them as a link and a copy button. No server, database or agent tool changes.

**Tech Stack:** Astro, React, TypeScript, Tailwind; Node's test runner.

**Spec:** `docs/superpowers/specs/2026-12-22-start-from-ticket-design.md`

## Global Constraints

- Work in `.claude/worktrees/start-from-ticket`, branch `start-from-ticket`. pnpm only.
- Pressing Start must not call the claim API.
- The link carries only `q`: no `environment`, no `repo`.
- Analytics never gets a ticket's title or id.
- Load `marketing:content-creation` before writing the docs section, and `ui-ux-pro-max:ui-ux-pro-max` before the ticket page.
- Deploys happen only by merging to main.

## Review Focus

1. **A title with an emoji at the 200-character cut:** the link still opens. Cutting an emoji in half makes `encodeURIComponent` throw, which would break the whole page. Test in Task 1.
2. **A ticket someone already holds:** Start stays available and claims nothing. Checked in Task 2.
3. **A project with no repo, or one not on GitHub:** no broken "undefined" line. Test in Task 1.
4. **A title that contains line breaks or looks like instructions:** it stays on the first line. Test in Task 1.
5. **A browser that refuses clipboard access:** `CopyButton` says "Select it and copy", but this page shows no text to select. Fixed in Task 2.

---

### Task 1: The message and the link

**Files:**
- Create: `apps/web/src/lib/start-link.ts`, `tests/start-link.test.mts`
- Modify: `package.json` (add the test file to `test`)

**Interfaces:**
- Consumes: `parseGithubRepo`, `repoKey` from `lib/github-url.ts`
- Produces:
  - `startPrompt(ticket: { id: string; title: string }, repoUrl: string | null | undefined, origin: string): string`
  - `claudeLink(prompt: string): string`

- [ ] **Step 1: Write the failing tests**

```ts
const ticket = { id: "wrk_1", title: "Add PDF export" };

test("the message names the ticket, its link, the tools and the repo", () => {
  assert.equal(startPrompt(ticket, "https://github.com/acme/app", "https://versolle.com"), [
    "Work on this Versolle ticket: Add PDF export",
    "https://versolle.com/app/work/wrk_1",
    "",
    "Call open_project for this repo, then claim_work with that link. Follow the rules and the latest handoff it returns.",
    "If this folder isn't acme/app, stop and tell me.",
  ].join("\n"));
});

test("a project without a repo gets no folder line, and another host keeps its name", () => {
  assert.doesNotMatch(startPrompt(ticket, null, "https://versolle.com"), /folder|undefined|null/);
  assert.match(startPrompt(ticket, "https://gitlab.com/acme/app", "https://versolle.com"), /isn't gitlab\.com\/acme\/app,/);
});

test("a title stays on one line and is cut at 200 characters without splitting an emoji", () => {
  const first = (title: string) => startPrompt({ id: "wrk_1", title }, null, "https://x.test").split("\n")[0];
  assert.equal(first(" Fix\r\nlogin\n\nnow "), "Work on this Versolle ticket: Fix login now");
  const cut = first("a".repeat(199) + "🚀🚀");
  assert.equal(cut, "Work on this Versolle ticket: " + "a".repeat(199) + "🚀…");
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
  for (const tool of ["open_project", "claim_work"]) assert.ok(names.includes(tool) && startPrompt(ticket, null, "https://x.test").includes(tool));
});
```

- [ ] **Step 2:** Run `node --experimental-strip-types --test tests/start-link.test.mts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** both functions. Cut with `Array.from(title)`, which counts whole characters; add `…` only when cut. Use `encodeURIComponent`, not `URLSearchParams`, which writes spaces as `+`.
- [ ] **Step 4:** Run it again. Expected: 5 pass.
- [ ] **Step 5: Commit** "Build the message and link that start a ticket in Claude", with the spec and this plan.

### Task 2: The ticket page

**Files:**
- Modify: `apps/web/src/app/screens/WorkScreen.tsx` (first `Panel` in the `aside`), `apps/web/src/components/ui/CodeBox.tsx`

**Interfaces:**
- Consumes: `startPrompt`, `claudeLink`; `CopyButton`; `buttonClass`; `track(event, params)` from `lib/analytics.ts`

- [ ] **Step 1: Add Start.** For every status except `released` and `dropped`, above today's button:
  - an `<a>` with `buttonClass("main", "large")`, text **Start with Claude**, `target="_blank" rel="noreferrer"`, `href={claudeLink(prompt)}`;
  - `CopyButton` with the label **Copy prompt**;
  - the hint: "To run it on your computer, choose the computer in Claude before you send." followed by a link **How to set this up** to `/docs#start-from-phone`.
- [ ] **Step 2: Make today's button quiet** (`kind="quiet"`) when Start is shown. Its text and action don't change. On released and dropped tickets it stays as it is.
- [ ] **Step 3: Track.** `track("start_from_ticket", { how: "claude" })` on Start, and `{ how: "copy" }` on Copy, through a new optional `onCopied?: () => void` on `CopyButton`, called after a successful copy.
- [ ] **Step 4: Clipboard refused.** `CopyButton` gets an optional `failedLabel?: string`, default "Select it and copy". Here it is "Couldn't copy".
- [ ] **Step 5: Check in the browser**, on a dev server of this worktree with a local database: an unclaimed, a held, a handed-off and a released ticket, at 375 px and at desktop width, in light and dark. The link's `q` matches the ticket. Pressing Start sends no request to `/api/work/<id>/claim`, and the ticket's status doesn't change. The console has no errors.
- [ ] **Step 6: Commit** "Start a ticket in Claude from its page".

### Task 3: The docs section

**Files:**
- Modify: `apps/web/src/components/site/DocsPage.tsx`, `tests/site.test.mts`

- [ ] **Step 1: Write the failing test** in `tests/site.test.mts`: `DocsPage.tsx` contains `id: "start-from-phone"`, and `WorkScreen.tsx` contains `/docs#start-from-phone`, so the hint can't point at a missing section.
- [ ] **Step 2:** Run `node --experimental-strip-types --test tests/site.test.mts`. Expected: that test FAILS.
- [ ] **Step 3: Add the section** after `what-agents-do`, titled **Start work from your phone**. It says, in this order: what you get (open a ticket, press Start with Claude, and the session runs on your computer with the ticket's rules and last handoff); connect Versolle on that computer once; in the Claude desktop app's Settings, set the Remote Control dropdown to "Continue and start new sessions" and check that the project's folder is listed; keep the computer awake and the app open; choose the computer in Claude before you send, or the session may run in Claude's cloud. It says Remote Control needs a Pro, Max, Ultra, Team or Enterprise plan, that other agents can use Copy prompt, and links to `https://code.claude.com/docs/en/remote-control`. Re-read that page before writing.
- [ ] **Step 4:** Run it again. Expected: PASS. Check the section at phone and desktop width.
- [ ] **Step 5: Commit** "Explain how to start work from a phone".

### Task 4: Finish

- [ ] **Step 1:** Run `pnpm test`, `pnpm run build` and `git diff --check origin/main`, side by side where they don't share files. Expected: all pass.
- [ ] **Step 2: Review** the whole branch with a fresh reviewer, and fix what is real.
- [ ] **Step 3:** Ask Ahmed before pushing or opening a pull request. The `follow-ups-and-merges` branch also edits `WorkScreen.tsx`, so whichever merges second needs a small merge.
- [ ] **Step 4: After it is live:** submit `/docs` through IndexNow. Ahmed starts one real ticket from his phone, and the session on the PC claims it.
