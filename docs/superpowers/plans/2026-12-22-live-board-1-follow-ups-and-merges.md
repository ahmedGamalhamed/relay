# Live Board 1: Follow-ups, Merges and Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Leftover work lands in Inbox as linked tickets, a merged pull request moves its ticket, and open screens stay current.

**Architecture:** Server and app only; no plugin needed. Follow-ups are a link column on `work_items` and one more argument on `create_work`. Merges are read from GitHub in the background after a page is sent, stored on the ticket, and turned into a status by one pure function. Screens poll with an ETag, so an unchanged page costs an empty reply.

**Tech Stack:** Cloudflare Workers + D1, Drizzle, React, `node:test` against the real API with in-memory SQLite and `FakeGithub`.

**Spec:** `docs/superpowers/specs/2026-12-22-live-board-design.md`, sections 6, 7 and 8. Sections 1 to 5 and 9 are in `2026-12-22-live-board-2-sessions-todos-tickets.md`.

## Global Constraints

- pnpm only. No new dependencies.
- Branch from `origin/main` in its own worktree, not from the plugin branch, and bring the three live board documents along. If the plugin merges first, rebase: from then on every status change goes through its `setStatus` (`work-status.ts`), with `Merge of PR 34` as the name, so it shows beside the verdict.
- Schema changes go in three places: `schema.ts`, `migrate.ts` (`INIT_SQL`, `ADDED_COLUMNS`) and `apps/web/drizzle/0011_follow_ups_and_merges.sql` (0010 belongs to the plugin). No `;` inside a statement.
- D1 allows 100 bound values in a query.
- Never show Released, or move a ticket, on a guess. When GitHub's answer is missing or unclear, nothing moves.
- GitHub work never delays a page: it runs in `waitUntil`, after the reply, and its failures are only logged.
- Each new test file is added to the `test` script in the root `package.json`. That script already runs files in parallel; while working, run only the file you changed, then `pnpm test` and `pnpm build` side by side.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Nothing is pushed or merged without Ahmed's word. Merging to main is the deploy.

**Refinements to the spec, decided here:**

1. *When the agent is asked to file leftovers.* The spec says after `leave_handoff` and `mark_built`. While a ticket stays active, its `remaining` list is its own next work, not follow-ups. So `leave_handoff` asks only when it also moves the ticket to built or released.
2. *"The latest commit is on main" isn't enough.* A handoff written before anything is committed records main's own commit. The commit rule therefore also needs the handoff's branch to be the default branch (or missing) and the commit to be newer than the ticket.
3. *A merge moves a ticket once.* If a person moves it back afterwards, the same merge doesn't move it again.
4. *An old merge doesn't cover newer work.* When a handoff was left after the merge, the merge counts only if that handoff's commit is on the default branch. Otherwise a first pull request could release a ticket whose second one is still open.

## Review Focus

1. **A person moves a merged ticket back to active:** it stays there. Test in Task 5.
2. **A squash merge whose branch was deleted:** still found, by the pull request's branch name. Test in Task 4.
3. **The member looking at the page has no GitHub access, but another member does:** the merge is still found. Test in Task 5.
4. **Someone is typing a comment or dragging a card when a refresh arrives:** nothing they did is lost. Check in Task 7.
5. **The session cookie expires while a tab polls:** the page doesn't jump to sign-in and lose typed text. Check in Task 7.

## File Structure

| File | Responsibility |
|---|---|
| `apps/web/src/lib/follow-ups.ts` | Filing, limiting and listing follow-ups |
| `apps/web/src/lib/github-merges.ts` | Asks GitHub which tickets were merged. Knows nothing about our database |
| `apps/web/src/lib/merges.ts` | When to ask, whose access to use, what a merge does to a ticket |
| `apps/web/src/lib/work.ts`, `mcp.ts`, `mcp-tools.ts`, `mcp-replies.ts`, `api.ts`, `projects.ts`, `http.ts` | Wiring |
| `apps/web/src/app/parts.tsx`, `screens/lists.tsx`, `WorkScreen.tsx`, `ProjectScreen.tsx`, `app/api.ts`, `app/types.ts` | Screens |

---

### Task 1: File follow-ups

