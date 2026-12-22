# Live board: every agent visible, every change on a ticket

Date: 2026-12-22
Status: approved 2026-12-22
Builds on: `2026-12-22-agent-plugin-design.md` ("the plugin design"). This starts after that plugin works.

Lines marked *(my call)* were decided while writing, not by Ahmed. Correct any of them.

## Why

Ahmed wants Versolle to be the one place to manage all his agents. Today it isn't: sessions run or get archived without
the board changing, and agents don't file tickets and track them with todos as they do with Linear.

The cause is that Versolle only knows what an agent chooses to report. Claude sessions on Ahmed's main computer, 22 Dec:

| | Sessions |
|---|---|
| Used tools | 47 |
| Kept a todo list | 47 |
| Edited files | 28 |
| Edited files and claimed a ticket | 8 |

At one moment 8 sessions were working on that computer and the board showed one of them. Of 7 "active" tickets, 5 had no
open session. The pull requests for OAuth sign-in and its hardening had merged, and both tickets still said "built".

The plugin design makes sessions report facts by themselves, but it is about handoffs and proof. A session without a
ticket stays a footnote on a project page, todos aren't read, and merges aren't noticed.

## Goals

1. **Every session with the plugin is on Home** within 30 seconds: what it's doing, where, and whether it needs a person.
2. **A session that is gone doesn't keep looking alive.** Archived, closed or crashed, it leaves the list and its ticket is
   shown as unfinished: at once if the app says so, at the next activity of any session on that computer if not, and after
   the times in section 3 at the latest.
3. **Every session that changes a repo has a ticket**, with the agent's own todo list on it, without the agent having
   to remember.
4. **Leftover work becomes tickets** a person can accept or drop.
5. **A merged pull request moves its ticket.**

## Non-goals

- Starting, stopping, archiving or replying to agents from Versolle. That is a separate project.
- Codex. The server accepts its reports, as in the plugin design, but its hooks come later.
- Showing conversations, or summarising them.
- Priorities, estimates, cycles or due dates on todos. They are the agent's working list, not tickets.

## Anti-goals: what makes this a failure even if it works

- **A board full of junk**: tickets for questions, duplicates, or a ticket for every todo.
- **A live session shown as gone**, so another agent takes its work.
- **"Released" on something that isn't.**
- **The agent slowed down or interrupted** to do bookkeeping.
- **Text leaving the computer that the person wasn't told about.**

## Approaches considered

Ahmed was shown the recommended additions, not these alternatives; he said to write the design.

**Getting sessions, tickets and todos onto the board**

- **A. The plugin reports them (picked).** Works whether or not the agent cooperates. Needs the plugin on each computer.
- B. Stronger instructions to agents. Cheap, but it is what we have: 8 of 28.
- C. Versolle launches and runs the agents itself. Full control, but people would have to leave the app they work in.

**Tickets when the agent didn't open one** (picked: C, *my call*)

- A. Only remind the agent. Good titles, but some will still ignore it.
- B. Always open one by script. Never missed, but duplicates tickets the agent was about to claim, with poorer titles.
- **C. Remind at the first edit, and open one at the end of that turn if there still isn't one.**

**Noticing merges** (picked: A, *my call*)

- **A. Ask GitHub**, with the access people already give when they connect GitHub, when someone looks at the board.
- B. GitHub webhooks. Instant, but one must be installed on every repo, and removed again.
- C. Let the plugin look. It only knows while a session is open, and most merges happen after.

## The design

### 1. What the person sees

Home starts with the agents:

```text
Agents                                          4 working · 1 needs you

● Needs you   Loading screen skeletons    linkily    Ahmed-Loq   2m
              Asking for permission
● Working     Product teaser video        envoy      Ahmed-Loq   now
              3/7  Rendering the launch scene
● Working     Reels SaaS platform         no project Ahmed-Loq   now
              No ticket yet
○ Your turn   App color scheme            linkily    Ahmed-Loq   6m
              5/5  Done

Active, no one on it                                               2
  Admin dashboard on phones               envoy      ended 3h ago
  2 todos left · 6 uncommitted files on Ahmed-Loq
```

A ticket's page gains the checklist, above the handoff:

```text
Todos                                      3 of 7 · updated just now
  ✓ Storyboard
  ✓ Still of the repeating scene
  ● Render the launch scene
  ○ Check the film on a phone
  ▸ 12 done earlier
```

- Each Home row opens its ticket. A session with no ticket opens a small panel with the same facts and an
  **Open a ticket** button *(my call)*.
- **Agents without the plugin** (Codex, or connected another way) and people who claimed a ticket are listed too, from their
  claim, as "Claimed · no live status". They must not vanish from Home because they can't report.
