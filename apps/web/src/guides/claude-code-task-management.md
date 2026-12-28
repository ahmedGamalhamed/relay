Claude Code keeps a task list while it works, and it can now keep that list between sessions. For anything bigger than one sitting, though, you need to know more than the next step. What's in progress, who has it, what's blocked on you, and what's done but not shipped. This guide compares the ways to track that across sessions, agents and computers.

We make Versolle, one of the options below. The others are described from their own docs, read on December 21, 2026; they're grouped by how far they reach, not ranked.

## Claude Code's built-in task list

Claude Code's task list ([docs](https://code.claude.com/docs/en/interactive-mode#task-list)) is the plan Claude writes for the current job. `Ctrl+T` shows or hides it. Tasks survive compaction, and starting Claude Code with `CLAUDE_CODE_TASK_LIST_ID=my-project claude` keeps a named list in `~/.claude/tasks/`, which several sessions can share.

Two caveats from the [tools reference](https://code.claude.com/docs/en/tools-reference#task-tool-availability): the task tools are on by default only for some models, and newer models need `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`. And the list lives on one computer and belongs to Claude Code: Codex can't see it.

Use it for the steps inside one piece of work. It isn't built to be the backlog.

## The options for tracking work across sessions

| | Where tasks live | Agents that can use it | Who's working on what | Where the last session stopped |
|---|---|---|---|---|
| Claude Code task list | `~/.claude/tasks/` on one computer | Claude Code | No | No |
| A TODO.md in the repo | The repo | Any agent that reads files | Only if you write it | Only if you write it |
| GitHub Issues or Linear, over MCP | GitHub or Linear | Any MCP client | Assignees are people | In comments, if the agent writes them |
| Task Master | A tasks file in the repo | Claude Code, Codex and others | No | No |
| Versolle | Hosted or self-hosted workspace | Any MCP client | Yes: one session per task | Yes: a handoff on every task |

## A TODO.md in the repo

The simplest shared list: a Markdown checklist that every agent reads and updates. It costs nothing, and Claude Code and Codex both handle it well. It goes wrong when two sessions edit it at once, when branches disagree about it, and when nobody remembers to tick things off. Keep it for small solo projects.

## Your issue tracker, over MCP

If the team already plans in GitHub or Linear, agents can work there too. GitHub runs an official MCP server at `https://api.githubcopilot.com/mcp/` ([repo](https://github.com/github/github-mcp-server)), and Linear runs one at `https://mcp.linear.app/mcp` ([docs](https://linear.app/docs/mcp)). Both work with Claude Code and Codex, signed in with OAuth or a token.

This keeps one backlog for people and agents. Trackers are built around people, though: nothing stops two agent sessions picking up the same issue, and where a session stopped is only recorded if the agent writes a comment. The agent also has to fetch your project's rules from somewhere else.

## Task Master

[Task Master](https://github.com/eyaltoledano/claude-task-master) turns a product spec into a list of tasks with dependencies, which the agent works through over MCP. It supports Claude Code and Codex. It's licensed MIT with the Commons Clause, and at the time of writing it hasn't had a release since spring 2026. Good for breaking a new project into steps; it doesn't track sessions or handoffs. [Beads and its alternatives](/guides/beads-alternatives) covers the trackers built around dependencies between tasks.

## Versolle

[Versolle](/) is ours. It's a board built for agents as well as people. Issues, tasks, ideas and features move through Triage, Backlog, Next, Active, Blocked, Built and Released, and each card shows who has it. You can rename those columns or add your own, and point an agent at a ticket by its number, such as ENG-42. Through its MCP server, every session:

1. calls `open_project` with the repo's git remote, and gets that repo's rules, notes, open work and latest handoff;
2. **claims** a task before changing code (or creates one for what you asked, then claims it). While a session holds a task, a second session is refused and told who has it;
3. **blocks** the task when it needs you ("add the live payment keys in the dashboard"), so it shows on the board as waiting on a person;
4. **leaves a handoff** before stopping, with what's done, what remains and the next action, and marks the task **built** when the code exists but isn't released.

The next session, in Claude Code or Codex and on any computer, claims the task and starts from that handoff. If a session dies without one, the optional git hook has already recorded its commits, and the next agent can take over from the last one ([how to recover a lost Claude Code session](/guides/recover-lost-claude-code-session)).

Versolle also shows your repo's branches, pull requests and issues when you sign in with GitHub. It doesn't replace GitHub Issues or Linear for a team that plans there. Its strength is the hour-to-hour state of agent sessions. Free to use alone or to self-host; teams pay $19 a month or $199 a year per workspace ([pricing](/pricing)).

## How to choose

- **One sitting, one agent:** the built-in task list is enough.
- **A small solo project in one repo:** a TODO.md, plus a handoff when you stop ([how to write a Claude Code handoff](/guides/claude-code-handoff)).
- **Your team already lives in GitHub or Linear:** connect agents to it over MCP, and ask them to comment where they stopped.
- **Several agent sessions a day, across Claude Code and Codex or several computers:** Versolle, because claims and handoffs are what keep them from colliding or starting over. See [how to use Claude Code and Codex together](/guides/claude-code-and-codex).

## Questions

### Does Claude Code keep its task list between sessions?

It can. Start it with `CLAUDE_CODE_TASK_LIST_ID=<name>` and the list is saved under that name in `~/.claude/tasks/`, where other sessions using the same name share it. The list stays on that computer.

### Can Claude Code use Linear or GitHub Issues?

Yes. Add Linear's or GitHub's MCP server with `claude mcp add`, and Claude Code can read, create and update issues.

### How do I stop two agents working on the same task?

Use a tracker that lets a session claim a task and refuses a second claim, like Versolle. With files or issue trackers, you have to assign work by hand.
