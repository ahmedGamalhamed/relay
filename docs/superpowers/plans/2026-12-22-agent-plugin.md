# Claude Code Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code plugin that loads the Versolle brief by itself, records git and check facts as the agent works, hands them to the next session, and shows whether a built task's checks passed on its current code.

**Architecture:** A dependency-free Node script in `packages/agent-plugin` runs at each hook. It writes facts to small local files first, then sends them to two new endpoints (`/api/agent/start`, `/api/agent/report`). The server stores them in `agent_runs` and `run_checks`, uses them in handoffs and takeovers, and decides a verdict in one place that every status change goes through.

**Tech Stack:** Node (no dependencies) for the plugin; Cloudflare Workers + D1, Drizzle, React for the server and app; `node:test` against the real API with in-memory SQLite.

**Spec:** `docs/superpowers/specs/2026-12-22-agent-plugin-design.md`

## Global Constraints

- pnpm only. Never npm or npx. No new dependencies.
- Never show a false Verified. When a result is uncertain, it doesn't count.
- Never send code, diffs, command output, conversations, environment values, or commands that aren't recognised checks.
- Every hook fails silently: exit 0, nothing on stderr, one line in the local log.
- Waiting hooks give up after: `SessionStart` 15 s, before and after a check 15 s, claim 3 s, before a status change 15 s. (5 s until the trial of 2026-12-23.)
- The brief is at most 8,000 characters.
- Runs with no task are deleted 30 days after their last report.
- The script works on Windows, macOS and Linux, and with spaces and non-English letters in paths.
- The hooks match tools from both `mcp__relay__*` and `mcp__plugin_versolle_relay__*`, including names no longer listed (`resume_work`).
- Schema changes go in three places: `apps/web/src/db/schema.ts`, `apps/web/src/db/migrate.ts` (`INIT_SQL`, `ADDED_COLUMNS`, `AFTER_ALTER_SQL`; no `;` inside a statement) and a new `apps/web/drizzle/0010_agent_runs.sql` (0009 is taken by the `agent-access-design` branch).
- D1 allows 100 bound values per query: insert checks one at a time.
- Each new test file is added to the `test` script in the root `package.json`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Commit `pnpm-lock.yaml` when a new `packages/*` folder changes it.
- Pull request 29 (`context-partial-edits`) edits `mcp.ts`, `mcp-tools.ts` and `SKILL.md`. If it merges first, rebase before Task 7.
- Nothing is pushed or merged without Ahmed's word. Merging to main is the deploy.

**Two refinements to the spec, decided here:**

1. *When a pass clears an earlier failure.* The spec compares full command text through an id made with a key that stays on the computer. Alone, that would leave a failure from the laptop standing forever after the work moves to the desktop. So: a command with nothing trimmed gets the same id on every computer, and a later **full** pass of the same check in the same subfolder clears its narrowed failures.
2. *Subagents.* A subagent that claimed a task ends its run at `SubagentStop`, an extra hook the spec's table doesn't list. `UserPromptSubmit` is also added, to deliver the "someone took over" message.

**Changes after Task 1** (evidence in `2026-12-22-agent-plugin-findings.md`):

