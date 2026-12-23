Most advice about replacing Beads describes a version that no longer exists. Older posts complain about a background daemon and a SQLite file that falls out of step with git. Beads now stores its issues in [Dolt](https://github.com/dolthub/dolt), a database with its own version control, and runs without a separate server by default. So check whether your problem is still there before you move.

If it is, or if you never wanted a database in your repo, there are good alternatives. We make Versolle, one of them. They're grouped by where they keep the work, and every fact comes from each tool's own docs or repo, read on December 23, 2026.

## What Beads does well

[Beads](https://github.com/gastownhall/beads) (`bd`) is an issue tracker made for coding agents. It's free, MIT licensed and active: version 1.4.2 came out on December 21, 2026. Three things are hard to replace:

- **Dependencies.** `bd ready` lists only the tasks that nothing is blocking, so an agent can always find the next one.
- **Claims.** `bd update <id> --claim` gives a task to one agent in a single step.
- **Memory.** `bd remember` saves a fact, and `bd prime` gives it to later sessions.

If your agents work through long chains of dependent tasks, stay with Beads.

## Reasons people leave

- **It's one more system to run.** Upgrading to 1.4.0 changes the database [one way](https://beads.gascity.com/getting-started/upgrading). You back up first, and on a shared remote only one copy may migrate and push.
- **Sync is a separate step.** Issues move between computers with `bd dolt push` and `bd dolt pull`, not with your normal git push.
- **By default, one process writes at a time.** Several at once needs server mode.
- **There's no board built in.** People who don't live in the terminal need one of the [community interfaces](https://github.com/gastownhall/beads/blob/main/docs/community-tools.md).

## The alternatives at a glance

Every tool here can record that one task depends on another, except Versolle, which only has parent items.

| | Where tasks live | Two agents, one task | Board for people | Other computers |
|---|---|---|---|---|
| Beads | Dolt database | One claim wins | Community tools | `bd dolt push` and `pull` |
| Claude Code tasks | `~/.claude/tasks/` | Claims in agent teams | No | No |
| Backlog.md | Markdown in the repo | Asks before a takeover | Terminal and browser | Through git |
| ticket | Markdown in the repo | An assignee, no claims | No | Through git |
| beads_rust | SQLite, exported to JSONL | One claim wins, if you turn it on | No | Through git |
| GitHub Issues or Linear | Their servers | Assignees are people | Yes | Yes |
| Versolle | Hosted, or your own Cloudflare account | One claim wins | Yes, in the browser | Yes |

## Already installed: Claude Code's own tasks

This is the usual first suggestion, with a catch that most posts miss. Claude Code gives the task tools by default only to [Opus 4.7, Sonnet 4.6, Haiku 4.5 and earlier models](https://code.claude.com/docs/en/tools-reference#task-tool-availability). On a newer model, the list in a normal session stays empty until you turn it on. To do that and keep one list between sessions:

```bash
CLAUDE_CODE_ENABLE_TODO_TOOLS=1 CLAUDE_CODE_TASK_LIST_ID=my-project claude
```

In PowerShell, set both variables first:

```powershell
$env:CLAUDE_CODE_ENABLE_TODO_TOOLS = "1"
$env:CLAUDE_CODE_TASK_LIST_ID = "my-project"
claude
```

Good for the steps inside one job. The list stays on one computer, and Codex can't see it.

## In your repo, as files you can read

**[Backlog.md](https://github.com/MrLesk/Backlog.md)** is the one to try first if you want people to follow along. Tasks, plans and decisions are Markdown files, with a board in the terminal and the browser and a view of what's ready to start. If someone already has a task, an agent has to confirm before taking it over. That check works inside one copy of the repo: two clones don't know about each other until they sync. MIT licensed, with version 2.0.5 released on December 21, 2026.

**[ticket](https://github.com/wedow/ticket)** (`tk`) was written to replace Beads. It's a single bash script that keeps Markdown files in `.tickets/`, with dependencies and a `ready` list. `tk migrate-beads` imports your issues from Beads. The last release was in February 2026, though the code has changed since. On Windows it needs a bash shell.

**[Beans](https://github.com/hmans/beans)** has a similar design and is often recommended. Its repo hasn't changed since April 2026, and its README warns that the file format may still change, so we'd choose one of the two above.

## Classic Beads, without Dolt

**[beads_rust](https://github.com/Dicklesworthstone/beads_rust)** (`br`) keeps the earlier design: SQLite on your computer, and a JSONL file you commit to git. The commands will feel familiar. It never commits or pushes by itself. Choose it if you liked Beads before it moved to Dolt.

## In the tracker your team already uses

GitHub and Linear both run official MCP servers, so an agent can read and update the issues your team already plans with. Beads can also [sync with GitHub Issues](https://github.com/gastownhall/beads#-github-issues-sync). It writes in both directions by default, so preview it first with `bd github sync --dry-run`.

Trackers assign work to people. They don't stop two sessions of yours from starting the same issue, and they only know where a session stopped if the agent leaves a comment.

## Shared between agents, computers and people

**[Versolle](/)** is ours. It keeps the board outside the repo, so there's nothing to commit, merge or migrate, and every computer sees the same state right away.

- An agent **claims** a task before changing code. Another session that tries is refused and told who has it.
- It leaves a **handoff** when it stops: what's done, what remains and the next action. That's the part a list of open issues doesn't record.
- Every session starts with the project's **rules, notes and open work**, in Claude Code, Codex or another MCP client.
- People get the same board in the browser, with work that's **waiting on them** marked as blocked.

What it doesn't do: track dependencies between tasks or tell an agent what's ready next. It has no command-line tool, it needs a connection, and there's no Beads importer. For a short list, ask your agent to read `bd list` and create the open items.

It's free to use alone and [free to self-host](/use-cases/self-hosted). Teams pay $19 a month or $199 a year for the workspace ([pricing](/pricing)).

## Which one to choose

- **Long chains of dependent tasks:** stay with Beads.
- **You liked the older Beads:** beads_rust.
- **You want tasks reviewed in pull requests, and a board:** Backlog.md.
- **You want the smallest tool that works:** ticket.
- **One agent and one sitting:** Claude Code's own tasks.
- **Work moves between agents, computers or people:** Versolle.

[Task management for Claude Code across sessions](/guides/claude-code-task-management) compares the wider field, and [running multiple Claude Code agents](/guides/claude-code-multiple-agents) covers keeping their edits apart.

## Questions

### Is Beads still maintained?

Yes. Version 1.4.2 was released on December 21, 2026. The project moved from Steve Yegge's account to the `gastownhall` organisation on GitHub, so older links redirect.

### Does Claude Code have Beads built in?

No. Claude Code has its own task list, with dependencies. Newer models don't get it by default; set `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` to turn it on.

### Beads or Backlog.md?

Beads if agents do most of the planning and dependencies matter. Backlog.md if people review the tasks, because everything is a Markdown file with a board on top.

### How do I move my issues out of Beads?

Run `bd export -o .beads/issues.jsonl` to write them to a file. For ticket, `tk migrate-beads` reads that exact path and needs `jq` installed. For other tools, give the file to your agent and ask it to recreate the open issues. Facts saved with `bd remember` are left out unless you add `--include-memories`.
