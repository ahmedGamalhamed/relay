To resume a Codex session, run `codex resume` in the project's folder and pick the chat, or `codex resume --last` to reopen the most recent one. Codex loads the old conversation and you carry on from the last message.

That works while the chat is on the computer you're sitting at. This guide has every resume command, what to check when a session is missing from the list, and how to continue the task when the chat is on another PC, too long to be useful, or gone.

## Codex resume commands

| You want to | Run |
|---|---|
| Pick from recent chats in this folder | `codex resume` |
| Reopen the last chat in this folder | `codex resume --last` |
| Pick from chats in every folder | `codex resume --all` |
| Reopen the last chat from any folder | `codex resume --last --all` |
| Reopen one chat by ID or name | `codex resume <SESSION_ID>` |
| Switch chats without leaving Codex | `/resume` |
| Try another approach and keep the original | `codex fork`, or `/fork` inside a chat |
| Continue a scripted run | `codex exec resume --last "fix the race conditions you found"` |

Inside the picker, `Cwd` lists chats from the current folder and `All` searches everywhere. `Ctrl+T` previews the selected chat, so you can check it's the right one before you open it. Give long-running work a name with `/rename`, because a name is easier to find next week than an ID.

If you resume from a different folder than the one the chat was saved in, Codex asks which of the two to work in. Check your answer: the wrong one points the agent at the wrong checkout.

Sources: OpenAI's [CLI command reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli) and [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), read December 31, 2026, and the [source of Codex 0.180.0](https://github.com/openai/codex/tree/rust-v0.180.0).

## Why your session isn't in the list

- **You're in another folder.** The picker starts with the current folder only. Run `codex resume --all`. The same goes for a project folder you've moved or renamed, because the chat is still filed under the old path.
- **It was a `codex exec` run.** Scripted runs are left out. Add `--include-non-interactive` to see them. A run started with `--ephemeral` was never saved.
- **You archived it.** `codex unarchive <SESSION>` puts it back. A deleted session can't be restored.
- **You've changed model provider.** The picker can list only the chats from the provider you're set up for now. Switch back and look again.
- **It ran on another computer.** Local chats stay in `~/.codex/sessions/` on the machine that made them.

## Resume a Codex session on another PC

`codex resume` can't do this, because it only opens chats saved on the same computer. You have four other ways:

1. **Move the chat with Handoff.** The ChatGPT desktop app can send a chat and its Git state to another connected computer that has the same repo saved as a project ([OpenAI's steps](https://learn.chatgpt.com/docs/remote-connections)).
2. **Control the first computer from the second.** If the first one can stay on, the same app can open its chats from another device. You get the real chat, but the work still runs on the first computer.
3. **Export the chat.** `/export session.md` saves the whole conversation as Markdown. Copy the file across and ask Codex to read it. Look through it first: it can hold anything that was printed in the session, including secrets, and a long chat fills much of the new one's context.
4. **Hand the task over.** Push the branch with a short note saying where you stopped. This is the lightest option, and it works just as well for a teammate or another agent.

[How to sync Codex between two computers](/guides/sync-codex-between-computers) has the steps for the first two, and covers moving your settings, skills and AGENTS.md as well.

## List, archive and delete Codex sessions

`codex resume --all` lists chats from every folder, and typing filters them. `codex agents` opens a screen for browsing them, where `/` searches by name, first prompt or folder. The files are in `~/.codex/sessions/`, sorted into folders by date.

| You want to | Run |
|---|---|
| Hide a session but keep it | `codex archive <SESSION>`, or `/archive` inside it |
| Bring it back | `codex unarchive <SESSION>` |
| Delete it for good | `codex delete <SESSION>`, or `/delete` inside it |

`<SESSION>` is the session's ID or name. Archive when you're not sure: a deleted transcript can't be restored, and the sessions it started go with it.

## Rewind a Codex session

Press `Esc` twice with nothing typed. Codex highlights your last prompt; choose an earlier one with the left arrow, and press `Enter` to go back to just before it and edit it.

OpenAI's docs say this forks the chat, but the source of Codex 0.180.0 takes the same chat back. To be sure of keeping the original, run `/fork` first and rewind the copy.

Don't count on it to undo file changes: the docs only describe the conversation. For edits, look at `git diff` and restore the files you don't want.

## When a new session beats resuming

Resuming brings back everything, including the dead ends. Start a new session instead when:

- the chat has been compacted several times and Codex keeps going back to finished work (see [Codex context compaction](/guides/codex-context-compaction));
- the next piece of work is a different task;
- the code has changed a lot since, so what the chat remembers is out of date.

Before you leave the old chat, have it write down what the next one needs:

```text
Write HANDOFF.md for a new session, under 30 lines: what's done (files and
commits), what's left, any failing command with its exact error, decisions
we made and why, and the single next action. Then commit what works.
```

Start the new one with:

```text
Read HANDOFF.md, the last 3 commits and git diff. Tell me what's left
before you change anything.
```

If the old session is already gone, use the second prompt without the file. The commits and uncommitted edits are still in the repo, and they usually say more than the chat did.

## Continue the task without finding the chat

A handoff only helps if somebody wrote it and it reached the computer you're on. [Versolle](/) makes that part of every session. Connect Codex once per computer ([docs](/docs)), and then:

- each session starts with `open_project`, which returns the repo's rules, notes, open tasks and latest handoff, matched by its git remote;
- before it stops, Codex leaves a handoff on the task: what changed, what remains and the next action;
- if a session dies without one, the optional git hook has recorded its commits, so the next session knows where it stopped.

"Continue the open task" is then enough on any computer, in Codex or in [Claude Code](/guides/claude-code-and-codex). Versolle doesn't copy the chat itself, and your code still travels through git. Using it alone is free.

## Questions

### How do I resume the last Codex session?

Run `codex resume --last` in the project's folder. Add `--all` if the last session was in a different folder.

### Where does Codex store sessions?

In `~/.codex/sessions/`, as `rollout-*.jsonl` files. If you've set `CODEX_HOME`, they're under that folder instead.

### Is there a codex continue command?

Not in Codex 0.180.0: `codex --continue` isn't an option either. `codex resume --last` does that job. In Claude Code the matching command is `claude --continue`.

### Does Codex resume by itself after a usage limit?

No. When the limit resets, reopen the chat with `codex resume --last` and tell it to continue. An [open request](https://github.com/openai/codex/issues/21073) asks for automatic resuming.

### Can I resume a Codex session in Claude Code?

Not directly. Have Codex write a handoff, then start Claude Code from that note and the latest commits. [Moving from Codex to Claude Code](/guides/claude-code-to-codex-migration) covers that, and an unofficial tool that translates the chat.
