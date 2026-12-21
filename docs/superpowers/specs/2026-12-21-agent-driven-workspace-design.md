# Agent-driven workspace: connect once, agents do the rest

Date: 2026-12-21
Status: draft for approval

## Why

Versolle is the memory and progress tracker that coding agents and people share. Today a new user signs in, creates
a project by hand, makes a token in Settings, edits a connect command, and installs a skill before an agent can use
it. Agents can then only claim work and leave handoffs: they can't create a project, write context, or keep notes.

The goal: **a new user configures nothing.** They sign in, see a command with their token already in it, paste it into
their coding agent once per computer and agent (Claude Code on the laptop, Codex on the desktop), and from then on
every session in every repo uses Versolle by itself. The agent sets up the project for the repo it's in, reads what
earlier sessions learned, writes down what it learns, and tracks its progress. The web app is where people watch and
step in.

## Goals

1. **First sign-in lands on "Connect your coding agent"**, with one ready-to-paste command per agent, the token
   already in it. The page says when the agent has connected.
2. **Connect once per computer and agent.** The command installs Versolle for every repo on that computer (user
   scope), not one repo.
3. **Agents learn the routine from the server.** The MCP `initialize` reply carries `instructions`, so no skill install
   is needed. Claude Code and Codex both read this field.
4. **One call starts a session.** The agent sends the repo's git remote. Versolle finds the project with that remote
   or creates it, and returns the rules, context, notes, open work and recent handoffs in one reply.
5. **Agents keep notes**: one fact per note, scoped to the workspace or one project, recorded with who wrote it and
   where. Agents add, correct and remove notes. People see and edit them in the app.
6. **Agents can do what people do with projects, context and work**: create and edit projects, write context pages,
   create and update work items of any type.

## Non-goals

- **Signing in through the browser (MCP OAuth).** A later option; nothing here should block adding it.
- **The git hook in the default path.** It needs a cloned repo and global git config, which is configuration. It stays
  an optional extra in the docs. The handoff remains the required record.
- Agents inviting people or managing members or billing.
- Agents deleting projects or work items. (Dropping work, `status: dropped`, is fine.)

## Anti-goals: what makes this a failure even if it works

- **Duplicate projects**: two computers or two teammates on the same repo end up in two projects.
- **A tracker full of guesses**: agents invent tasks or notes nobody asked for, and people have to clean up.
- **A silent rewrite of shared truth**: an agent changes the rules every other agent follows, or wipes notes, and
  nobody can see or undo it.
- **Session start that costs a lot of tokens**: the start reply grows with every note until it crowds the agent's
  context.

## Approaches considered

**Connecting** (picked: A)

- **A. Command with the token filled in.** One paste, works in every MCP client that takes a URL and a header. The
  token is shown once; coming back later gives a new one.
- B. MCP OAuth: no secret in the command, but a second step after pasting, uneven client support, and a full OAuth
  server to build. Deferred.
- C. Both. B can be added later without changing A.

**Memory** (picked: B, with context pages kept for people, so in effect C)

- A. Agents edit context pages. Nothing new to build, but concurrent agents overwrite each other, pages become walls of
  text, and one wrong fact is hard to find.
- **B. Notes, one fact each.** Agents on different computers don't collide, each note carries its author, and a wrong
  one is fixed alone. Context pages stay as longer documents people write.

## The design

### 1. First sign-in: "Connect your coding agent"

Shown at `/app` instead of the dashboard **when the signed-in user has no token that has ever been used** (per user,
so an invited teammate gets it too). After that, the same page lives at `/app/connect` and a "Connect a computer"
link sits in the sidebar and in Settings.

```
Connect your coding agent
Run this once on each computer. Every repo on it will use Versolle.

[ Claude Code | Codex ]                                    [Copy]
claude mcp add --scope user --transport http relay https://…/mcp \
  --header "Authorization: Bearer rly_9f…"

Then open any repo and start a session. Your agent sets up the project.

● Waiting for your agent…   →   ✓ Claude Code connected from ahmed-laptop
```

- The page creates one token when it is shown (named after the page, e.g. "Connect · 21 Dec"), and both tabs use it.
  Reloading makes a new one; Settings can revoke old ones (new: there is no revoke today).
- The Claude Code command uses `--scope user`. The Codex tab must work without setting an environment variable:
  the builder checks whether `codex mcp add` can take a literal bearer header; if not, the tab shows the
  `~/.codex/config.toml` block to paste instead.
- "Waiting for your agent" polls the token. *(Call made in review:)* it turns green on the token's first MCP
  `initialize`, showing the client name from `clientInfo` ("Claude Code connected"), and adds the machine once the
  first `open_project` arrives. New columns on `api_tokens`: `client_name`, `machine`, both written the first time
  they're seen and updated after. The dashboard becomes the home page from then on.
- Existing commands in [commands.ts](../../../apps/web/src/lib/commands.ts) and the public page's agent tabs gain the
  same `--scope user` form, still with the `rly_...` placeholder there.

### 2. Server instructions

`initialize` returns an `instructions` string. Codex weighs the first 512 characters most, so those must stand alone:
call `open_project` first with the repo's git remote, read the notes before working, save what a later session
would need as a note, leave a handoff before stopping. The rest covers the details below (when to create a task,
what makes a good note, never editing rules unless a person asked). This replaces the need for
`skills/relay/SKILL.md`, which stays in the repo, updated to match, for clients that don't read `instructions`.

### 3. `open_project`: one call starts a session

