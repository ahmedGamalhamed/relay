Codex doesn't sync local chats, settings or memories between computers. OpenAI's tracker has two open requests for it, [one from October 2025](https://github.com/openai/codex/issues/5609) and [one from May 2026](https://github.com/openai/codex/issues/21803), with 147 thumbs-up between them on December 22, 2026.

You can still work on both machines without starting over. Carry your setup across once, let git move the code, and move the state of the task in a handoff. If both computers can stay on, you can also control one from the other.

## What stays on each computer

| What | Where | How to have it on both |
|---|---|---|
| Settings and MCP servers | `~/.codex/config.toml` | Keep it in a dotfiles repo |
| Your own instructions | `~/.codex/AGENTS.md` | Keep it in a dotfiles repo |
| Your skills | `~/.agents/skills/` | Keep them in a dotfiles repo |
| Hooks | `~/.codex/hooks.json` | Dotfiles repo, then trust them on each computer |
| Project instructions and skills | `AGENTS.md` and `.agents/skills/` in the repo | Already there after `git pull` |
| Sign-in | `~/.codex/auth.json`, or the system's credential store | Sign in on each computer |
| Memories | `~/.codex/memories_v2/` | They don't move; see below |
| Chats | `~/.codex/sessions/` | They don't move; see below |

Sources: OpenAI's docs on [config and state](https://learn.chatgpt.com/docs/config-file/config-advanced), [skills](https://learn.chatgpt.com/docs/build-skills) and [memories](https://learn.chatgpt.com/docs/customization/memories), read December 22, 2026.

## Step 1: carry the setup across

Put `config.toml`, `AGENTS.md`, `hooks.json` and your skills in a private git repo, and link them into place on each computer. Before you commit, check `config.toml` for two things:

- **Secrets.** Tokens for MCP servers may be written into it. Move them to environment variables.
- **Paths that exist on one machine only**, such as `C:\Users\you\...` on a computer you'll pair with a Mac.

Leave `auth.json` out. OpenAI says to treat it like a password, because it holds access tokens.

## Step 2: don't put ~/.codex in Dropbox

Syncing the whole folder with Dropbox, OneDrive or Syncthing looks like the easy answer. It copies your sign-in along with everything else. It also copies databases and session files that Codex may be writing to on both computers at once, which is how sync tools end up with conflicted copies. Link the few files you want instead.

## Step 3: move the task, not the chat

What you need on the second computer is the code and where you stopped. Before you leave the first one:

```text
Write HANDOFF.md: what's done, what's left, any failing command with its exact
error, decisions we made and why, and the single next action.
Then commit everything to this branch and push it.
```

On the other computer, pull the branch and start Codex with "Read HANDOFF.md and continue from the next action." A new chat with a good note often does better than a long old one. [How to write a handoff](/guides/claude-code-handoff) has a fuller template, and it works the same in Codex.

## Or control one computer from the other

If the first computer can stay on, leave the chat there. The ChatGPT desktop app can let another device drive it:

- From your phone, or from another Mac or Windows PC where **Settings > Connections > Control other devices** is available, you can open the chats on the first computer, send instructions and approve actions.
- The files, commands and credentials stay on the first computer. If it sleeps or goes offline, access stops.

Setup starts in the desktop app; you can't start it from the Codex CLI ([remote connections docs](https://learn.chatgpt.com/docs/remote-connections)).

## Pick up on either computer without a file to remember

The handoff file works until you forget to write it or push it. [Versolle](/) makes it part of every session. Connect Codex on each computer once, with one block in `config.toml` ([docs](/docs)), and then:

- the first call of each session sends the repo's git remote, so both computers open the same project, with the same rules, notes and open tasks;
- before it stops, Codex leaves a handoff on the task, and the next session on either computer gets it;
- one session holds a task at a time, so the desktop can't restart what the laptop is still doing;
- Claude Code sees the same project, if you [use both agents](/guides/claude-code-and-codex).

It doesn't copy your chats or sync `config.toml`, and your code still travels through git, so push before you leave. Using it alone is free.

## Questions

### Can I sync Codex chats across devices?

Local chats, no. [`codex resume`](/guides/resume-codex-session) only opens chats saved on the same computer. You can control the computer that holds them through the ChatGPT desktop or mobile app. Cloud chats in ChatGPT are available on any device where you're signed in to the same account.

### Do Codex memories sync between computers?

No. Local memories are stored on each computer, are off by default, and are separate from ChatGPT's memory on the web. OpenAI recommends keeping required guidance in AGENTS.md, which moves with the repo.

### Can I copy ~/.codex to a new computer?

You can copy `config.toml`, `AGENTS.md`, `hooks.json` and your skills. Sign in again on the new one rather than copying `auth.json`.

### Is it the same for Claude Code?

Nearly. Claude Code syncs skills and plugins you turn on at claude.ai, and nothing else. See [Claude Code across devices](/guides/claude-code-multiple-computers).
