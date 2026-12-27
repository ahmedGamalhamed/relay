# Claude Code plugin: automatic handoffs and proof of "done"

Date: 2026-12-22
Status: approved 2026-12-22. Tested against Claude Code 2.1.332 the same day: see
`docs/superpowers/plans/2026-12-22-agent-plugin-findings.md`. Where the two differ, the findings are right.

Lines marked *(my call)* were decided while writing, not by Ahmed. Correct any of them.

## Why

Versolle works only when the agent chooses to cooperate: it must call `open_project`, claim a task and leave a handoff.
When it forgets, crashes or hits a usage limit, the next session starts with little. And when an agent says a task is
done, nothing shows whether that is true: `mark_built` only checks that a handoff exists.

Agents ignoring instructions and claiming unfinished work is finished are both common complaints. Claude Code runs
hooks at fixed points whether or not the agent cooperates, so a plugin can record the facts itself.

## Goals

1. **The brief loads by itself** when a session starts, and again after a compaction.
2. **The next session always gets the facts**, even after a crash or usage limit: branch, commits, changed files, and
   which checks passed or failed, up to the last finished turn, check or commit.
3. **A built task shows its proof**: Verified or Unverified, and why.
4. **One install per computer**, with one token for both the MCP connection and the hooks.
5. **It never gets in the way.** If Versolle is slow or down, Claude Code works as if the plugin weren't there.

## Non-goals

- Codex. It comes next, and the server side is built so it can use it (see "Codex, next").
- Blocking rules, file locks, cost tracking, reading conversations, or asking for a handoff at a set context size.
- Counting GitHub's pull request checks as proof. A good later addition.
- Resisting an agent that sets out to cheat. Proof catches skipped, failed and outdated checks, not sabotage.

## Anti-goals: what makes this a failure even if it works

- **A false "Verified".** Worse than no label. When the result is uncertain, the answer is Unverified.
- **Code or secrets leaving the computer.**
- **A slower agent**, or error messages on every turn.
- **Junk projects**, created because someone opened a session in a repo they only wanted to read.
- **Double cost**: the brief loaded once by the hook and again by `open_project`.

## Approaches considered

**Collecting the facts** (Ahmed picked A)

- **A. A small script in the plugin.** Runs at each hook, reads git and check results, sends them to Versolle. Needs
  Node and a token on each computer.
- B. Hooks that call Versolle's MCP tools directly. No token or Node, but they can't read git, load the brief at
  launch, or run at session end.
- C. Extend the git hook. Works with every agent, but never sees checks or session starts.

**Knowing whether a check still counts** (picked: A, *my call*)

- **A. Compare the exact content of the working folder** when the check ran with its content now. Committing without
  changing anything keeps the proof; editing a file ends it.
- B. Compare commits. Wrong both ways: it misses uncommitted edits, and committing would discard good proof.
- C. Compare times. Can't tell an edit from a file that was only touched.

## The design

### 1. What the person sees

A built task on its page, with a matching short label on the board:

```text
Add PDF export                         Built · Verified
  ✓ pnpm test        passed   14:02
  ✓ pnpm typecheck   passed   14:03

Fix login redirect                     Built · Unverified
  Code changed after the last passing check.
  ✓ pnpm test        passed   13:40

Speed up search                        Built · Unverified
  ✗ pnpm test        failed   15:10
  Agent says: "All tests pass"
```

