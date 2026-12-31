Claude Code runs on as many computers as you like with one subscription, but most of what it knows stays on the machine where it learned it. Your settings, global CLAUDE.md, MCP servers, saved sessions and auto memory are local files. Sign in on your desktop and none of your laptop's setup or conversations are there.

So Claude Code doesn't sync across devices the way claude.ai chats do. People have asked for it ([an open request on GitHub](https://github.com/anthropics/claude-code/issues/22648)). You can still move a session yourself. This guide shows what lives where, the little that syncs on its own, how to move a session to another computer, and how to carry your setup across.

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

Source: Anthropic's [.claude directory reference](https://code.claude.com/docs/en/claude-directory), read December 31, 2026.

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

## Move a Claude Code session to another computer

Claude Code does none of this in the background. You have four ways to keep going:

| Way | What arrives | Good when |
|---|---|---|
| Send it through the cloud | A summary of the conversation | You use the Claude desktop app |
| Copy the transcript file | The whole conversation | You use the terminal |
| Remote Control | Nothing moves; you steer the first computer | It can stay on |
| Push a handoff note | Where you stopped and what's next | The chat is long, or someone else continues |

**Push your branch first in every case.** A conversation without its code isn't much use.

### Through the cloud, from the desktop app

In the Claude desktop app's Code tab, open the **⋯** menu next to the session's title and select **Continue in cloud**. The conversation goes across as a summary, and the dialog tells you whether your files move too. On the other computer, open a checkout of the same repo with no uncommitted changes and run `claude --teleport` to pull the session into the terminal.

This needs a claude.ai sign-in, and doesn't work for sessions running over SSH or in WSL. It also starts only from the desktop app: a terminal session [can't be pushed to the cloud](https://code.claude.com/docs/en/claude-code-on-the-web). Cloud sessions get the repo's files, not your `~/.claude` setup.

If you already know you'll switch, start in the cloud instead: `claude --cloud "task"` in the terminal, then `claude --teleport` wherever you end up.

### Copy the transcript, from the terminal

Each session is one file, `~/.claude/projects/<project>/<session-id>.jsonl`. Copy it to the other computer, go to your checkout of the repo there, and give Claude Code the file's full path:

```bash
claude --resume /full/path/to/<session-id>.jsonl
```

[Anthropic documents](https://code.claude.com/docs/en/sessions) resuming from a file's path, but not as a way to change computers. We tested it with Claude Code 2.1.332 on Windows by moving a session's file out of `~/.claude` and opening it from another folder: Claude still knew what had been said. Three things to expect:

- The chat still mentions the first computer's paths. Tell Claude the new folder in your first message.
- The file's format can change between versions, so update Claude Code on both computers.
- It holds everything Claude read or printed, including any keys. Don't send it over a channel you wouldn't use for a password.

To find the right file, see [how to search your Claude Code history](/guides/claude-code-search-history).

### Remote Control, when the first computer can stay on

Run `claude --remote-control`, or `/remote-control` in a session, and steer it from claude.ai/code or the Claude phone app. The session keeps running on the first computer, which has to stay on.

### A handoff note, when you only need the task

Before leaving, ask for a handoff and push it with your branch, even half-finished. On the other computer, pull and start with "Read the handoff and the last commits, then continue." [How to write a Claude Code handoff](/guides/claude-code-handoff) has a prompt for it. This is also the only way here that works for Codex or a teammate.

If you forgot to push before leaving, the commits and edits are still on the first computer. [How to recover a lost Claude Code session](/guides/recover-lost-claude-code-session) covers getting work back from git.

## Tools that sync Claude Code sessions

If you change computers every day, copying files by hand gets old. These free tools do it for you. None is made by Anthropic, and we read their documentation on December 31, 2026, but haven't run them.

| Tool | How it moves sessions | Know before you use it |
|---|---|---|
| [claude-sync](https://github.com/tawanorg/claude-sync) | Through cloud storage you set up, such as Cloudflare R2 or S3 | Encrypts files before upload. Lose the passphrase and they can't be opened |
| [claude-hop](https://pypi.org/project/claude-hop/) | Straight between two computers over SSH | No cloud. On Windows it needs WSL |
| [claude-code-sync](https://github.com/perfectra1n/claude-code-sync) | Through a git repo | Files aren't encrypted, so the repo must be private |
| [cct](https://github.com/ahmojo/codex-claude-transfer) | A file you copy and import | Works for Codex sessions too |

Claude Code files sessions by folder path, so the same repo at `/home/you/app` and `C:\code\app` counts as two projects. Check how a tool handles that before you rely on it, and try it on a session you can afford to lose.

## Pick up where you stopped, on any computer

The handoff is the part people forget, because it has to happen at the end of a session, on the computer you're about to walk away from. [Versolle](/) makes it part of every session instead. Connect each computer once ([connect commands](/docs)), and then:

- each session's first call, `open_project`, finds the repo in Versolle by its git remote, so the laptop and the desktop get the same rules, notes and context;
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

Claude Code doesn't sync local sessions itself. Session files stay in `~/.claude/projects/` on the computer that made them, unless you copy them or use a tool such as claude-sync or claude-hop. Cloud sessions are available wherever you sign in.

### How do I move a Claude Code session to another computer?

Copy its `.jsonl` file from `~/.claude/projects/` and run `claude --resume` with the file's full path. From the desktop app, select **Continue in cloud**, then run `claude --teleport` on the other computer. Push your branch first either way.
