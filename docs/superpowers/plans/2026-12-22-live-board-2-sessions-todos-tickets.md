# Live Board 2: Sessions, Todos and Automatic Tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Claude Code session is on Home with its real state, and every session that changes a repo has a ticket with the agent's own todos on it, whether or not the agent remembers.

**Architecture:** The plugin's script reports more: a state, a title, the todo list, "I changed files", and which sessions on this computer still exist. The server keeps those beside the run, works out what to show, and opens a ticket when a turn ends without one. The agent is never made to wait on the network for any of it.

**Tech Stack:** Node (no dependencies) for the plugin; Cloudflare Workers + D1, Drizzle, React; `node:test` with recorded hook inputs.

**Spec:** `docs/superpowers/specs/2026-12-22-live-board-design.md`, sections 1 to 5 and 9. Sections 6 to 8 are in `2026-12-22-live-board-1-follow-ups-and-merges.md`.

**Start when:** all 14 tasks of `2026-12-22-agent-plugin.md` are done. Task 1 below only needs its Task 1 recorder and can run earlier. This plan uses names from that plan (`reportRun`, `endRun`, `resumeRun`, `setStatus`, `versolle.mjs`, `store.mjs`, `POST /api/agent/start`); if the built code differs, the code is right, and the first step of a task is to correct the name here.

## Global Constraints

- Every constraint in the plugin plan holds: hooks fail silently (exit 0, nothing on stderr), waiting hooks keep their limits, `SessionEnd` starts the sender before anything else, no `${user_config…}` in `args`, Windows, macOS and Linux.
- **No hook runs on every tool.** New matchers only: edit tools (`Edit|Write|NotebookEdit`), todo tools, `AskUserQuestion`, `PermissionRequest`, `Notification`.
- The edit hook makes no request and adds at most 150 ms on a quiet computer.
- Never sent: messages, replies, questions the agent asks, tool output, file contents, the folder's path.
- At most 30 todos of 200 characters. Titles at most 200 characters.
- Never report a session as gone unless its process was looked for and is certainly not there.
- An older plugin works with the new server, and a newer plugin with an older server. Unknown fields are ignored on both sides.
- Schema changes go in three places, with `apps/web/drizzle/0012_live_sessions.sql`. pnpm only. New test files go in the `test` script.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Nothing is pushed or merged without Ahmed's word.

## Review Focus

1. **A computer that slept overnight:** its waiting sessions come back as they were, and nobody took their tickets. Test in Task 3.
2. **A session resumed just as another reports it gone:** it stays alive. Test in Task 3.
3. **Two sessions in one folder both editing:** two tickets, each with its own todos. Test in Task 7.
4. **A todo or title with Arabic, emoji or a pasted token:** the text survives a cut at 200 characters, and the token doesn't leave. Test in Task 5.
5. **A session started before the plugin was updated:** it shows up without a title or todos, not as an error. Test in Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `packages/agent-plugin/src/todos.mjs` | Pure: the list after each todo tool call |
| `packages/agent-plugin/src/text.mjs` | Pure: cuts text and hides secrets |
| `packages/agent-plugin/src/sessions.mjs` | This computer's sessions: own process, title, who is gone |
| `packages/agent-plugin/src/versolle.mjs`, `hooks/hooks.json` | Wiring |
| `apps/web/src/lib/live.ts` | Pure session state, and the rows for Home |
| `apps/web/src/lib/todos.ts` | Keeps and reads todo lists |
| `apps/web/src/lib/auto-tickets.ts` | Links or opens a ticket, follows titles, merges on `replaces` |
| `apps/web/src/app/screens/AgentRows.tsx`, `TodoPanel.tsx` | Screens |

---

### Task 1: Find out what the desktop app sends

**Files:**
- Create: `docs/superpowers/plans/2026-12-22-live-board-findings.md`, fixtures in `tests/fixtures/claude-hooks/desktop-*.json`

- [ ] **Step 1:** Load the plugin plan's recorder as a plugin in the desktop app, in a scratch repo, with Ahmed's go-ahead, since it changes the app's plugins. Record: start, a prompt, an edit, a commit, each form of `mcp__ccd_turn__update_plan` (`items`, `advance`, `done` with `start`, `done` alone, `start` alone), a permission request granted and denied, a question to the person, Esc during a command, archive while idle, archive while working, stop, and quitting the app. In a terminal, also `TaskCreate`, `TaskUpdate` and `TodoWrite`.
- [ ] **Step 2:** Answer in the findings, each with its evidence:
  - Do the hooks run, and does `PostToolUse` fire for `mcp__ccd_turn__update_plan`?
  - What arrives on archive, stop and quit, and does a detached request sent then arrive?
  - Is `process.ppid` in a hook the session's own Claude process on Windows, and on macOS and Linux as far as can be tested? Does that process end on archive?
  - Which hook fires for a permission request, for a question, and when each is answered?
  - After `start: 4` while step 2 is in progress and not in `done`, what does the app show for step 2?
  - Is a `custom-title` line in the session file by the end of the first turn? Under what other names?
  - How long does a hook that reads one small file add to an edit, on a quiet computer?
