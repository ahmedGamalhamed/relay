# Agent access: read-only and per-project connections

Date: 2026-12-22
Status: approved 2026-12-22. Part 1 built; part 2 waits until someone needs it.

## Why

Every agent connected to Versolle can change everything in the workspace: all projects, rules, notes and work. That is
right for a coding agent on your own computer. It is too much for:

- an agent that only needs to look: a reviewer, a planner, or a chat app connected by address;
- an agent working on one client's repo, in a workspace that also holds other clients' projects;
- any agent that reads text from outsiders (issues, web pages) and could be talked into changing something.

Linear offers both limits: read-only access, and access to chosen teams. Nobody has asked us for this yet, as far as
this repo records. The case for it is safety, so the design is small and comes in two parts that ship separately.

## Goals

1. A person chooses what an agent may do when they connect it: **full** or **read-only**.
2. A person can limit an agent to **chosen projects** (part 2).
3. The server enforces the limit on every call. Nothing depends on the agent behaving.
4. Agents connected today keep working exactly as they do now.

## Non-goals

- **Limiting people.** A member still sees the whole workspace in the app and can connect an agent with full access.
  Hiding projects from a member is a different feature (project membership).
- **Owners setting a limit for the whole team.** Worth doing if a team asks. It would be built on this.
- **Changing a connection's access later.** Disconnect it and connect again.
- **Finer permissions,** such as "may comment but not claim".

## Anti-goals: what makes this a failure even if it works

- **A limit that leaks.** One tool, old tool name or id that skips the check makes the promise false.
- **A new tool that is writable by default** because someone forgot to mark it.
- **Connecting gets harder.** The default path stays one paste with no new question.
- **A read-only agent that keeps failing** because our own instructions tell it to claim work and leave handoffs.

## Decisions to confirm

| Question | Recommendation | Why |
|---|---|---|
| Where is it chosen? | On the sign-in page and when creating a token in Settings. The Connect page stays full access | Its prompt has the agent set up the project, which needs write access |
| What can read-only do? | Call the 7 reading tools. Nothing in the workspace changes | See part 1 |
| What does a limited agent see beyond its projects? | Workspace-wide rules, context and notes, to read but not change | The rules apply to its projects too. The choice is spelled out when connecting |
| Which plans get it? | All of them | It protects the person choosing it. Charging for safety would leave free users exposed, and owners can't enforce it yet |

The third row is the one to think about. If workspace notes mention other clients, a limited agent can read them. The
alternative is to hide workspace notes and context but keep the rules. That is safer, but the agent then misses facts
it may need, with no sign that something was held back.

## Approaches considered

**Where the limit is kept** (picked: A)

- **A. On the connection.** Two new columns on the token row. Works the same for sign-in and pasted tokens, survives
  token refresh (which updates the row in place), and can't be changed by the agent.
- B. In the address, like Linear's `/mcp/readonly`. Easy to explain, but whoever writes the config can switch it back,
  and it can't express projects. It can be added on top of A later.
- C. In OAuth scopes only. Pasted tokens have no scopes, so they would need a second mechanism.

**How it is enforced** (picked: A)

- **A. One check before any tool runs.** It knows which tools read, finds the project of whatever the call points at,
  and refuses. Tools stay as they are, apart from the ones that list things.
- B. A check inside each tool. There are 26 callable names today. Missing one is a leak, and nothing would show it.

## Part 1: read-only

**What is stored.** `api_tokens.access`: empty means full, `read` means read-only. Any other value is treated as
read-only. The code issued by the sign-in page carries the choice in its `scope`, a column `oauth_codes`
already had.

**What it can call.** `open_project`, `get_workspace_brief`, `get_now`, `list_projects`, `list_work`, `get_work`,
`search_notes`. This is one list in the code. Every other name is refused, including the five old names that still work
and any tool added later, until someone adds it to the list.

- `tools/list` returns only those 7, so the agent doesn't try the others.
- A refused call says: `This connection is read-only. Ask the person to connect with full access if you need to change something.`

**`open_project` must not write.** Today it can create a project, or put a repo's address on a project made by hand.
It also fills in missing `repo_key` values on older projects before it matches (`backfillRepoKeys`). With read-only access
it finds the same project, a hand-made one included, without saving anything. No match returns:
`No project for this repo yet, and this connection is read-only so it can't create one.`

Versolle still records when the connection was last used, and the agent's and computer's names. That is about the
connection, not the workspace, and Settings needs it.

