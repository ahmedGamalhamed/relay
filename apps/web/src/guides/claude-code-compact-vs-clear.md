In Claude Code, `/compact` replaces the conversation with a summary and carries on. `/clear` starts a new session that knows nothing about the old one. If your next message is about the same task, compact. If it's about a different task, clear.

The harder case is a long task where the summary keeps losing things. This guide covers that too: what survives a compact, why Claude Code compacts so often, how to change when it happens, and how to start fresh without explaining the task again.

## Claude Code compact vs clear at a glance

| Use it when | Run | What Claude sees next |
|---|---|---|
| Same task, and you need room | `/compact` | A summary Claude writes, with your hint |
| The next task is a different one | `/clear` | Only what loads in every new session |
| The last attempt went wrong | `/rewind` | The chat up to the message you pick |
| Same task, but the chat is stale or the work is moving | A handoff, then `/clear` | A short note you've checked |

`/new` and `/reset` are other names for `/clear`, so "clear or new session" isn't a choice you have to make. The old conversation is saved either way, and `/resume` brings it back.

Anthropic gives the same rule: a new task gets a new session ([session management and 1M context](https://claude.com/resources/articles/using-claude-code-session-management-and-1m-context)).

## What survives a compact

| Kept | Lost, unless the summary mentions it |
|---|---|
| The project's root CLAUDE.md and auto memory, read again from disk | Instructions you gave only in the chat |
| The plan from plan mode, read again from disk | Decisions, and the approaches you ruled out |
| The git status, read fresh | What was in the files Claude read. It gets the paths of up to five recently modified files |
| Background commands and subagents, which keep running | Exact error messages and command output |
| Skills you've used, up to a token limit | Rules from a subfolder's CLAUDE.md, until Claude works there again |

So a rule that matters belongs in CLAUDE.md, not in a message. If it's already there and still gets skipped, see [why Claude Code ignores CLAUDE.md](/guides/claude-code-ignores-claude-md). The full list is in Anthropic's [context window docs](https://code.claude.com/docs/en/context-window#what-survives-compaction).

### Tell it what to keep

`/compact` takes instructions, and they make a clear difference when the work is about to change direction:

```text
/compact keep the failing test names, the API decisions and the approach we
ruled out. Drop the log output. Next we fix the warning in bar.ts.
```

Naming the next step matters. Anthropic says bad compacts tend to happen when Claude can't tell where the work is going, so the detail you need next gets left out.

For automatic compacts, put the same hint in CLAUDE.md under a "Compact instructions" heading.

## Why does Claude Code keep compacting?

Usually for one of these reasons:

- **The default is lower than the model's window.** Since version 2.1.334, current models with a 1M window compact when the conversation nears 400K tokens. Older versions waited until close to 1M.
- **You stepped away.** On the one-hour prompt cache, which is what subscriptions use, a conversation over about 200K tokens is compacted after roughly an hour idle. The notice starts with "Compacted while idle".
- **Something huge refills it.** One big file or log can fill the window again straight after a compact. If that repeats, Claude Code stops with "Autocompact is thrashing". Ask for the file in smaller pieces, or give the reading to a subagent.
- **Too much loads at the start.** Long instruction files and many MCP servers take up room in every session. `/context` shows what's using it.

## Change when auto-compact runs

| To | Do this |
|---|---|
| See the current setting | `/autocompact` |
| Use the full 1M window | `/autocompact 1M` |
| Compact sooner | `/autocompact 200k` (100K is the lowest) |
| Go back to the default | `/autocompact auto` |
| Stop idle compacts only | `"idleCompaction": false` in `settings.json` |
| Turn automatic compacts off | Turn off **Auto-compact** in `/config`. `/compact` still works |

A bigger window means fewer compacts and a more expensive session, because each request sends the whole conversation. Answers can get worse too, as old material competes with the task. With automatic compacts off, a full window ends in an error instead of a summary.

Sources: Anthropic's docs on [the auto-compact window](https://code.claude.com/docs/en/model-config#context-window-and-auto-compaction) and [settings](https://code.claude.com/docs/en/settings-reference#idlecompaction), read December 22, 2026.

## When to compact Claude Code

Compact at a break in the work: after a bug is fixed, or once the plan is agreed. Waiting for the automatic one means it can land in the middle of a change.

Do it before you step away, too. While the prompt cache is warm, the summary costs a fraction of what the context size suggests. After the cache expires, Claude has to read the whole conversation again at full price to summarize it.

If Claude has just gone down a wrong path, use `/rewind` instead. It drops the failed attempt and keeps the useful reading before it, where a compact would summarize both.

## Compact vs handoff

A second or third compact is a summary of a summary. When Claude starts repeating finished steps or forgetting decisions, stop compacting. Have it write a handoff, read it, and clear:

```text
Write HANDOFF.md for a fresh session: the goal, what's done, what's left,
decisions and why, approaches that failed, and the single next action.
Under 30 lines. I'll check it before we clear.
```

Then run `/clear` and start with "Read HANDOFF.md and continue from the next action."

You get to read the note before the old context goes, and it works in another session, in Codex or on another computer. A compact can't do that. [How to write a Claude Code handoff](/guides/claude-code-handoff) has a fuller template and ways to load the note on its own.

## Clear whenever you like, and keep the task

`/clear` feels risky when the task exists only in the chat. [Versolle](/) keeps it outside. Connect Claude Code once per computer ([docs](/docs)), and each task holds its own handoffs, decisions and notes:

- before you clear, say "leave the handoff", and Claude records what changed, what remains and the next action on the task;
- after you clear, the new session calls `open_project` and gets that handoff with the project's rules and notes, with no file to manage;
- after a compact, Claude can read the task again instead of trusting the summary;
- Codex and your other computers see the same task.

It doesn't change how Claude Code compacts, and it doesn't store the conversation. Using it alone is free.

## Questions

### Does compacting in Claude Code use tokens?

Yes. Claude reads the conversation to summarize it, so a long session makes a large request. It's much cheaper while the prompt cache is still warm. `/clear` costs nothing.

### Is /clear the same as a new session?

Yes. It starts a new session in the same window and saves the old one, which you can reopen with `/resume`.

### Should I compact after plan mode?

You can. The plan is saved to a file and read again after a compact, so it isn't lost. Clearing works too if the plan holds everything the work needs.

### What should I do when the Claude Code context window is full?

Same task: `/compact` with a line on what to keep. New task: `/clear`. If it fills again straight away, run `/context` to find what's taking the space.

### Does Codex compact in the same way?

It also swaps the chat for a summary, but you can't tell it what to keep. See [Codex context compaction](/guides/codex-context-compaction).

### Why does compacting take so long?

Claude is writing a summary of the whole conversation, and most of the time goes on writing it. After a long break it also has to read everything again without the cache. Compacting earlier, at a natural break, keeps both smaller.
