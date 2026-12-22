Claude Code saves every conversation on your computer, and you can search them in two ways: by name, title and prompt in the session picker, or by any text in the saved files. The catch is time. Conversations are deleted after 30 days unless you change a setting.

This guide shows both searches, how to keep history for longer, and what to save so you don't have to search for it.

## Search with the session picker

1. Run `claude --resume`, or type `/resume` in a session.
2. Press `/` and type part of what you remember.
3. Press `Ctrl+A` to include every project on this computer. The picker starts with the current folder only, which is the usual reason a session seems to be missing.
4. Press `Space` to preview a session, and `Enter` to reopen it.

More shortcuts from the [sessions docs](https://code.claude.com/docs/en/sessions), read December 22, 2026:

| Key | What it does |
|---|---|
| `Ctrl+W` | Shows sessions from all worktrees of this repo |
| `Ctrl+B` | Shows only sessions from the current git branch |
| `Ctrl+R` | Renames the highlighted session |

You can also paste a pull request's URL into the search to find the session that created it, or run `claude --from-pr 123`.

## Search inside the conversations

The picker matches a session's labels better than something said halfway through it. For that, search the files. Each session is one file at `~/.claude/projects/<project>/<session-id>.jsonl`.

On macOS, Linux or Git Bash:

```bash
grep -rli "rate limiter" ~/.claude/projects --include="*.jsonl"
```

In PowerShell:

```powershell
Get-ChildItem "$HOME\.claude\projects" -Recurse -Filter *.jsonl | Select-String "rate limiter" -List | Select-Object Path
```

Both list the files that mention the phrase. The file's name is the session ID, so you can reopen it from any folder:

```bash
claude --resume <session-id>
```

Then ask: "What did we decide about the rate limiter, and why?" That's easier than reading the file, which is raw JSON in a format Anthropic says can change with any version. For a readable copy, open the session and run `/export`.

Only prompts you typed are in `~/.claude/history.jsonl`, which is what `Ctrl+R` searches at the prompt.

## Keep history longer than 30 days

Set `cleanupPeriodDays` in `~/.claude/settings.json`:

```json
{
  "cleanupPeriodDays": 365
}
```

It only helps from now on: sessions already deleted are gone. Transcripts can contain anything Claude read or printed, including keys, so think before you copy that folder to a shared drive or a synced folder.

Name sessions you expect to come back to, with `claude -n billing-refactor` or `/rename billing-refactor`. Then `claude --resume billing-refactor` opens it directly.

## Why you can't find a session

- **You're in another folder.** Press `Ctrl+A` in the picker.
- **It's over 30 days old**, and was cleaned up.
- **It ran on another computer.** History is local and doesn't sync. See [what syncs between computers](/guides/claude-code-multiple-computers).
- **It was a Codex session.** Codex keeps its own, reopened with [`codex resume`](/guides/resume-codex-session).
- **It ran with `claude -p`.** Those are left out of the picker, but open with their session ID.

[How to recover a lost Claude Code session](/guides/recover-lost-claude-code-session) covers getting the work back when the conversation is gone.

## Save the answer, so you don't search twice

People mostly search old sessions for three things: a decision and its reason, a fix that worked, and where they stopped. All three are short. A 40-message conversation is a poor place to keep them.

- **A lasting rule** belongs in CLAUDE.md or AGENTS.md.
- **A decision about the code** fits in the commit message or a doc in the repo.
- **Where you stopped** belongs in [a handoff](/guides/claude-code-handoff).

[Versolle](/) gives the rest a place that every agent can search. During a session, the agent saves notes: single facts such as "the staging database resets every Sunday". It leaves a handoff on the task when it stops, and handoffs aren't deleted after 30 days. A later session in Claude Code or Codex, on any computer, gets the project's notes when it starts and can search them by word.

It doesn't store your conversations, and it can't find something nobody saved. For that, keep the transcripts and use the searches above.

## Questions

### Where is Claude Code history stored?

In `~/.claude/projects/`, with one folder per project and one `.jsonl` file per session. On Windows that's `C:\Users\<you>\.claude\projects`.

### How long does Claude Code keep history?

30 days by default. Change it with `cleanupPeriodDays`. Sessions you started or continued in the Claude desktop app are kept at any age, unless you set a limit for them.

### Can I search Claude Code history across computers?

No. Each computer has only its own sessions. Save what matters somewhere shared: the repo, or a service each computer connects to.
