Codex context compaction replaces a long chat with a summary, so work can go on when the context window fills. Codex does it on its own near the limit, and `/compact` does it when you choose. "Compacting context" on screen means that's happening now.

Most of the detail doesn't make it through. This guide explains what Codex keeps, when it compacts, the settings that change it, and how to keep the task intact when the summary drops something.

## What Codex keeps when it compacts

OpenAI's docs say only that earlier turns become a concise summary. The CLI is open source, so we read the code of version 0.179.0 to see what the next turn gets:

| Kept | Lost, unless the summary mentions it |
|---|---|
| Your own messages, newest first, up to a token limit | Codex's replies and reasoning |
| The summary | Command output and exact error messages |
| Your project's instructions, such as AGENTS.md | What was in the files it read |

The CLI's built-in prompt, used with other model providers, is a good clue to what the summary is for. It asks for "a handoff summary for another LLM that will resume the task": progress and key decisions, constraints and preferences, what remains, and any data needed to continue ([prompt.md](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/prompts/templates/compact/prompt.md)). With OpenAI's own models, the summary is made on OpenAI's servers instead, and that prompt isn't used.

Two things follow from that:

- **You can't check the summary.** Codex doesn't show it, and `/compact` doesn't take instructions the way Claude Code's does. An [open request](https://github.com/openai/codex/issues/21468) asks for both.
- **Old requests can come back.** Your messages are kept but the work done on them isn't, and people have reported Codex returning to [a request it had already handled](https://github.com/openai/codex/issues/27731) after a compact.

## When Codex compacts

By default, Codex compacts when the chat reaches 90% of the model's context window. In version 0.179.0's model list, that works out like this:

| Model | Compacts at about |
|---|---|
| GPT-6.2 Sol, GPT-6.1 Sol, GPT-6.1 Terra | 450,000 of 500,000 tokens |
| GPT-6.3 Astra, GPT-6 Sol, GPT-5.5 and most others | 245,000 of 272,000 tokens |

OpenAI can change these numbers without a new release, so check your own session. `/status` shows the token usage and how much context is left, and `/statusline` can keep it in view in the footer.

## Codex compaction settings

These go in `~/.codex/config.toml`:

- **`model_auto_compact_token_limit`** compacts at this many tokens. A value above 90% of the window has no effect.
- **`model_context_window`** sets the window size, up to the most the model allows.
- **`model_post_turn_compact_threshold_percent`** compacts after a finished reply, once the context passes this percentage. It's off by default.
- **`compact_prompt`** replaces the built-in prompt, but only when the summary is made on your own computer.

The third one is the most useful. It moves compaction to the gap between turns, when a piece of work is finished, so it's less likely to land in the middle of a change:

```toml
model_post_turn_compact_threshold_percent = 70
```

A larger window delays the problem and makes each request bigger. Skip `compact_prompt` if you use OpenAI's own models: in version 0.179.0 it only applies with other model providers.

Sources: OpenAI's [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference), read December 22, 2026, and the [source of Codex 0.179.0](https://github.com/openai/codex/tree/rust-v0.179.0).

## Keep the task when the window fills

Assume the summary will miss something, and put what matters where Codex can read it again.

1. **Put lasting rules in AGENTS.md.** "Use pnpm" typed into the chat is one message among many. In AGENTS.md, it's part of the project's instructions.
2. **Keep a progress file for long tasks.** Ask Codex to update it after each step, so the record doesn't depend on the chat.
3. **Compact at a break.** Run `/compact` when a step is done and committed, not halfway through a change.
4. **Commit small.** `git log` and `git diff` still tell the truth after three compactions.

A prompt to start a long task with:

```text
Keep PROGRESS.md up to date as you work: the goal, what's done, what's left,
decisions and why, and the next action. Update it after every step.
If the context is compacted, read it again before you continue.
```

You can automate the last line. A `SessionStart` hook that matches `compact` runs right after Codex compacts, and what it prints is added to the context, even in the middle of a turn. Point it at the progress file. The [hooks docs](https://learn.chatgpt.com/docs/hooks) have the format.

## Compact, or start a new chat?

Compact when you're in the middle of one task and it's going well. Start a new chat with `/new` when the task changes, or when Codex repeats finished work, forgets a decision or answers an old message.

Before you start the new chat, ask for a handoff: what's done, what's left, any failing command, and the next action. You can read and fix that note, which you can't do with the summary. [How to write a handoff](/guides/claude-code-handoff) has a template that works in Codex too. The old chat is still saved, and you can [resume the Codex session](/guides/resume-codex-session) if you need it.

## Keep progress outside the chat window

A progress file covers one task on one computer. [Versolle](/) does the same job for all of them. Connect Codex once per computer ([docs](/docs)), and the task, its decisions and its latest handoff are kept outside the chat:

- after a compaction, Codex can read the task again rather than rely on the summary;
- in a new chat, `open_project` returns the project's rules, notes, open tasks and latest handoff;
- the same record is there in [Claude Code](/guides/claude-code-and-codex) and on your other computers.

It doesn't change how or when Codex compacts. It gives Codex a record to go back to. Using it alone is free.

## Questions

### What does "compacting context" mean in Codex?

The chat is close to filling the model's context window, so Codex is replacing the earlier part with a summary. When it finishes, the same chat continues.

### How do I see how much context Codex has left?

Run `/status`. To keep it on screen, add the context item to the footer with `/statusline`.

### Can I turn off auto-compaction in Codex?

There's no on/off setting in the configuration reference. You can compact at a lower number of tokens, or give the model a larger window if it allows one.

### Does compaction delete my Codex chat?

No. It changes what the model sees. The transcript stays on disk, and `/export` saves the conversation as Markdown.

### How is it different from Claude Code's compaction?

Claude Code's `/compact` accepts instructions about what to keep, and `/autocompact` sets when it runs. See [Claude Code compact vs clear](/guides/claude-code-compact-vs-clear).
