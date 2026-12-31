Most "lost" Claude Code sessions are still on your disk. Claude Code saves every conversation as a transcript and can reopen it, as long as you ask from the right folder on the right computer. When the transcript really is gone, the work usually isn't: it's in your working tree, your commits and Claude's memory files.

This guide goes in that order: reopen the session, find out why it's missing, recover the work from git, then make the next crash cheap.

## Reopen it with --continue or /resume

Claude Code keeps each session at `~/.claude/projects/<project>/<session-id>.jsonl`. To get one back:

- `claude --continue` (or `claude -c`) reopens the most recent session in the current folder.
- `claude --resume` (or `claude -r`) opens a picker, or takes a session's name or ID.
- `/resume` inside a running session switches to another one.

After `/clear`, the earlier conversation is still saved, and `/resume` finds it. The details are in Anthropic's [sessions documentation](https://code.claude.com/docs/en/sessions).

Run these from the folder you were working in. Sessions are filed by project folder, so a session started in a subfolder or in another git worktree is filed there. The picker can widen its list to every project on the computer.

## Why the session isn't there

If the picker doesn't show it, one of these is usually why:

- **It's older than 30 days.** Claude Code deletes old transcripts after 30 days by default. The `cleanupPeriodDays` setting changes that, but only for sessions that still exist.
- **It ran on another computer.** Transcripts are local files, and Claude Code doesn't sync them. If you can reach that computer, you can [move the session to this one](/guides/claude-code-multiple-computers).
- **It ran in the cloud.** A session started on the web or with `claude --cloud` comes into your terminal with `claude --teleport`. A terminal session can't go the other way; only the desktop app can send one to the cloud.
- **The files were removed.** Deleting `~/.claude`, or a clean-up tool that does, takes the transcripts with it.

## Recover the work instead of the chat

The conversation is the least important part of a session. The work is in the repo, and git keeps more than it looks like. In the project folder:

1. `git status` and `git diff` show edits the session made but never committed. They're still in your working tree.
2. `git log --oneline -15` shows its commits. `git reflog` also shows commits on branches you've since left or reset.
3. `git stash list` finds work an agent stashed before switching branches.
4. `git worktree list` finds worktrees. If the session ran in one, its changes are in that folder, not in your main checkout.
5. `~/.claude/projects/<project>/memory/` holds Claude's auto memory for the repo: notes it saved about the project, which can explain decisions the code doesn't.

Then start a new session with a short brief instead of the whole story:

```text
The last session stopped without a handoff. Read the last 3 commits and git diff,
then tell me what the task looks like and what's left before changing anything.
```

Asking for a summary before any edits lets you catch a wrong guess while it's cheap.

## When a live session loses context

"Claude Code lost context" can also mean a session that's still running but forgot things after compacting. When the context fills, Claude Code replaces the conversation with a summary. CLAUDE.md and auto memory are reloaded from disk afterwards; anything that was only in the conversation survives only as well as the summary kept it.

- Put lasting rules in CLAUDE.md, not in chat.
- Compact before it happens on its own, and say what to keep: `/compact keep the list of failing tests and the migration plan`.
- For a long task, write a handoff and start fresh. See [when to compact, clear or start a new session](/guides/claude-code-compact-vs-clear).

## Make the next crash cheap

- **Commit small and often.** A commit is the most durable checkpoint a session leaves.
- **Hand off before long runs and near usage limits.** A session cut off by a limit can't write anything. See [what to do when you hit the Claude Code usage limit](/guides/claude-code-usage-limit).
- **Keep the plan outside the session.** A note on disk, a task list or a tracker survives a crash; the conversation might not.

[Versolle](/) does the last part for you. Its optional git hook records each commit's message, branch and file names (never contents) against the session working on a task. When that session dies without a handoff, the next agent that claims the task is told so, in Claude Code or Codex and on any computer. It gets a recovered handoff: how many commits were made and the last one's message, the branch to read, the handoff before that one, and a warning that uncommitted changes may still be on the other computer. See [task management for Claude Code across sessions](/guides/claude-code-task-management) for how tasks and claims work, or the [docs](/docs) to connect an agent.

## Questions

### Where does Claude Code store chat history?

In `~/.claude/projects/`, one folder per project and one `.jsonl` file per session. They're deleted after 30 days unless you change `cleanupPeriodDays`.

### Why doesn't /resume show my session?

Usually because you're in a different folder or worktree from where it ran, it's older than 30 days, or it ran on another computer.

### Can I continue a Claude Code session on another computer?

Not the conversation itself. Move the work instead: push your branch, write a handoff, and start a new session there from both.
