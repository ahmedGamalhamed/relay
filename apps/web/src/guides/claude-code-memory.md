Claude Code starts every session with an empty conversation. What it seems to remember comes from two kinds of files: the CLAUDE.md files you write, and the auto memory Claude writes for itself. Both are plain text on your computer, so you can read, fix and delete anything it "knows".

That's worth doing now and then. An old note that says the tests run with Jest, months after you moved to Vitest, costs you more than having no note.

## The two kinds of memory

| | CLAUDE.md | Auto memory |
|---|---|---|
| Who writes it | You | Claude, as it works |
| What belongs there | Commands, conventions, rules | Your preferences, corrections, decisions the code doesn't show |
| Where it is | The repo, and `~/.claude/CLAUDE.md` for all projects | `~/.claude/projects/<project>/memory/` |
| What loads at the start | The whole file | The first 200 lines or 25 KB of its index, `MEMORY.md` |
| Shared with teammates | Yes, if you commit it | No |

Source: Anthropic's [memory docs](https://code.claude.com/docs/en/memory), read December 22, 2026.

Auto memory is on by default. Each fact gets its own small file, and `MEMORY.md` is the list of them. Claude reads the list at the start and opens a file when it looks relevant. All worktrees of a repo share one memory folder.

When you say "remember that the API tests need Redis running", it goes to auto memory. If you want it in the project's rules, say "add this to CLAUDE.md".

## Why Claude didn't remember something

- **It was only said in the conversation.** Claude decides what to save, and doesn't save something from every session. Ask it to remember, and look for "Saved 1 memory".
- **The index is too long.** Anything in `MEMORY.md` past 200 lines or 25 KB isn't loaded.
- **It's in a topic file Claude didn't open.** Only the index loads by itself. A vague line there hides a useful file.
- **You're on another computer**, or in Codex. Auto memory stays on one machine and belongs to Claude Code.
- **It loaded and Claude didn't follow it.** Memory is context for Claude, and can be missed. See [why Claude Code ignores CLAUDE.md](/guides/claude-code-ignores-claude-md).

## Clean it up in ten minutes

1. **Open it.** Run `/memory`, then choose the auto memory folder.
2. **Delete what's no longer true.** Look for finished projects, old library names and files that have moved. Each file with a `modified` date in its header shows how old the fact is.
3. **Merge the repeats.** Three notes about how you like commit messages should be one.
4. **Move rules up.** If a note must apply every time, put it in CLAUDE.md and delete the note.
5. **Trim CLAUDE.md.** Aim for under 200 lines. `/doctor` suggests cuts, and `/doctor prompt-audit` finds rules that contradict each other or name files that don't exist. By default the audit doesn't cover auto memory.

To have Claude do the first pass on auto memory, paste this:

```text
Read every file in your auto memory for this project. For each note, check the repo:
does the file, command or library it names still exist? List the notes that are wrong,
repeated or about finished work, with a reason for each. Don't delete anything yet.
```

Read the list before you say yes. Claude can't tell from the code whether a preference of yours still holds.

## Turn it off, or move it

- **For one project:** set `"autoMemoryEnabled": false` in its settings file.
- **Everywhere:** use the switch in `/memory`.
- **To another folder:** set `autoMemoryDirectory` to an absolute path, or one that starts with `~/`.

Turning it off makes sense for a throwaway repo, or when a client doesn't want notes about their project kept on your machine.

## When memory has to reach further

Files on one computer are enough for one person using one agent. They stop short when you:

- switch to Codex, which has its own separate memories;
- work on a second computer;
- want a teammate's agent to know what yours learned.

Committing notes to the repo covers some of that, at the price of a commit for every fact. The other way is a memory server both agents connect to. [Memory MCP servers compared](/guides/memory-mcp-for-claude-code-and-codex) covers five options.

[Versolle](/), one of the five, is ours. Agents save notes per project, or for the whole workspace, and every connected agent gets them at the start of a session. You can edit or remove notes in the app, and each change is kept, so a note an agent got wrong can be restored. It asks agents to save only what the code and git can't show, and to correct an existing note before adding another. It doesn't check notes for age, so the clean-up above still applies.

## Questions

### Does Claude Code have memory between sessions?

Yes: CLAUDE.md files you write, and auto memory it writes. The conversation isn't carried over unless you reopen it with `claude --continue` or `/resume`.

### Where does Claude Code store its memory?

In `~/.claude/projects/<project>/memory/`, as Markdown files. Run `/memory` to open them.

### How do I make Claude Code forget something?

Run `/memory`, open the auto memory folder, and delete the note and its line in `MEMORY.md`. If it's in a CLAUDE.md, delete it there too.

### Does Claude Code's memory work across projects?

Auto memory is kept per repo. For something that applies everywhere, use `~/.claude/CLAUDE.md`.
