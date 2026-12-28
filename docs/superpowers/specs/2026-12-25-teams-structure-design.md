# Teams, repos and projects: who owns a ticket

Date: 2026-12-25
Status: approved by Ahmed, 2026-12-25
Work item: wrk_0f535ed0-9b2e-41f2-91b4-e28b674e03d5

Builds on the agent plugin (PR 46, branch `agent-plugin-design`). Code facts below were read on that branch.

## Why

Ahmed wants Versolle to offer what Linear offers at a lower price per person, free up to 5 people, with our agent
features as an extra plan per person (2026-12-25). Linear's cycles, triage, ticket numbers, milestones and importer all
rest on one structure: a team owns tickets, and a project is a piece of work with an end.

Versolle has a different one. A project is a code repo, every ticket must belong to one, and there are no teams. So a
design or marketing ticket has no place, one team with three repos has three boards, and a Linear import has nothing
to map to. Nothing else on the list can be built properly until this is settled.

Every ticket has to move to the new structure, so the sooner this changes, the less there is to move.

## Words

| Word | Meaning | Today |
|---|---|---|
| **Team** | People who share a board. Owns tickets, their numbers and the board's columns | Doesn't exist |
| **Repo** | A codebase. Owns notes, rules, context, agent sessions, merge and proof settings | Called "project" |
| **Project** | A piece of work with a goal and maybe an end date, such as "Launch v2" | Doesn't exist |
| **Ticket** | A work item. Always has a team. May have a repo and a project | Always has a repo |
| **Column** | A named step on a team's board | 7 fixed statuses |
| **Status** | The fixed meaning behind a column. Agents, merges and proof only look at this | The same 7 words |

## Goals

1. Every ticket belongs to one team and has a short number, such as ENG-42, that works in links, search and agent tools.
2. A ticket can exist without a repo.
3. A team can name, add, order and hide its columns without breaking agents, merge tracking or proof.
4. Projects group tickets from any team, with a goal, a status, dates, a lead and milestones.
5. A workspace with one team never has to think about teams.
6. Connected agents and installed plugins keep finding their repo, notes, rules and handoffs with no action by anyone.
7. No existing ticket, note, handoff or link is lost.

## Non-goals

Each of these gets its own design on top of this one:

- **The board:** ordering, dragging by touch, opening a card in place. It is next.
- **Cycles.** Reserved: a cycle belongs to one team, and a ticket is in at most one cycle, of its own team.
- **Importers.** This structure only has to fit them (see "Does Linear fit?").
- **Other ticket fields** (labels, estimates, due dates), saved views, My issues, the editor, and setting an assignee over MCP.
- **Private teams, guests and admin roles.** Everyone in a workspace sees and edits every team's tickets.
- **Prices and billing.** The number of teams isn't limited on any plan. That is a proposal: Linear's free plan stops at 2.
- **Rules or notes that belong to a team or a project.** They stay with a repo or the workspace.
- **A new marketing message.** Pages change only where they would become wrong.

## Anti-goals: what makes this a failure even if it works

- **A solo developer sees more to learn.** With one team, the word "team" appears only in Settings.
- **An agent files work in the wrong place without anyone noticing,** or stops finding its notes after the change.
- **An agent escapes proof** by taking a ticket out of a repo that requires it.
- **Two tickets get the same number,** or a number starts to mean another ticket.
- **"Project" means two things at once** on a screen or in a tool's description.
- **More requests that read every ticket.** Free plans are only affordable if reads stay small.

## Constraints

- **There is no separate migration step.** `ensureSchema` brings the database up to date on a Worker's first request, for
  hosted and self-hosted copies. The SQL files in `apps/web/drizzle` can also be run by hand. During a deploy the old and new Worker can run side by side on the same database.
- **`work_items.project_id` is NOT NULL,** and SQLite can only loosen that by rebuilding the table.
- **Installed plugins can be older than the server.** They send a repo address or a repo's slug to `/api/agent/start` and
  `/api/agent/report`, and read `project` in the reply. Those names stay.
- **Three places write a status today:** `setStatus` in `work-status.ts`, which also judges proof, `openSession` in `handoff.ts`
  when a ticket is claimed, and `createWorkItem`. All three have to keep the column in step.