- Home replaces "In flight" and "Active" with these two groups, so every active ticket is in one of them. "Needs you",
  "Next" and "Inbox" stay. The In flight page shows the same list, for every project.
- On the board, a ticket with a live session has its state and todo count on the card. An active ticket with no one on it
  says so.
- "Active, no one on it" is worked out, not a new status, so nothing that reads statuses today changes *(my call)*. It holds
  active tickets with no open claim, and ones whose session is lost (section 3). Each says why: "ended 3h ago", "lost contact
  2h ago", or "never started" for one a person moved to Active.

### 2. Session states

The table `agent_runs` from the plugin design gains `activity`, `activity_at`, `title` and `folder_name`. States:

| State | Starts when | Hook |
|---|---|---|
| Working | The person sends a message, a background task wakes the session, or a command, edit or todo update finishes | `UserPromptSubmit`, `PostToolUse` on those tools |
| Needs you | The agent asks for permission or asks a question | `PermissionRequest`, `PreToolUse` on `AskUserQuestion`, `Notification` |
| Your turn | The turn ends | `Stop`, `Interrupt` |
| Paused | A usage limit or API error ends the turn | `StopFailure` |
| Ended | The session closes | `SessionEnd`, or section 3 |
| Lost contact | No sign for too long | Section 3 |

- A state is sent only when it changes. While a turn runs, the script also sends a sign of life at most every 5 minutes,
  from its hooks on commands, edits and todos.
- **No hook runs on every tool.** The plugin already has hooks on commands. This adds `PostToolUse` on the edit and todo tools,
  and the permission and question hooks. The edit hook only reads and writes small local files. If it adds more than 150 ms
  on a quiet computer, it runs in the background and its message (section 4) arrives with the next command or prompt.
- **Working with no sign of life for 30 minutes** shows as "Working · quiet for 40m", since one long command sends
  nothing. It is not treated as gone.
- No hook says that permission was granted. An approved command shows "Needs you" until it finishes, so the row says how
  long ago it asked. That is accepted *(my call)*.
- `Interrupt` needs Claude Code 2.1.335; the desktop app here runs 2.1.354. On older versions an interrupted session shows
  Working until its next message, and its end-of-turn steps run at the end of the next turn.
- Background work still running at the end of a turn (`Stop` lists it) keeps the session on Working.
- Subagents don't get their own row. One with its own ticket shows under its main session.
- **Title:** the ticket's title, else the session's own title, else the branch, else the folder's name. Claude Code
  keeps the session's title in its local session file: 96 of 108 recent files here had one, as `custom-title` lines, within
  the first 45 lines in the 12 looked at closely. The script reads only those lines, uses the newest, and ignores the
  placeholder "New session".

### 3. Knowing that a session is gone

In the desktop app, archiving a session ends its process. Whether `SessionEnd` fires first hasn't been tested, and a crash
never sends it. So there are three layers:

1. **`SessionEnd`**, when it comes.
2. **A sweep by the other sessions.** At `SessionStart` the script saves the id and start time of the Claude Code process
   it runs under. At every session start and turn end, the script on that computer checks its saved processes. One that
   no longer exists is reported as ended. The start time guards against a reused id. If the check itself fails or is
   unclear, nothing is reported.
3. **Silence**, when no other session runs on that computer. The sweep in layer 2 also reports which sessions are still
   there, so a session goes silent only when nothing on its computer is active, or its process can't be checked.

| Last state | With no sign for | What happens |
|---|---|---|
| Working | 2 hours | Lost contact. Another agent may take the ticket over, as today |
| Your turn, Needs you | 24 hours | Lost contact. Until then an agent must ask the person before taking over |
| Paused at a usage limit | None | Another session may take over at once, as in the plugin design |

**Lost contact** moves the ticket to "Active, no one on it", but the claim stays until someone takes it over, so a computer
that was only asleep carries on where it was. The 24 hours are *(my call)*: a session waiting for a person overnight is
normal, and its work must not be taken.

When a session ends, the plugin design's automatic handoff is written and the ticket is freed. Its `remaining` list is
filled from the unfinished todos, so the next session gets a real list instead of an old one.

Resuming an ended session brings its row back and takes its ticket back if it is free, as in the plugin design.

### 4. Tickets that open themselves

**What counts as changing the repo:** a file edit through the agent's edit tools, inside the repo and not ignored by git,
or a commit the session makes. Changes made another way, such as by a script, are caught at the commit. The folder's git
status isn't used, because several sessions often share one folder.

**At the first such change with no ticket**, the script adds one message to the agent's context: there is no ticket for
this work, here are the open ones that might cover it, claim one or create one. It is sent once per piece of work and
blocks nothing.

**When that turn ends and there is still no ticket**, the server:

1. links the session to an open, free ticket, if the last session in the same folder and branch held it and has ended, and
   the branch isn't the repo's default. A branch usually is one piece of work; the default branch isn't;
