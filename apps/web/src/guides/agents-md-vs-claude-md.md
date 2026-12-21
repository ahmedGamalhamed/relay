AGENTS.md and CLAUDE.md do the same job: they tell a coding agent how your project works. Codex and most other agents read AGENTS.md. Claude Code reads CLAUDE.md, and since version 2.1.277 it also reads AGENTS.md when there's no CLAUDE.md. Get the setup wrong and one of your agents works without your rules, or Claude Code reads the same rules twice.

This guide shows which file each agent loads, the setup that works for both, and what instruction files can't do.

## Which file each agent reads

| | AGENTS.md | CLAUDE.md |
|---|---|---|
| Codex | Yes: `~/.codex/AGENTS.md`, then each folder from the repo root down to where you are | No, unless you add it as a fallback file name in `config.toml` |
| Claude Code 2.1.277 or later | Yes, but by default only when there's no CLAUDE.md, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the folder or above it | Yes: `~/.claude/CLAUDE.md`, the project's CLAUDE.md, and `CLAUDE.local.md` |
| Older Claude Code | Only through an `@AGENTS.md` import | Yes |
| Overrides | `AGENTS.override.md` beats AGENTS.md in the same folder (Codex) | `CLAUDE.local.md` holds your personal additions |

Sources: [Claude Code memory docs](https://code.claude.com/docs/en/memory) and [Codex AGENTS.md docs](https://learn.chatgpt.com/docs/agent-configuration/agents-md), read December 21, 2026.

Two details catch people out:

- **Claude Code's default is either/or.** If the repo has a CLAUDE.md, Claude Code skips AGENTS.md unless you change the "Project instructions" setting to load both. Your personal `~/.claude/CLAUDE.md` doesn't count toward that check.
- **Codex has a size limit.** It joins all the AGENTS.md files it finds, root first, and stops at 32 KiB by default (`project_doc_max_bytes`). Long files get cut off.

## The setup that works for both

Keep one shared file and a thin Claude file on top of it:

1. Put everything both agents need in `AGENTS.md` at the repo root: how to install, run, test and deploy, your conventions, and what never to do.
2. Add a `CLAUDE.md` whose first line is `@AGENTS.md`, followed only by Claude-specific lines, such as skills or subagents to use.

```text
@AGENTS.md

## Claude Code only
- Use the code-review skill before opening a pull request.
```

Claude Code loads the import first, then the Claude-only lines. This works on every Claude Code version, and it means AGENTS.md is read once whatever the "Project instructions" setting says. Codex reads AGENTS.md and never sees the Claude part.

Mistakes to avoid:

- **A CLAUDE.md that only says "Read AGENTS.md."** Claude may or may not open the file. Only the literal `@AGENTS.md` line loads it every time.
- **Two full copies of the rules.** They drift apart within a week, and then the agents disagree.
- **A symlink from CLAUDE.md to AGENTS.md.** It can work, but symlinks break on some Windows setups and in some sync tools. The import line does the same job and lets you add Claude-only lines.

## What to put in it, and what to leave out

Good instruction files are short and specific. Include what an agent can't work out from the code:

- the exact commands to install, test, lint and build;
- rules that cost you if broken: "Never edit migrations that have shipped", "Use pnpm, never npm";
- where things live when it isn't obvious;
- how you want changes delivered: branch names, commit style, when to ask first.

Leave out what changes every day. Instruction files are read at the start of every session, so today's task, this week's bug or a half-finished plan becomes stale advice tomorrow. Those belong in a handoff ([how to write a Claude Code handoff](/guides/claude-code-handoff)) or a task list ([task management for Claude Code across sessions](/guides/claude-code-task-management)).

## Rules across many repos and computers

Instruction files live in each repo. A rule you want everywhere, like "use pnpm" or "run the tests before every commit", has to be copied into every repo, or into each agent's global file on each computer: `~/.claude/CLAUDE.md` for Claude Code and `~/.codex/AGENTS.md` for Codex.

[Versolle](/) keeps rules in one place, at two levels: workspace rules for every project, and project rules for one repo. Claude Code and Codex get both from `open_project` at the start of each session and with each task they claim, on any computer where you've connected them. Rule changes are versioned, and an older version can be restored in the app. Keep AGENTS.md for what belongs in the repo, like build commands, and Versolle for rules that follow you across repos and computers. [Using Claude Code and Codex together](/guides/claude-code-and-codex) shows the whole setup.

## Questions

### Does Claude Code read AGENTS.md?

Yes, from version 2.1.277, when the repo has no CLAUDE.md. With a CLAUDE.md present, add `@AGENTS.md` to it, or change the "Project instructions" setting to load both.

### Does Codex read CLAUDE.md?

No, not by default. You can add CLAUDE.md to `project_doc_fallback_filenames` in Codex's `config.toml`, but a shared AGENTS.md is simpler.

### Should I use AGENTS.md or CLAUDE.md?

If you use more than one agent, write AGENTS.md and import it from a short CLAUDE.md. If you only ever use Claude Code, CLAUDE.md alone is fine.