- **The proof code expects every ticket to have a repo row** (`judge` and `decide` in `work-status.ts`). It has to handle none.
- **Installed plugins send their proof check only for a `wrk_…` id and the literal words `built` or `released`.**
- Deploys happen only by merging to `main`. Building starts after PR 46 is merged.
- Anthropic must be told about the tool changes (Connectors Directory).

## Approaches

- **A. Teams own tickets, repos become a link (picked by Ahmed, 2026-12-25).** Matches Linear, takes imports as they are, and
  allows tickets without code. It is the most work, and "project" changes meaning.
- **B. Every current project becomes a team.** Least work, but a team with three repos gets three boards and three sets
  of numbers.
- **C. Repos keep owning tickets, with no teams.** Simplest, but can't match Linear for more than one team, and
  changing later means moving everyone's tickets.

## The design

Ahmed picked A and saw these parts of it: one starting team that stays hidden, custom columns over fixed types, agents
finding their repo as before, a claimed ticket getting its repo, and existing tickets moving into one team. **Every other
detail below is my call,** open to correction.

### What it looks like

```text
One team                          Two or more teams

Acme                              Acme
  Home · Needs you · In flight      Home · Needs you · In flight
  Notifications                     Notifications
  Tickets                           Engineering
    Triage 3                          Triage 3
    Board                             Board
  Projects                          Design
    Launch v2                         Board
  Repos                             Projects
    app                             Repos
    api                               app
                                      api
```

Topics, workspace context, Connect and Settings stay where they are.

### Teams

- **Fields:** name, key, whether Triage is on, order.
- **Key:** 1 to 7 letters or digits, starting with a letter, stored in capitals. Unique in the workspace, former keys included.
  Suggested from the name's first three letters, with a digit added if that is taken.
- **The first team** is made with the workspace and named after it. If no key can be made from the name, it is `TEAM`.
- **Members:** a team has a list of people. It decides what is in your sidebar and which team a new ticket starts in. It
  never limits access. New workspace members join the first team. Anyone can join or leave any team. Someone in no
  team sees all of them in the sidebar.
- **Who can do what:** any member can create a team and edit its settings and columns, as with projects today. Only an
  owner can delete one, after choosing the team its tickets move to. The last team can't be deleted.
- People manage teams in the app. Agents can list teams but not create or change them.

### Ticket numbers

- A number is the team's key and the next number in that team: `ENG-42`. It is given in the same transaction that
  creates the ticket, a unique index guards it, and it is never reused.
- **Moving a ticket to another team** gives it a new number. The old one keeps leading to it.
- **Changing a team's key** changes how its tickets show. Numbers with the old key keep working.
- `wrk_…` ids stay the real ids. `/app/work/wrk_…` and `/app/work/ENG-42` open the same ticket, and the app links with
  the number. Every tool that takes a ticket id also takes a number, in any letter case. Search finds a ticket by it.

### Columns and statuses

One status is added, `backlog`, because Linear and most teams keep "not now" apart from "next". There are eight:

| Status | First column's name | Same as in Linear |
|---|---|---|
| `inbox` | Triage | Triage |
| `backlog` | Backlog | Backlog |
| `next` | Next | Unstarted |
| `active` | Active | Started |
| `blocked` | Blocked | Started |
| `built` | Built | Started |
| `released` | Released | Completed |
| `dropped` | Dropped | Canceled |

- A column has a team, a name, a status, an order and a hidden flag. Several columns can share a status: "In review" and "In QA" can
  both be `built`. Columns are ordered by status first, then by the team's own order within a status.
- **Every status keeps at least one column in every team,** so an agent or a merge always has somewhere to put a ticket. A team
  that doesn't want one hides it. Tickets in hidden columns are never lost: the board shows how many there are, and opens them.
- **A column's status can't change once it exists.** Deleting a column moves its tickets to another column of the same status.
- **A ticket stores both** its status and its column, and they always agree. Giving a ticket a status puts it in the team's first
  column of that status, unless it is already in one. Moving between two columns of the same status changes only the column: no
  new proof verdict and no effect on merges.
