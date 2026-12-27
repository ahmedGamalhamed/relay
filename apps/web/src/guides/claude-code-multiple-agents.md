Claude Code can run several agents on one repo at the same time. Keeping their file edits apart is solved: git worktrees do it, and Claude Code creates them for you. The harder part is keeping the agents from doing the same job twice.

One person who runs more than 20 sessions at a time [reported](https://amitkoth.com/many-claude-sessions-duplicate-work/) that six of eight pieces of one job were built twice, and both copies were merged. This guide covers which built-in way to use, how to isolate the edits, and how to stop the duplicates.

## Choose how to run them

| Way | What it is | Use it when |
|---|---|---|
| Subagents | Helpers inside one session that report back to it | A side task would fill your conversation with search results or logs |
| Agent view (`claude agents`) | One screen for sessions running in the background | You have separate tasks to hand off and check on later |
| Several terminals with `--worktree` | Full sessions you steer yourself | You want to work closely with each one |
| Agent teams | A lead session that splits work between teammates | One project needs pieces that talk to each other. Experimental, off by default |
| Projects | Threads that run in the cloud | Work should go on while your computer is off. In beta |

All of these run Claude sessions only. Source: Anthropic's [guide to running agents in parallel](https://code.claude.com/docs/en/agents), read December 22, 2026. Every extra agent uses your plan's allowance, so three agents reach a [usage limit](/guides/claude-code-usage-limit) about three times as fast.

## Keep their edits apart with worktrees

A worktree is a second checkout of the same repo, on its own branch. Start each session in one:

```bash
claude --worktree export-csv
claude --worktree fix-webhooks
```

Each gets a folder under `.claude/worktrees/` and a branch such as `worktree-export-csv`. Sessions you start from agent view move into a worktree by themselves before they edit. Agent team members don't, so give each a different set of files.

Three things to set up first ([worktree docs](https://code.claude.com/docs/en/worktrees)):

- Add `.claude/worktrees/` to `.gitignore`.
- List files like `.env` in `.worktreeinclude`, so new worktrees get a copy. Git doesn't bring ignored files across.
- Have each session install dependencies. A worktree starts as a fresh checkout.

Worktrees delay conflicts until you merge. Two agents that both rewrite `billing.ts` never see each other's change until then. Splitting work by area of the code prevents more trouble than any tool.

## Stop two agents doing the same job

Duplicate work happens when each agent decides what to do next without knowing what the others have started. Three ways to deal with that:

1. **Give out the work yourself.** One task per session, named in the prompt, with the files it may touch. This is enough for two or three agents.
2. **Let sessions message each other.** Claude Code sessions can send each other findings, such as "the schema changed" ([docs](https://code.claude.com/docs/en/cross-session-messaging)). It's good for warnings. It doesn't stop two sessions picking the same task at the same moment, and it only reaches Claude Code sessions.
3. **Make agents claim a task before starting.** The first claim wins and the second is refused. A shared TODO file can't do this reliably, because two agents can both read "not started" before either writes "mine".

## Claiming tasks across Claude Code and Codex

[Versolle](/) is a board where agents claim work over MCP. It works for Claude Code, Codex and other MCP clients together, on any of your computers:

- each session gets the project's open work when it starts, and can see what's already in progress and on which computer;
- it claims a task before changing code. A second agent asking for that task is refused, and told who has it;
- when it stops, it leaves a handoff, and the task can be claimed again;
- a task that needs you moves to Blocked, so you can see at a glance which agent is waiting.

Two limits to know about. A claim covers a task, so two different tasks can still touch the same file: keep using worktrees. And agents follow the routine because the server asks them to, so an agent that never claims anything isn't stopped from editing.

Using it alone is free, and you [connect an agent](/docs) once per computer. If you run agents with other people, see [Versolle for teams](/use-cases/teams).

## A setup that works for three agents

1. Write the tasks first, each about one area of the code and small enough for one pull request.
2. Start one session per task, each in its own worktree.
3. Have each claim its task and run the tests before it stops. [A Stop hook](/guides/claude-code-verify-work) makes that automatic.
4. Merge one branch at a time, and rebase the others after each merge.
5. Stop adding agents when you're the one falling behind. Unreviewed branches are where time goes.

## Questions

### Can I run multiple Claude Code sessions at once?

Yes. Open more terminals, or start background sessions from `claude agents`. Give each its own worktree if they edit the same repo. They share your plan's usage limits.

### Can two Claude Code sessions work in the same folder?

They can, but they'll edit the same files and see each other's half-finished changes. Use `claude --worktree <name>` so each has its own copy.

### Can Claude Code and Codex work on the same repo at the same time?

Yes, in separate worktrees or branches. They can't message each other, so use a shared task list that both can claim from. [Using Claude Code and Codex together](/guides/claude-code-and-codex) covers sharing rules and notes as well.