**Its own instructions.** The normal ones say to claim work, save notes and leave a handoff, and new workspaces have a
rule saying the same. A read-only connection gets a short version: call `open_project` first, follow the rules and
notes, and skip any rule that asks you to write to Versolle.

**The git hook.** `POST /api/checkpoint` accepts the same tokens and records commits. It answers 403 for a read-only
token.

**Choosing it when signing in:**

```
Connect Claude Code to Versolle?
Your agent will work in Acme as Sam.

(•) Full access    Read and change projects, rules, notes and work
( ) Read only      Look at everything, change nothing

[ Cancel ]  [ Connect ]
```

**OAuth scopes.** We offer `mcp` and add `mcp:read`. An app that asks only for `mcp:read` can't be given more, so the
page shows read-only with no choice. Asking for `mcp`, for both, or for nothing shows the choice. The token reply names
the scope that was granted, on first sign-in and on every refresh.

**In Settings.** "Create token" gets the same choice, with full access selected. The token list shows a `Read only`
label.

## Part 2: chosen projects

**What is stored.** `api_tokens.project_ids`: empty means every project, otherwise a JSON list of project ids. The same
column goes on `oauth_codes`. A list that can't be read, or is empty (`[]`), means no projects, never all of them.

**What the check does** for a limited connection:

- `id`, `parentId` and `project` must belong to an allowed project. If not, the answer is the usual "not found", so it
  doesn't reveal that the item exists.
- Workspace-wide rules, notes and context can be read. Changing them, or creating new ones, is refused.
- `create_project` is refused.
- `get_now`, `list_projects`, `list_work` and `search_notes` only return allowed projects, plus workspace-wide notes in
  search. Counts such as `more` are taken after filtering.
- `open_project` in another repo creates nothing and says:
  `This connection only covers: app, shop. Ask the person to connect this repo.`
- The git hook only records commits for allowed projects.

It combines with read-only: an agent can be limited to one project and read-only there.

**Choosing it.** Under the access choice: "Every project" (selected) or "Only these", with a checkbox for each project.
The sign-in page has no scripts, on purpose, so for a person in several workspaces the checkboxes are grouped by
workspace. The server refuses a project that isn't in the chosen workspace.

**Using it next to a full connection.** Versolle is installed once for every repo on a computer, so replacing that with
a limited connection would break every other repo. The limited one has to be installed for its repo only:

- Claude Code stores one sign-in per server address, so signing in again would replace the full connection. For this
  case Settings gives a token command with `--scope local`, which applies to that repo and wins over the one for
  every repo.
- Codex reads `.codex/config.toml` inside a trusted repo. That file could be committed by mistake, so the command
  comes with a warning to keep it out of git.

Before part 2 is built, try both for real. The Claude Code order comes from a partial read of its docs, and the Codex
docs don't say which entry wins when both have the same name.

## Testing

Run against the real API, as `tests/mcp-workspace-tools.test.mts` does.

- **Every callable tool name, old ones included, against a read-only connection.** The test compares all tables except
  the connection's own row before and after. It walks the full list of names, so a new tool is covered without anyone
  remembering.
- **Every tool that takes an `id`, `parentId` or `project`, aimed at another project,** by id, slug and pasted link.
  Each must answer as if it doesn't exist.
- A refreshed token keeps its limits. A connection made before this change still has full access.
- An app that asks for `mcp:read` can't get full access by changing the form it posts.
- Read-only `open_project` creates and changes nothing, for a new repo and for a project made by hand.

## Constraints

- New columns go in three places: a numbered migration in `apps/web/drizzle/`, and `INIT_SQL` and `ADDED_COLUMNS` in
  `db/migrate.ts`. `ADDED_COLUMNS` has no entry for `oauth_codes` yet.
- If the code is rolled back to a version without this check, limited connections get full access again. Revoke them
  before rolling back.
- The docs page, the privacy page and the sign-in section need a line each, and the changed pages go to IndexNow.

## Order and size

1. **Part 1, read-only.** About one pull request. Useful by itself, mainly for reviewers and chat apps.
2. **Part 2, chosen projects.** About two: the check with its tests, then the choice on screen. Start it when someone
   needs it, or when you want separate client work in one workspace.

## Left to the builder

- Final wording on screen and in errors, within the examples above.
- Where the check lives, as long as there is one and it runs before any tool.
- How the token list shows a connection with several projects.