- Column names are unique in a team, and can't be another status's word: a `next` column can't be called "Active".
- **Triage** can be turned off for a team. Its tickets then move to Backlog, and anything sent to `inbox` goes to Backlog.
- **Where a new ticket starts:** a person's goes to Backlog, or to the column they add it from. An agent's goes to Triage unless it
  says otherwise, and its follow-ups always do. So Triage holds what a person hasn't looked at. Today's "Save to inbox" button
  becomes "Save to Backlog", with the team's other columns to choose from, and then shows the new ticket's number as a link.
- **Backlog is counted, not listed,** on Home, in `get_now`, in `open_project` and in the plugin's brief, as Triage is in the last two.
  Home's count opens the board.
- **Making a team asks one thing:** does it ship code? If not, Blocked and Built start hidden, and Released is called "Done".

A list with tickets from several teams, such as a repo's or a project's board, groups by the eight statuses instead of columns.

### Repos

Everything a project does today, under its right name: GitHub address, notes, rules, context, sessions, merge and proof
settings, GitHub tab. New: **a repo has a team**, where its new tickets go. It starts as the only team of whoever creates the repo,
or the workspace's first team when they have several or none. Changing it moves no tickets.

- A ticket has at most one repo. Work across two repos is two tickets under a parent.
- **A new ticket's repo** is the one it names, or else the repo of the ticket it follows, then of its parent. Otherwise it has none,
  and the reply to an agent says so. The check for duplicate follow-ups compares tickets with the same repo, or with the same team
  when there is none.
- Any member can set, change or clear a ticket's repo. **An agent can set one only when there is none.**
- **Proof can't be avoided by leaving the repo out.** If any repo in the workspace requires proof, an agent can't set a ticket with no repo
  to built or released. The refusal says to claim it with its repo, or to ask a person to mark it. Where no repo requires proof,
  nothing is refused.
- A ticket without a repo has no merge tracking and no required checks. Its verdict is otherwise judged as today.
- **When a ticket's repo changes, what was known about the old repo stops counting:** the proof verdict and the recorded merge are
  cleared, and the status stays. Branches, commits and checks count only if the session or run they came from was in the ticket's
  current repo. So a branch of the same name in the new repo can't move the ticket. Handoffs stay readable.
- Its page moves to `/app/repos/<slug>`. It keeps a board and list of its tickets from every team.

### Projects

- **Fields:** name, slug, description, status (planned, active, paused, done, canceled), lead, start date, target date, teams, and
  milestones (name, target date, order). Only the name is required.
- A ticket is in at most one project, and at most one of that project's milestones. Leaving the project clears the milestone.
- Adding a ticket from a team the project doesn't list adds the team.
- **Progress** is released tickets out of all that weren't dropped, with built ones shown apart. It is counted in the database.
- Closing a project changes no tickets. Removing one takes its tickets out of it, keeps them, and can be undone.
- Its page shows the description, progress by milestone, its repos (worked out from its tickets) and its tickets.
- **Repo and project slugs share one set of names** in a workspace. So an old link or an old call with a slug can only mean one thing.
  `/app/projects/<slug>` opens the project, or redirects when the slug is a repo's.

### What agents get

**One rule decides a new ticket's team,** and the reply always names the team and number, so a wrong guess shows at once:

1. The `team` it names.
2. The team of the ticket it follows, then of its parent.
3. Its repo's team.
4. The workspace's only team.
5. Otherwise an error that lists the teams.

| Tool | Change |
|---|---|
| `open_project` | Same name and inputs, and still finds or creates by git remote. It opens a repo. Its reply adds the repo's team, and how many open tickets of that team have no repo |
| `list_projects` | Returns two lists: `projects` (goal, status, dates, milestones) and `repos` (what it returns today, plus the team). So an agent that knew the old tool still finds its repos |
| `create_project`, `update_project` | Now about projects |
| `update_repo` | New. What `update_project` does today, plus the repo's team |
| `list_teams` | New. Name, key and columns |
| `create_work` | Takes `team`, `repo`, `project`, `milestone`. Only type and title are required |
| `update_work` | Also takes those four, and `column`, the name of one of the team's columns. `status` stays one of the eight words |
| `list_work` | Also filters by `team` and `repo` |
| `claim_work` | Takes `repo`. A ticket without one gets it. The reply adds the project's name and goal |
| Notes, context and rules tools | `repo` replaces `project`, and scope `repo` replaces scope `project` |