- [ ] **Step 3:** Correct the later tasks where the answers differ. **Stop and tell Ahmed** if the todo tool can't be seen, or if archiving sends nothing and the process can't be found either.
- [ ] **Step 4:** Remove names, paths and ids, remove the test plugin, and commit `Record what the desktop app sends to hooks`.

---

### Task 2: Tables

**Files:**
- Modify: `apps/web/src/db/schema.ts`, `migrate.ts`; Create: `apps/web/drizzle/0012_live_sessions.sql`
- Test: `tests/schema-upgrade.test.mts`

**Interfaces:**
- Produces:
  - `agent_runs`: `activity TEXT`, `activity_at INTEGER`, `title TEXT`, `folder_name TEXT`, `user_id TEXT` (the token's owner), `changed INTEGER NOT NULL DEFAULT 0`
  - `run_todos`: `id`, `run_id`, `workspace_id`, `work_item_id` (null until there is a ticket), `items` (JSON of `{ text, state }`), `earlier` (JSON list of texts, default `'[]'`), `sent_at`, `updated_at`; unique on `(run_id, coalesce(work_item_id, ''))`, index on `(work_item_id, updated_at)`
  - `work_items`: `auto_title TEXT`. Not null means **opened automatically**; the value is the title we last gave it.

- [ ] **Step 1:** Extend the upgrade test with these columns, the table and its indexes. **Step 2:** Run it: FAIL. **Step 3:** Implement in all three places. **Step 4:** `pnpm test`: PASS. **Step 5:** Commit `Add tables for live sessions and todos`.

---

### Task 3: Session states on the server

**Files:**
- Create: `apps/web/src/lib/live.ts`
- Modify: `apps/web/src/lib/runs.ts`, `checkpoint.ts` (`claimRefusal`), `handoff.ts`, `api.ts` (`home`, project reply)
- Test: `tests/live-sessions.test.mts`

**Interfaces:**
- `Report` gains `activity?: "working" | "asking" | "idle"`, `title?: string`, `folderName?: string`, `alive?: string[]`, `gone?: string[]` (agent session ids).
- Produces:

```ts
export type LiveState = "working" | "quiet" | "needs_you" | "your_turn" | "paused" | "lost" | "ended" | "claimed";
export function liveState(run: { activity: string | null; stopped: string | null; lastSeenAt: number; endedAt?: number | null }, now: number): LiveState;
export type LiveRow = {
  runId: string | null; sessionId: string | null; state: LiveState; since: number; seenAt: number; label: string;
  work: { id: string; title: string } | null; project: { slug: string; name: string } | null; place: string | null;
  agent: string; machine: string | null; todos: { done: number; total: number; current: string | null } | null;
};
export function liveRows(db: Db, workspaceId: string, now?: number): Promise<LiveRow[]>;
```

- `GET home` gains `agents: LiveRow[]` and `unattended: Array<WorkItem & { why: string }>`. `inFlight` and `active` stay in the reply for one release, for tabs that are still open.

- [ ] **Step 1: Write the failing tests:**

| Last activity | Last sign | `liveState` |
|---|---|---|
| working | 29 min ago | working |
| working | 31 min ago | quiet |
| working | 2 h 1 min ago | lost |
| asking | 23 h ago | needs_you |
| idle | 23 h ago | your_turn |
| asking or idle | 24 h 1 min ago | lost |
| any, `stopped: "limit"` or `"error"` | any | paused |
| none (older plugin) | 5 min ago | working |

  Through the API:
  - `gone` ends the run, writes the automatic handoff and frees its ticket; it is ignored for a run in another workspace, on another computer, or seen since the report was made (`"a session resumed meanwhile stays alive"`);
  - `alive` renews the last sign of life and changes nothing else;
  - `"a session waiting overnight keeps its ticket"`: idle for ten hours, a claim is refused with `Ask the user`, even with no sign for over two hours; after 24 hours the refusal offers takeover;
  - an older report overtaken by a newer one doesn't change the state back;
  - a background task still running at the end of a turn keeps `working`;
  - `"claims without the plugin are listed"`: an MCP claim with no run, and a person's claim, are in `agents` as `claimed`; a claim that belongs to a run isn't listed twice;
  - `unattended` has an active ticket whose session ended (`ended 3h ago`), one whose session is lost (`lost contact 2h ago`), and one a person moved to active (`never started`); every active ticket is in exactly one of the two lists;
  - `label` falls back from ticket title to session title, branch, then folder name; `New session` counts as no title;
  - a report without the new fields is stored, and the row has no title or todos;
  - a run with its own ticket under a main session is listed under it, not as a row of its own.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Ended runs leave `agents` at once. Lost runs keep their claim. `claimRefusal` takes the state, and no other place decides whether a takeover is allowed.
- [ ] **Step 4: Run** the file, then `pnpm test`. `tests/checkpoint.test.mts` must pass unchanged. **Step 5: Commit** `Work out what each session is doing`.

---

### Task 4: Report states, and notice who is gone

**Files:**
- Create: `packages/agent-plugin/src/sessions.mjs`
- Modify: `packages/agent-plugin/src/versolle.mjs`, `store.mjs`, `hooks/hooks.json`
- Test: `tests/plugin-sessions.test.mts`, `tests/plugin-package.test.mts`

**Interfaces:**
- Produces:

```js
export function titleOf(transcriptPath)        // string | null
export function remember(store, sessionId, pid) // at SessionStart
export function sweep(store, look)             // { alive: string[], gone: string[] }
// look(pid) -> { exists: true, startedAt: number | null } | { exists: false } | null (couldn't tell)
```

- [ ] **Step 1: Write the failing tests:**
  - each recorded hook gives the state in the spec's table; the same state twice sends once; a turn that runs commands for 12 minutes sends at most 3 signs of life;
  - `sweep`: a missing process is `gone`; a process with another start time is `gone`; `null`, or a start time that can't be read, is in neither list; its own session is never `gone`; a session ended by `SessionEnd` is forgotten;
  - `titleOf`: the newest title in a file with many; `null` for only `New session`, for a missing file, and for one with broken lines; a 50 MB file is read in under 50 ms;
  - the sweep and any process lookup run in the background sender, never in the hook itself;
  - `hooks.json` has the new matchers and no `*`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Read only the last and first 64 KB of a session file, and only its title lines. Ask the system for start times in one call for all saved processes: `Get-CimInstance Win32_Process` on Windows, `ps -o pid=,lstart=` elsewhere. Sweep at session start and turn end, at most once a minute per computer.
- [ ] **Step 4: Run** on Windows, then `pnpm test`. Then for real: start two sessions, kill one, and see the other report it. **Step 5: Commit** `Report what each session is doing and which ones are gone`.

---

### Task 5: Read the todo list

**Files:**
- Create: `packages/agent-plugin/src/todos.mjs`, `src/text.mjs`
- Modify: `versolle.mjs`, `store.mjs`, `hooks/hooks.json`
- Test: `tests/plugin-todos.test.mts`

**Interfaces:**
- Produces:

```js
export function applyTodo(list, toolName, input, response) // the new list, or the same one when it can't be applied
// list: Array<{ id?: string, text: string, state: "pending" | "in_progress" | "completed" }>
export function safeText(text, max = 200)                  // one line, secrets hidden, cut on a whole character
```

- `Report` gains `todos?: Array<{ text: string; state: string }>`, always the whole list.

- [ ] **Step 1: Write the failing tests:**

```js
const plan = [["A", "in_progress"], ["B", "pending"], ["C", "pending"]];
advance: true            // -> A completed, B in_progress, C pending
{ done: [1], start: 3 }  // -> A completed, B pending, C in_progress   (1-based)
{ done: [2] }            // -> only B changes
{ start: 9 }             // -> unchanged
advance with an empty list // -> unchanged
```

  - replaying the recorded real session gives the list the app showed at its end;
  - `TaskCreate` adds with the id from its reply, `TaskUpdate` changes or deletes by id, `TodoWrite` replaces;
  - calls from a subagent are ignored; two calls finishing at once lose nothing;
  - `safeText` hides `sk-…`, `ghp_…`, `rly_…`, `Bearer …`, `password=…` and long random strings as `[hidden]`, keeps commit ids and file paths, and never cuts an emoji or an Arabic letter with its marks in half;
  - 40 items send 30; an unchanged list isn't sent again.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement**, with what Task 1 found about `start`. **Step 4: Run**, then `pnpm test`. Expected: PASS. **Step 5: Commit** `Read the agent's own todo list`.

---

### Task 6: Todos on the ticket, and agents on Home

**Files:**
- Create: `apps/web/src/lib/todos.ts`, `app/screens/AgentRows.tsx`, `app/screens/TodoPanel.tsx`
- Modify: `lib/runs.ts`, `lib/handoff.ts`, `lib/checkpoint.ts` (`recoveredHandoff`), `lib/merges.ts` (`todosLeft`), `lib/live.ts`, `lib/api.ts`, `app/types.ts`, `screens/lists.tsx`, `WorkScreen.tsx`, `ProjectScreen.tsx`
- Test: `tests/todos.test.mts`

**Interfaces:**
- Consumes: `LiveRow` (Task 3), `todos` in reports (Task 5), `mergeMove` (first plan).
- Produces: `saveTodos(db, run, items, sentAt)`, `todosFor(db, workItemId): Promise<{ items; earlier: string[]; updatedAt: number } | null>`, `unfinished(items): string[]`. `GET work/:id` gains `todos`.

- [ ] **Step 1: Write the failing tests:**
  - a new list replaces the old one: finished items go to `earlier`, newest first, at most 50, without repeats; unfinished ones are dropped;
  - a list from before the first ticket moves to it with the run's facts, and a second claim starts an empty one;
  - a new session on the ticket shows the last session's list until it sends its own;
  - an older list arriving late is ignored;
  - a session that ends leaves a handoff whose `remaining` is its unfinished todos; with none, the previous list is carried over as today; words the agent wrote itself are never replaced;
  - a merge doesn't move an active ticket with todos left;
  - another workspace can't read them.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the server, then the screens as sketched in the spec's section 1. Home shows **Agents** (needs you first, then working, then your turn; newest first within each) and **Active, no one on it**. The In flight page shows the same rows. State is in words as well as colour, with `quiet for 40m` and `asked 12m ago` where they apply. Board cards show state and `3/7`. `TodoPanel` is read-only and folds "done earlier". Both screens use `live` from the first plan.
- [ ] **Step 4:** Run `pnpm test` and `pnpm build` together, then look at each state at desktop and 375 px, light and dark, with 0, 1 and 15 agents. Take screenshots. **Step 5: Commit** `Show every agent on Home and its todos on the ticket`.

---

### Task 7: Tickets that open themselves

**Files:**
- Create: `apps/web/src/lib/auto-tickets.ts`
- Modify: `lib/runs.ts`, `lib/mcp.ts` and `mcp-tools.ts` (`claim_work`), `lib/api.ts`, `lib/brief-text.ts`
- Test: `tests/auto-tickets.test.mts`

**Interfaces:**
- `Report` gains `changed?: true` (this session edited or committed since its last ticket) and `turn?: "ended"`; `State` gains `defaultBranch: string | null`.
- Produces: `ensureTicket(db, run): Promise<{ id: string; title: string; opened: boolean } | null>`, called when a report has `changed` and `turn: "ended"`; `replaceTicket(db, workspaceId, autoId: string, intoId: string, actor): Promise<void>`; `followTitle(db, run): Promise<void>`.
- The report's reply gains `ticket?: { id; title; opened }` and `project?: string`. `POST /api/agent/start` replies with `open: Array<{ id; title }>` (at most 10) and `ticket`.
- `claim_work` accepts `replaces: string`. `POST runs/:id/ticket` and `POST runs/:id/project` serve the two buttons on Home.

- [ ] **Step 1: Write the failing tests:**
  - no `changed`: no ticket. `changed` and the turn ended: one active task, claimed by the session, titled with the session's title, marked opened automatically, with the todos on it. The same report twice: still one;
  - links instead of opening, when the last session in the same folder and branch held a ticket that is free and still open, and the branch isn't the default; doesn't link on the default branch, for another folder, when that session still runs, or when the ticket is held;
  - `"two live sessions in one folder get two tickets"`, each with its own todos;
  - a change after `leave_handoff` claims the same ticket again and opens nothing; so does one after `mark_built` on an unmerged branch, which moves it to active and clears its proof;
  - after it was released, dropped or taken over, or was built on the default branch, the next change gets a new ticket;
  - claiming a second ticket leaves the first with its todos, checks and an automatic handoff; creating a ticket or a follow-up changes nothing;
  - `claim_work` with `replaces` moves todos, checks and handoffs, drops the automatic ticket with a comment linking to the other, and is refused with `Only an untouched automatic ticket can be replaced.` for one a person or agent opened or edited;
  - the title follows the session's title until someone edits it; with no title it is `Work on <branch>`;
  - a repo with no project: no ticket, no project; `POST runs/:id/project` makes the project, and the next change gets a ticket;
  - a read-only connection opens nothing.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Claims go through `startSession` and status changes through `setStatus`. Two reports at once must not open two tickets: take the run with one conditional `UPDATE` first. The unknown default branch counts as default, so nothing is linked on a guess.
- [ ] **Step 4: Run** the file, then `pnpm test`. **Step 5: Commit** `Open a ticket when a session changes a repo without one`.

---

### Task 8: Remind the agent first

**Files:**
- Modify: `packages/agent-plugin/src/versolle.mjs`, `store.mjs`, `git.mjs` (`defaultBranch`), `hooks/hooks.json`; `apps/web/src/lib/mcp-tools.ts`, `skills/relay/SKILL.md`
- Test: `tests/plugin-script.test.mts`

**Interfaces:**
- Consumes: `open`, `ticket` and `project` from the server (Task 7), kept in the local store.

- [ ] **Step 1: Write the failing tests:**
  - the first edit without a ticket prints one `additionalContext`, exactly: `No Versolle ticket covers this work yet. If one of these does, claim it with claim_work; otherwise create_work and claim it. If you do neither, Versolle opens one when this turn ends.` followed by the open tickets as `- <title> (<id>)`; the second edit prints nothing;
  - with a ticket, from a subagent, outside the repo, or in a file git ignores: nothing printed and `changed` not set;
  - in a repo with no project it says instead: `This repo has no Versolle project. If the person wants this work tracked, call open_project.`;
  - a commit without an edit sets `changed`;
  - no request is made by the edit hook, checked with the server down;
  - after Versolle opened a ticket, the next prompt gets once: `Versolle opened "<title>" (<id>) for this work. Rename it with update_work if the title is wrong. If another ticket covers it, claim that one with replaces=<id>.`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The default branch is what `refs/remotes/origin/HEAD` names, else `null`. Add to the server instructions, after the first 512 characters, and to `SKILL.md`: `The person asks for something the current item doesn't cover: claim or create another one.`
- [ ] **Step 4: Run** on Windows, then `pnpm test`. Measure the edit hook on a quiet computer, 20 edits with and without; over 150 ms at the median, make it a background hook and give its message at the next command or prompt. **Step 5: Commit** `Remind the agent to use a ticket before opening one`.

---

### Task 9: Privacy, the setting and docs

**Files:**
- Modify: `packages/agent-plugin/.claude-plugin/plugin.json`, `versolle.mjs`, `apps/web/src/legal/privacy.md`, `components/site/DocsPage.tsx`, `app/screens/ConnectScreen.tsx`, `README.md`
- Test: `tests/plugin-script.test.mts`, `tests/site.test.mts`

- [ ] **Step 1: Write the failing tests:** with **Share todos and titles** off, no request in a whole recorded session contains a todo's text or the title, and an automatic ticket is `Work on <branch>`; it is on when unset; the privacy page names todo text, session titles, the folder's name and session state, says a todo or title can repeat words from a conversation, and says how to turn it off.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The setting is `share`, default on, repeated in the script as `url` is. Load `marketing:content-creation` before writing the public text. The Connect page says what is shared before the install command, not after.
- [ ] **Step 4: Run** `pnpm test`; page titles and descriptions still meet the length rules. **Step 5: Commit** `Say what live sessions share, and let people turn it off`.

---

### Task 10: Try it for real

- [ ] **Step 1:** With `pnpm run dev` and the plugin installed from this folder in the desktop app, walk through and note each result: a question opens no ticket; an edit gets the reminder; ignoring it opens one ticket with the todos; the list follows the app's; archive while idle and while working; kill the process; resume; two sessions in one folder; sleep the computer for ten minutes; the server stopped for a while.
- [ ] **Step 2:** Capture every request of one session and read them for anything the spec's section 9 says is never sent.
- [ ] **Step 3:** Run `pnpm test`, `pnpm build` and `pnpm run deploy:dry` together. Remove the test install.
- [ ] **Step 4:** Leave a handoff on the Versolle task with what was seen, and ask Ahmed before pushing or opening a pull request.

**After the merge:** submit `/docs` and `/privacy` through IndexNow once live. After a week, count the four measures at the end of the spec the same way as the table under its Why, and tell Ahmed the numbers, good or bad.