2. otherwise opens a task, marked **Opened automatically**, with the session's title and the current todo list, and
   claims it for the session.

- Asking a question or only reading still gets no ticket.
- The agent is told about the ticket at the next message, with its id, so it can rename it or say it was the wrong one.
- **Claiming another ticket is new work, not a correction.** The plugin design's rule holds: the first ticket gets an automatic
  handoff, keeps its history, and is freed. Only when the agent says so, with `claim_work` and `replaces: <automatic ticket>`,
  is the automatic one merged into the claimed one: todos, checks and handoffs move, and it is dropped with a link. `replaces`
  is refused for a ticket that a person or agent opened or edited. Creating a ticket or filing a follow-up merges nothing.
- **Changes after a handoff belong to the same ticket**, since agents hand off before marking built. If the ticket is still
  free, the session claims it again.
- **Changes after the ticket is built**, on the same branch and before it merges, move it back to `active` and clear its
  verdict: that is usually a review fix. On the default branch, or once the ticket is released, dropped or held by someone
  else, the next change starts this section again *(my call)*.
- An automatic ticket's title follows the session's title until a person or agent edits it.
- **A repo with no project:** nothing is created, as in the plugin design. The message tells the agent to call
  `open_project` if the person wants the work tracked, and the Home row shows "no project" with a **Create project**
  button. A folder without git works the same way.
- **Long sessions** often move on to a different request. The agent instructions will say to claim or create a ticket
  when the person asks for something the current one doesn't cover. The script can't detect this and doesn't try.

### 5. Todos on the ticket

The agent's list is copied, never edited by Versolle or by people *(my call: a change here couldn't reach the agent)*.

**Where it is read:** `PostToolUse` on the todo tools: the desktop app's `mcp__ccd_turn__update_plan`, and Claude Code's
`TaskCreate`, `TaskUpdate` and `TodoWrite`. The desktop app's tool mostly sends small steps ("advance", "done 2, start 4"),
so the script keeps the full list on the computer, applies each step to it, and sends the whole list. A step it can't
apply is skipped, and the next full list puts it right.

**How it is kept:** one list per session and ticket, in a new table `run_todos`: the run, the ticket (empty until there is
one), the items as `{ text, state }`, and when it changed. State is `pending`, `in_progress` or `completed`.

- **Agents replace their list with nearly every request** (median 8 lists in a session, up to 115). The ticket shows the
  current list. When a new list arrives, finished items from the old one move to "done earlier" (the newest 50 are kept),
  and unfinished ones are dropped, because the agent replaced its plan.
- When a new session continues a ticket, the last session's list stays visible until the new one sends its own.
- When the turn ends normally, an item still in progress is shown as the agent left it. Versolle doesn't tick it.
- At most 30 items of 200 characters are sent. Longer ones are cut.
- Todos never become tickets by themselves, and a finished list doesn't mark a ticket built. Proof and the agent's own
  `mark_built` still decide that.

### 6. Follow-up tickets

- The instruction "Never invent tasks" becomes: don't create tasks for ideas, but **file work you found and weren't asked
  to do**, or that you are leaving undone, with `create_work` and `followsId` set to the current ticket.
- `create_work` gains `followsId`. Such a ticket always starts in Inbox, whatever status was passed. `parentId` keeps its
  meaning, a part of a larger item.
- When a ticket becomes built or released, the reply lists the `remaining` items that have no follow-up, and asks the agent to
  file the ones that are real work. While it stays active, that list is the ticket's own next work, so nothing is asked. Steps only a person can do ("check it on a real phone") stay in the handoff.
- Filing the same title twice in a project returns the open ticket that exists instead of a second one.
- A ticket can have at most 10 follow-ups filed by agents. After that the reply says to put the rest in the handoff.
- In Inbox, a follow-up shows "From: <ticket>" with **Accept** (moves to Next) and **Drop**. Agents aren't given Inbox
  tickets as open work, and the brief shows only how many there are.

### 7. Merges move tickets

- When someone opens Home or a project, the server checks tickets that are `active` or `built` and have a branch or commit
  recorded, at most every 2 minutes per project, after sending the page. No scheduled job is needed.
- **Merged** means a pull request from the ticket's branch was merged into the repo's default branch after the ticket was
  created, or the ticket's latest recorded commit is on the default branch. The second covers work pushed straight to
  main. It only counts for `built` tickets, since an active one is often pushed in pieces, and only when the commit is newer
  than the ticket: a handoff written before anything is committed records main's own commit.
