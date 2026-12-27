# Teams, Repos and Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teams own tickets, with short numbers and columns of their own. Today's projects become repos, tickets can exist without one, and projects become goals with dates and milestones.

**Architecture:** Three releases, each merged and live on its own. Release 1 adds teams, numbers and columns underneath, with one hidden team per workspace. Release 2 renames projects to repos, makes them optional, and adds the team screens and agent tools. Release 3 adds real projects. Every status write goes through `givenStatus`, so a ticket's column can't drift from its status.

**Tech Stack:** TypeScript, Astro on Cloudflare Workers, D1 through drizzle, a hand-written MCP server (`apps/web/src/lib/mcp.ts`), React app (`apps/web/src/app`), tests with `node --test` through `tests/support/relay.mts`.

**Spec:** `docs/superpowers/specs/2026-12-25-teams-structure-design.md`

**PR 46 (`agent-plugin-design`) was merged on 2026-12-27.** File references are to that branch at ee008b1; later commits changed only the plugin's scripts and tests. Read a file again before changing it.

## Global Constraints

- pnpm only, never npm or npx. No new dependency.
- Deploys happen only by merging to `main`, and only Ahmed merges. Never run a deploy or a remote migration.
- The database keeps the names `projects` and `project_id` for repos. `ensureSchema` upgrades on a Worker's first request, and an old Worker can use the same database meanwhile. So an upgrade adds, or loosens, and never renames or removes.
- `INIT_SQL` and `ADDED_COLUMNS` in `apps/web/src/db/migrate.ts` are what upgrades a database. `apps/web/drizzle/*.sql` must end in the same shape. Teams take 0016 and planned projects 0017, because the requests board (PR 51) has 0015. Check open branches again before committing.
- `INIT_SQL` is split on `;`, so no triggers.
- D1 takes at most 100 bound values in a query (`inBatches` in `lib/ids.ts`).
- Statuses, in this order: `inbox`, `backlog`, `next`, `active`, `blocked`, `built`, `released`, `dropped`. First column names: Triage, Backlog, Next, Active, Blocked, Built, Released, Dropped.
- Team key: `/^[A-Z][A-Z0-9]{0,6}$/`, unique in the workspace, former keys included. No key possible from the name: `TEAM`.
- `wrk_…` ids stay the real ids. Installed plugins only recognise those, and only the literal statuses `built` and `released`.
- `/api/agent/start` and `/api/agent/report` keep their field names, `project` included.
- With one team, no screen outside Settings says "team".
- "Repo" is a codebase and "project" is a goal, in every screen, reply and tool description, from the release that changes the word.
- Tool descriptions say what a tool does and give no orders (`tests/tool-labels.test.mts`). Behaviour goes in `SERVER_INSTRUCTIONS`.
- Errors a request caused start with `Invalid ` (400), or end with `not found` (404). `writeAs` in `api.ts` maps them.
- A new test file is added to the `test` script in the root `package.json`, or it never runs.
- Existing tests pass unchanged unless a task names the change.
- Run one file with `node --experimental-strip-types --test tests/<name>.test.mts`, everything with `pnpm test`.
- Site copy: load `marketing:content-creation` before finalising a sentence on a public page.

## Review Focus

