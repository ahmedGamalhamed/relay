You can move between Claude Code and Codex in either direction with one command, `/import`, typed in the agent you're moving to:

| Moving | Run | Past chats come too? |
|---|---|---|
| Codex to Claude Code | `/import codex` in Claude Code | Not listed in the docs |
| Claude Code to Codex | `/import` in Codex, then choose Claude Code | Yes, up to 50 from the last 30 days |

Neither changes the agent you're leaving, so you can go back.

What the import doesn't carry is the state of the work: what's half done, what was tried and dropped, and what comes next. This guide covers both directions, what to check afterwards, and how to bring the task along too. The facts come from OpenAI's and Anthropic's own docs, read on December 31, 2026.

## Before you import: write down where the work stands

Do this in the agent you're leaving, while the session still knows the answers:

```text
I'm moving this project to another coding agent. Write HANDOFF.md, under 40 lines:
what's done (files and commits), what's unfinished or failing with the exact
error, what we tried that didn't work, decisions and why, and the single next
action. Then commit the work that passes.
```

If you've already hit the limit, the next agent can still read `git status`, `git diff` and `git log`. [What to do at the Claude Code usage limit](/guides/claude-code-usage-limit) covers that case.

## Codex to Claude Code

In Claude Code, preview the import, then run it:

```text
/import codex --dry-run
/import codex
```

It brings over instruction files, MCP servers, commands, subagents and skills ([commands reference](https://code.claude.com/docs/en/commands)). It isn't available through Amazon Bedrock, Google Cloud's Agent Platform, Microsoft Foundry or Claude Platform on AWS.

**Watch for one trap.** The import [adds a one-time copy](https://code.claude.com/docs/en/memory) of `AGENTS.md` to your CLAUDE.md. From then on there are two copies of your rules, and they drift apart. Current Claude Code reads `AGENTS.md` by itself when there's no CLAUDE.md, so if your project's rules are already in that file, you can leave them out of the import. [AGENTS.md vs CLAUDE.md](/guides/agents-md-vs-claude-md) has the setup that works for both.

### Bring a Codex chat into Claude Code

Anthropic's docs don't list past chats or memories in the import. You have two options:

- **Hand over the task.** Have Codex write the note above, then start Claude Code with "Read HANDOFF.md and the last few commits. Tell me the next action before you change anything." It works between any two agents, and leaves the dead ends behind.
- **Translate the chat.** [cct](https://github.com/ahmojo/codex-claude-transfer) is a free, unofficial tool that turns a Codex session into a Claude Code one, and the reverse. Its README says the conversation's text comes across, but tool calls and command output don't come across exactly. We haven't run it. Check the versions it was tested with against yours, because both agents change their session files.

## Claude Code to Codex

In the Codex CLI, open the project, wait until nothing is running, type `/import` and choose **Claude Code**. In the ChatGPT desktop app, go to **Settings > Import**. You choose what to bring.

| In Claude Code | Becomes in Codex |
|---|---|
| CLAUDE.md | `AGENTS.md` |
| `settings.json` | `config.toml` |
| Skills and slash commands | Skills |
| Subagents, hooks, plugins | Codex subagents, hooks, plugins |
| MCP servers | `[mcp_servers]` in `config.toml` |
| Project memories | Codex memories |
| Chats from the last 30 days | Codex chats; the CLI takes up to 50 |

Source: [OpenAI's import docs](https://learn.chatgpt.com/docs/import).

To move only the conversation you're in, use OpenAI's [plugin for Claude Code](https://github.com/openai/codex-plugin-cc). `/codex:transfer` turns the current session into a Codex thread and prints the `codex resume` command that opens it.

### Check these five things afterwards

1. **Hooks.** Codex [skips a hook until you review and trust it](https://learn.chatgpt.com/docs/hooks), so a check that used to block bad commits may not be running.
2. **MCP sign-ins.** Servers that use a login, custom headers or environment variables may need setting up again.
3. **Permissions** inside imported skills and subagents. OpenAI asks you to review these before you rely on them.
4. **Memories.** Codex memories are [off by default](https://learn.chatgpt.com/docs/customization/memories). Turn them on if you want the imported ones used.
5. **Commands with arguments.** Prompts that relied on arguments, shell output or file paths may need rewriting.

Then start with: "Read HANDOFF.md and the last few commits. Tell me the next action before you change anything." If the answer is wrong, fix the note, not the chat.

## Move once, or keep both?

If a usage limit sent you to Codex, you'll probably want Claude Code back when it resets. So before you delete anything, decide which of these you're doing:

| | Leaving for good | Using both |
|---|---|---|
| Rules | Import once | One `AGENTS.md` that both agents read |
| Setup | Import once | The desktop app can [keep imports in sync](https://learn.chatgpt.com/docs/import), from Claude Code to Codex |
| Unfinished work | A handoff file | A place that both agents read and update |

Automatic updates copy in one direction. What Codex learns or finishes doesn't go back to Claude Code. [Using Claude Code and Codex together](/guides/claude-code-and-codex) covers the shared setup in full.

## Make the next switch free

A migration is hard because the project's knowledge lives inside one agent. Keep it outside, and there's nothing to migrate.

That's what we built [Versolle](/) for. Connect both agents to it once per computer ([commands](/docs)). From then on:

- a session in either agent starts with the same rules, notes and open tasks for the repo;
- the agent claims a task before changing code, and leaves a handoff when it stops;
- the next session continues from that handoff, in the other agent or on another computer.

It doesn't move your settings, skills or old chats, so use the import for those. It's free to use alone or to self-host, and teams pay $19 a month or $199 a year for the workspace ([pricing](/pricing)).

To try it on this move: connect Claude Code, ask it to save the repo's rules and leave a handoff, then connect Codex and ask what's next.

## Questions

### Can Codex import my Claude Code history?

Yes. `/import` in the CLI brings up to 50 chats from the last 30 days. For one session, `/codex:transfer` in OpenAI's Claude Code plugin does the same job.

### Will importing change my Claude Code setup?

No. OpenAI says importing doesn't change or delete your existing setup, so you can go back at any time.

### Do I need to rename CLAUDE.md to AGENTS.md?

The import creates the `AGENTS.md` for you. If you'll keep using both agents, move the rules into `AGENTS.md` and make CLAUDE.md a single line, `@AGENTS.md`, so there's one copy to maintain.

### Can Claude Code import from Codex?

Yes, with `/import codex`. It covers instructions, MCP servers, commands, subagents and skills. The docs don't list chats or memories.

### Can Claude Code open a Codex session?

Not by itself. Ask Codex for a handoff note and start from that, or translate the session with an unofficial tool such as cct.