- **Old calls keep working.** Where a tool used to take a repo's slug in `project`, it still does. Scope `project` is read as `repo`.
  `update_project` with a repo's slug updates the repo, and `create_project` with a `repoUrl` creates a repo.
- **One old call changes meaning on purpose:** `create_project` without a `repoUrl` now makes a project. Its reply says so, and says to
  call `open_project` with a folder and `create: true` for a codebase without a remote. The server's instructions already say that.
- **Finishing a ticket always takes the literal status.** A `column` that means built or released needs `status` too, or the call fails
  and says what to add. Otherwise the plugin wouldn't notice that the ticket is being finished.
- **Replies give both the `wrk_…` id and the number,** and the start message for an agent keeps the `wrk_…` link. The next plugin version
  also recognises numbers. Until then, a finish by number that is refused for missing proof names the `wrk_…` id to use instead.
- A call that needs a repo and gets a project's slug fails, and names that project's repos.
- `create_project` must not return `repoUrl` for a real project. The plugin takes a reply with one for a folder's repo.
- With the plugin, a claim links the ticket to the repo its session is in, without being asked.
- Replies show `status` as today. They add `column` only when its name differs from the status's first name.
- Descriptions say "repo" for a codebase and "project" for a goal, everywhere, including the server's instructions.

### Existing data

For each workspace, on the first request after the deploy:

1. One team is made, named after the workspace, with everyone in it, Triage on, and the eight columns.
2. Every ticket joins it, keeps its repo and status, and gets a number in the order it was created.
3. Every current project becomes a repo of that team. The list of projects starts empty.

How it is stored:

- **The `projects` table and the `project_id` columns keep their names in the database.** With no migration step and two Workers
  running at once, a rename could fail requests or lose writes. The code calls them repos, and a comment in `schema.ts` says why. Real
  projects get their own table, and ids with their own prefix.
- `work_items` is rebuilt once so `project_id` can be empty, in one transaction, and only while the column is still NOT NULL. That
  is safe to run twice, and the old Worker can use the result. The matching SQL file must be just as safe on a database that is
  already up to date.
- Filling in teams, columns and numbers can also run twice. It covers tickets that an old Worker adds during the deploy.
- Revisions already use the entity type `project` for repos, so real projects use another word there.

A copy of production is upgraded and checked before the merge, and a backup bookmark of the live database is noted (D1 Time Travel).

### Does Linear fit?

| Linear | Versolle |
|---|---|
| Team, with its key | Team. Numbers can be kept, since `ENG-42` is the team's key and a number |
| Workflow status | Column. Started becomes `active`, Completed `released`, Canceled and Duplicate `dropped` |
| Project, milestone | Project, milestone. A project in several teams stays one project |
| Sub-issue | Ticket with a parent, also across teams |
| Cycle | A team's cycle, once cycles are built |

### Public pages

The docs page, its tool table, the README and any guide or use case that calls a repo a "project" in Versolle change in the release that
changes the word in the app. Claims about replacing Linear stay out until the features exist.

## How to tell it worked

- After the upgrade, counts of tickets, notes, handoffs, comments and sessions are the same as before, and every ticket has a team,
  a column that agrees with its status, and a number.
- An agent and a plugin from before the change open the same repo, get the same notes and rules, and can claim, hand off and
  mark built with a `wrk_…` id.
- Claiming, creating, handing off, merging and dragging all leave a ticket's column and status in agreement.
- Many tickets created at the same moment in one team all get different numbers.
- With one team, no screen outside Settings says "team".
- A ticket with no repo can go from Backlog to Released in the app and over MCP.
- An agent can't clear or change the repo of a ticket, and a person can.
- In a workspace where a repo requires proof, an agent can't finish a ticket that has no repo.
- After a person moves a built ticket to another repo, neither its old verdict nor a branch of the same name releases it.
- A merge moves a ticket correctly in a team that renamed, added and hid columns.
- Opening a team, a repo, Home or `get_now` doesn't read released or dropped tickets it doesn't show.

## Left to the builder

- Table and column names, indexes, and how former keys and numbers are stored.
- The order of the releases. Each one must work on its own, and no release may use "project" for both things on screen.
- Until the board has its own design, the current board moves to the team page as it is, showing the team's columns.
- The look of the settings, project and repo pages, within the existing design system.
- Wording of errors and tool descriptions, within the rule on "repo" and "project" above.
