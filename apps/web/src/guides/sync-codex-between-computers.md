Codex doesn't keep local chats, settings or memories in sync between computers. You can move one chat at a time, though: Handoff in the ChatGPT desktop app sends a chat and its Git state to another connected computer. You can also leave the chat where it is and control that computer from the other one.

Automatic sync is still a request. OpenAI's tracker has two open ones, [from October 2025](https://github.com/openai/codex/issues/5609) and [from May 2026](https://github.com/openai/codex/issues/21803), with 148 thumbs-up between them on December 31, 2026.

| You want to | Use | Needs |
|---|---|---|
| Move a chat and its Git state | Handoff in the desktop app | The other computer connected, with the same repo saved as a project |
| Keep the chat there and work from here | **Control other devices** in the desktop app | The first computer awake and online |
| Continue the task in the CLI | A pushed branch and a handoff note | Git |
| Have the same settings on both | A dotfiles repo | Setting it up once |

## What stays on each computer

| What | Where | How to have it on both |
|---|---|---|
| Settings and MCP servers | `~/.codex/config.toml` | Keep it in a dotfiles repo |
| Your own instructions | `~/.codex/AGENTS.md` | Keep it in a dotfiles repo |
| Your skills | `~/.agents/skills/` | Keep them in a dotfiles repo |
| Hooks | `~/.codex/hooks.json` | Dotfiles repo, then trust them on each computer |
| Project instructions and skills | `AGENTS.md` and `.agents/skills/` in the repo | Already there after `git pull` |
| Sign-in | `~/.codex/auth.json`, or the system's credential store | Sign in on each computer |
| Memories | `~/.codex/memories_v2/` | They stay on each computer; see below |
| Chats | `~/.codex/sessions/` | Move one at a time with Handoff; see below |

Sources: OpenAI's docs on [config and state](https://learn.chatgpt.com/docs/config-file/config-advanced), [skills](https://learn.chatgpt.com/docs/build-skills) and [memories](https://learn.chatgpt.com/docs/customization/memories), read December 31, 2026.

## Move a Codex chat to another computer with Handoff

Handoff is in the ChatGPT desktop app for macOS and Windows. Connect the other computer first (next section), and on it save a project for the same Git repository. If your project is a subfolder of the repo, save the same subfolder on both.

1. Open the chat in the desktop app.
2. In the chat footer, select where the chat runs now, then the other computer.
3. Check the destination and branch, then select **Hand off**.

Codex creates or reuses a worktree there, transfers the chat and its Git state, and switches the chat to that computer. To bring it back, do the same and choose **This computer**. If the other computer isn't offered, it usually has no saved project for that repo.

Two limits from [OpenAI's docs](https://learn.chatgpt.com/docs/remote-connections): a chat can't hand itself off, and you can't hand off to a Codex cloud environment. The docs don't say what happens to uncommitted changes, so commit before you move.

## Connect two computers: codex://settings/connections/computer

`codex://settings/connections/computer` is a link that opens a page in the ChatGPT desktop app: the settings for letting another device control this Mac or PC. Paste it into your browser's address bar on a computer that has the app. The same page is under **Settings > Connections > Control this Mac or PC**.

| Link | Opens |
|---|---|
| `codex://settings/connections/computer` | Let another device control this computer |
| `codex://settings/connections/devices` | Control another device from this one |
| `codex://settings/connections/ssh` | Computers you reach over SSH |

To connect them:

1. On the computer that has the chats, open the first link, select **Set up** or **Add**, and approve remote access.
2. On the other one, open the second link and add the first computer. Use the same ChatGPT account and workspace on both.
3. Keep the first computer awake and online. The files, commands and credentials stay on it, so access stops when it sleeps.

A phone pairs with a QR code shown in step 1. That setup starts in the desktop app, not the CLI.

**If "Control other devices" is missing,** update the app first. OpenAI says availability varies by rollout, and in a ChatGPT workspace an admin may have to turn on Remote Control. Windows users [reported the tab missing](https://github.com/openai/codex/issues/28919) in June 2026. OpenAI closed that report on December 19, though one person replied that it wasn't solved for them.

Sources: OpenAI's [list of app links](https://learn.chatgpt.com/docs/reference/commands) and [remote connections docs](https://learn.chatgpt.com/docs/remote-connections), read December 31, 2026.

## Carry your settings and skills across

Put `config.toml`, `AGENTS.md`, `hooks.json` and your skills in a private git repo, and link them into place on each computer. Before you commit, check `config.toml` for two things:

- **Secrets.** Tokens for MCP servers may be written into it. Move them to environment variables.
- **Paths that exist on one machine only**, such as `C:\Users\you\...` on a computer you'll pair with a Mac.

Leave `auth.json` out. OpenAI says to treat it like a password, because it holds access tokens.

## Don't put ~/.codex in Dropbox

Syncing the whole folder with Dropbox, OneDrive or Syncthing looks like the easy answer. It copies your sign-in along with everything else. It also copies databases and session files that Codex may be writing to on both computers at once, which is how sync tools end up with conflicted copies. Link the few files you want instead.

## In the Codex CLI: move the task, not the chat

OpenAI documents Handoff for the desktop app only. In the CLI, what you need on the second computer is the code and where you stopped. Before you leave the first one:

```text
Write HANDOFF.md: what's done, what's left, any failing command with its exact
error, decisions we made and why, and the single next action.
Then commit everything to this branch and push it.
```

On the other computer, pull the branch and start Codex with "Read HANDOFF.md and continue from the next action." A new chat with a good note often does better than a long old one. [How to write a handoff](/guides/claude-code-handoff) has a fuller template, and it works the same in Codex.

If you need the conversation itself, [cct](https://github.com/ahmojo/codex-claude-transfer) is a free, unofficial tool that packs a session into a file you copy across and import. We read its README and haven't run it. Session files can hold secrets that were printed in the chat, so treat that file like a password.

## Pick up on either computer without a file to remember

The handoff file works until you forget to write it or push it. [Versolle](/) makes it part of every session. Connect Codex on each computer once, with one block in `config.toml` ([docs](/docs)), and then:

- the first call of each session sends the repo's git remote, so both computers get the same rules, notes and open tasks;
- before it stops, Codex leaves a handoff on the task, and the next session on either computer gets it;
- one session holds a task at a time, so the desktop can't restart what the laptop is still doing;
- Claude Code sees the same rules, notes and tasks, if you [use both agents](/guides/claude-code-and-codex).

It doesn't copy your chats or sync `config.toml`, and your code still travels through git, so push before you leave. Using it alone is free.

## Questions

### Can I sync Codex chats across devices?

Not automatically. You can move a chat with Handoff in the ChatGPT desktop app, or control the computer that holds it from another computer or your phone. [`codex resume`](/guides/resume-codex-session) only opens chats saved on the same computer. Cloud chats in ChatGPT are available on any device where you're signed in to the same account.

### Do Codex memories sync between computers?

No. Local memories are stored on each computer, are off by default, and are separate from ChatGPT's memory on the web. OpenAI recommends keeping required guidance in AGENTS.md, which moves with the repo.

### Can I use Codex on two computers with one account?

Yes. Sign in on each. Local chats, settings and memories stay separate until you move them.

### Can I copy ~/.codex to a new computer?

You can copy `config.toml`, `AGENTS.md`, `hooks.json` and your skills. Sign in again on the new one rather than copying `auth.json`.

### Is it the same for Claude Code?

Nearly. Claude Code syncs skills and plugins you turn on at claude.ai, and has its own ways to move a session. See [Claude Code across devices](/guides/claude-code-multiple-computers).