- `url` has no default, in `plugin.json` or in the script, and without it nothing is sent (changed after the trial of 2026-12-23: a default took the token of someone's own Versolle to versolle.com). Tasks 10 and 11 below still describe the default. Never write `${user_config.…}` in a hook's `args`: it stops every hook.
- Any reply with `backgroundTaskId` has no result, even in `PostToolUse`. That is also how a timed-out command arrives.
- A check's folder is the `cwd` from `PreToolUse` plus any `cd` in the command. Never use `cwd` from `PostToolUse`: it is sometimes the folder after the `cd` and sometimes not. Whether a `cd` carries over to the next call varies too.
- `SubagentStop` ends a run only if that `agent_id` has one. Claude Code sends it for its own helpers too.
- `SessionEnd` starts the background sender first, then exits: no git and no file reads before it. Over 1.5 s, Claude Code cancels it and prints a message we can't hide.
- PowerShell's `ParserError` means the command never ran, so it has no result.
- In `claude -p`, a limit is followed at once by `SessionEnd`. The end wins and the task is freed.

## Review Focus

1. **Linked worktrees**, where `.git` is a file: content id and state work as in a normal clone. Test in Task 3.
2. **A repo with no commits yet, or a detached HEAD**: no crash; state has a null commit or the branch `detached HEAD`. Test in Task 3.
3. **An edit that keeps a file's size, right after a commit**: the content id still changes. Test in Task 3.
4. **Two computers whose clocks disagree**: an older failure doesn't look newer than a later pass. Test in Task 6.
5. **Two tool calls finishing at once**: neither result is lost locally. Test in Task 10.

## File Structure

| File | Responsibility |
|---|---|
| `.claude-plugin/marketplace.json` | Makes this repo installable as a plugin source |
| `packages/agent-plugin/.claude-plugin/plugin.json`, `.mcp.json`, `hooks/hooks.json` | Plugin settings, MCP connection, hook list |
| `packages/agent-plugin/src/checks.mjs` | Pure: is this command a check, and is its result certain? |
| `packages/agent-plugin/src/git.mjs` | Content id and git state |
| `packages/agent-plugin/src/store.mjs` | Local files: unsent facts, key, notices, folder's project, log |
| `packages/agent-plugin/src/versolle.mjs` | Entry point: one function per hook, and sending |
| `apps/web/src/lib/proof.ts` | Pure: the verdict |
| `apps/web/src/lib/runs.ts` | Runs and checks: start, report, link, end, clean up |
| `apps/web/src/lib/brief-text.ts` | The brief as text, within its limit |
| `apps/web/src/lib/work-status.ts` | The one place a task's status changes, with the proof gate |
| `apps/web/src/app/screens/ProofPanel.tsx` | Verdict and checks on the task page |

---

### Task 1: Find out what Claude Code really sends

A throwaway plugin. Its recorded inputs become the fixtures for later tasks. **If a finding contradicts the spec, stop and report it before Task 2.**

**Files:**
- Create: `tests/fixtures/claude-hooks/*.json`, `docs/superpowers/plans/2026-12-22-agent-plugin-findings.md`
- The spike plugin itself lives in the session's temp folder and isn't committed.

- [ ] **Step 1:** Build a plugin with settings `url` and `token` (sensitive), an MCP server using both, and a script that appends each hook's stdin and start time to a file. Load it with `claude --plugin-dir <path>`, in a scratch git repo. Use a made-up token and a local HTTP server, never a real one.
- [ ] **Step 2:** Record the input for: session start (startup, resume, clear, compact); a passing, failing, piped, backgrounded and timed-out command in Bash **and PowerShell**; an MCP call that works and one that returns `isError`; a subagent running a command; `Stop`; `SessionEnd`.
- [ ] **Step 3:** Answer in the findings file, each with its evidence and the Claude Code version:
  - Do both settings reach the MCP connection, the script's environment, and `claude plugin install --config`?
  - Does a request sent by a detached child process from `SessionEnd` arrive on Windows, in both interactive and `-p` mode?
  - Point Claude Code at a local server that answers 429: does `StopFailure` say `rate_limit`? A real plan limit can't be forced, so note it as unconfirmed.
  - Does an `isError` MCP reply arrive as `PostToolUse` or `PostToolUseFailure`?
  - How much time does the hook pair add to a trivial shell command (median of 10)? Over 150 ms, try the `if` filter on the handlers and record whether it matches `cd web && pnpm test`.
- [ ] **Step 4:** Remove names, home paths and ids from the recordings, save them as fixtures, and commit: `Record what Claude Code sends to hooks`.

---

### Task 2: Recognise checks and uncertain results

**Files:**
- Create: `packages/agent-plugin/package.json` (`@relay/agent-plugin`, private, `type: module`), `packages/agent-plugin/src/checks.mjs`
- Test: `tests/plugin-checks.test.mts`

**Interfaces:**
- Produces: `parseChecks(command: string, options?: { shell?: "bash" | "powershell"; cwd?: string; root?: string; listed?: string[]; exists?: (path: string) => boolean }): Check[]`
  - `Check = { kind: "test" | "types" | "lint" | "build" | "listed"; core: string; subdir: string; shown: string; exact: string; trimmed: boolean; full: boolean; whole: boolean; certain: boolean; why: null | "piped" | "hidden"; listed: string | null }`
  - `cwd` is the folder the command starts in and `root` the repo's folder, both absolute. `subdir` is where the check ran, relative to `root`, with `/`. With neither given, the command starts at the root.
  - `core` is runner plus script (`pnpm test`). `exact` never leaves the computer. `trimmed` is true when `shown` differs from `exact`.

- [ ] **Step 1: Write the failing tests**, table-driven on `[command, expected fields]`:

```js
["pnpm test", { kind: "test", core: "pnpm test", subdir: "", full: true, certain: true }],
["cd web && pnpm test", { subdir: "web", full: true, certain: true }],
["pnpm test 2>&1", { full: true, certain: true }],
["CI=1 pnpm run test --silent", { core: "pnpm test", full: true }],
["pnpm test | tail -20", { certain: false, why: "piped" }],
["pnpm test || true", { certain: false, why: "hidden" }],
["pnpm test; echo done", { certain: false, why: "hidden" }],
["pnpm test &", { certain: false, why: "hidden" }],
["pnpm test one.test.ts", { full: false }],
["pnpm test --filter=web", { full: false, shown: "pnpm test --filter" }],
["ONLY=a pnpm test", { full: false, shown: "pnpm test" }],
["API_KEY=x pnpm test --token=y", { shown: "pnpm test --token", trimmed: true }],
["pnpm test --token y", { shown: "pnpm test --token" }],
["pnpm test:unit", { kind: "test", full: false }],
["go test ./...", { kind: "test", full: true }],
["go test ./api", { full: false }],
["pytest --collect-only", { full: false }],
```

  Also: `echo "pnpm test"`, `git commit -m "pnpm test"` and `cat test.log` give `[]`; `pnpm build && pnpm test` gives two checks; with `listed: ["./ci.sh --all"]`, that command gives `kind: "listed"`, `full: true`, `listed: "./ci.sh --all"`; in PowerShell, `cd web; pnpm test` is certain with `subdir: "web"`, and in Bash it isn't certain.
  Folders, with `root: "D:\\code\\app"`: `pnpm test` with `cwd` in its `web` folder gives `subdir: "web"`; from there, `cd .. && pnpm test` gives `""`; `cd /d/code/app/web && pnpm test` and `cd "D:/code/app/web" && pnpm test` give `web`; the same with `root: "/home/sam/app"`; `cd /tmp && pnpm test` gives `[]`, since it isn't this repo; `cd "$DIR" && pnpm test` isn't certain (`hidden`).
- [ ] **Step 2: Run** `node --experimental-strip-types --test tests/plugin-checks.test.mts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** with a small tokenizer that understands quotes. Rules:
  - Only `&&` chains are certain. A pipe is `piped`; `;`, `||`, `&`, a newline, `$(`, a backtick or a heredoc is `hidden`. Redirects are fine.
  - Recognised: `test`, `t`, `typecheck`, `type-check`, `lint`, `build` (and `name:suffix`, always narrowed) through pnpm, npm, yarn or bun, with or without `run`; `vitest run`, `jest`, `tsc`, `eslint` alone or through `exec`, `dlx`, `npx`; `pytest`, `python -m pytest`, `uv run pytest`, `mypy`, `ruff check`; `go test|vet|build`; `cargo test|check|clippy|build`; `dotnet test|build`; `mvn test|verify`; `gradle` or `./gradlew test|check|build`; `make test|check|lint|build`; `rspec`; `phpunit`.
  - Harmless arguments: `run`, `--run`, `-r`, `--recursive`, `--silent`, `-s`, `--quiet`, `-q`, `--verbose`, `-v`, `--coverage`, `--ci`, `--no-color`. Harmless environment names: `CI`, `NODE_ENV`, `FORCE_COLOR`, `NO_COLOR`. Anything else makes the run narrowed. `go test` is full only with `./...`.
  - `shown` keeps the core and option names. It drops environment settings, option values, the word after an option, and any other word unless `exists(word)`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `Recognise check commands and results that can't be trusted`.

---

### Task 3: Content id and git state

**Files:**
- Create: `packages/agent-plugin/src/git.mjs`
- Test: `tests/plugin-git.test.mts`

**Interfaces:**
- Produces:
  - `contentId(cwd: string, timeoutMs?: number): string | null`
  - `readState(cwd: string, since: string | null): State | null` (null outside a git repo)
  - `State = { repo: string | null; root: string; branch: string; commit: string | null; commits: { id: string; subject: string }[]; files: string[]; uncommitted: string[]; unpushed: number | null; contentId: string | null }`. Lists hold at most 50 entries. `unpushed` is null with no upstream. `repo` has any password removed, as `relay-hook.mjs` does.

- [ ] **Step 1: Write the failing tests** against real temporary repos, isolated from the developer's git settings as `tests/git-hook.test.mts` does:
  - `"committing unchanged content keeps the id"`: edit, take the id, commit, take it again: equal.
  - `"editing a tracked file or adding a new one changes the id"`; `"an ignored file doesn't"`.
  - `"an edit that keeps the size, right after a commit, changes the id"`: write `aaaa`, commit, take the id, write `bbbb` with no delay.
  - `"nothing in the repo changes"`: compare the index file's bytes, `git status --porcelain`, `git stash list` and the count of files under `.git/objects` before and after.
  - `"works in a linked worktree"`, `"works before the first commit"` (commit null), `"works on a detached HEAD"` (branch `detached HEAD`), `"works in a folder named 'my café app'"`.
  - `"gives null with a changed submodule, an assume-unchanged file, or no time left"` (`timeoutMs: 0`).
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.** For `contentId`:

```text
index = git rev-parse --git-path index        objects = git rev-parse --git-path objects
copy index to a temp file AND copy its modified time (git uses it to spot same-size edits)
run in the repo root with GIT_INDEX_FILE=<temp index>, GIT_OBJECT_DIRECTORY=<temp folder>,
    GIT_ALTERNATE_OBJECT_DIRECTORIES=<objects>:
        git add -A   then   git write-tree     → the id
delete both temp items, also on failure
```

  Return null when `git submodule status` lists a submodule with changes, or `git ls-files -v` shows a lower-case flag.
- [ ] **Step 4: Run** the file. Expected: PASS. Also time `contentId` on this repo and put the number in the commit message.
- [ ] **Step 5: Commit** `Identify a working folder's exact content without touching it`.

---

### Task 4: Decide the verdict

**Files:**
- Create: `apps/web/src/lib/proof.ts`
- Test: `tests/proof.test.mts`

**Interfaces:**
- Produces:

```ts
export type CheckRow = {
  checkId: string; shown: string; core: string; subdir: string; kind: string; full: boolean; whole: boolean;
  result: "passed" | "failed" | "unknown"; why: "piped" | "hidden" | "background" | "changed" | null;
  contentId: string | null; listed: string | null; ranAt: number;
};
export type Proof = {
  verdict: "verified" | "unverified" | "none"; reason: string; rerun: string | null;
  checks: Array<{ shown: string; subdir: string; result: CheckRow["result"]; full: boolean; outdated: boolean; ranAt: number }>;
};
export function decideProof(input: { checks: CheckRow[]; contentId: string | null; required: string[]; fresh: boolean }): Proof;
```

- [ ] **Step 1: Write the failing tests.** Each asserts `verdict` and `reason`:

| Case | Verdict | Reason |
|---|---|---|
| Full test passed on the current content | verified | `Checks passed on the current code.` |
| The same, then the content changed | unverified | `Code changed after the last passing check.` |
| Only a narrowed test passed | unverified | `Only part of the tests ran.` |
| Only lint passed | unverified | `No test ran.` |
| Test passed, type-check failed earlier and wasn't run again | unverified | `pnpm typecheck failed and hasn't passed since.` |
| `--filter=a` failed, `--filter=b` passed (same `shown`, different `checkId`), full test passed **before** both | unverified | names the failed one |
| `--filter=a` failed, then a full `pnpm test` passed | verified | |
| Failure in `web`, full pass in `api` | unverified | names the one in `web` |
| Test piped, nothing certain | unverified | `The last pnpm test was piped, so its result is unknown.` |
| Pass with no content id | unverified | `Couldn't confirm which code was tested.` |
| `required: ["pnpm test", "pnpm typecheck"]`, only the test ran | unverified | `pnpm typecheck hasn't passed on the current code.` |
| Both required passed on the current content | verified | |
| `fresh: false` | unverified | `The latest facts didn't arrive.` |

  Every unverified case except the last has `rerun` set to a command the agent can run, with `cd <subdir> && ` in front when there is a subfolder. For a narrowed or unknown run it is the `core`, not the narrowed text.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** A pass clears an earlier failure when `checkId` matches, or when the pass is `whole` (the bare script, nothing added) and `core` and `subdir` match. `unknown` neither proves nor fails anything. Report the first reason that applies: not fresh, a standing failure, a missing required check, then the test reasons. `none` is never returned here: callers use it when a task has no run.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `Decide whether a task's checks prove it`.

---

### Task 5: Tables

**Files:**
- Modify: `apps/web/src/db/schema.ts`, `apps/web/src/db/migrate.ts`
- Create: `apps/web/drizzle/0010_agent_runs.sql`
- Test: `tests/schema-upgrade.test.mts`

**Interfaces:**
- Produces, as Drizzle exports `agentRuns`, `runChecks` and new columns:
  - `agent_runs`: `id`, `workspace_id`, `project_id`, `agent`, `agent_session_id`, `agent_id` (`''` for the main session), `machine`, `folder_hash`, `work_item_id`, `session_id` (the claim), `state` (JSON), `state_at`, `status_check_at`, `stopped` (`null | "limit" | "error" | "ended"`), `script_version`, `started_at`, `last_seen_at`
  - `run_checks`: `id`, `run_id`, `workspace_id`, `work_item_id`, `tool_use_id`, then the `CheckRow` fields in snake_case
  - `work_items.proof` (JSON or null), `work_items.built_by`; `projects.required_checks` (JSON, default `'[]'`), `projects.require_proof` (integer, default 0); `handoffs.facts` (JSON or null), `handoffs.automatic` (integer, default 0)
  - Unique: `agent_runs(workspace_id, agent_session_id, agent_id)`, `run_checks(run_id, tool_use_id, check_id)`. Indexes: `agent_runs(workspace_id, project_id, last_seen_at)`, `agent_runs(work_item_id)`, `run_checks(work_item_id, ran_at)`.

- [ ] **Step 1:** Extend `"a database from the previous version gains the new columns and tables"`: create the old `work_items`, `projects` and `handoffs`, then assert the new columns, both tables and both unique indexes.
- [ ] **Step 2: Run** `node --experimental-strip-types --test tests/schema-upgrade.test.mts`. Expected: FAIL.
- [ ] **Step 3: Implement** in all three places.
- [ ] **Step 4: Run** `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `Add tables for agent runs and their checks`.

---

### Task 6: Receive runs and checks

**Files:**
- Create: `apps/web/src/lib/runs.ts`
- Modify: `apps/web/src/lib/api.ts` (two routes beside `checkpoint`), `apps/web/src/lib/projects.ts`
- Test: `tests/agent-runs.test.mts`

**Interfaces:**
- Consumes: tables from Task 5; `CheckRow` from Task 4; `State` from Task 3.
- Produces:
  - `matchProject(db, workspaceId, input: { repoUrl?: string; project?: string }): Promise<ProjectRow | null>` in `projects.ts`. Finds, never creates or changes.
  - `reportRun(db, workspaceId, report: Report): Promise<{ ok: true; notice?: string }>`
  - `POST /api/agent/report`, token required, body at most 64 KB:

```ts
type Report = {
  v: string; agent: string; session: string; agentId?: string; machine?: string; folder?: string; project?: string;
  sentAt: number; state?: State; checks?: Array<CheckRow & { toolUseId: string }>;
  claimed?: { work: string; session: string };  // Task 7
  before?: string;                              // work id about to change status, Task 9
  stopped?: "limit" | "error" | "ended";
};
```

- [ ] **Step 1: Write the failing tests:**
  - a first report creates a run under the project with that remote; an unknown repo stores the run with no project and creates no project;
  - the same check sent twice is stored once;
  - a report with `agentId` counts for the main run, unless that subagent has its own;
  - `"clocks that disagree are lined up"`: a computer an hour fast sends `sentAt` and `ranAt` an hour ahead; the stored `ran_at` is within a second of the server's time;
  - another workspace's token can neither read nor change the run, and gets its own row for the same session id;
  - no token gives 401; over 64 KB gives 413; a bad `result` or a missing `session` gives 400 and stores nothing;
  - unknown extra fields are ignored, so newer scripts still work;
  - a commit already stored by the git hook isn't added to the activity twice.
- [ ] **Step 2: Run.** Expected: FAIL (404).
- [ ] **Step 3: Implement.** Shift each `ranAt` by `now() - sentAt`. Clamp text lengths as the `checkpoint` route does. A report without `stopped` clears `limit` and `error`. New commits also go through the existing `checkpoints` row when the run holds a claim.
- [ ] **Step 4: Run** the file, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Store what a session has done as it goes`.

---

### Task 7: Link runs to tasks, and write handoffs from facts

**Files:**
- Modify: `apps/web/src/lib/runs.ts`, `handoff.ts`, `checkpoint.ts`, `mcp-replies.ts`, `mcp.ts`
- Test: `tests/agent-handoffs.test.mts`

**Interfaces:**
- Consumes: `reportRun` (Task 6).
- Produces:
  - `startReply` gains `session: string`, the claim's id, which the script reads from the claim tool's reply.
  - `Facts = { branch, commit, commits, files, uncommitted, unpushed, checks, shared: boolean, stopped }`, saved in `handoffs.facts` and returned by `serializeHandoff` and `resume()`.
  - `factsForWork(db, workItemId): Promise<Facts | null>`, `endRun(db, run): Promise<void>`, `resumeRun(db, run): Promise<{ held?: string }>`

- [ ] **Step 1: Write the failing tests:**
  - claiming through MCP, then reporting `claimed`, links the run; a claim id from another workspace or another task is ignored;
  - facts gathered before the first claim move to that task; a second claim doesn't take the first task's checks;
  - claiming a second task leaves an automatic handoff on the first and frees it;
  - `leave_handoff` stores the agent's words and the facts; **a check reported afterwards still belongs to the task**;
  - `stopped: "ended"` with no handoff writes one with `automatic: 1`, summary `Recorded automatically. The session ended without a handoff.`, next action empty, and frees the task without a takeover; with a handoff already left, it writes nothing;
  - `stopped: "limit"` keeps the claim, and another session may take over at once; the refusal says `It stopped at a usage limit.`;
  - a crash keeps the two-hour rule, counted from the run's last report, and the takeover's handoff has the facts;
  - resuming the first session claims the task again if it is free; if someone else holds it, `notice` names the task and who has it now, and says not to go on with it unless the person says so;
  - two live runs on one computer and folder give `shared: true`;
  - a subagent that claims gets its own run, and ending it leaves the main session's claim alone.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Extend `recoveredHandoff` with facts instead of adding a second recovery path. A run counts as live if seen in the last 10 minutes.
- [ ] **Step 4: Run** the file, then `pnpm test`. `tests/checkpoint.test.mts` must pass unchanged, since the git hook still works alone.
- [ ] **Step 5: Commit** `Give the next session a handoff even when none was left`.

---

### Task 8: The brief as text

**Files:**
- Create: `apps/web/src/lib/brief-text.ts`
- Modify: `apps/web/src/lib/api.ts`, `apps/web/src/lib/mcp-tools.ts` (`SERVER_INSTRUCTIONS`)
- Test: `tests/brief-text.test.mts`

**Interfaces:**
- Produces: `POST /api/agent/start` with `{ v, agent, session, source, repo?, project?, folder, machine }`, returning `{ text: string; project: string | null; checks: string[]; notice?: string }`. `source` is Claude Code's value.

- [ ] **Step 1: Write the failing tests:**
  - text starts with `Versolle brief for <name>. open_project has already run: don't call it again.` and asks to run checks without pipes;
  - order is rules, latest handoff and facts, open work, notes, context;
  - with 40 long rules, notes and pages, the text is at most 8,000 characters and lists what was left out by title, naming the tool that reads it;
  - `source: "compact"` has the rules, the claimed task and its facts, and no notes or context;
  - an unknown repo creates nothing and returns `No Versolle project for this repo. If the person wants work tracked, call open_project.`;
  - a session with no task that ended after the latest handoff appears as `Last session, no task claimed`, with its facts;
  - `source: "resume"` claims its task again (Task 7) or returns the notice;
  - runs with no task and no report for 30 days are deleted, and ones with a task aren't.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** In `SERVER_INSTRUCTIONS`, step 1 becomes: `First, unless a Versolle brief is already in this session, call open_project …`. The first 512 characters must still stand alone.
- [ ] **Step 4: Run** the file, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Send the project brief as text for the session start hook`.

---

### Task 9: One gate for "built"

**Files:**
- Create: `apps/web/src/lib/work-status.ts`
- Modify: `apps/web/src/lib/work.ts`, `mcp.ts` (`mark_built`, `leave_handoff`, `update_work`, `create_work`, `block_work`), `api.ts` (work `PATCH`, `handoff`, project `PATCH`), `projects.ts`, `handoff.ts`
- Test: `tests/proof-gate.test.mts`

**Interfaces:**
- Consumes: `decideProof` (Task 4), `before` in reports (Task 6).
- Produces: `setStatus(db, item: WorkRow, status: string, by: { type: "agent" | "human"; name: string }): Promise<{ status: string; proof: Proof | null }>`. Every write to `work_items.status` goes through it. `PATCH projects/:slug` accepts `requiredChecks: string[]` and `requireProof: boolean`.

- [ ] **Step 1: Write the failing tests:**
  - an agent marks a task built after a full pass: `verified`, and the tool's reply says so;
  - the same with no fresh `before` report (none in the last 60 s): `unverified`, `The latest facts didn't arrive.`;
  - an Unverified reply has the reason and the exact command to run;
  - a task no run ever worked on: `none`;
  - with `requireProof`, each of `mark_built`, `leave_handoff`, `update_work` and `create_work`, with `built` and with `released`, is refused for an agent without proof; the task and its claim are unchanged; the message says what to run, or `This agent can't record proof. Ask a person to mark it built.` when there is no run;
  - a person can always set it in the app, and `built_by` is their name;
  - built to released keeps the verdict; any other status clears `proof` and `built_by`;
  - later reports from the same folder don't change a kept verdict;
  - `requiredChecks` with `|`, `;`, a backtick or `$(` is refused with a clear message; agents can't change either setting through `update_project`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Check the gate before saving the handoff, as `assertAllowed` does today. When a person marks it built, judge against the last known content and treat it as fresh. Afterwards, `grep -rn "status:" apps/web/src/lib` must show no other place that writes a work item's status, except `startSession` (to active) and `createWorkItem`'s insert.
- [ ] **Step 4: Run** the file, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Show whether a built task is proven, and let projects require it`.

---

### Task 10: The script

**Files:**
- Create: `packages/agent-plugin/src/store.mjs`, `packages/agent-plugin/src/versolle.mjs`
- Test: `tests/plugin-script.test.mts`

**Interfaces:**
- Consumes: `parseChecks`, `contentId`, `readState`; the endpoints from Tasks 6 and 8; fixtures from Task 1.
- Produces: `node versolle.mjs`, which reads one hook input on stdin and picks its work from `hook_event_name`. Environment: `CLAUDE_PLUGIN_OPTION_URL`, `CLAUDE_PLUGIN_OPTION_TOKEN`, `CLAUDE_PLUGIN_DATA`. `node versolle.mjs send` is the detached sender.

- [ ] **Step 1: Write the failing tests**, running the real script against a local server with the fixtures:
  - session start prints `hookSpecificOutput.additionalContext` with the brief;
  - pass, fail, piped, background and timed-out commands are reported as passed, failed, unknown (`piped`), unknown (`background`), unknown (`background`);
  - a failing `pnpm build && pnpm test` reports both as failed;
  - a pass during which a file changed is unknown (`changed`); a failure stays failed;
  - a command that isn't a check sends nothing, and no request in any test contains command output, an environment value or an unrecognised command;
  - after `cd web` in an earlier call, a plain `pnpm test` is reported with subfolder `web`;
  - a PowerShell `ParserError` is reported as nothing; with `powershell-parser-error.json`, no check is sent;
  - `subagent-stop-compaction.json` ends nothing;
  - with only the token set, requests go to `https://versolle.com`, checked through the exported default, not a real request;
  - `SessionEnd` starts the sender before any git process or file read;
  - `git commit` sends the state; two `Stop`s with nothing changed send one report;
  - before `mark_built`, or a status of built or released, unsent checks and fresh state arrive **before** the script exits;
  - a claim sends the claim id from the tool's reply; a refused claim sends nothing;
  - the taken-over notice is printed once, at the next prompt;
  - server down, answering 500, or hanging: exit code 0, empty stderr, within the time limit; the checks arrive with the next successful report;
  - two scripts finishing at once lose neither check;
  - no token, no git repo, broken JSON on stdin: exit 0, nothing printed;
  - after `open_project` in a folder with no remote, the next session start sends that project's slug.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** One file per unsent check, written under a temporary name then renamed, deleted once the server confirms it. `checkId` is a SHA-256 of subfolder and command when nothing was trimmed, and an HMAC with a random key in the data folder when something was. The background sender gets its token through the environment, never as an argument. The folder hash uses the same key, so a path can't be guessed from it. Keep the log under 100 KB.
- [ ] **Step 4: Run** on Windows, then `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `Record checks and git facts from Claude Code's hooks`.

---

### Task 11: Package it and offer it on the Connect page

**Files:**
- Create: `.claude-plugin/marketplace.json`, `packages/agent-plugin/.claude-plugin/plugin.json`, `packages/agent-plugin/.mcp.json`, `packages/agent-plugin/hooks/hooks.json`
- Modify: `apps/web/src/lib/commands.ts`, `apps/web/src/app/screens/ConnectScreen.tsx`
- Test: `tests/plugin-package.test.mts`, `tests/mcp-connect.test.mts`

**Interfaces:**
- Produces: `connectCommands().claudePlugin`, and a new Claude Code prompt from `connectPrompts`.

- [ ] **Step 1: Write the failing tests:**
  - `hooks.json` has exactly: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `StopFailure`, `Interrupt`, `PreCompact`, `SubagentStop`, `SessionEnd`; every command is `node` with the script path in `args`, no `${user_config` anywhere in the file, with a timeout from Global Constraints;
  - the tool matchers match both server names for `claim_work`, `resume_work`, `open_project`, `mark_built`, `leave_handoff`, `update_work`, and not `mcp__other__claim_work`;
  - `plugin.json` has `url` with the same default as the script, `https://versolle.com`, `token` with `sensitive: true`, and no `version`, so each merge to main is a new version;
  - the prompt checks `node --version`, installs the plugin, removes the old server with `claude mcp remove --scope user relay` only after the install worked, tells the person which `mcp__relay__` permission rules to change without editing them, and keeps today's command for a computer without Node.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**, using the install form Task 1 confirmed. Keep the "Sign in" way to connect, with a line saying it has no automatic handoffs or proof.
- [ ] **Step 4: Run** `claude plugin validate packages/agent-plugin`, `claude plugin validate .` and `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `Install Versolle in Claude Code as a plugin`.

---

### Task 12: Show it in the app

**Files:**
- Create: `apps/web/src/app/screens/ProofPanel.tsx`
- Modify: `apps/web/src/app/types.ts`, `parts.tsx` (`HandoffCard`, `WorkList`), `screens/WorkScreen.tsx`, `screens/ProjectScreen.tsx`, `apps/web/src/lib/api.ts` (project and work replies)
- Test: `tests/work-lists.test.mts`

**Interfaces:**
- Consumes: `Proof` (Task 4), `Facts` (Task 7).

- [ ] **Step 1:** Failing API tests: work and project replies include `proof` and `builtBy`; the project reply includes `requiredChecks`, `requireProof` and `untracked`, its sessions with no task from the last 30 days.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement:**
  - Task page: `ProofPanel` above the handoff, laid out as in section 1 of the spec. While a task isn't built, it lists checks with no verdict.
  - Board and lists: `Verified`, `Unverified` or `No proof recorded` on built and released tasks, in words, not colour alone.
  - `HandoffCard`: **Recorded** and **Agent says** as two parts. Automatic handoffs are labelled `Recorded automatically`.
  - Project page: `Sessions without a task` under the board, hidden when empty.
  - Project edit dialog: `Checks that prove a task` (one per line, with `Leave empty to use any full test run`) and `Require proof before a task is built`, with `Agents without the Claude Code plugin can't meet this. People always can in the app.`
- [ ] **Step 4:** Run `pnpm test` and `pnpm build`, then look at each state in the browser at desktop and phone width, light and dark. Take screenshots.
- [ ] **Step 5: Commit** `Show proof and recorded facts in the app`.

---

### Task 13: Privacy page and docs

**Files:**
- Modify: `apps/web/src/legal/privacy.md`, `apps/web/src/components/site/DocsPage.tsx`, `apps/web/src/app/screens/ConnectScreen.tsx`, `README.md`, `docs/SELF_HOST.md`, `skills/relay/SKILL.md`
- Test: `tests/site.test.mts`

- [ ] **Step 1:** Failing test: the privacy page names every field in section 9 of the spec, what is never sent, and the 30 days; the docs page has a plugin section.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3:** Write it, after loading the `marketing:content-creation` skill for the public text. Say what the reader gets. Explain what Verified means and what it doesn't: it catches skipped, failed and outdated checks, not an agent set on cheating. Change `SKILL.md` step 1 to match the server instructions.
- [ ] **Step 4: Run** `pnpm test` and check page titles and descriptions still meet the length rules. Expected: PASS.
- [ ] **Step 5: Commit** `Explain what the plugin records and what it never sends`.

---

### Task 14: Try it for real

- [ ] **Step 1:** With `pnpm run dev`, install the plugin from this folder into Claude Code on Windows, using the Connect page's prompt and a scratch repo.
- [ ] **Step 2:** Walk through and note the result of each: the brief appears without asking; a task ends Verified; the same after an edit ends Unverified; `pnpm test | tail` ends Unverified with the right command; kill the window mid-task, then take over in a new session and see the facts; `/clear` frees the task; resume claims it again; stop the dev server and work on normally.
- [ ] **Step 3:** Capture every request during one session and read them for anything section 9 of the spec says is never sent.
- [ ] **Step 4:** Run `pnpm test`, `pnpm build` and `pnpm run deploy:dry`. Remove the test install and restore the earlier connection.
- [ ] **Step 5:** Leave a handoff on the Versolle task with what was seen. Then ask Ahmed before pushing or opening a pull request.

**After the merge:** submit `/docs` and `/privacy` through `scripts/indexnow.mjs` once live, install the published plugin, and after a week check the two measures at the end of the spec.