**Files:**
- Create: `apps/web/src/lib/follow-ups.ts`, `apps/web/drizzle/0011_follow_ups_and_merges.sql`
- Modify: `apps/web/src/db/schema.ts`, `migrate.ts`, `lib/work.ts`, `lib/projects.ts`, `lib/mcp.ts`, `lib/mcp-tools.ts`, `lib/mcp-replies.ts`
- Test: `tests/follow-ups.test.mts`, `tests/schema-upgrade.test.mts`

**Interfaces:**
- Produces, all columns this plan needs:
  - `work_items`: `follows_id TEXT`, `merged_at INTEGER`, `merged_pr INTEGER`, `merged_url TEXT`, `merge_acted TEXT` (null, `built` or `released`: where this merge moved it), `merge_checked_at INTEGER`
  - `projects`: `merge_releases TEXT` (null = not asked yet, `yes`, `no`), `merges_checked_at INTEGER`, `merges_problem TEXT` (null or `no_access`)
- `fileFollowUp(db, workspaceId, actor, followsId: string, input): Promise<{ item: WorkRow; existing: boolean }>`, where `input` is `createWorkItem`'s.
- `followUpsOf(db, workItemId: string): Promise<Array<{ id: string; title: string; status: string }>>`
- MCP `create_work` accepts `followsId`; its reply gains `existing: true` when it returned an older ticket. `open_project`'s reply gains `inbox: <count>` when it isn't 0.

- [ ] **Step 1: Write the failing tests:**

```ts
test("a follow-up always starts in Inbox, linked to its ticket", ...)
  // create_work { project, type: "task", title: "Fix the typecheck", followsId, status: "active" }
  // -> data.status === "inbox"; the row's follows_id === the first ticket's id
test("the same title in the project returns the open ticket", ...)
  // "fix the TYPECHECK " -> same id, existing: true, one row; after that ticket is dropped -> a new id
test("an eleventh follow-up is refused", ...)
  // error === "This ticket already has 10 follow-ups. Put the rest in the handoff's remaining list."
test("followsId from another workspace is refused", ...)      // error "Work item not found", nothing created
test("a link copied from the app works as followsId", ...)
test("open_project gives the number of Inbox tickets, not the tickets", ...)
  // data.inbox === 1; data.work has no item with status "inbox"
```

  In `schema-upgrade.test.mts`, assert the new columns on a database from the previous version.
- [ ] **Step 2: Run** `node --experimental-strip-types --test tests/follow-ups.test.mts tests/schema-upgrade.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Titles are compared trimmed and in lower case, against tickets that aren't released or dropped. The limit counts every ticket with that `follows_id`, whatever its status. Add `followsId` to `idsFromLinks`. `create_work` without `followsId` behaves as today.
- [ ] **Step 4: Run** the files, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Let agents file follow-up tickets into Inbox`.

---

### Task 2: Ask agents for them

**Files:**
- Modify: `apps/web/src/lib/mcp.ts` (`mark_built`, `leave_handoff`), `mcp-tools.ts`, `follow-ups.ts`, `skills/relay/SKILL.md`
- Test: `tests/follow-ups.test.mts`, `tests/mcp-connect.test.mts`

**Interfaces:**
- Consumes: `followUpsOf` (Task 1).
- Produces: `leftovers(remaining: string[], filed: Array<{ title: string }>, workId: string): { left: string[]; next: string } | null` in `follow-ups.ts`, added to the two replies as `leftovers`.

- [ ] **Step 1: Write the failing tests:**
  - `mark_built` after a handoff with `remaining: ["Fix the typecheck", "Check on a real phone"]` replies with both in `leftovers.left`, and `leftovers.next` is exactly `Left undone. File each one that is real work with create_work and followsId=<id>. Leave steps only a person can do in the handoff.`;
  - one already filed under the same title isn't in `left`; with none left, there is no `leftovers`;
  - `leave_handoff` without a status has no `leftovers`; with `status: "built"` it does;
  - `SERVER_INSTRUCTIONS` no longer contains `Never invent tasks`, contains the sentence below, and its first 512 characters are unchanged.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** Replace `Questions and read-only requests get no task. Never invent tasks.` in the instructions and in `SKILL.md` with: `Questions and read-only requests get no task, and neither do ideas. Work you found and weren't asked to do, or are leaving undone: create_work with followsId set to the current item.` Describe `followsId` in `create_work` as `The item this was found or left over in. It goes to Inbox for a person to accept.`