- **An old merge doesn't cover newer work.** If a handoff was left after the merge, its commit must be on the default branch.
- A merge moves a ticket once. If a person moves it back, the same merge leaves it there.
- If several open tickets share the branch, a merge counts only for those whose recorded commits are in that pull request.
- **A merge doesn't finish unfinished work.** A merged `active` ticket becomes `built` only if no session holds it, its todo
  list has nothing left, and its latest handoff has nothing remaining. Otherwise it stays active and shows the merge.
- A merged `built` ticket shows "Merged · PR 34". Whether that means **released** differs by repo, so the first time it
  happens in a project, the ticket asks: "Does merging to main release this project?" **Yes** moves this and later built ones to
  Released by themselves, including an active one the rule above has just made built. **No** leaves that to people. It can
  be changed in the project's settings.
- Required proof (plugin design, section 8) limits agents, not merges. A ticket moved by a merge keeps the verdict its
  facts give, with "Moved by the merge of PR 34" beside it.
- It uses the GitHub access of a workspace member who has connected GitHub and can see the repo, or the server's own token
  when self-hosted. Without either, nothing moves, and the project page says how to connect.

### 8. A board that stays current

Home, the board and a ticket's page ask for changes every 15 seconds while the tab is visible, and at once when it comes
back into view. The reply is empty when nothing changed. A form being filled in or a card being dragged is never replaced.
Polling was chosen over a live connection *(my call)*: 15 seconds is enough here, and it adds nothing to run.

### 9. Privacy

**Sent in addition to the plugin design's list:** todo text, the session's title, the folder's name (not its path), and the
session's state. The plugin design promises that conversations are never sent. That stays true, but a todo or title can
repeat words from one, so the privacy page, docs and Connect page must name both plainly before release.

- The plugin gets a setting, **Share todos and titles**, on by default *(my call)*. When it's off, rows show the branch or
  folder name, tickets have no checklist, and an automatic ticket is titled "Work on <branch>".
- Before sending, anything that looks like a key, token or password is replaced with "[hidden]".
- Never read or sent: messages, replies, questions the agent asks, tool output. "Needs you" says only that it is asking.
- Everyone in the workspace sees these rows, as they see tickets today.

## Constraints

- The plugin design's constraints all hold: silent failure, no waiting on the network except where it says so, Windows,
  macOS and Linux, D1's 100 bound values, schema changes in three places, pnpm only.
- The message at the first edit needs the list of open tickets. It uses the one saved at session start, so an edit never
  waits on the network.
- An older plugin must keep working with the new server, and a newer plugin with an older self-hosted server.
- Free on every plan, like the plugin *(my call)*.

## Order

Each step is useful alone and can be merged alone:

1. Follow-ups, merges and refreshing (sections 6, 7, 8). They don't need the plugin, so they can start now.
2. Session states, gone sessions and Home (1, 2, 3), once the plugin works.
3. Todos (5), then automatic tickets (4), which use them.

## How we'll know it works

**Check first, in the desktop app, before building on them.** All 104 sessions measured ran there, and the plugin was
only tested in terminals:

- that the plugin's hooks run, and `PostToolUse` fires for `mcp__ccd_turn__update_plan`;
- that the session's title is in its file by the end of the first turn, and how much the edit hook slows an edit;
- what archiving, closing the app and stopping a session send;
- that a hook can find the id of its own session's process on Windows, macOS and Linux;
- which hook fires when the app asks for permission or shows a question.

If archiving sends nothing, layer 2 of section 3 carries it. If a hook can't find its process either, only silence is
left, and Ahmed should hear that before more is built.

**Automated tests**, against the real API with recorded hook inputs:

- each row of the state table; a long quiet command is never shown as gone;
- a process that is gone is reported ended; a reused process id, or a check that fails, isn't;
- a question gets no ticket; an edit gets exactly one; an edit to an ignored file or outside the repo gets none;
- two live sessions in one folder never get each other's ticket;
- claiming a second ticket leaves the first with its todos, checks and a handoff; only `replaces` merges them;
- an edit between the handoff and `mark_built` opens no second ticket;
- a claim without the plugin is still listed on Home;
- a session on "Your turn" for ten hours can't be taken over without asking;
- "advance", "done", "start" and full lists give the list the app shows, for a recorded real session;
- unfinished todos reach the automatic handoff;
- a follow-up lands in Inbox, once;
- a squash merge moves its ticket; a merge into another branch, or of an older pull request from a reused branch, doesn't, and
  neither does one whose ticket has todos left;
- with sharing off, no request contains todo text or a title.

**After a week of our own use**, compared with the table under Why:

- every session that edited a repo with a project had a ticket (was 8 of 28);
- no archived session shown as working an hour later, while any other session ran on that computer;
- fewer than 1 in 10 automatic tickets dropped as junk;
- no ticket marked released that wasn't.

## Left to the builder

Endpoint shapes, exact wording, how the script finds its process on each system, how secrets are recognised, indexes,
and where the new parts sit at phone width.