Input: `repoUrl` (the `origin` remote, any form), `folder` (directory name, used when there's no remote), `agent`,
`machine`.

*(Calls made in review for matching:)* **one repo is one project.** A monorepo's parts are told apart with notes
and work, not separate projects. Matching runs in this order:

1. **By remote**: a project whose `repoKey` (already in
   [github-url.ts](../../../apps/web/src/lib/github-url.ts): HTTPS, SSH and `.git` forms compare equal) equals
   `repoKey(repoUrl)`.
2. **Adopt a hand-made project**: if no remote matches, a project **without a repo URL** whose name or slug equals the
   repo's name (case-insensitive). Versolle writes the remote onto it. This covers someone creating "Versolle" in the
   app before connecting.
3. **Create**: otherwise a new project named after the repo, with `repoUrl` set, and its empty context page, the
   same as creating one in the app. The reply says it is new and asks the agent to fill the context page from the
   README and the stack it sees.

**No remote at all**: Versolle doesn't guess from the folder name, since unrelated folders called `app` or `web`
would merge. The reply lists the projects that have no repo URL and asks the agent to call again with `project`
(an existing slug) or `create: true`, asking the person if it can't tell.

**Two first contacts at once** must not create two projects (anti-goal 1): a new `repo_key` column on `projects`
with a unique index where it is not null, and a retry that reads the winner on conflict. The migration fills
`repo_key` from existing repo URLs; where two existing projects share one, only the oldest gets it, and the others
keep their URL but are no longer matched.

- Reply: the project, the rules, context pages, notes (see budget below), open work in this project
  (active, next, blocked), sessions in flight on it, and the latest handoff for active work.
- It does not claim anything and does not create a session row, so opening a repo to ask a question never blocks a
  claim. "In flight" keeps meaning claimed work.

### 4. Notes

New table `notes`: `id`, `workspace_id`, `project_id` (null for the whole workspace), `title`, `body`,
`created_by_user_id`, `agent`, `machine`, `created_at`, `updated_at`, `updated_by` (agent or person name),
`removed_at`.

Tools:

- `save_note` with `title`, `body`, `scope` (`project` or `workspace`), optional `id` to correct an existing note.
- `remove_note` with `id` and a one-line `reason`. Sets `removed_at`; nothing is erased (anti-goal 3).
- `search_notes` with a query, over title and body, workspace and this project.

What counts as a note, said in the instructions: something a later session on another computer would need and
couldn't get from the code or git history: how to run or test, a gotcha, a decision and its reason, a person's
preference. One fact per note; update an existing note before adding a near-duplicate. Not progress (handoffs carry
that) and not tasks.

Start-of-session budget (anti-goal 4): `open_project` returns every note's title and id, and full bodies for as many
as fit in a fixed character budget, project notes first, newest first. The builder picks the budget (a few thousand
characters); `search_notes` reaches the rest.

In the app: a **Notes** list on each project page and on the workspace Context screen, showing who wrote each note,
where and when, with edit and remove. Removed notes are visible under a "Removed" filter and can be restored.

### 5. Projects, context, rules and work

New tools:

- `create_project` (for work that isn't in a repo) and `update_project` (name, description, repo URL).
- `write_context`: create or replace a context page, project or workspace scope. This is how the first session fills
  in the project's context.
- `create_work` with a `type` (issue, task, idea, feature), optional `parentId`, `priority`, `severity`, `status`.
  The existing `create_issue`, `create_task` and `capture_idea` stay for agents already using them.
- `update_work`: title, body, type, status, priority, severity, parent.
- `add_rule` and `update_rule`, which the instructions allow **only when a person asked for that rule in this
  session**. Every rule change is recorded in the activity log with the agent and machine.

**Tracking ad-hoc work.** When a person asks the agent to change the repo and no open work item covers it, the agent
creates a task for what was asked and claims it, so the session has somewhere to leave its handoff. Questions and
read-only requests get no task. This is the one case where an agent creates work unprompted, and it records what a
person asked for, not a guess (anti-goal 2).

### 6. History: every agent change can be seen and undone

*(Call made in review.)* Anti-goal 3 covers edits as well as removals, so:

- **A `revisions` table** keeps the previous version whenever a note, context page, rule or project is changed or
  removed, by an agent or a person: `entity_type`, `entity_id`, `workspace_id`, `project_id`, the previous `title`
  and `body` (or the project's fields), `changed_by` (agent or person name), `machine`, `changed_at`.
- **Activity for things that aren't work items**: `activity.work_item_id` becomes nullable, with new `project_id`,
  `entity_type`, `entity_id` and `machine` columns. Creating, changing and removing notes, context pages, rules and
  projects each add an entry.
- **In the app**:
  - each note, context page and rule has a **History** view listing earlier versions, with **Restore**;
  - the project page and the workspace Context screen get a **Recent changes** list from that activity, so a person
    sees what agents changed without opening each item.

Restoring is itself a change, so it gets a revision too.

### 7. Tokens

- Revoke in Settings (new `DELETE tokens/:id`).
- Each token is still workspace-wide with full agent access; scoping tokens is out of scope.

## Constraints

- Cloudflare Workers + D1, Drizzle, a new numbered migration in `apps/web/drizzle/`.
- The MCP server is hand-written JSON-RPC in [mcp.ts](../../../apps/web/src/lib/mcp.ts); new tools follow it, and
  every name goes in `MCP_TOOLS` in `packages/shared`.
- pnpm only. Tests run in Node against the real API with SQLite (`tests/support/relay.mts`).
- The UI is the React + Tailwind app in `apps/web/src/app`.
- Agent-facing text (instructions, tool descriptions, replies) is short: it is paid for in every session's context.

## Left to the builder

- The exact notes budget, instruction wording, and tool descriptions, within the rules above.
- How the connect page polls (interval, when it stops).
- Whether `write_context` replaces or patches a page body.
- The Codex command form (see section 1).
