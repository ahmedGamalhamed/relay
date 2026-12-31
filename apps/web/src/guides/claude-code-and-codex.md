Plenty of people run Claude Code and Codex on the same repo: one for planning and review, the other for a second opinion, or whichever still has usage left today. The two don't share a memory. Each has its own instruction file, its own saved sessions and its own memory folder, so whatever one learned this morning, the other starts without.

This guide covers what each agent reads, the built-in ways to move things across (both companies now ship some), and how to keep the two working from one set of rules, notes and tasks.

## What each agent reads on its own

| | Claude Code | Codex |
|---|---|---|
| Project instructions | `CLAUDE.md`, and `AGENTS.md` when there's no CLAUDE.md (v2.1.277 or later) | `AGENTS.md` and `AGENTS.override.md`; not `CLAUDE.md` unless you add it as a fallback name |
| Notes it saves itself | Auto memory, on by default, in `~/.claude/projects/<project>/memory/` | Memories, off by default, in `$CODEX_HOME/memories_v2/` |
| Saved conversations | `~/.claude/projects/<project>/*.jsonl` | `$CODEX_HOME/sessions/` |
| MCP servers | `claude mcp add`, stored in `~/.claude.json` or `.mcp.json` | `[mcp_servers]` in `~/.codex/config.toml` |
| Reopen a session | `claude --continue`, `claude --resume` | `codex resume`, `codex resume --last` |

Sources: Anthropic's [memory](https://code.claude.com/docs/en/memory) and [sessions](https://code.claude.com/docs/en/sessions) docs, and OpenAI's [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md) and [memories](https://learn.chatgpt.com/docs/customization/memories?surface=cli) docs, read December 23, 2026.

Everything in the table lives on one computer. Nothing in it syncs between the two agents, or between your machines.

## Step 1: one rules file for both

Put the shared rules in `AGENTS.md` at the repo root. Codex reads it, and so does current Claude Code when the repo has no CLAUDE.md. If you also want Claude-only instructions, keep a short CLAUDE.md whose first line imports the shared file:

```text
@AGENTS.md

## Claude Code only
- Use the frontend-design skill for UI work.
```

That works on older Claude Code versions too. [AGENTS.md vs CLAUDE.md](/guides/agents-md-vs-claude-md) covers the loading rules and the common mistakes.

## Step 2: move the setup and the session across

Both companies now ship ways to carry things across:

- **Codex's import.** Run `/import` in an idle Codex CLI session, or use Settings > Import in the desktop app. It brings over recent Claude Code chats, turns instruction files into AGENTS.md and `settings.json` into `config.toml`, and copies skills, commands, MCP config and project memories. Your Claude Code setup is left as it was. Review permissions, MCP sign-ins and hooks afterwards ([OpenAI's import docs](https://learn.chatgpt.com/docs/import)).
- **OpenAI's Claude Code plugin.** [codex-plugin-cc](https://github.com/openai/codex-plugin-cc) adds `/codex:*` commands to Claude Code. `/codex:review` asks Codex to review the current work, and `/codex:transfer` turns the current Claude Code session into a Codex thread and prints the `codex resume` command to continue it. Its use counts toward your Codex limits.

- **Claude Code's import.** `/import codex` goes the other way, and brings instruction files, MCP servers, commands, subagents and skills into Claude Code. Its docs don't list past chats or memories ([commands reference](https://code.claude.com/docs/en/commands)).

[Moving from Codex to Claude Code, or the other way](/guides/claude-code-to-codex-migration) covers what each import copies, how to bring a chat, and what to check afterwards.

These are copies, and each goes one way. The ChatGPT desktop app can keep a Claude Code import up to date automatically, but nothing Codex learns goes back: a note Codex saves on Thursday, or a task it finishes, doesn't reach Claude Code.

## Step 3: keep one shared memory between them

For a project you switch on every day, a copy goes stale too fast. What both agents need at the start of every session is the same four things:

1. **Rules**: how this repo is built, tested and shipped.
2. **Notes**: facts the code doesn't show, like a gotcha in the deploy or a decision and its reason.
3. **Open work**: what's being done, by whom, and what's blocked.
4. **The latest handoff**: where the last session stopped and the next action.

You can keep these in files both agents read, such as AGENTS.md plus a `docs/notes.md` and a `HANDOFF.md` that you commit. That costs nothing and works for a solo project on one branch. It gets messy with several computers, parallel branches or a teammate, because every note and handoff becomes a commit that can conflict.

Or keep them in a service both agents reach over MCP. That's what [Versolle](/) does. You connect Claude Code with its plugin and Codex with one block in `config.toml`, once per computer ([connect commands](/docs)). Then, in either agent:

- the session starts with the repo's rules, notes, context, open work and latest handoff, found by the repo's git remote;
- the agent claims a task before changing code, so Claude Code and Codex never work on the same task at once;
- before stopping, it leaves a handoff, and the next session (in either agent, on any computer) starts from it;
- notes, rules and context are versioned, so a bad edit by either agent can be restored.

The MCP server gives both agents this routine when they connect, so there's nothing to add to your prompts. [Memory MCP for Claude Code and Codex](/guides/memory-mcp-for-claude-code-and-codex) compares Versolle with general memory servers that work with both.

## A day that switches agents

1. Morning, Claude Code on your laptop: it opens the repo in Versolle, claims "Add CSV export", builds most of it and leaves a handoff: "Export works; large files time out. Next: stream rows instead of building the file in memory."
2. Afternoon, Claude Code hits its 5-hour limit. You open Codex on the same repo. It opens the repo in Versolle, reads that handoff, claims the task and streams the rows.
3. Evening, on your desktop: either agent starts from Codex's handoff, with the same rules both followed all day.

If running out of usage is what sends you to the other agent, see [what to do when you hit the Claude Code usage limit](/guides/claude-code-usage-limit).

## Questions

### Can Claude Code and Codex share context?

Not on their own: each keeps its own instructions, memory and sessions on the local computer. Share rules through AGENTS.md, copy setup and sessions across with `/import` or `/codex:transfer`, and use a shared MCP service for notes, tasks and handoffs that change every day.

### Does Codex read CLAUDE.md?

Not by default. Codex reads AGENTS.md. You can add CLAUDE.md as a fallback file name in Codex's `config.toml`, but keeping AGENTS.md as the shared file is simpler.

### Can Claude Code and Codex talk to each other?

With OpenAI's plugin, Claude Code can hand work to Codex (`/codex:review`, `/codex:rescue`, `/codex:transfer`). For working in turns over days, a shared handoff is more dependable than one agent calling the other.