- [ ] **Step 4: Run** both files, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Ask agents to file what they leave undone`.

---

### Task 3: Accept or drop them

**Files:**
- Modify: `apps/web/src/lib/api.ts` (`work` list, `work/:id`), `app/types.ts`, `app/parts.tsx` (`WorkList`), `screens/lists.tsx` (`InboxScreen`, `Dashboard`), `screens/WorkScreen.tsx`
- Test: `tests/work-lists.test.mts`

**Interfaces:**
- Produces: `follows: { id: string; title: string } | null` on every item from `GET work` and `GET home`, and on `GET work/:id` together with `followUps: Array<{ id; title; status }>`. `WorkList` takes `actions?: (item: WorkItem) => ReactNode`, drawn beside the link, not inside it.

- [ ] **Step 1:** Failing API test: `"Inbox says which ticket a follow-up came from"`, for the three routes above; a ticket whose origin was dropped still shows its title.
- [ ] **Step 2: Run** `node --experimental-strip-types --test tests/work-lists.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In Inbox (page and Home group), a follow-up shows `From: <title>`, with **Accept** (`PATCH` status `next`) and **Drop** (`dropped`). The ticket page shows `From: <link>` under the title and a `Follow-ups` panel, hidden when empty. A failed action shows `ErrorNote` and leaves the row.
- [ ] **Step 4:** Run `pnpm test` and `pnpm build` together, then check Inbox and the ticket page in the browser at desktop and 375 px, light and dark, and with the keyboard only. Take screenshots.
- [ ] **Step 5: Commit** `Accept or drop follow-ups from Inbox`.

---

### Task 4: Ask GitHub what merged

**Files:**
- Create: `apps/web/src/lib/github-merges.ts`
- Modify: `apps/web/src/lib/github.ts` (export `githubGet`), `tests/support/relay.mts` (`FakeGithub`)
- Test: `tests/github-merges.test.mts`

**Interfaces:**
- Produces:

```ts
export type Candidate = { id: string; status: "active" | "built"; branch: string | null; commit: string | null; createdAt: number; handoffAt: number | null };
export type Merge = { at: number; pr: number | null; url: string };
/** Throws GithubError when the repo can't be read. A ticket it can't be sure about is left out. */
export function findMerges(repoUrl: string, candidates: Candidate[], token: string | null, budget: { left: number }):
  Promise<{ merges: Map<string, Merge>; checked: string[] }>;
```

- `FakeGithub` gains `pulls: Array<{ number; branch; base; mergedAt: string | null; commits: string[] }>`, `commits: Record<string, { date: string; onMain: boolean }>` and `requests: string[]`, and answers `/pulls?state=closed&head=acme:<branch>&base=main`, `/pulls/<n>/commits`, `/commits/<sha>` and `/compare/main...<sha>`.

- [ ] **Step 1: Write the failing tests:**

| Case | Merged? |
|---|---|
| Pull request from the ticket's branch, merged into main after the ticket was created | Yes, with its number and URL |
| The same, squashed, branch deleted | Yes |
| Closed without merging | No |
| Merged into `dev` | No |
| Merged before the ticket was created (reused branch) | No |
| Merged, then a later handoff whose commit isn't on main, or has no commit | No |
| Merged, then a later handoff whose commit is on main | Yes |
| Two candidates on one branch, only one's commit in the pull request | Only that one |
| Two candidates on one branch, one with no commit recorded | Not that one |
| `built`, branch `main`, commit on main, newer than the ticket | Yes, `pr: null` |
| `active`, the same | No |
| `built`, branch `main`, commit on main but older than the ticket | No |
| `built`, branch `feature`, no pull request, commit is main's own | No |
| Commit GitHub doesn't know (404) | No, and the others are still answered |

  Also: ten candidates on one branch cause one pull request search; with `budget: { left: 3 }`, at most 3 requests are made and `checked` lists only the tickets that got an answer.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.** Read `default_branch` once. Skip the pull request search when the branch is the default one. Of several merged pull requests, take the newest. On main means `/compare/<default>...<sha>` answers `behind` or `identical`; a commit's age is its committer date. Encode branch names in URLs, since they hold `/` and `#`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `Find out from GitHub which tickets were merged`.

