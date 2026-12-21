# Agent-driven Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new user signs in, pastes one command per computer and agent, and from then on every agent session finds or creates its repo's project, reads and writes notes, and tracks its work through Versolle's MCP server.

**Architecture:** Domain logic moves into small `apps/web/src/lib/*.ts` modules (projects, notes, pages, work, revisions) that both the human API (`lib/api.ts`) and the MCP server (`lib/mcp.ts`) call, so people and agents get the same rules and the same history. Every change to a note, context page, rule or project writes a row to a new `revisions` table, which drives History/Restore and the Recent changes lists. The React app gains a Connect screen, a Notes panel, History and Recent changes.

**Tech Stack:** Astro + React + Tailwind, Cloudflare Workers + D1, Drizzle, hand-written JSON-RPC MCP, Node's `node:test` against the real API with in-memory SQLite.

**Spec:** `docs/superpowers/specs/2026-12-21-agent-driven-workspace-design.md`

## Global Constraints

- pnpm only (`pnpm test`, `pnpm run dev`); never npm or npx.
- Schema changes go in three places, as the previous migrations did: `apps/web/src/db/schema.ts`, `INIT_SQL`/upgrade logic in `apps/web/src/db/migrate.ts`, and a new `apps/web/drizzle/0006_agent_workspace.sql`.
- Every new MCP tool name is added to `MCP_TOOLS` in `packages/shared/src/index.ts`; `tools/list` filters on it.
- The MCP server name stays `relay` in commands and `serverInfo`.
- The first 512 characters of the server `instructions` stand alone (Codex weighs them most).
- Agent-facing text (instructions, tool descriptions, replies) stays short; it is paid for in every session.
- Notes budget in `open_project`: **4000 characters** of note bodies (`NOTES_BUDGET`).
- One repo is one project, matched by `repoKey()` from `apps/web/src/lib/github-url.ts`.
- Agents never delete projects, work items, context pages or rules; notes are soft-removed (`removed_at`).
- Each new test file is appended to the `test` script in the root `package.json`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Deviation from the spec, decided here:** spec section 6 makes `activity.work_item_id` nullable for non-work changes. SQLite can't drop NOT NULL without rebuilding the table on every database, so Recent changes is served from `revisions` instead (it already records who, where, when and what for every note, page, rule and project change, creations included). Task 3 updates the spec's section 6 to say so.

## Review Focus

1. **Remote URL forms**: `git@github.com:Acme/App.git`, `ssh://git@github.com/acme/app`, and `https://github.com/acme/app/` must all open the same project. Test in Task 5.
2. **Another workspace's ids**: an agent passing a note, page, rule, project or work id from a different workspace gets "not found", never a change. Tests in Tasks 4 and 6.
3. **One note larger than the whole budget**: it still appears in the title index; it doesn't block the notes after it from getting their bodies. Test in Task 4.
4. **Bad enum values** (`status: "done"`, `type: "bug"`): `create_work`/`update_work` refuse with the allowed values listed, instead of silently keeping the old value. Test in Task 6.
5. **Revoked token mid-session**: the next MCP call gets 401. Test in Task 8.

---

### Task 1: Schema for notes, revisions, repo keys and token identity

**Files:**
- Modify: `apps/web/src/db/schema.ts` (add `notes`, `revisions`; add `repoKey` to `projects`; add `clientName`, `machine` to `apiTokens`)
- Modify: `apps/web/src/db/migrate.ts` (new tables in `INIT_SQL`; generalize `ADDED_USER_COLUMNS` to per-table added columns; unique index after the ALTERs)
- Create: `apps/web/drizzle/0006_agent_workspace.sql`
- Test: `tests/schema-upgrade.test.mts`

**Interfaces:**
- Produces tables (snake_case columns):
  - `notes`: `id`, `workspace_id`, `project_id` (null = workspace), `title`, `body`, `created_by_user_id`, `agent`, `machine`, `created_at`, `updated_at`, `updated_by`, `removed_at`
  - `revisions`: `id`, `workspace_id`, `project_id`, `entity_type` (`note|context|rule|project`), `entity_id`, `action` (`create|update|remove|restore`), `title` (entity title/name after the change), `snapshot` (JSON of the entity before the change, null for `create`), `reason`, `changed_by`, `machine`, `changed_at`
  - `projects.repo_key TEXT`, `api_tokens.client_name TEXT`, `api_tokens.machine TEXT`
  - Indexes: `idx_notes_workspace(workspace_id, project_id)`, `idx_revisions_entity(entity_type, entity_id, changed_at)`, `idx_revisions_workspace(workspace_id, changed_at)`, unique `idx_projects_repo_key ON projects(workspace_id, repo_key) WHERE repo_key IS NOT NULL`
