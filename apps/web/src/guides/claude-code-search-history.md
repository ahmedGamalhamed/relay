Claude Code keeps your session history on your computer, in `~/.claude/projects/`. The built-in viewer is the session picker: run `claude --resume`, press `Ctrl+A` to see every project, and `Space` to read a session without opening it. To search everything that was said, use one command or a free history viewer app. Both are below.

The catch is time. Sessions are deleted after 30 days unless you change a setting.

## View and search history with the session picker

1. Run `claude --resume`, or type `/resume` in a session.
2. Press `/` and type part of what you remember.
3. Press `Ctrl+A` to include every project on this computer. The picker starts with the current folder only, which is the usual reason a session seems to be missing.
4. Press `Space` to preview a session, and `Enter` to reopen it.

More shortcuts from the [sessions docs](https://code.claude.com/docs/en/sessions), read December 31, 2026:

| Key | What it does |
|---|---|
| `Space` | Previews the highlighted session |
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

## Claude Code history viewers

If you search old sessions every week, a viewer is easier than `grep`. These are free, and none is made by Anthropic. We read their documentation on December 31, 2026, but haven't run them.

| Viewer | Runs as | Reads | Choose it for |
|---|---|---|---|
| [Omnilogue](https://github.com/jhlee0409/omnilogue), formerly Claude Code History Viewer | Desktop app for macOS, Windows and Linux | Claude Code, Codex, Cursor and many more | Browsing and searching in a window, with token use and cost |
| [ccs](https://github.com/materkey/ccfullsearch) | Terminal | Claude Code, the Claude desktop app, Codex, OpenCode | Exact or regex search, then `Enter` to resume. Needs ripgrep |
| [claude-history](https://github.com/raine/claude-history) | Terminal | Claude Code, Codex, Pi and Oh My Pi | Fuzzy search. Ready-made builds for macOS and Linux |
| [Claude Logs viewer](https://claudelogs.com/tools/log-viewer/) | Web page, nothing to install | One Claude Code file at a time | Reading a single session. It says the file stays in your browser |

Omnilogue shows only Claude Code at first. For Codex sessions, choose **Find other providers** in its sidebar menu.

**Before you open a session in a web page,** check whether it can upload. Transcripts hold everything Claude read, which can include keys and customer data. Some online viewers have a button that makes a share link, and that puts the whole session on their server.

A viewer can only show what's still on the disk, so change the 30-day limit first.

## Keep history longer than 30 days

Set `cleanupPeriodDays` in `~/.claude/settings.json`:

```json
{
  "cleanupPeriodDays": 365
}
```

It only helps from now on: sessions already deleted are gone. Transcripts can contain anything Claude read or printed, including keys, so think before you copy that folder to a shared drive or a synced folder.

Name sessions you expect to come back to, with `claude -n billing-refactor` or `/rename billing-refactor`. Then `claude --resume billing-refactor` opens it directly.

## Why your session history disappeared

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

[Versolle](/) gives the rest a place that every agent can search. During a session, the agent saves notes: single facts such as "the staging database resets every Sunday". It leaves a handoff on the task when it stops, and that isn't deleted after 30 days. A later session in Claude Code or Codex, on any computer, gets the repo's notes when it starts and can search them by word.

It isn't a history viewer: it doesn't store your conversations, and it can't find something nobody saved. For that, keep the transcripts and use the searches above.

## Questions

### Where is Claude Code history stored?

In `~/.claude/projects/`, with one folder per project and one `.jsonl` file per session. On Windows that's `C:\Users\<you>\.claude\projects`.

### Is there a command to see Claude Code history?

`claude --resume` in the terminal, or `/resume` in a session. Press `Ctrl+A` for all projects and `Space` to preview. To save the open session as text, use `/export`.

### How long does Claude Code keep history?

30 days by default. Change it with `cleanupPeriodDays`. Sessions you started or continued in the Claude desktop app are kept at any age, unless you set a limit for them.

### Can I search Claude Code history across computers?

Not on its own: each computer has only its own sessions. You can [move or sync them](/guides/claude-code-multiple-computers), or save what matters somewhere shared: the repo, or a service each computer connects to.