---

### Task 5: Move the tickets

**Files:**
- Create: `apps/web/src/lib/merges.ts`
- Modify: `apps/web/src/lib/api.ts` (`home`, `projects/:slug` GET and PATCH), `projects.ts`, `tests/support/relay.mts`
- Test: `tests/merges.test.mts`

**Interfaces:**
- Consumes: `findMerges` (Task 4), `withGithubToken`, `updateWorkItem`.
- Produces:

```ts
export function mergeMove(input: {
  status: string; acted: "built" | "released" | null; held: boolean; todosLeft: number; remaining: string[] | null; releases: "yes" | "no" | null;
}): "built" | "released" | null;
export function checkMerges(db: Db, workspaceId: string, userId: string, projectIds: string[], now?: "at once"): Promise<void>;
```

- `PATCH projects/:slug` accepts `mergeReleases: "yes" | "no" | null`; `yes` also runs `checkMerges` for that project `"at once"`, after the reply, without waiting for its 2-minute turn. Project replies include `mergeReleases` and `mergesProblem`; work items include `mergedAt`, `mergedPr`, `mergedUrl`.
- The test stub's `waitUntil` keeps its promises, and `relay.settled()` waits for them.

- [ ] **Step 1: Write the failing tests.** For `mergeMove`:

| Status | Held | Todos left | Remaining | Releases | Acted | Result |
|---|---|---|---|---|---|---|
| active | no | 0 | `[]` | null or no | null | built |
| active | no | 0 | `[]` | yes | null | released |
| active | yes | 0 | `[]` | yes | null | null |
| active | no | 2 | `[]` | yes | null | null |
| active | no | 0 | `["Deploy"]` | yes | null | null |
| active | no | 0 | null (no handoff) | yes | null | null |
| built | no | 0 | `["Deploy"]` | yes | null or built | released |
| built | no | 0 | `[]` | null or no | null or built | null |
| active | no | 0 | `[]` | yes | built | null |
| any | any | any | any | any | released | null |
| blocked, next, inbox | | | | | | null |

  Through the API, with `FakeGithub`:
  - opening the project page replies before GitHub is asked; after `relay.settled()` the ticket has its merge, and its activity says `Moved to built` by `Merge of PR 34`;
  - `"a person can move a merged ticket back"`: after the move to built, a person sets active; the next check leaves it active. A **newer** merged pull request moves it again;
  - opening the page twice within 2 minutes asks GitHub once; two requests at the same moment ask once;
  - a project with no `active` or `built` ticket that has a branch or commit asks GitHub nothing;
  - `"another member's GitHub access is used"`: the viewer isn't linked, a second member is; the merge is found. With no access at all, nothing moves and `mergesProblem` is `no_access`; a later success clears it;
  - `mergeReleases: "yes"` releases every built ticket whose merge still counts, in that project only, after `relay.settled()`; `"no"` moves nothing; any other value gives 400; the MCP tool `update_project` can't set it;
  - GitHub down or answering 500: the page still loads, nothing moves, and nothing is marked as checked.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.** Take the 2-minute turn with one `UPDATE projects SET merges_checked_at … WHERE merges_checked_at IS NULL OR merges_checked_at <= ? RETURNING id`, and give it back on failure. A ticket's branch and commit come from its latest handoff, else its last session's checkpoint. Candidates go in order of `merge_checked_at`, empty first. Every check writes the merge fields again and clears them when the merge no longer counts, so nothing moves on an old answer. Home checks the least recently checked projects first. Each page view may make 40 GitHub requests in all, because free Workers allow 50. Try the viewer's access, then up to two other members who linked GitHub, then none (public repos and `GITHUB_TOKEN`); go on to the next on `signInRequired`, 401, 403 or 404. `todosLeft` is 0 until the second plan fills it. A different merge sets `merge_acted` to null; a move sets it to the new status.
- [ ] **Step 4: Run** the file, then `pnpm test`. Expected: PASS. `tests/github-token.test.mts` must pass unchanged.
- [ ] **Step 5: Commit** `Move a ticket when its pull request merges`.

