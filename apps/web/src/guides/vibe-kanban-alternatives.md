Bloop, the company behind Vibe Kanban, [shut down on April 10, 2026](https://www.vibekanban.com/blog/shutdown). The app didn't go with it. The code is open source, local boards still work, and volunteers are still releasing it: [version 0.1.48](https://github.com/BloopAI/vibe-kanban/releases) came out on December 5, 2026. It fixes three critical security holes in the local app, so update before you decide anything else: `npx vibe-kanban@latest`.

So the first question is whether you need to move at all. If you only used it on your own computer, probably not yet. If you relied on the hosted, shared boards, those are gone.

We make Versolle, one of the options below. The others are described from their own repos, read on December 22, 2026, and grouped by the job they do.

## What the shutdown changed

| | Before | Now |
|---|---|---|
| Local workspaces | Yes | Yes |
| Hosted issues, comments, projects and organisations | Yes | Removed. You can host the cloud part yourself |
| Maintained by | Bloop | Volunteers, on [GitHub](https://github.com/BloopAI/vibe-kanban) |
| License | Apache 2.0 | Apache 2.0 |

**Staying is reasonable if** you work alone, like it, and will keep it updated. The holes fixed in December could let a crafted link or a previewed page reach the app on your computer.

**Move if** you need a shared board without running a server, or want a company or a larger team behind the tool. The project's own README says it's "sunsetting".

## Pick by what you used it for

Vibe Kanban did two jobs: it started agents in separate worktrees and showed you their changes, and it kept a board of issues. Few tools do both, so decide which one you'd miss.

| | Starts agents for you | Shows diffs to review | Board of work | Shared with teammates | Remembers between sessions |
|---|---|---|---|---|---|
| Vibe Kanban (community) | Yes | Yes | Yes | If you host it | Not its purpose |
| Cline Kanban | Yes | Yes | Yes | No, runs locally | Not its purpose |
| Claude Squad | Yes | Yes | No, a list in the terminal | No, runs locally | Not its purpose |
| Backlog.md | No | No | Yes | Through git | Tasks and decisions, as files |
| Versolle | No | No | Yes | Yes, hosted or self-hosted | Rules, notes and handoffs |

## To run agents side by side and review their work

**[Cline Kanban](https://github.com/cline/kanban)** is the closest match. `npx kanban` opens a local board where each card gets its own terminal and worktree, and finishing one card can start the next. It finds the command-line agents you already have. It's Apache 2.0, and calls itself a research preview: it uses experimental features such as skipping permission prompts, so try it on a repo you can afford to break. The latest release is from July 2026.

**[Claude Squad](https://github.com/smtg-ai/claude-squad)** does the same job in the terminal, for Claude Code, Codex, OpenCode and Amp. It suits you if you never cared for the board. AGPL-3.0, with its latest release in August 2026.

Claude Code also does part of this itself now. `claude agents` shows your background sessions on one screen, each in its own worktree. [Running multiple Claude Code agents](/guides/claude-code-multiple-agents) compares the built-in ways.

## To keep the board in your repo

**[Backlog.md](https://github.com/MrLesk/Backlog.md)** stores tasks, plans and decisions as Markdown files in git, with a board in the terminal and the browser. It has no server or account, is MIT licensed, and is under active development, with version 2.0.5 released on December 21, 2026. Teammates see the board by pulling the repo. Pick it if you want the plan reviewed and versioned beside the code. [Beads alternatives](/guides/beads-alternatives) compares it with other trackers that live in the repo.

## To share work across people, agents and computers

**[Versolle](/)** is ours. It covers the board, and adds what a session needs to carry on where another stopped:

- issues, tasks, ideas and features on one board, with statuses from Triage and Backlog to Released;
- one session per task. A second agent that asks for it is told who has it;
- a handoff on the task when a session stops, which the next agent gets, in Claude Code, Codex or another MCP client;
- rules, notes and project context that every agent reads at the start.

It doesn't start agents, create worktrees or show diffs. You run agents wherever you like, and they connect to the board. It's free to use alone, $19 a month or $199 a year for a team, and [free to self-host](/use-cases/self-hosted) on Cloudflare. There's no importer for Vibe Kanban's export. For a short list, paste it to your agent and ask it to create the tasks.

You can pair it with a runner: Cline Kanban or Claude Squad to start the agents, Versolle to hold what they share.

## Which one

- **You're happy with local Vibe Kanban:** stay, and keep it updated.
- **You want the same thing from someone else:** Cline Kanban.
- **You live in the terminal:** Claude Squad.
- **You want tasks reviewed in git:** Backlog.md.
- **Your work moves between people, agents or computers:** Versolle.

[Task management for Claude Code across sessions](/guides/claude-code-task-management) also covers GitHub Issues, Linear and the built-in task list.

## Questions

### Is Vibe Kanban dead?

The company is closed, and the hosted service with it. The open source app is still being released by volunteers, most recently on December 5, 2026.

### Can I still get my Vibe Kanban data?

Local boards are on your computer, and the app has an export. Bloop said hosted services would stay up for 30 days after April 10, 2026, so hosted boards that weren't exported by then are likely gone.

### Is there a free Vibe Kanban alternative?

Yes. Cline Kanban, Claude Squad and Backlog.md are all free and open source. Versolle is free to use alone or to self-host.