A handoff shows two parts: **Recorded** (branch, commits, uncommitted and unpushed work, checks) and **Agent says**
(today's fields). They sit side by side. Versolle doesn't try to judge whether the agent's words match.

Tasks built without the plugin, including every task built before it, show **No proof recorded**, not Unverified.

### 2. The plugin

- Lives in `packages/agent-plugin`, with a marketplace file in this repo so it installs from GitHub.
- Contains the MCP connection, `hooks/hooks.json`, and one Node script with no dependencies.
- Has two settings: `url` and `token` (marked sensitive, so Claude Code keeps it in its credential store). The MCP
  connection and the script both use them. Neither has a default, and the install command always names both. Claude Code
  keeps them in different places, so the token can arrive without the address. Nothing is sent then: with a default, the
  token of someone's own Versolle would go to versolle.com.
- The plugin is called `versolle` and its MCP server `relay` *(my call)*. Claude Code then names the tools
  `mcp__plugin_versolle_relay__…` instead of `mcp__relay__…`, so permission rules people wrote for the old names stop
  matching. The Connect prompt tells the person which rules to change; it doesn't edit their permissions.
- The Connect page's Claude Code tab offers the plugin first. Its prompt checks for Node, installs the plugin, and
  **removes the earlier `relay` server** so the agent doesn't see every tool twice. Without Node it falls back to
  today's connection.
- People connected by OAuth keep what they have. The plugin needs a token, because a script can't use the agent's
  sign-in.

### 3. What happens at each point

| When (hook) | What the script does | Waits? |
|---|---|---|
| Session starts, resumes, or is compacted (`SessionStart`) | Registers the session, gets the brief, adds it to the context | Yes, up to 15 s |
| A recognised check is about to run (`PreToolUse`) | Notes the folder's content id | Yes, up to 15 s |
| That check finishes (`PostToolUse`, `PostToolUseFailure`) | Records the result and the content id again, on this computer, then sends it in the background | Yes for recording, up to 15 s; no for sending |
| A task is claimed (`PostToolUse` on our claim tools) | Links this session to that task | Yes, up to 3 s |
| Just before a tool call that can mark a task built (`PreToolUse`) | Sends the current state, so the server judges fresh facts | Yes, up to 15 s |
| Just before any other handoff (`PreToolUse`) | Sends the claims, checks and current state, so the handoff's facts are up to date. What doesn't arrive in time goes later | Yes, up to 15 s |
| A commit is made (`PostToolUse`) | Sends the current state | No |
| Each turn ends (`Stop`) or is interrupted (`Interrupt`, Claude Code 2.1.335 and later), and before compaction (`PreCompact`) | Sends the current state, if it changed. The end of a turn also sends an unchanged one if a check ran since the last, so that an undone edit is noticed | No |
| A turn ends on an API error (`StopFailure`) | Sends the state and the error type | No |
| A subagent with its own task finishes (`SubagentStop`) | Ends that subagent's run | No |
| The person sends a message (`UserPromptSubmit`) | Shows a waiting "someone took over" message, read from this computer | Yes, no request made |
| Session ends (`SessionEnd`) | Sends "ended" only, in the background, once the last turn's state has gone or 15 s have passed since that turn. These hooks share 1.5 s | Best effort |

The 15 s are for a busy computer, a very large repo or a server that doesn't answer. They were 5 s until the trial of
2026-12-23, where other programs kept the computer busy: a session got no brief, and a task whose test had passed was
Unverified.

**State** means: branch, latest commit, commits since the session started, changed and uncommitted files, number of
unpushed commits, and the folder's content id.

**Whose commit it is.** The commits since the start include other people's that were pulled in. HEAD's own log, a file in
the repo's git folder, says which were made in this folder, when and on which branch: by a commit, an amend, a cherry-pick,
a revert or a rebase. A pull, a fast-forward, a reset and a checkout make none, and a merge commit is nobody's own work.
Only a commit made here after the claim stands for the task: it goes in the task's log, and gives its handoff the branch
and commit that merges are found by. The others stay in the facts. Without the log nobody can tell, so then no commit
counts and nothing moves. What an agent names in its handoff, and what the git hook reports, counts as before.

- **Made again:** a rebase, a `git pull --rebase` or a cherry-pick makes commits of earlier tasks again. So a commit must
  also have been first written after the claim, or while a session held the same task before.
- **Two sessions in one folder:** if another one held another task when a commit was made, it counts for neither. One that
  has been quiet for two hours no longer counts as holding it. After a handoff a session holds nothing any more, so what it
  commits then can count for the other's task: a known gap.
- **On which branch:** the one it was made on. A new branch started from there takes it along, unless it was already pushed
  on the one before. Work moved off a branch, as when it was committed to main by mistake, goes with the branch that has it.
- **After the handoff:** a handoff that names no branch and no commit gets those of the task's commits that come later, if
  they take files it had as uncommitted and are all on one branch. Its words and facts stay as they were.
- **A session that commits nothing** leaves the task the branch and commit it had, whoever writes its handoff.
- **Another starting point:** when the session began on a branch that the current one doesn't come from, only commits made
  in the folder since then are listed.

"No" means the sending carries on by itself, even if Claude Code exits straight after.

If sending fails, the script keeps unsent check results in the plugin's data folder and sends them next time. State is
always sent whole, so the next report repairs a missed one. When several check results wait, those with a failure go
first, so that a pass is never on the server without the failure that waited with it. Every failure is silent to the agent and written to a
small local log. All this is for a session with a project. Without one, only its starts and claims are sent (section 4). Every
start of a session also sends what other sessions left and cleans up the data folder, also outside a repo and with a
read-only token.

### 4. Linking a session to a task

Claude Code doesn't tell MCP servers which session is calling, but hooks see both the session id and the claimed
task's id. That is the link.

- New table **`agent_runs`**: one row per agent session. Workspace, project, agent, the agent's own session id,
  computer, a hash of the folder path, its current task and claim if any, the state above, how it stopped, start
  and last-seen times. Unique on workspace, agent session id and, for a subagent with its own task, its agent id.
- New table **`run_checks`**: the run, the task held at that moment, the command, result, content id, time.
- **No task claimed:** the run is saved to the project. When the session later claims a task, its earlier facts move
  with it *(my call: only the first claim takes them)*.
- **A session's task outlasts its handoff.** Agents leave the handoff before marking a task built, and the handoff ends
  the claim. The run keeps the task until the session claims another or ends, so a check run in between still counts.
- **One task at a time per session** *(my call)*. Claiming a second one writes an automatic handoff for the first and
  frees it. Each check belongs to the task the session had when it ran.
- **Subagents:** one that claims a task gets its own run. Otherwise its checks count for the main session.
- **No git remote:** the script remembers, on this computer, which project the folder used after the first
  `open_project` or claim.
- **No project:** only the session's starts and claims are sent. A claim goes without the state, as the task can be another
  server's or another workspace's. If the answer names a project, the state follows with the claim's own time. Check results stay in the plugin's data folder, trimmed as they would
  be sent. They go out with their own times once a claim, `open_project`, `create_project` or a later start names a
  project, so a failure from before the claim still counts. No state is kept. The next one is read fresh.
- **`open_project` and `create_project`:** other services have tools of these names, so the server is asked with a start of
  the kind "compact" whether there is a project now. Its answer counts, and the tool's reply doesn't.
- **With a project:** a session that has one keeps it, also in another repo it moves into, and after an end if it is
  resumed within a week.
- **Nobody knows yet:** if no start got an answer, reports wait on the computer. A session without a start left to send
  asks once with a start of the kind "compact", which claims nothing.
- **How long checks wait:** 30 days from the session's last activity, after an end or a crash, as long as the server keeps
  a session without a task. The clean-up after a week removes everything else of such a session.
- Runs that never had a task are deleted once 30 days have passed since their last report *(my call)*. There is no
  scheduled job: every plugin start on the server deletes up to 50 of them, the oldest first, from all workspaces.

### 5. Handoffs without the agent

- **The agent leaves a handoff:** the server adds the recorded facts to it.
- **The session ends without one:** the server writes an automatic handoff from the facts, ends the claim, and the task
  is free at once. It is labelled "Recorded automatically" and carries over the remaining list and decisions from the
  previous handoff, marked as possibly out of date, as `recoveredHandoff` does today.
- **Usage limit:** the claim stays, since Claude Code can wait and carry on by itself. Another session may take over
  immediately instead of waiting two hours.
- **Crash:** nothing announces it. Today's rule stands (stalled after two hours, then takeover), and the takeover uses
  the recorded facts.
- **`/clear`, or switching to another conversation,** counts as a session end. The next session's brief shows the task
  as free, with its handoff.
- **The first session is resumed:** if its task is still free, it claims it again by itself. If someone else has it, the
  script tells the agent who, at the start or at the next prompt.

An automatic handoff has no next action of its own, because no one stated one. It says so instead of guessing.

### 6. The brief

A new endpoint returns the brief as text, built from the same data as `open_project`.

- **At most 8,000 characters.** Claude Code cuts hook text at 10,000. Order: rules, the latest handoff and its recorded
  facts, open work, notes, the topics' names and descriptions, shipped changes to Versolle that the workspace asked for
  (as in `open_project`), context. Whatever doesn't fit is listed by title with the tool that reads it.
- It opens by saying that `open_project` has already run. The server instructions change from "call `open_project`
  first" to "call it first unless the brief is already here".
- **After a compaction:** rules, the claimed task and its facts only, not the whole brief.
- **A repo with no project:** nothing is created. One line says there is no project, and that `open_project` creates
  one if the person wants work tracked.

### 7. What counts as proof

**Recognised checks:** the common test, type-check, lint and build commands of the main ecosystems (pnpm, npm, yarn,
bun, pytest, go, cargo, dotnet and similar). A project can list its own instead, in its settings.

**A listed chain,** such as `pnpm lint && pnpm test`, counts when it runs from the repo root with the same commands,
joined by `&&`. Only two things may be added: one plain `cd` to the repo root before it, and `2>&1` after it. With a
pipe, a redirect into a file, another command or a changed word, it isn't the listed check.

**A result counts only when it is certain:**

| Command | Counts? |
|---|---|
| `pnpm test` | Yes |
| `cd web && pnpm test` | Yes |
| `pnpm test \| tail -20` | No: the result is `tail`'s, not the test's |
| `pnpm test \|\| true`, `pnpm test; echo done` | No: the failure is hidden |
| Run in the background, or timed out | No: no result was seen |

Agents often pipe test output, so the brief asks them to run checks without pipes. A refusal or an Unverified reply
names the exact command to run again. The exception is a pass in another worktree or an ignored folder: the same command
would give the same again, so the reply says to start a session in that folder instead.

**Verified** means both of these, for this task:

1. **A full test run passed on the folder's current content.** If the project lists its own checks, every one of them
   did instead.
2. **No check's latest result is a failure**, even an older one. A type-check that failed has to pass before the task
   can be Verified.

Older passes are shown as outdated and don't count either way.

- **Full or narrowed:** `pnpm test one.test.ts` and `pnpm test --filter=web` test only part of the work, so they are
  shown but can't verify a task alone. Any argument that isn't known to be harmless makes a run narrowed.
- **Subfolders:** `cd web && pnpm test` is a full run of `web`, and is shown that way. A repo with several parts should
  list its checks, since Versolle can't know that `api` needed testing too.
- **The same check or a different one?** Two commands are the same only if their full text and subfolder match. The
  script compares them on the computer and sends an id made with a key that stays there. The trimmed text we show
  can look the same for two different commands, and a pass must never hide the other's failure. Two additions, so work
  can move between computers: a command with nothing trimmed gets the same id everywhere, and a later full pass of the
  same check in the same subfolder clears its narrowed failures.

The verdict is decided when the task is marked built and kept when it moves on to released, whatever happens in the
folder later. Moving the task to any other status clears it.

**When a person marks it built,** the verdict is about the code as the agent last reported it. If a newer check of the same
session ran on other code, the verdict is Verified only if that code passed its checks too. That includes a helper's check
in a worktree of its own, so such a task can be Unverified until the turn ends and the session's own state arrives. If the
session ended in the middle of a turn, nobody knows what the code is. So its tasks, also those its subagents hold, are
Unverified until a state read after that end arrives. The facts of a handoff go by the same rule. A session can also end
right after its last turn, while that turn's state is still being read. The plugin then holds the end back until the state
has gone, for at most 15 s after the turn, so that it doesn't look like an end in the middle of one. A session that starts
in the same folder meanwhile waits a few seconds at most, as the task would look taken otherwise. An end while a subagent
is still at a task of its own counts as one in the middle of a turn.

**The folder must hold still while a check runs.** The content id is taken before and after. If they differ, because
another session edited a file or the check rewrote one (`lint --fix`), the result doesn't count and the check has to
run again. Taking the id in the background would let an edit slip in between, and give a false Verified.

**The content id** covers tracked and new files, not ignored ones. Working it out must not touch the person's index,
stash or files. If it takes too long or can't be computed, the check is recorded without one, and so can't verify.

**Two sessions in one folder:** each sees the other's edits. When two live runs share a computer and folder, the facts
say "may include another session's changes". A verdict still holds, because the checks ran on that exact content.

### 8. When proof is missing

- **By default nothing is blocked.** The task becomes built and Unverified, and the agent's reply says why.
- **A project can require proof** (a project setting, off by default). Then agents can't set a task to built or released
  without a Verified verdict, through any tool that sets the status. The refusal says what to run.
- **People can always mark a task built in the app.** The verdict stays what the facts say, with "Marked built by
  <name>" beside it. There is no separate "accept" step.
- An agent without the plugin, such as Codex today, can't meet the requirement. The setting says so where you turn it on.

### 9. Privacy

**Sent:**

- **Session:** computer name, agent name, plugin version, Claude Code's ids for the session, its subagents and each check,
  how the session started, the time of each report, how it stopped (limit, error or ended) and whether its last turn was open.
- **Folder:** repo address without a login, a hash of the folder path, and for a folder without a remote the slug of the
  project it used last. A remote that isn't a web or ssh address, such as a path on the computer, isn't sent, and the
  folder counts as one without a remote.
- **State:** branch, latest commit, ids and subjects of up to 50 commits, for those made in the folder also when, on
  which branch and when first written, names of up to 50 files and which of them are not committed, the number of unpushed commits, and the content
  id from section 3.
- **Checks:** the recognised command, its kind, the subfolder it ran in, the comparison id from section 7, passed, failed or
  unknown and why, whether it was full, the content id it ran on, and when.
- **Task:** the ids of the task claimed or being marked, and of the claim.

**Never in these reports:** code, diffs, command output, conversations, environment variables, or any other command. The
notes, tasks, comments and handoffs that the agent writes hold whatever it puts in them.

A check command is trimmed before sending: only the recognised part, without environment settings or the values of
options. `API_KEY=x pnpm test --token=y` is sent as `pnpm test --token`. A check that the project lists is sent as listed.

**From a repo without a Versolle project** only a session's start is sent: computer name, agent name, plugin version,
session id, how and when it started, the repo address without a login and the hash of the folder path. A claim there adds
the ids of the task and the claim. Opening or creating a project in a folder without a remote adds that project's slug.
Section 4 says when the rest is sent. There is no exception for a full disk: a failed check that can be neither kept nor marked as lost
isn't sent, so in that case a task could look Verified without it *(accepted)*.

The privacy page, the docs and the Connect page say this before release.

## Constraints

- Cloudflare Workers + D1, Drizzle, a new numbered migration. pnpm only.
- The script runs on Windows, macOS and Linux, on the oldest Node the git hook supports. Paths can contain spaces.
- Plugin versions lag behind the server, so the script sends its version and the server keeps accepting old ones.
- The git hook stays for other agents. A commit reported by both is stored once.
- Free on every plan *(my call: rivals give handoffs away, and proof is what should bring teams in)*.
- Goes live by merging to main. The branch `shorter-tool-list` edits the same tool files and should merge first. It
  hides some tools that still work when called, so the hooks must match the old names too.

## How we'll know it works

Automated tests, against the real API as today, with recorded hook inputs:

- each row of the "Counts?" table, and the trimming example in Privacy;
- a narrowed pass never verifies, and never hides another command's failure, including two that look the same once trimmed;
- checks run after the handoff still count for the task;
- with proof required, no tool can set built or released without it;
- a session that resumes gets its task back only if it is free;
- a file edited while a check runs means the check doesn't count;
- proof survives a commit, and ends after an edit to a tracked or a new file;
- a session that ends, crashes or hits a limit leaves the facts described in section 5;
- the person's index, stash and files are unchanged after the script runs;
- with the server down or slow, every hook exits quietly within its limit;
- a workspace can't read or write another's runs.

Then by hand in Claude Code on Windows: install from the Connect page, do a task, kill the session halfway, and pick it
up in a new one.

**Check first, before building on them:** that a usage limit arrives as `rate_limit`, that `SessionEnd` has time to send
one request, and that both settings reach the MCP connection and the script. If the first fails, limits are treated
like a crash.

**After a week of our own use:** every session that held a task left facts for the next one, and no task was Verified
that shouldn't have been.

## Codex, next

Codex has the same kind of hooks and can load hooks from a plugin, so the server, tables and most of the script carry
over. Three things need testing first: how a hook sees a failed command (its docs don't clearly say), how the script
gets the token, and the step where people must trust the hooks.

## Left to the builder

Names and shapes of the endpoints, how the content id is computed, the exact list of recognised checks, how commands
are parsed (when unsure, "doesn't count"), timeouts within the limits above, where the new parts sit on the screens, and
wording that follows this document.