---

### Task 6: Show merges, and ask about releases

**Files:**
- Modify: `app/types.ts`, `app/parts.tsx`, `screens/WorkScreen.tsx`, `screens/ProjectScreen.tsx`

**Interfaces:**
- Consumes: Task 5's fields and `PATCH`.

- [ ] **Step 1: Implement:**
  - Lists, board cards and the ticket page show `Merged · PR 34`, or `On main` without a pull request. On the ticket page it links to GitHub.
  - An active ticket with a merge says `PR 34 merged. This ticket stays open because work is left on it.`
  - A built, merged ticket in a project with `mergeReleases: null` asks `Does merging to main release this project?` with **Yes, release merged tickets** and **No**, and `You can change this in the project's settings.`
  - The project's Edit dialog has `When a pull request is merged`: `Ask me`, `Mark its ticket released`, `Leave its ticket built`.
  - With `mergesProblem`, the project page says `Versolle can't see this repo's merges.` and links to GitHub sign-in, as the GitHub tab does.
- [ ] **Step 2:** Run `pnpm test` and `pnpm build` together. Expected: PASS.
- [ ] **Step 3:** In the browser with local data, look at each state above at desktop and 375 px, light and dark. Take screenshots.
- [ ] **Step 4: Commit** `Show merges and ask whether they release`.

---

### Task 7: Keep open screens current

**Files:**
- Modify: `apps/web/src/lib/http.ts`, `lib/api.ts` (`home`, `projects/:slug`, `work/:id` GETs), `app/api.ts`, `screens/lists.tsx`, `ProjectScreen.tsx`, `WorkScreen.tsx`
- Test: `tests/work-lists.test.mts`

**Interfaces:**
- Produces: `jsonWithTag(request: Request, data: unknown): Promise<Response>` in `http.ts`; `useApi<T>(path, options?: { live?: boolean; paused?: boolean })`.

- [ ] **Step 1: Write the failing test** `"an unchanged page answers 304 with no body"`: the reply has an `etag` and `cache-control: private, no-cache`; asking again with `if-none-match` gives 304, also when the tag comes back as `W/"…"`; after a ticket changes it gives 200.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.** The tag is a SHA-256 of the body. With `live`, `useApi` asks again every 15 seconds while the tab is visible, and at once when it becomes visible. It uses `request`, not `api`, so an ended session doesn't leave the page; a failed refresh keeps the old data and shows nothing. If the new data equals the old, state isn't set. The board passes `paused` while a card is dragged. An answer that started before a local change is ignored, as `latest` does today.
- [ ] **Step 4:** Run `pnpm test` and `pnpm build` together. Expected: PASS.
- [ ] **Step 5:** In the browser: change a ticket through the API and see Home, the board and the ticket page follow within 15 seconds; type half a comment and hold a dragged card across a refresh, and lose neither; delete the session cookie, wait for a refresh, and the typed text is still there; hide the tab for a minute and see no requests.
- [ ] **Step 6: Commit** `Refresh open screens every 15 seconds`.

---

### Task 8: Docs, and try it for real

**Files:**
- Modify: `apps/web/src/components/site/DocsPage.tsx`, `apps/web/src/legal/privacy.md`, `README.md`
- Test: `tests/site.test.mts`

- [ ] **Step 1:** Failing test: the privacy page says GitHub access is used to see whether pull requests were merged, and that a workspace's members share the result.
- [ ] **Step 2:** Write it, and a docs section on follow-ups and merges, after loading the `marketing:content-creation` skill. Run `pnpm test`. Expected: PASS.
- [ ] **Step 3:** With `pnpm run dev` and Ahmed's own GitHub sign-in, open a project whose tickets match pull requests that really merged (relay's 15, 18 and 34). Check that the right ones move and no others do.
- [ ] **Step 4:** Run `pnpm test`, `pnpm build` and `pnpm run deploy:dry` together. Expected: all pass.
- [ ] **Step 5: Commit** `Explain follow-ups and merges`, leave a handoff on the Versolle task, and ask Ahmed before pushing or opening a pull request.

**After the merge:** submit `/docs` and `/privacy` through IndexNow once live.