- Drizzle exports: `notes`, `revisions` (camelCase fields as in the rest of `schema.ts`).

- [ ] **Step 1: Write the failing tests** in `tests/schema-upgrade.test.mts`:
  - `"a database from the previous version gains the new columns and tables"`: `startRelay(sqlite => …)` creates the old `projects` and `api_tokens` tables (copy their current `CREATE TABLE` from `migrate.ts`, without the new columns), then `await relay.devSignIn()`; assert `PRAGMA table_info(projects)` includes `repo_key`, `PRAGMA table_info(api_tokens)` includes `client_name` and `machine`, and `sqlite_master` has tables `notes` and `revisions` and index `idx_projects_repo_key`.
  - `"two projects can't share a repo key in one workspace"`: after sign-in, insert two projects with `repo_key = 'github.com/acme/app'` and the same `workspace_id` through raw SQL; assert the second throws a UNIQUE error; a third with `repo_key` NULL succeeds.
  - `startRelay` needs to expose the sqlite handle for these: add `sqlite` to its returned object.
- [ ] **Step 2: Run** `pnpm exec node --experimental-strip-types --test tests/schema-upgrade.test.mts`. Expected: FAIL (no `repo_key`).
- [ ] **Step 3: Implement.** Replace `ADDED_USER_COLUMNS` with `ADDED_COLUMNS: Record<string, string[]>` covering `users` (existing list), `projects: ["repo_key TEXT"]`, `api_tokens: ["client_name TEXT", "machine TEXT"]`. Keep it to one read per request: `SELECT m.name AS tbl, p.name AS col FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name IN (…)`; if D1 rejects the table-valued pragma in `pnpm run dev`, fall back to one `PRAGMA table_info` per table. Run `CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_repo_key …` after the ALTERs. Write the same DDL to `0006_agent_workspace.sql`.
- [ ] **Step 4: Run** the test again. Expected: PASS. Then `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `Add notes, revisions, repo keys and token identity to the schema`.

---

### Task 2: MCP test harness, server instructions and token identity

**Files:**
- Modify: `tests/support/relay.mts` (add `token`, `mcp`, `call`)
- Create: `apps/web/src/lib/mcp-tools.ts` (move `TOOL_DEFS` here from `mcp.ts`; add `SERVER_INSTRUCTIONS`)
- Modify: `apps/web/src/lib/mcp.ts` (`initialize` returns `instructions` and records `clientInfo.name`; `handleRpc` receives the token row)
- Modify: `apps/web/src/lib/api.ts` (add `GET tokens/:id`)
- Test: `tests/mcp-connect.test.mts`

**Interfaces:**
- Harness (returned from `startRelay`):
  - `token(name?: string): Promise<{ id: string; token: string }>` (POSTs `tokens` as the signed-in user)
  - `mcp(token: string, method: string, params?: unknown): Promise<{ status: number; body: any }>` (calls `handleMcp` with `Authorization: Bearer`)
  - `call(token: string, name: string, args?: Record<string, unknown>): Promise<{ error?: string; data?: any }>` (`tools/call`; `data` is `JSON.parse` of the text content, `error` is the text when `isError`)
- `export const SERVER_INSTRUCTIONS: string` and `export const TOOL_DEFS` from `lib/mcp-tools.ts`.
- `GET tokens/:id` → `{ id, name, prefix, clientName, machine, lastUsedAt }`, 404 for another workspace's token.
- `Who` type, used from here on: `export type Who = { name: string; machine: string | null }` in `lib/revisions.ts` (create the file with just this type now). In `mcp.ts`, `whoFor(token, args): Who` = `{ name: args.agent || token.clientName || "agent", machine: args.machine || token.machine || null }`.

- [ ] **Step 1: Write the failing tests** in `tests/mcp-connect.test.mts`:
  - `"initialize sends the routine in the first 512 characters"`: `const head = body.result.instructions.slice(0, 512)`; for each of `open_project`, `save_note`, `claim_work`, `create_work`, `leave_handoff`, assert `head.includes(name)`.
  - `"the first initialize records which agent connected"`: `mcp(t, "initialize", { clientInfo: { name: "claude-code" } })`; then `GET tokens/:id` has `clientName: "claude-code"` and a non-null `lastUsedAt`.
  - `"a token from another workspace can't be read"`: second `startRelay` user can't `GET tokens/<first id>` → 404. (Use one relay; sign in a second user via `auth/dev` with a different email.)
- [ ] **Step 2: Run** `pnpm exec node --experimental-strip-types --test tests/mcp-connect.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `SERVER_INSTRUCTIONS` opens with exactly this paragraph (under 512 characters), followed by details:

  ```
  Versolle is this user's shared memory and progress tracker for coding agents. Every session: 1) First call open_project with this repo's git remote (git remote get-url origin), the folder name, your agent name and this computer's hostname. 2) Follow its rules, notes and handoff. 3) Save what a later session would need with save_note. 4) Before changing code, claim_work on the item that covers it, or create_work a task for what the user asked and claim it. 5) Before stopping, leave_handoff.
  ```

  The details, one short line each: a note is one fact a later session on another computer would need and couldn't get from the code or git (how to run or test, a gotcha, a decision and why, a person's preference); update an existing note instead of adding a near-duplicate; no progress in notes. Questions and read-only requests get no task; never invent tasks. A new project: fill its context with `write_context` from the README and the stack. No remote: pick a project from the list `open_project` returns, or ask the person. Change rules only when a person asked for that rule in this session. Need a human: `block_work`.
  Store `client_name` only when `initialize` carries `params.clientInfo.name`; update it when it changes.
