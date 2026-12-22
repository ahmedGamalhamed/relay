Claude Code runs on as many computers as you like with one subscription, but most of what it knows stays on the machine where it learned it. Your settings, global CLAUDE.md, MCP servers, saved sessions and auto memory are local files. Sign in on your desktop and none of your laptop's setup or conversations come with you.

So Claude Code doesn't sync across devices the way claude.ai chats do. People have asked for it ([an open request on GitHub](https://github.com/anthropics/claude-code/issues/22648)). This guide shows what lives where, the little that syncs on its own, how to carry the rest across, and how to pick up a task on another computer where it stopped.

## What stays on each computer

| What | Where | Syncs to your other computers? |
|---|---|---|
| Settings | `~/.claude/settings.json` | No |
| Global instructions | `~/.claude/CLAUDE.md` | No |
| Skills, agents, commands, rules | `~/.claude/skills/`, `agents/`, `commands/`, `rules/` | Only skills you turn on at claude.ai |
| Plugins | `~/.claude/plugins/` | Only plugins you turn on at claude.ai |
| MCP servers (user and local scope), trusted folders | `~/.claude.json` | No |
| Login | Keychain on macOS, `.credentials.json` in `~/.claude` elsewhere | No: sign in on each computer |
| Session transcripts and auto memory | `~/.claude/projects/` | No |

Source: Anthropic's [.claude directory reference](https://code.claude.com/docs/en/claude-directory), read December 21, 2026.

The one built-in sync runs from claude.ai to the terminal: skills and plugins you enable on claude.ai appear in `~/.claude/skills/synced/` and `~/.claude/plugins/synced/` (Claude Code 2.1.273 or later, signed in with a claude.ai account). Nothing goes the other way, and nothing else is synced.

Usage is shared, though: sessions on every computer, and your Claude chats, count against the same plan limits.

## Put shared setup in the repo

Whatever is in the repo travels with `git pull`. Claude Code reads these from the project:

- `CLAUDE.md` for project instructions (or `AGENTS.md`, which Codex reads too: see [AGENTS.md vs CLAUDE.md](/guides/agents-md-vs-claude-md));
- `.claude/settings.json` for project settings and permissions;
- `.mcp.json` for the project's MCP servers;
- `.claude/skills/`, `agents/`, `commands/` and `rules/`.

Personal versions stay local: `.claude/settings.local.json` (Claude Code keeps it out of git for you) and `CLAUDE.local.md` (add it to `.gitignore` yourself). The more you move into the shared project files, the less there is to copy between machines.

## Carry your personal setup across

For what belongs to you rather than a repo, a dotfiles repository works well. Keep these in it and link them into `~/.claude` on each computer:

- `settings.json`
- `CLAUDE.md`
- `skills/`, `agents/`, `commands/`, `rules/`

Leave out the login files, `~/.claude.json` (it mixes MCP servers with per-computer details like trusted folders) and `projects/`. For MCP servers, keep the `claude mcp add` commands in a setup script and run it once on each new machine.

## Continue a task on another computer

The conversation itself doesn't move. Anthropic's docs give no way to copy a local session to another machine. You have three ways to keep going:

- **Move the work, not the chat.** Before leaving, ask for a handoff and push your branch, even half-finished. On the other computer, pull and start with "Read the handoff and the last commits, then continue." [How to write a Claude Code handoff](/guides/claude-code-handoff) has a prompt for it.
- **Don't move at all: Remote Control.** Run `claude --remote-control` (or `/remote-control` in a session), and you can drive the session from claude.ai/code or the Claude phone app while it keeps running on the first computer. Good for checking in from a phone; the computer has to stay on.
- **Start in the cloud.** A session started on the web or with `claude --cloud "task"` runs on Anthropic's servers, and `claude --teleport` pulls it into the terminal on whichever computer you're at. It only works that way round: a terminal session can't be pushed to the cloud. Cloud sessions get the repo's files, not your `~/.claude` setup ([docs](https://code.claude.com/docs/en/claude-code-on-the-web)).

If you forgot to push before leaving, the commits and edits are still on the first computer. [How to recover a lost Claude Code session](/guides/recover-lost-claude-code-session) covers getting work back from git.

## Pick up where you stopped, on any computer

The handoff is the part people forget, because it has to happen at the end of a session, on the computer you're about to walk away from. [Versolle](/) makes it part of every session instead. Connect each computer once ([connect commands](/docs)), and then:

- each session's first call, `open_project`, finds the project by the repo's git remote, so the laptop and the desktop open the same project with the same rules, notes and context;
- the agent leaves a handoff before it stops, and the next session on either computer starts from it;
- a task can only be held by one session at a time, and a second session is told which agent on which computer has it;
- with the optional git hook, if a session stops without a handoff, the next one is told how many commits it made, the branch to read, and that uncommitted changes may still be on the other computer.

It works the same for Codex, which has [the same gap between computers](/guides/sync-codex-between-computers), and across accounts ([Claude Code with a work and a personal account](/guides/claude-code-multiple-accounts)). Using it alone is free.

## Questions

### Can I use Claude Code on multiple computers?

Yes. Sign in on each one. Usage from all of them counts against the same plan limits.

### Does Claude Code sync settings between computers?

No. Only skills and plugins you turn on at claude.ai sync, one way, to the terminal. Settings, CLAUDE.md, MCP servers, sessions and auto memory stay on each computer.

### Can I sync Claude Code sessions across devices?

Not local ones. Session files stay in `~/.claude/projects/` on the computer that made them. To find an old one there, see [how to search your Claude Code history](/guides/claude-code-search-history).

### How do I move a Claude Code session to another computer?

You can't move a local session. Push your branch and a handoff, then start a new session on the other computer. A session started in the cloud can be pulled into any terminal with `claude --teleport`.
