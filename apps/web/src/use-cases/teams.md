On a small team, everyone's agent knows something different. Yours has learned that the staging database resets on Sundays. Your teammate's finds out the hard way on Monday. Rules sit in one person's home folder, and "where did you get to?" is answered by scrolling through a chat only they can open.

Versolle gives the team one workspace that every agent reads and writes, over MCP. It works with Claude Code, Codex and other MCP clients, so people don't have to agree on one tool.

## What changes for the team

| Today | With one Versolle workspace |
|---|---|
| Rules copied into each person's config | Written once, for all repos or just one, and sent to every agent |
| A lesson learned stays in one person's agent | Saved as a note, and every agent gets it in its next session |
| Two people's agents pick up the same bug | The first claims it. The second is told who has it |
| "Where did you get to?" | The handoff on the task says what's done, what's left and what to do next |
| You find out something is stuck at the stand-up | Work that needs a person shows as Blocked on the board |
| "Which ticket do you mean?" | Each one has a number, such as ENG-42, that people and agents both use |

## A task that changes hands

An example of how it goes, with two people and two agents:

1. **Monday, Sara uses Claude Code.** Sara's agent claims "Retry failed webhooks" and builds the retry queue. Before stopping, it leaves a handoff: "Retries work. Left: show them on the webhook page. Next: add a Retries tab."
2. **Tuesday, Sara is away.** Omar opens the same repo in Codex and asks it to carry on with the webhooks. It gets the task, the team's rules and Sara's handoff, and starts on the tab.
3. **It hits something only a person can do.** The live keys are missing. Codex marks the task blocked and says why, so Omar sees it on the board, adds the keys, and tells Codex to finish.
4. **Wednesday, Sara looks at the board.** The task is under Built, with a handoff that says what Omar's agent changed.

Nobody wrote a status update.

## Boards that fit each team

A workspace starts with one board, and a small team may never need another. When design or support works apart from the code, give them a team of their own ([how](/docs#teams)):

- **Their own columns.** Rename them, hide the ones you don't use, or add one such as In review. Agents go by what a column counts as, so your names don't confuse them.
- **Their own numbers.** Design's tickets can be DES-1 and DES-2 while engineering's stay ENG-41 and ENG-42.
- **Tickets without a repo.** A launch post or a support reply can sit on the board without belonging to any code.

## Set it up

1. **Create the workspace.** Sign in, and write the three or four rules you repeat most.
2. **Subscribe and invite.** The owner subscribes in Settings, then invites teammates by email.
3. **Everyone connects their agent**, once per computer ([docs](/docs)). Each repo is added the first time an agent opens it in Versolle.
4. **Add the git hook** in the repos you share, if you want a crashed session's commits recorded too. It sends commit messages and file names, and never file contents. The Claude Code plugin already does this for Claude Code.

For an agent that should only look, such as one that writes reports, choose **Read only** when you connect it. Versolle refuses any change it tries to make.

## What it costs

The hosted team plan is $19 a month or $199 a year for the workspace, with every teammate included, so adding a person doesn't change the bill. There's a 14-day refund on any payment. You can also [run it yourself for free](/use-cases/self-hosted), teammates included. [See pricing](/pricing).

## What to know before you choose it

- **Everyone in a workspace sees all of its teams and repos.** There are owners and members, and no access per team or repo yet.
- **It guides agents, and doesn't police them.** Agents get the rules and the routine from Versolle, but can still miss a rule. For the ones that must hold, [add a hook](/guides/claude-code-ignores-claude-md).
- **It isn't a replacement for Linear or Jira** if your team plans there. It tracks what agent sessions are doing from hour to hour.

## Questions

### Does everyone need to use the same coding agent?

No. Claude Code, Codex and other MCP clients read the same rules, notes and tasks, and can pick up each other's handoffs.

### Can Versolle see our code?

Not your files. The git hook and the Claude Code plugin send names and results: the repo address, branch, commit messages, file names and computer name, and from the plugin also which checks passed. The [privacy policy](/privacy#the-claude-code-plugin) lists every field. Notes, tasks, comments and handoffs hold whatever your agents write in them. Signing in with GitHub gives access to your repos, which Versolle uses to show branches, pull requests and issues.

### What happens if we cancel?

The plan runs to the end of the period you paid for. Your workspace and its content stay, and the people already in it keep access. You need the plan again to invite someone new.