- [ ] **Step 4: Run** the test. Expected: PASS. `pnpm test`: all pass.
- [ ] **Step 5: Commit** `Send agents the routine when they connect and record which agent it is`.

---

### Task 3: Revisions: history, restore and recent changes

**Files:**
- Modify: `apps/web/src/lib/revisions.ts`
- Create: `apps/web/src/lib/pages.ts` (context pages and rules writes, used by API now and MCP in Task 6)
- Modify: `apps/web/src/lib/api.ts` (context/rules POST and PATCH call `pages.ts`; add `GET revisions`, `POST revisions/:id/restore`, `GET changes`)
- Modify: `docs/superpowers/specs/2026-12-21-agent-driven-workspace-design.md` section 6 (Recent changes comes from `revisions`, activity unchanged)
- Test: `tests/revisions.test.mts`

**Interfaces:**
- `lib/revisions.ts`:
  - `type EntityType = "note" | "context" | "rule" | "project"`
  - `recordRevision(db: Db, input: { workspaceId: string; projectId: string | null; entityType: EntityType; entityId: string; action: "create" | "update" | "remove" | "restore"; title: string; before: Record<string, unknown> | null; who: Who; reason?: string }): Promise<void>`
  - `listRevisions(db: Db, workspaceId: string, entityType: EntityType, entityId: string): Promise<Revision[]>` (newest first, `snapshot` parsed)
  - `restoreRevision(db: Db, workspaceId: string, revisionId: string, who: Who): Promise<{ entityType: EntityType; entityId: string }>`: writes the snapshot's fields back to the entity (for notes this includes `removedAt`, so restoring a `remove` revision brings the note back), records an action `restore` revision holding the state it replaced. Throws `"Revision not found"` for another workspace's id and `"Nothing to restore"` for a `create` revision.
  - `recentChanges(db: Db, workspaceId: string, projectId: string | null, limit?: number /* 30 */): Promise<Revision[]>` (projectId given → that project's changes; null → workspace-scope changes only)
- `lib/pages.ts`:
  - `writeContext(db: Db, workspaceId: string, input: { id?: string; title: string; body: string; projectId: string | null }, who: Who): Promise<ContextRow>`
  - `writeRule(db: Db, workspaceId: string, input: { id?: string; title?: string; body?: string; enforcement?: string | null; projectId?: string | null }, who: Who): Promise<RuleRow>`
  - Both: with `id`, update in place after recording an `update` revision of the old row; throw `"Context page not found"` / `"Rule not found"` for another workspace's id. Without `id`, insert and record `create`.
- API: `GET revisions?entityType=&entityId=` → `Revision[]`; `POST revisions/:id/restore` → `{ ok: true, entityType, entityId }`; `GET changes?projectId=` → `Revision[]`. Human `Who` is `{ name: user.name, machine: null }`.

- [ ] **Step 1: Write the failing tests** in `tests/revisions.test.mts`:
  - `"editing a context page keeps the old version and restore brings it back"`: POST a context page "Stack: Astro", PATCH body to "Stack: Next"; `GET revisions` has `[update, create]` with `update.snapshot.body === "Stack: Astro"`; restore it; page body is "Stack: Astro" again; `GET revisions` now starts with `restore`.
  - `"a create revision can't be restored"`: restoring the `create` row → 400 `"Nothing to restore"`.
  - `"recent changes lists a project's edits, newest first"`: create a project, edit its context page and add a project rule; `GET changes?projectId=` titles in newest-first order; a workspace-scope rule edit is not in it.
  - `"another workspace's revision can't be restored"` → 404.
- [ ] **Step 2: Run** `pnpm exec node --experimental-strip-types --test tests/revisions.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement** `revisions.ts`, `pages.ts`, the three routes, and switch the existing context/rules POST/PATCH handlers to `pages.ts`. Update the spec's section 6 as described above.
- [ ] **Step 4: Run** the test. Expected: PASS. `pnpm test`: all pass.
- [ ] **Step 5: Commit** `Keep every version of context pages and rules, with restore and recent changes`.

---

### Task 4: Notes for people and agents

**Files:**
- Create: `apps/web/src/lib/notes.ts`
- Modify: `apps/web/src/lib/api.ts` (notes routes)
- Modify: `apps/web/src/lib/mcp-tools.ts`, `apps/web/src/lib/mcp.ts` (tools `save_note`, `remove_note`, `search_notes`)
- Modify: `packages/shared/src/index.ts` (`MCP_TOOLS`)
- Test: `tests/notes.test.mts`

**Interfaces:**
- `lib/notes.ts`:
  - `export const NOTES_BUDGET = 4000`
  - `saveNote(db: Db, workspaceId: string, userId: string, who: Who, input: { id?: string; title: string; body: string; projectId: string | null }): Promise<NoteRow>` (records `create` or `update` revision; `"Note not found"` for another workspace's or a removed note's id)
  - `removeNote(db: Db, workspaceId: string, id: string, who: Who, reason: string): Promise<void>` (sets `removedAt`, records `remove` revision with `reason`)
  - `listNotes(db: Db, workspaceId: string, projectId: string | null, opts?: { removed?: boolean }): Promise<NoteRow[]>` (project given → that project's notes plus workspace notes; newest `updatedAt` first; `removed: true` → only removed ones)
  - `searchNotes(db: Db, workspaceId: string, projectId: string | null, query: string): Promise<NoteRow[]>` (case-insensitive substring over title and body, same scope as `listNotes`, live notes only, at most 20)
  - `notesForBrief(notes: NoteRow[], budget?: number): { index: Array<{ id: string; title: string; scope: "project" | "workspace" }>; full: Array<{ id: string; title: string; body: string; scope: "project" | "workspace"; agent: string | null; machine: string | null; updatedAt: number }> }`: project notes first, then newest first; a note goes in `full` if its body fits the remaining budget, otherwise it is skipped (index only) and later, smaller notes still get their chance; every note is in `index`.
- API: `GET notes?projectId=&removed=1`, `POST notes` `{ title, body, projectId }`, `PATCH notes/:id` `{ title?, body? }`, `DELETE notes/:id` `{ reason? }` (soft; reason defaults to `"Removed in the app"`).
- MCP: `save_note { id?, title, body, scope: "project" | "workspace", project?, agent?, machine? }` (`project`, a slug or id, is required when `scope` is `project`; the agent has the slug from `open_project`). `remove_note { id, reason }`, `search_notes { query, project? }`. Replies: the saved note `{ id, title, scope }`, `{ ok: true }`, and `[{ id, title, body, scope }]`.

- [ ] **Step 1: Write the failing tests** in `tests/notes.test.mts`:
  - `"an agent's note records who wrote it and where"`: `call(t, "save_note", { title: "Tests need migrations", body: "Run pnpm db:migrate:local first", scope: "project", project: "app", agent: "claude-code", machine: "laptop" })`; `GET notes?projectId=` has it with `agent: "claude-code"`, `machine: "laptop"`.
  - `"correcting a note keeps the old text"`: save with the returned `id` and a new body; `GET revisions?entityType=note&entityId=` has an `update` whose snapshot has the old body.
  - `"a removed note leaves the list and comes back on restore"`: `remove_note` with reason "Wrong"; `GET notes` lacks it; `GET notes?removed=1` has it; restoring the `remove` revision returns it to `GET notes`.
  - `"search finds notes by body text, case-insensitive"`: `search_notes { query: "MIGRATE" }` returns the note.
  - `"another workspace's note can't be changed or removed"` (Review Focus 2): second user's token, `save_note` with the first user's note id → error `"Note not found"`; `remove_note` → same.
  - `"one note bigger than the budget doesn't crowd out the rest"` (Review Focus 3): unit test of `notesForBrief` with notes of 5000, 300 and 200 characters → `index.length === 3`, `full` has the 300 and 200 ones.
- [ ] **Step 2: Run** `pnpm exec node --experimental-strip-types --test tests/notes.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement** `notes.ts`, the routes, the three tools and their `MCP_TOOLS` entries. Tool descriptions: one line each; `save_note`'s says "One fact a later session would need. Pass id to correct a note instead of adding a near-duplicate."
- [ ] **Step 4: Run** the test. Expected: PASS. `pnpm test`: all pass.
- [ ] **Step 5: Commit** `Let agents and people keep notes, one fact each`.

---

### Task 5: `open_project`: find or create the repo's project

**Files:**
- Create: `apps/web/src/lib/projects.ts` (move `uniqueSlug` and project creation out of `api.ts`)
- Modify: `apps/web/src/lib/api.ts` (`POST projects` and `PATCH projects/:slug` use `projects.ts`; 409 on a repo already used)
- Modify: `apps/web/src/lib/mcp-replies.ts` (`openReply`)
- Modify: `apps/web/src/lib/mcp-tools.ts`, `apps/web/src/lib/mcp.ts`, `packages/shared/src/index.ts` (tools `open_project`, `create_project`, `update_project`)
- Test: `tests/open-project.test.mts`

**Interfaces:**
- `lib/projects.ts`:
  - `createProject(db: Db, workspaceId: string, input: { name: string; description?: string; repoUrl?: string | null }, who: Who): Promise<ProjectRow>`: sets `repoKey = repoKey(repoUrl)`, creates the project's context page as today, records a `create` revision. Throws `"Another project already uses this repo"` on the unique index.
  - `updateProject(db: Db, workspaceId: string, projectId: string, change: { name?: string; description?: string; repoUrl?: string | null }, who: Who): Promise<ProjectRow>`: recomputes `repoKey`, records `update` revision, same conflict error.
  - `openProject(db: Db, workspaceId: string, input: { repoUrl?: string; folder?: string; project?: string; create?: boolean }, who: Who): Promise<{ project: ProjectRow; created: boolean } | { choose: Array<{ slug: string; name: string }> }>`
- Matching in `openProject`, in order:
  1. `project` given → that slug or id (error `"Project not found"`).
  2. `repoUrl` given: first, lazily backfill this workspace's projects that have `repoUrl` but null `repoKey`, oldest first, skipping a key already taken. Then match on `repoKey`.
  3. No match: a project with null `repoUrl` whose name or slug equals the repo's last path segment, case-insensitive → set its `repoUrl`/`repoKey` (an `update` revision), return `created: false`.
  4. Otherwise create it, named after the repo's last path segment. On the unique-index error, re-read by `repoKey` and return the winner with `created: false`.
  5. No `repoUrl`: `create: true` → create named after `folder`; else `{ choose: projects with null repoUrl }`.
- `openReply(input: { project; created; brief: WorkspaceBrief; notes: ReturnType<typeof notesForBrief>; work: Item[]; inFlight: Session[]; handoffs: Record<string, Handoff> })` → `{ project: { slug, name, repoUrl }, created, rules, context, notes, work, inFlight, handoffs, next? }` where `next` is `"New project: fill its context with write_context from the README and the stack."` when `created`.
- MCP `open_project { repoUrl?, folder?, project?, create?, agent?, machine? }`: also writes `machine` onto the token row when given (the connect page in Task 9 reads it). Restoring a project revision (Task 3's `restoreRevision`) recomputes `repoKey` from the restored `repoUrl`. `create_project { name, description?, repoUrl? }`, `update_project { project, name?, description?, repoUrl? }`.

- [ ] **Step 1: Write the failing tests** in `tests/open-project.test.mts`:
  - `"the first session in a repo creates its project, the second finds it"`: `open_project { repoUrl: "https://github.com/acme/shop" }` → `created: true`, `project.slug: "shop"`, `next` set; again → `created: false`, same slug; `GET projects` length 1.
  - `"every form of the same remote opens the same project"` (Review Focus 1): after creating via `https://github.com/acme/app/`, each of `git@github.com:Acme/App.git` and `ssh://git@github.com/acme/app` → `created: false`, same slug.
  - `"a project made in the app is adopted, not duplicated"`: `POST projects { name: "Shop" }` (no repo), then `open_project { repoUrl: "git@github.com:acme/shop.git" }` → `created: false`, slug `shop`, and `GET projects/shop` now has the repo URL.
  - `"a folder with no remote isn't guessed"`: with a repo-less project "web", `open_project { folder: "web" }` → `choose` contains `web`, no new project; `{ folder: "web", create: true }` → a new project.
  - `"an older duplicate keeps the repo"`: insert two projects with the same `repo_url`, null `repo_key`, different `created_at` via raw SQL; `open_project` with that remote returns the older one.
  - `"two people can't point projects at the same repo"`: `PATCH projects/<second>` with the first's repo URL → 409.
  - `"the reply carries rules, notes and open work"`: after a project rule, a note and an `active` task exist, the reply has each.
- [ ] **Step 2: Run** `pnpm exec node --experimental-strip-types --test tests/open-project.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement** `projects.ts`, the API changes, `openReply`, the three tools.
- [ ] **Step 4: Run** the test. Expected: PASS. `pnpm test`: all pass.
- [ ] **Step 5: Commit** `Open the repo's project in one call, creating it the first time`.

---

### Task 6: Agents write context, rules and work

**Files:**
- Create: `apps/web/src/lib/work.ts` (move the bodies of `POST work` and `PATCH work/:id` out of `api.ts`)
- Modify: `apps/web/src/lib/api.ts`, `apps/web/src/lib/mcp.ts` (old `createWork` helper calls `work.ts`), `apps/web/src/lib/mcp-tools.ts`, `packages/shared/src/index.ts`
- Test: `tests/mcp-workspace-tools.test.mts`

**Interfaces:**
- `lib/work.ts`:
  - `createWorkItem(db: Db, workspaceId: string, actor: { userId: string; name: string }, input: { projectId: string; type: string; title: string; body?: string; status?: string; priority?: string; severity?: string; parentId?: string | null; assigneeId?: string | null }): Promise<WorkRow>`
  - `updateWorkItem(db: Db, workspaceId: string, itemId: string, actor: { userId: string; name: string }, change: { title?: string; body?: string; type?: string; status?: string; priority?: string; severity?: string; parentId?: string | null; assigneeId?: string | null }): Promise<WorkRow>`: keeps today's activity and notification behaviour.
  - Both throw `Invalid <field>: <value>. Use one of <list>` for values outside `WORK_TYPES`, `WORK_STATUSES`, `PRIORITIES`, `SEVERITIES`; `"Work item not found"` / `"Project not found"` / `"Parent not found"` for ids outside the workspace. The API maps these to 400/404.
- MCP: `write_context { id?, title, body, scope: "project" | "workspace", project? }` → `pages.writeContext` (replaces the body); `add_rule { title, body, enforcement?, scope, project? }`, `update_rule { id, title?, body?, enforcement? }` → `pages.writeRule`; `create_work { project, type, title, body?, status?, priority?, severity?, parentId? }`; `update_work { id, title?, body?, type?, status?, priority?, severity?, parentId? }`. The existing `create_issue`, `create_task`, `capture_idea` call `createWorkItem` and stay listed.
- `add_rule`/`update_rule` descriptions start with "Only when a person asked for this rule in this session."

- [ ] **Step 1: Write the failing tests** in `tests/mcp-workspace-tools.test.mts`:
  - `"an agent fills a new project's context and it is versioned"`: `open_project` creates `shop`; `write_context { id: <its page id from the reply>, title, body: "Astro on Workers", scope: "project", project: "shop" }`; `GET context?projectId=` body matches; `GET revisions` for it has an `update` with `changedBy` the agent name.
  - `"create_work makes a feature under a parent"`: create a task, then `create_work { type: "feature", parentId }` → parent set.
  - `"update_work moves and re-prioritises"`: `{ status: "next", priority: "high" }` reflected in `get_work`.
  - `"bad values are refused with the allowed ones"` (Review Focus 4): `update_work { status: "done" }` → error includes `"inbox, next, active, blocked, built, released, dropped"` and the item is unchanged; `create_work { type: "bug" }` → error lists the types.
  - `"another workspace's ids are not found"` (Review Focus 2): second user's token calling `update_work`, `write_context`, `update_rule` with the first user's ids → `"…not found"`; the first user's rows unchanged.
  - `"a rule an agent adds shows in recent changes with its machine"`: `add_rule { …, agent: "codex", machine: "desktop" }` → `GET changes?projectId=` first row `changedBy: "codex"`, `machine: "desktop"`.
- [ ] **Step 2: Run** `pnpm exec node --experimental-strip-types --test tests/mcp-workspace-tools.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement** `work.ts`, switch `api.ts` and `mcp.ts` to it, add the five tools.
- [ ] **Step 4: Run** the test. Expected: PASS. `pnpm test`: all pass (including `work-lists.test.mts`, which covers the moved API code).
- [ ] **Step 5: Commit** `Let agents write context, rules and work`.

---

### Task 7: The agent skill and docs follow the new routine

**Files:**
- Modify: `skills/relay/SKILL.md` (same five steps as `SERVER_INSTRUCTIONS`; note it's only needed for clients that don't read server instructions)
- Modify: `README.md` "Agents" section, `apps/web/src/components/site/DocsPage.tsx` (connect once per computer; `open_project` first; notes)

- [ ] **Step 1:** Rewrite the files above. Keep the skill under 40 lines.
- [ ] **Step 2: Verify** `pnpm test` passes and `pnpm run build` succeeds.
- [ ] **Step 3: Commit** `Describe the connect-once routine in the skill and docs`.

---

### Task 8: Tokens: revoke, "agent connected" and connect commands

**Files:**
- Modify: `apps/web/src/lib/api.ts` (`DELETE tokens/:id`; `me.agentConnected`)
- Modify: `apps/web/src/lib/commands.ts`
- Modify: `apps/web/src/components/site/AgentTabs.tsx` (notes for the new forms)
- Test: `tests/mcp-connect.test.mts` (add), `tests/site.test.mts` (add)

**Interfaces:**
- `DELETE tokens/:id` → `{ ok: true }`, 404 outside the workspace. Only the token's owner or a workspace owner may revoke (403 otherwise).
- `GET me` adds `agentConnected: boolean`: the signed-in user owns a token in this workspace with non-null `lastUsedAt`.
- `connectCommands(mcpUrl: string, token = "rly_...")` returns:
  - `claude`: `claude mcp add --scope user --transport http relay <mcpUrl> --header "Authorization: Bearer <token>"`
  - `codex`: the `~/.codex/config.toml` block

    ```
    [mcp_servers.relay]
    url = "<mcpUrl>"
    http_headers = { Authorization = "Bearer <token>" }
    ```
  - `bridge` and `hook` unchanged except they use `token`.

- [ ] **Step 1: Write the failing tests**:
  - `"a revoked token is refused on its next call"` (Review Focus 5): `initialize` ok → `DELETE tokens/:id` → next `tools/list` status 401.
  - `"a teammate can't revoke someone else's token"`: second member's `DELETE` → 403. (Add the member through the invite flow the existing tests use, or raw SQL into `members`.)
  - `"me says when this person's agent has connected"`: `agentConnected` false after sign-in, false after creating a token, true after one `initialize`.
  - In `site.test.mts`: `"connect commands install for every repo and carry the token"`: `connectCommands("https://x.test/mcp", "rly_abc").claude` includes `--scope user` and `Bearer rly_abc`; `.codex` includes `http_headers = { Authorization = "Bearer rly_abc" }`.
- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement.** In `AgentTabs`, the Codex note becomes "Paste into ~/.codex/config.toml, with your token in place of rly_...".
- [ ] **Step 4: Run** the tests. Expected: PASS. `pnpm test`: all pass.
- [ ] **Step 5: Commit** `Revoke tokens, tell when an agent connected, and install for every repo`.

---

### Task 9: Connect screen as the first thing a new user sees

**Files:**
- Create: `apps/web/src/app/screens/ConnectScreen.tsx`
- Modify: `apps/web/src/app/App.tsx` (route `connect`), `apps/web/src/app/screens/lists.tsx` (`HomeScreen` renders `ConnectScreen` when `!me.agentConnected`), `apps/web/src/app/Shell.tsx` (sidebar link "Connect a computer" above Settings), `apps/web/src/app/screens/SettingsScreen.tsx` (link to `/app/connect`; Revoke per token), `apps/web/src/app/types.ts` (`agentConnected` on `Me`)

**Interfaces:**
- Consumes: `POST tokens`, `GET tokens/:id`, `DELETE tokens/:id`, `connectCommands(mcpUrl, token)`, `me.agentConnected`.
- `ConnectScreen` copy (fixed):
  - Title "Connect your coding agent", note "Run this once on each computer. Every repo on it will use Versolle."
  - Tabs "Claude Code" / "Codex", copy button, the command.
  - Under it: "Then open any repo and start a session. Your agent sets up the project."
  - Status: "Waiting for your agent…" → "<clientName> connected" → "<clientName> connected from <machine>".
- Token creation: once per mount, guarded with a ref so React StrictMode's double effect doesn't make two; name `Connect · <d MMM>`.
- Polls `GET tokens/:id` every 3 s while waiting; after it's connected, keeps polling every 5 s for at most 10 minutes to pick up the machine; stops on unmount. When connected and this was the home gate, a "Go to your workspace" button reloads `me`.

- [ ] **Step 1: Implement** the screen, route, gate, sidebar link, Settings changes.
- [ ] **Step 2: Verify in the preview.** `pnpm run dev` via the preview tool, sign in with dev login as a fresh email: the home page is the Connect screen with a real `rly_` token in the command. Run the `initialize` call against `/mcp` with that token (curl or `scripts/verify-*.mjs` style), and the screen turns to "connected". Reload `/app`: the dashboard shows. Settings → Revoke removes the token. Check for console errors and take a screenshot.
- [ ] **Step 3: Verify** `pnpm test` and `pnpm run build`.
- [ ] **Step 4: Commit** `Greet new users with the command to connect their agent`.

---

### Task 10: Notes, history and recent changes in the app

**Files:**
- Create: `apps/web/src/app/screens/NotesPanel.tsx`, `apps/web/src/app/screens/HistoryDialog.tsx`, `apps/web/src/app/screens/RecentChanges.tsx`
- Modify: `apps/web/src/app/screens/ContextScreen.tsx` (rename existing `Notes` → `ContextAndRules` and the `Note` type → `Page` in `types.ts`, to free the name; add a History button per page and rule; add `NotesPanel` and `RecentChanges` for the workspace)
- Modify: `apps/web/src/app/screens/ProjectScreen.tsx` (new tab `notes` with `NotesPanel` + `RecentChanges` for the project; `context` tab uses `ContextAndRules`)

**Interfaces:**
- Consumes: `GET/POST/PATCH/DELETE notes`, `GET revisions`, `POST revisions/:id/restore`, `GET changes`.
- `NotesPanel({ projectId?: string })`: list with title, body, "<agent or person> on <machine> · <relative time>", inline edit (same `SavedText` pattern), Remove, and a "Removed" toggle showing removed notes with Restore (restores the note's latest `remove` revision).
- `HistoryDialog({ entityType, entityId, onClose, onRestored })`: versions newest first, each with who, where, when, action, reason, the snapshot's title/body, and Restore (not on `create`).
- `RecentChanges({ projectId?: string })`: the last 30 changes: "<who> <created|changed|removed|restored> <entity type> “<title>” · <machine> · <time>", each opening `HistoryDialog`.

- [ ] **Step 1: Implement** the three components and wire them in.
- [ ] **Step 2: Verify in the preview.** With an agent token, call `save_note`, `write_context` and `remove_note` through `/mcp`; the project's Notes tab shows the note with agent and machine, Recent changes lists all three, History on the context page shows the earlier version and Restore brings it back, the Removed toggle shows the removed note and Restore returns it. No console errors; screenshot.
- [ ] **Step 3: Verify** `pnpm test` and `pnpm run build`.
- [ ] **Step 4: Commit** `Show notes, history and recent changes in the app`.