1. **A note, rule or repo restored from history saved before the rename.** Old snapshots say `projectId`. Expected: it returns to the repo it was in. Test in Task 5.
2. **A number pasted in any form** (`eng-42`, ` ENG-42 `, the app's link) in `id`, `parentId` and `followsId`. Expected: the same ticket as its `wrk_…` id. Test in Task 2.
3. **A team's key changed and changed back** (ENG, PLAT, ENG). Expected: allowed, and both forms of every number keep working. Test in Task 9.
4. **A ticket moved to another team and back.** Expected: a new number each time, and every number it ever had opens it. Test in Task 9.
5. **A team deleted, or a ticket moved, while an agent holds the ticket.** Expected: the claim stays, and the agent can still hand off and mark it built with the id it has. Test in Task 9.

## File Structure

| File | Responsibility |
|---|---|
| `packages/shared/src/index.ts` | Statuses, first column names, key and number parsing, tool names |
| `apps/web/src/db/schema.ts`, `migrate.ts`, `apps/web/drizzle/0016_teams.sql`, `0017_planned_projects.sql` | Tables and upgrades |
| `apps/web/src/lib/teams.ts` (new) | Teams, members, keys, numbers, moving a ticket between teams |
| `apps/web/src/lib/columns.ts` (new) | A team's columns, and which one a ticket is in |
| `apps/web/src/lib/given-status.ts` | The one place that writes status and column together |
| `apps/web/src/lib/repos.ts` (from `projects.ts`) | Everything a repo does |
| `apps/web/src/lib/ticket-repo.ts` (new) | Setting, changing and clearing a ticket's repo |
| `apps/web/src/lib/placement.ts` (new) | Which team and repo a new ticket gets |
| `apps/web/src/lib/planned-projects.ts` (new) | Real projects, milestones and progress |
| `apps/web/src/app/Board.tsx` (new, from `ProjectScreen.tsx`) | The current board, given its columns |
| `apps/web/src/app/screens/TeamScreen.tsx`, `RepoScreen.tsx`, `TeamSettings.tsx`, `ProjectScreen.tsx` | One page each |

---

# Release 1: teams, numbers and columns underneath

After it: every ticket shows a number, there is a Backlog, and nothing else looks different. "Project" still means a repo.

### Task 1: Tables, and the upgrade of existing data

**Files:**
- Create: `apps/web/drizzle/0016_teams.sql`, `tests/teams-upgrade.test.mts`
- Modify: `packages/shared/src/index.ts`, `apps/web/src/db/schema.ts`, `apps/web/src/db/migrate.ts`, `tests/schema-upgrade.test.mts` (add the new tables and 0016), `docs/DEPLOY.md` (the list of tables to clear when an account is deleted), `package.json`

**Interfaces:**
- Produces, in `@relay/shared`: `WORK_STATUSES` with `backlog`, `COLUMN_NAMES: Record<WorkStatus, string>`, `TEAM_KEY: RegExp`, `suggestKey(name: string, taken: string[]): string`, `parseNumber(text: string): { key: string; number: number } | null` (trims, any letter case, key returned in capitals).
- Produces these tables, all with `workspace_id`:

| Table | Columns | Unique |
|---|---|---|
| `teams` | `id` (`team_…`), `name`, `position`, `triage` (1), `ships_code` (1), `last_number` (0), `created_at` | |
| `team_keys` | `team_id`, `key`, `current` | `(workspace_id, key)`; `team_id` where `current = 1` |
| `team_members` | `team_id`, `user_id` | `(team_id, user_id)` |
| `board_columns` | `id` (`col_…`), `team_id`, `name`, `status`, `position`, `hidden` (0) | `(team_id, name)` |
| `former_numbers` | `team_id`, `number`, `work_item_id` | `(team_id, number)` |

- `work_items` gains `team_id`, `number`, `column_id`, `repo_changed_at`, all nullable, and `project_id` loses NOT NULL. `projects` gains `team_id`, nullable. Unique index on `(team_id, number)`. Indexes on `(team_id, status, updated_at)` and `(project_id, status, updated_at)`. Partial index where `team_id IS NULL`.

- [ ] **Step 1: Write the failing tests** in `tests/teams-upgrade.test.mts`. Set up with the `live` database from `schema-upgrade.test.mts`; move that helper to `tests/support/databases.mts`.

```ts
test("every ticket gets a team, a number by age and a column of its status", async () => {
  // Three tickets created at 30, 10, 20 with statuses released, active, inbox in workspace slug "sam-workspace".
  assert.deepEqual(numbers, [["wrk_b", 1], ["wrk_c", 2], ["wrk_a", 3]]);
  assert.equal(key, "SAM");
  assert.equal(teams.length, 1);
  assert.deepEqual(columnNames, ["Triage", "Backlog", "Next", "Active", "Blocked", "Built", "Released", "Dropped"]);
  assert.equal(mismatched, 0); // tickets whose column has another status
  assert.equal(lastNumber, 3);
});
test("nothing else changes: the counts and every old column of every row are the same", ...);
test("everyone in the workspace is in the team", ...);
test("running the upgrade again, or twice at once, changes nothing", ...);
test("a ticket an old Worker adds after the upgrade is placed on the next start, with the next number", async () => {
  // Insert a row without team_id, call ensureSchema again.
  assert.equal(late.number, 4);
});
test("a workspace name with no letters gets the key TEAM", ...); // slug "2026"
test("suggestKey", () => {
  assert.equal(suggestKey("Engineering", []), "ENG");
  assert.equal(suggestKey("Engineering", ["ENG", "ENG2"]), "ENG3");
  assert.equal(suggestKey("3D art", []), "DAR");
  assert.equal(suggestKey("موبايل", []), "TEAM");
  assert.equal(suggestKey("موبايل", ["TEAM"]), "TEAM2");
});
test("parseNumber", () => {
  assert.deepEqual(parseNumber(" eng-42 "), { key: "ENG", number: 42 });
  for (const bad of ["ENG42", "wrk_1", "ENG-", "ENG-0", "TOOLONGKEY-1"]) assert.equal(parseNumber(bad), null);
});
```

- [ ] **Step 2: Run them.** Expected: FAIL, `suggestKey` is not exported and there is no table `teams`.
- [ ] **Step 3: Add the shared names and the schema.** In `suggestKey`, skip to the first letter A to Z, take up to three letters or digits, and on a clash add 2, 3 and so on.
- [ ] **Step 4: Extend `ensureSchema`,** in this order after the `ALTER`s:
  1. If `PRAGMA table_info(work_items)` says `project_id` is NOT NULL, rebuild in one `db.batch`: create `work_items_next`, copy by named columns, drop `work_items`, rename, create its indexes. Read `notnull` from the PRAGMA that is already in the first batch.
  2. If that ran, or `SELECT 1 FROM work_items WHERE team_id IS NULL LIMIT 1` finds a row, run the backfill in one `db.batch`: a team for each workspace that has none (id `team_` plus the workspace id, `INSERT OR IGNORE`), its key, its members, its eight columns (id `col_<team>_<status>`), then numbers with `ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at, rowid)` on top of `last_number`, then `last_number`, then `column_id`.

  A database that is up to date runs neither, so a normal start gains one indexed read.
- [ ] **Step 5: Write `0016_teams.sql`** with the same statements. Its first line is `ALTER TABLE work_items ADD COLUMN team_id TEXT;`, so on a database that `ensureSchema` has upgraded it stops there and changes nothing. Test that. In `schema-upgrade.test.mts`, the case "0010 last" uses the files up to 0014: the live database has 0010 by then.
- [ ] **Step 6: Run** both upgrade test files. Expected: PASS, including "every database ends with the same tables".
- [ ] **Step 7: Commit** `Add teams, ticket numbers and columns to the database`.

### Task 2: Every workspace has a team, every new ticket a number

**Files:**
- Create: `apps/web/src/lib/teams.ts`, `tests/teams.test.mts`
- Modify: `apps/web/src/lib/api.ts` (`ensureWorkspaceForUser`, invite acceptance, `work/:id`), `apps/web/src/lib/work.ts` (`createWorkItem`), `apps/web/src/lib/mcp.ts` (`idsFromLinks`, `callTool`), `apps/web/src/lib/mcp-replies.ts`, `apps/web/src/lib/runs.ts` (`parseReport`, `reportRun`), `packages/agent-plugin/src/versolle.mjs` (`workId`), the plugin's version in its `package.json` and in `sender.mjs`, `tests/plugin-script.test.mts`, `package.json`

**Interfaces:**
- Consumes: Task 1.
- Produces, in `teams.ts`:

```ts
type Team = { id: string; name: string; key: string; triage: boolean; shipsCode: boolean; position: number };
createTeam(db, workspaceId, input: { name: string; key?: string; shipsCode?: boolean }, memberIds: string[]): Promise<Team>
teamsOf(db, workspaceId): Promise<Team[]>            // by position; makes the first team if there is none
joinTeam(db, workspaceId, teamId, userId): Promise<void>
ticketId(db, workspaceId, idOrNumber: string): Promise<string | null>  // wrk_ ids pass through; current and former keys and numbers
insertNumbered(db, item: Omit<NewWorkItem, "number">): Promise<number> // counter and insert in one batch
```

- Every reply about a ticket has `number: "ENG-42"` next to `id`: `create_work`, `list_work`, `get_now`, `get_work`, `claim_work`, `open_project`, and the app's JSON. `create_work` also has `team` (its name). `work.id` in the reply of `claim_work` stays the `wrk_…` id, because the plugin links its run by it.
- Plugin: `workId` also takes `KEY-number` in any letter case and in an app link. `/api/agent/report` accepts a number in `before` and resolves it with `ticketId`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("a new workspace has one team named after it, with its owner in it", ...);
test("someone who accepts an invite joins the first team", ...);
test("fifty tickets created at once get fifty different numbers", async () => {
  const made = await Promise.all(Array.from({ length: 50 }, (_, i) => call(token, "create_work", { project: "app", type: "task", title: `T${i}` })));
  assert.equal(new Set(made.map(({ data }) => data.number)).size, 50);
});
test("a number works wherever an id does", async () => {
  for (const form of ["SAM-1", "sam-1", " SAM-1 ", "https://relay.test/app/work/SAM-1", ids[0]]) {
    assert.equal((await call(token, "get_work", { id: form })).data.work.id, ids[0]);
  }
  // Also as parentId and followsId of create_work, as id of claim_work, comment_work, leave_handoff, mark_built,
  // and in GET, PATCH, comments, claim and handoff under /api/work/SAM-1.
});
test("a number of another workspace is not found", ...); // error "Work item not found"
test("mark_built with a number, or its link, sends the plugin's status check and is Verified", ...);
test("with a plugin from before this version, a finish by number that needs proof is refused and names the wrk_ id", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `teams.ts`** and use it. Resolve numbers once: in `idsFromLinks` for MCP, and before `workMatch` in `api.ts`. Until Release 2, a new ticket goes to the first team.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS. Update only assertions in `mcp-replies`, `open-project` and `mcp-workspace-tools` tests that compare whole replies, to include `number` and `team`.
- [ ] **Step 5: Commit** `Give every ticket a number`.

### Task 3: A ticket's column always agrees with its status

**Files:**
- Create: `apps/web/src/lib/columns.ts`, `tests/columns.test.mts`
- Modify: `apps/web/src/lib/given-status.ts`, `work-status.ts` (`setStatus`), `handoff.ts` (`openSession`), `work.ts`, `follow-ups.ts`, `package.json`

**Interfaces:**
- Produces, in `columns.ts`:

```ts
type Column = { id: string; teamId: string; name: string; status: WorkStatus; position: number; hidden: boolean };
columnsOf(db, workspaceId, teamId?: string): Promise<Column[]>   // by status order, then position
columnOf(item: { columnId: string | null; status: string; teamId: string | null }, columns: Column[]): Column | undefined
landing(team: Pick<Team, "triage">, status: string): string      // "inbox" becomes "backlog" when triage is off
```

- `givenStatus(status)` also returns `columnId`, as SQL: the current column if it has this status, else the team's first column of that status, hidden ones included.
- `columnOf` returns the first column of the ticket's status when the stored one disagrees. An old Worker writes only the status, and this makes that harmless.

- [ ] **Step 1: Write the failing tests.** After each action, assert that the stored column's status equals the ticket's status.

```ts
test("claiming, blocking, handing off, marking built, a merge and a person's move all keep the column in step", ...);
test("a ticket stays in its second built column when it is marked built again", ...); // "In QA", inserted after "Built"
test("a status with only a hidden column still takes tickets", ...);
test("a person's new ticket goes to Backlog, an agent's to Triage", async () => {
  assert.equal(byPerson.status, "backlog"); // POST /api/work without a status
  assert.equal(byAgent.status, "inbox");    // create_work without a status
  assert.equal(followUp.status, "inbox");   // create_work with followsId and status "next"
});
test("with triage off, all of those and a move to inbox land in Backlog", ...);
test("a column that disagrees with the status is shown as the status's first column", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `createWorkItem` picks the default from `actor.type`. `setStatus` applies `landing` before its loop and returns the status it really set.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS. Tests that create through `/api/work` without a status and expect `inbox` now expect `backlog`.
- [ ] **Step 5: Commit** `Keep a ticket's column in step with its status`.

### Task 4: Show numbers and Backlog, and stop reading finished tickets

**Files:**
- Modify: `apps/web/src/lib/api.ts` (`home`, `projects/:slug`, `work`, `search`), `mcp.ts` (`get_now`, `list_work`, `open_project`), `mcp-replies.ts`, `brief-text.ts` (`fullBrief`), `apps/web/src/app/{types.ts,parts.tsx,Overlays.tsx,Shell.tsx}`, `screens/{ProjectScreen,WorkScreen,lists}.tsx`
- Test: `tests/work-lists.test.mts`, `tests/open-project.test.mts`, `tests/brief-text.test.mts`

**Interfaces:**
- `GET home`: `inbox` stays a list, plus `backlog: number`. `get_now` and `open_project`: plus `backlog: number`, left out when 0.
- `GET projects/:slug`: `items` holds all open tickets and the 50 last updated of `released` and of `dropped`, plus `closed: { released: number; dropped: number }`.
- The plugin's brief says `N tasks are in Backlog.` under Open work.

- [ ] **Step 1: Write the failing tests.** To see what is read, add `sql: () => string[]` to `startRelay`: every statement `d1` runs.

```ts
test("home, get_now and open_project count Backlog and list none of it", ...);
test("a project page has its open tickets, the 50 latest released ones, and says how many there are", async () => {
  assert.equal(items.filter((item) => item.status === "released").length, 50);
  assert.equal(closed.released, 60);
});
test("home, get_now, open_project and list_work without a status ask only for open tickets", async () => {
  for (const query of ticketQueries) assert.match(query, /"status" (in|not in|=)/);
});
test("a number typed in search finds its ticket first", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Filter in SQL** by status, project and type. Text search keeps `matchesWords` over open tickets.
- [ ] **Step 4: Change the app.** The number shows before the title on cards, lists, search results and the ticket page, in the muted colour. App links use `/app/work/<number>`, and `/app/work/wrk_…` still works. Column headings come from `COLUMN_NAMES`. The capture dialog's button is "Save to Backlog", with a "Column" select set to Backlog; adding from a board column sets that column. After saving it says "Saved as ENG-42", linked. Home shows "Backlog" with its count, linked to the board. `startPrompt` keeps the `wrk_…` link. The Inbox screen is titled "Triage"; its address stays `/app/inbox`.
- [ ] **Step 5: Run** `pnpm test` and `pnpm run build`. Expected: PASS. Then open the app with `pnpm dev` and check capture, the board, Home, search and a ticket page, at 375 px wide too.
- [ ] **Step 6: Commit** `Show ticket numbers and a Backlog`.

### Release 1 gate

- [ ] Ask Ahmed before exporting production data. With a yes, export it to the scratchpad, start the app on the copy, and compare per-table counts before and after. Delete the copy afterwards.
- [ ] Note the D1 Time Travel bookmark of the live database in the pull request.
- [ ] Open the pull request. Ahmed merges. After the deploy: every ticket has a team, number and column, and `open_project` from a connected agent still finds this repo.

---

# Release 2: repos, teams on screen, agent tools

After it: "project" is gone from the app and the tools' wording until Release 3. A workspace can have several teams, and a ticket needs no repo.

### Task 5: Call them repos in the code

**Files:**
- Rename: `lib/projects.ts` to `lib/repos.ts`. Modify: every file that uses `projects` or `projectId` (about 30 in `apps/web/src`), and the tests.

**Interfaces:**
- Produces: `repos = sqliteTable("projects", …)`, and `repoId: text("project_id")` on every table that had `projectId`, with a comment in `schema.ts` that says why the names differ. `RepoRow`, `createRepo`, `updateRepo`, `openRepo`, `matchRepo`, `pickRepo`, `publicRepo`, `Who` unchanged. `openReply` keeps the field `project`, because the plugin reads it.
- App routes: `/api/repos` and `/api/repos/:slug` replace `/api/projects…`. JSON fields say `repoId` and `repo`.
- Unchanged: table and column names in raw SQL, `entityType: "project"` in revisions, the `/api/agent/*` fields, every MCP tool name and argument.

- [ ] **Step 1: Write the failing test** in `tests/revisions.test.mts`:

```ts
test("a note removed before the rename returns to its repo", async () => {
  // A revision row whose snapshot JSON has "projectId", as saved today.
  assert.equal(restored.repo_id_in_db, repo.id);
});
```

- [ ] **Step 2: Rename.** No behaviour changes. When a snapshot is read, `projectId` counts as `repoId`.
- [ ] **Step 3: Run** `pnpm test` and `pnpm run build`. Expected: PASS, with test changes limited to names and routes.
- [ ] **Step 4: Commit** `Call a codebase a repo in the code`.

### Task 6: Tickets without a repo, and changing a ticket's repo

**Files:**
- Create: `apps/web/src/lib/ticket-repo.ts`, `tests/ticket-repo.test.mts`
- Modify: `work-status.ts` (`readTask`, `asRead`, `judge`, `decide`, `firstVerdict`), `work.ts`, `merges.ts` (`readTickets`), `mcp-replies.ts`, `api.ts` (`work/:id`, `home`), `package.json`

**Interfaces:**
- Produces: `setTicketRepo(db, item: WorkRow, repoId: string | null, by: By): Promise<WorkRow>`. It writes only if the ticket is as it was read, like `setStatus`, and `asRead` includes `project_id`.
- `createWorkItem` takes `repoId?: string | null`. `updateWorkItem`'s `Fields` gains `repoId?: string | null`.
- **Evidence rule, used by `readTask` and `readTickets`:** a session counts for a ticket when its `repoId` is the ticket's. So do the runs, checks, checkpoints and handoffs that belong to it. A handoff without a session counts when it is newer than `repo_changed_at`, or that is null.
- From none to a repo: the ticket's sessions without a repo get it too, so their work counts. From a repo to another or none: `repo_changed_at` is set, `merged*` and `merge*` are cleared, and a built or released ticket's proof becomes `NONE`.
- Refusals, exact: an agent changing a repo: `Nothing was saved: only a person can change or remove a ticket's repo, in the app.` An agent finishing a ticket without one: `Nothing was saved: a repo in this workspace requires proof, and this ticket has no repo. Claim it with claim_work and its repo, or ask a person to mark it built.`

- [ ] **Step 1: Write the failing tests.**

```ts
test("a ticket without a repo goes from Backlog to Released, by a person and by an agent", ...);
test("where any repo requires proof, an agent can't build or release a ticket without one", ...);
// Through mark_built, update_work, leave_handoff with a status, and create_work with status "built". A person can.
test("an agent sets a missing repo, and can't change or clear one", ...);
test("a verdict and a merge from the old repo don't count in the new one", async () => {
  // Verified and built in repo A, moved by a person to repo B, which requires proof and releases on merge.
  assert.equal(proof.verdict, "none");
  assert.match(releaseByAgent.error, /requires proof/);
});
test("a merged branch of the same name in the new repo doesn't move the ticket", ...); // checkMerges with FakeGithub
test("work done before the repo was set counts once it is", ...); // claim, commit, hand off, set repo, merge: moves
test("moving it back to the first repo makes that repo's work count again", ...);
test("home, the ticket page, its brief and get_work load for a ticket without a repo", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `readTask` also reads whether any repo in the workspace has `require_proof = 1`. A missing repo has no required checks.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS. `proof-gate`, `merge-proof` and `merges` tests stay as they are.
- [ ] **Step 5: Commit** `Let a ticket have no repo`.

### Task 7: Where a new ticket goes, and the agent tools

**Files:**
- Create: `apps/web/src/lib/placement.ts`, `tests/placement.test.mts`, `tests/repo-tools.test.mts`
- Modify: `packages/shared/src/index.ts` (`MCP_TOOLS`), `mcp-tools.ts`, `mcp.ts`, `mcp-replies.ts`, `access.ts` (`list_teams` reads), `follow-ups.ts`, `handoff.ts` (`startSession`), `repos.ts` (a repo's team), `tests/tool-labels.test.mts`, `package.json`

**Interfaces:**
- Produces:

```ts
placeTicket(db, workspaceId, input: { team?: string; repo?: string; followsId?: string; parentId?: string }):
  Promise<{ team: Team; repo: RepoRow | null }>
// Team: named, else the followed ticket's, else the parent's, else the repo's, else the only one,
//   else Error("Invalid team: this workspace has ENG (Engineering), DES (Design). Say which one.")
// Repo: named, else the followed ticket's, else the parent's, else null.
```

- `team` takes a key, former key, name or id. `repo` takes a slug, id, app link or git address.
- A repo's `team_id`: the only team of whoever creates the repo, else the first team. Null reads as the first team.
- Tools in this release:

| Tool | Change |
|---|---|
| `create_work` | `team`, `repo`. Required: `type`, `title`. The reply has `id`, `number`, `team`, `status`, and `repo` or `note: "No repo is linked."` |
| `update_work` | `team`, `repo`, `column` |
| `list_work` | `team`, `repo` |
| `claim_work` | `repo`. Fills a missing one. When the ticket has another repo, it keeps it and the reply says which |
| `list_teams` (new, reads) | `name`, `key`, `columns: [{ name, status }]` |
| `update_repo` (new, changes) | Today's `update_project`, plus `team` |
| `open_project` | The reply adds `team` and `withoutRepo` (open tickets of that team with no repo; left out when 0) |
| `list_projects`, `create_project`, `update_project` | Work as today, and their descriptions say "repo" |
| Notes, context, rules, brief tools | `repo` listed instead of `project`; scope `repo` instead of `project` |

- Old names still work, unlisted: argument `project` wherever it took a slug, and scope `project`.
- `column`: `Invalid column: this team has …` when unknown. A column whose status is built or released, without the same `status` in the call, on a ticket not already in it: `Invalid column: "In review" means built. Send status "built" with it.`
- Replies add `column` only when its name differs from `COLUMN_NAMES[status]`.

- [ ] **Step 1: Write the failing tests.** `placement.test.mts` has one test per line of the two rules above, in order, each with the next rule set to a different team or repo to show which wins. `repo-tools.test.mts`:

```ts
test("every call from before the change still works", ...);
// create_work, list_work, save_note, search_notes, write_context, add_rule, get_workspace_brief and update_project
// with `project`, scope "project", and open_project with a remote, a slug, and folder with create.
test("a follow-up is a duplicate only in the same repo, or the same team without one", ...);
test("a claim with repo fills a missing one and leaves another alone", ...);
test("a column that means built needs the status too", ...);
test("the reply names a column only when the team renamed it or has several", ...);
test("a read-only connection sees list_teams and not update_repo", ...);
test("no listed description or instruction uses project for a codebase", ...); // allows the tool names themselves
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement,** and rewrite `SERVER_INSTRUCTIONS` and `READ_ONLY_INSTRUCTIONS` with "repo". Add to the first: `A ticket about code has a repo: pass repo to create_work and claim_work.`
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Let agents say which team and repo a ticket is for`.

### Task 8: The plugin links a ticket's repo

**Files:**
- Modify: `apps/web/src/lib/runs.ts` (`reportRun`), `brief-text.ts` (words), `packages/agent-plugin/src/versolle.mjs` (`opened`), its version as in Task 2
- Test: `tests/agent-runs.test.mts`, `tests/plugin-script.test.mts`, `tests/brief-text.test.mts`

**Interfaces:**
- `reportRun`: a claim on a ticket without a repo, from a run that has one, sets the claim session's and the ticket's repo in the same batch, only where they are still null.
- Plugin: `create_project` is no longer read by `opened`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("a claim through the plugin gives a ticket without a repo the session's repo", ...);
test("it never replaces a repo the ticket has", ...);
test("a plugin from before this version still starts, reports, claims and proves", ...); // fixtures as they are
```

- [ ] **Step 2: Run them.** Expected: FAIL, except the last.
- [ ] **Step 3: Implement.** The brief's texts say "repo" where they said "project", and "claim_work takes it again" stays.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Link a claimed ticket to its session's repo`.

### Task 9: Manage teams and columns

**Files:**
- Modify: `teams.ts`, `columns.ts`, `api.ts`; Test: `tests/teams.test.mts`, `tests/columns.test.mts`

**Interfaces:**

```ts
updateTeam(db, workspaceId, teamId, change: { name?; key?; triage?; position? }): Promise<Team>
leaveTeam(db, workspaceId, teamId, userId): Promise<void>
moveToTeam(db, item: WorkRow, team: Team, by: By): Promise<string>  // the new number
deleteTeam(db, workspaceId, teamId, moveTo: string): Promise<void>
addColumn(db, teamId, { name, status }), updateColumn(db, columnId, { name?, position?, hidden? }), deleteColumn(db, columnId)
```

| Route | Who |
|---|---|
| `GET, POST teams`; `GET, PATCH teams/:key`; `POST, DELETE teams/:key/members/me`; `POST teams/:key/columns`; `PATCH, DELETE columns/:id` | Any member |
| `DELETE teams/:key` with `{ moveTo }` | Owner, else 403 |

`GET teams/:key` returns `{ team, columns, items, closed }`, with items limited as in Task 4. `me` gains `teams`, each with `mine: boolean` and `inTriage: number`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("a key is unique, former keys included, and can be changed back", ...); // ENG, PLAT, ENG; SAM-1 in each form
test("a moved ticket gets a new number and keeps every old one", ...); // there and back: three numbers, one ticket
test("a moved ticket lands in the new team's first column of its status, with proof and merge untouched", ...);
test("deleting a team moves its tickets and repos, and a claim on one survives", async () => {
  assert.equal((await call(token, "leave_handoff", { id, summary: "x", nextAction: "y" })).data.ok, true);
});
test("only an owner deletes a team, never the last one", ...);
test("turning triage off moves its tickets to Backlog", ...);
test("a team that ships no code starts with Blocked and Built hidden and Released called Done", ...);
test("a column can't take another status's word or a name in use", ...); // "active" on a next column
test("the last column of a status can't be deleted, and a deleted one's tickets go to the next of that status", ...);
test("moving between two built columns keeps the verdict and the merge", ...);
test("another workspace's team or column is not found", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A move and a delete each run in one batch. A deleted team's keys and numbers go to `former_numbers` and `team_keys` rows that keep resolving, so its row stays with `position = -1` and is left out of `teamsOf`.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Add team and column settings to the API`.

### Task 10: The screens

**Files:**
- Create: `apps/web/src/app/Board.tsx`, `screens/TeamScreen.tsx`, `screens/TeamSettings.tsx`
- Rename: `screens/ProjectScreen.tsx` to `screens/RepoScreen.tsx`
- Modify: `App.tsx`, `Shell.tsx`, `Overlays.tsx`, `logic.ts`, `types.ts`, `screens/{WorkScreen,SettingsScreen,lists,ConnectScreen,ContextScreen}.tsx`, `lib/analytics.ts`, `tests/analytics.test.mts`, `tests/site.test.mts` (file and label names)

**Interfaces:**
- `Board({ columns, items, closed, onMove, dragging, onDrag })`, where a column is `{ id, name, status, hidden }`. `boardColumns(teams, columns)` in `logic.ts` gives the team's columns on its own page and in a workspace with one team, and the eight statuses everywhere else.
- Addresses: `/app/team/:key` (board), `/app/team/:key/triage`, `/app/repos/:slug`, `/app/settings/teams/:key`. `/app/projects/:slug` redirects to `/app/repos/:slug`, query included. `/app/inbox` shows Triage of all your teams.

- [ ] **Step 1: Write the failing tests** for `logic.ts` and analytics:

```ts
test("sidebar groups", () => {
  assert.deepEqual(teamGroups([eng]), [{ heading: "Tickets", links: ["Triage", "Board"] }]);
  assert.deepEqual(teamGroups([eng, design]).map((g) => g.heading), ["Engineering", "Design"]);
  assert.deepEqual(teamGroups([{ ...eng, triage: false }])[0].links, ["Board"]);
  // Teams you are in, or all of them when you are in none.
});
test("a board with one team uses its columns, with several the eight statuses", ...);
test("an address never sends a repo's or a team's name to analytics", ...); // as for projects today
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Build the screens** in the existing design system, with the sidebar as sketched in the spec. Details the spec fixes:
  - Hidden columns: one strip after the last column, `Hidden: Blocked 2, Built 0`. Choosing one shows its tickets as a list.
  - The ticket page has selects for Column, Team (only with two or more) and Repo ("No repo" first). Changing the repo of a ticket with a verdict or a merge asks first: `Its proof and merge are from the old repo and won't count here.`
  - Creating a team asks for the name, shows the suggested key, and asks `Does this team ship code?`
  - Capture picks a team only with two or more, starting with the one on screen, else your first.
  - A repo's settings gain "Team for new tickets", only with two or more teams.
- [ ] **Step 4: Run** `pnpm test` and `pnpm run build`. Expected: PASS.
- [ ] **Step 5: Look at it** with `pnpm dev`, at 1280 px and 375 px, with one team and with two. Search the pages for "team" with one team: only Settings has it. Search for "project": nothing.
- [ ] **Step 6: Commit** `Show teams and repos in the app`.

### Task 11: Say "repo" on the public pages

**Files:**
- Modify: `DocsPage.tsx`, `HomePage.tsx`, `Hosting.tsx`, `README.md`, `docs/{DEPLOY,SELF_HOST}.md`, `use-cases/*.md`, the consent text in `oauth.ts:480`, and any of `guides/*.md` that calls a repo in Versolle a project
- Test: `tests/site.test.mts`

- [ ] **Step 1:** Load `marketing:content-creation`. List every sentence where "project" means a Versolle project. Leave general uses, such as "your project's tests".
- [ ] **Step 2:** Change them, and add teams, numbers and columns to the docs page. Claim nothing about replacing Linear or Jira.
- [ ] **Step 3:** Check titles and descriptions of changed pages against the length rules, on the built pages.
- [ ] **Step 4:** Run `pnpm test` and `pnpm run build`. Expected: PASS.
- [ ] **Step 5: Commit** `Say repo where a codebase is meant`.

### Release 2 gate

- [ ] Repeat the production-copy check from Release 1, with Ahmed's yes.
- [ ] From this computer, with the plugin version from before Task 8: open, claim, commit, hand off and mark built. Then the same with the new one.
- [ ] Draft the note to Anthropic about the changed tools for Ahmed to send.
- [ ] Open the pull request. Ahmed merges. The deploy submits the changed pages to IndexNow by itself; check that its log says so.

---

# Release 3: projects

After it: a project is a goal with dates, milestones and progress.

### Task 12: Projects, milestones and progress

**Files:**
- Create: `apps/web/drizzle/0017_planned_projects.sql`, `apps/web/src/lib/planned-projects.ts`, `tests/planned-projects.test.mts`
- Modify: `schema.ts`, `migrate.ts`, `revisions.ts`, `repos.ts` (`uniqueSlug`), `work.ts`, `api.ts`, `docs/DEPLOY.md`, `packages/shared/src/index.ts` (`PROJECT_STATUSES = ["planned", "active", "paused", "done", "canceled"]`), `package.json`

**Interfaces:**
- Tables: `planned_projects` (`id` `pln_…`, `workspace_id`, `name`, `slug`, `description`, `status`, `lead_id`, `start_date`, `target_date`, `created_at`, `updated_at`, `removed_at`), `planned_project_teams`, `milestones` (`id` `mls_…`, `project_id`, `name`, `target_date`, `position`). `work_items` gains `planned_project_id`, `milestone_id`. Dates are `YYYY-MM-DD` text.
- In code the table is `projects`, and `workItems.plannedProjectId`. Revisions use the entity type `planned_project`.

```ts
createProject(db, workspaceId, input, who), updateProject(db, workspaceId, projectId, change, who)
removeProject(db, workspaceId, projectId, who), restoreProject(db, workspaceId, projectId, who)
saveMilestone(db, project, { id?, name, targetDate?, position? }), deleteMilestone(db, milestoneId)
setTicketProject(db, item, projectId: string | null, milestoneId?: string | null): Promise<void>
progressOf(db, projectId): Promise<{ total: number; built: number; released: number; milestones: Record<string, { total; built; released }> }>
```

- [ ] **Step 1: Write the failing tests.**

```ts
test("only a name is needed", ...);                       // status "planned", no dates
test("repo and project slugs never meet", ...);           // project "App" beside repo "app" gets "app-2"
test("a ticket's milestone is of its project, and goes when it leaves", ...);
test("a ticket from another team adds the team", ...);
test("progress leaves out dropped tickets and shows built apart", async () => {
  assert.deepEqual(progress, { total: 4, built: 1, released: 2, milestones: {} }); // plus one dropped
});
test("closing a project changes no ticket", ...);
test("removing one keeps its tickets, and restoring brings them back into it", ...);
test("a target date before the start, or 2027-02-30, is refused", ...);
test("the lead must belong to the workspace", ...);
test("another workspace's project or milestone is not found", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Progress is one grouped `count` query. A removed project's tickets keep the id, and every reader treats a removed project as none. That is what makes removing undoable.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS, upgrade tests included.
- [ ] **Step 5: Commit** `Add projects with milestones`.

### Task 13: Projects for agents

**Files:**
- Modify: `mcp-tools.ts`, `mcp.ts`, `mcp-replies.ts`, `tests/repo-tools.test.mts`, `tests/tool-labels.test.mts`; Create: `tests/project-tools.test.mts`; `package.json`

**Interfaces:**
- `findRepoOrProject(db, workspaceId, key): Promise<{ repo: RepoRow } | { project: ProjectRow } | null>`. Slugs share one set of names, so at most one matches.

| Tool | Now |
|---|---|
| `list_projects` | `{ projects: [{ slug, name, status, targetDate, milestones, progress }], repos: [{ slug, name, repoUrl, team }] }` |
| `create_project` | `name`, `description`, `status`, `startDate`, `targetDate`, `team`, `milestones` (names). Unlisted `repoUrl` still makes a repo and replies as today. Otherwise the reply has no `repoUrl` key, and `next: "This is a project: a goal with tickets. For a codebase with no remote, call open_project with folder and create: true."` |
| `update_project` | The same fields, on a project. A repo's slug still updates the repo |
| `create_work`, `update_work` | `project`, `milestone` (its name). `project` with a repo's slug sets the repo, as before |
| `list_work` | `project` takes either |
| `claim_work`, `get_work` | Adds `project: { name, goal }`, the goal cut to 1,000 characters |

- A tool that needs a repo and gets a project's slug fails: `Invalid repo: "launch-v2" is a project. Its repos are app, api.`

- [ ] **Step 1: Write the failing tests:** one per row of the table and one for the error, plus:

```ts
test("the plugin ignores a new project's reply", ...);  // run `opened` from versolle.mjs with it: no folder is remembered
test("an agent that knew the old list_projects still finds its repos", ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement,** with one line in `SERVER_INSTRUCTIONS`: `A project is a goal with tickets from any team. A repo holds a codebase's notes, rules and handoffs.`
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Let agents work with projects`.

### Task 14: Project screens and docs

**Files:**
- Create: `screens/ProjectsScreen.tsx`, `screens/ProjectScreen.tsx`
- Modify: `App.tsx`, `Shell.tsx`, `Overlays.tsx`, `WorkScreen.tsx`, `lib/analytics.ts`, `DocsPage.tsx`, `README.md`, `tests/analytics.test.mts`

- [ ] **Step 1: Write the failing test:** `/app/projects/:slug` opens a project, and goes to `/app/repos/:slug` when the slug is a repo's (`projectRoute(me, slug)` in `logic.ts`, three cases: project, repo, neither).
- [ ] **Step 2: Build the screens.** The list shows status, lead, target date and progress. A project's page shows the description, dates, lead, teams, repos (from its tickets), milestones with progress, and its tickets as a board or list with `boardColumns`. The sidebar lists projects that aren't done, canceled or removed. The ticket page and capture get Project and Milestone.
- [ ] **Step 3: Update** the docs page and README, with `marketing:content-creation` loaded.
- [ ] **Step 4: Run** `pnpm test` and `pnpm run build`, then look at it as in Task 10. Expected: PASS.
- [ ] **Step 5: Commit** `Show projects in the app`.

### Release 3 gate

- [ ] Repeat the production-copy check, with Ahmed's yes.
- [ ] Go through "How to tell it worked" in the spec, one line at a time, and write the evidence in the pull request.
- [ ] Draft the note to Anthropic about the project tools for Ahmed to send.
- [ ] Open the pull request. Ahmed merges.
