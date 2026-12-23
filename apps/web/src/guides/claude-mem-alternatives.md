The right claude-mem alternative depends on what sent you looking. If it's the background capture, choose a tool where you decide what gets saved. If it's paying to sync, choose one that keeps memory in a place both computers can reach. And if it's Codex, you may not need to leave: claude-mem supports it now, and one setting fixes the usual complaint.

We make Versolle, one of the options below. The tools are grouped by the job they do instead of ranked, and every fact comes from each tool's own site, docs or repo, read on December 23, 2026.

## Before you switch: two things claude-mem already does

[claude-mem](https://github.com/thedotmack/claude-mem) runs a second agent beside yours. It watches each tool call, writes short observations to a SQLite database in `~/.claude-mem`, and gives the next session an index of them. It's free, open source (Apache 2.0) and changes fast: it had [12 releases](https://github.com/thedotmack/claude-mem/releases) between December 16 and 23, 2026.

**It works with Codex, Cursor and OpenCode.** `npx claude-mem install` finds the agents on your computer and asks which to set up. By default, though, a new session starts only with observations from the agent you're in, so Codex doesn't open with what Claude Code learned. To change that, set this in `~/.claude-mem/settings.json`:

```json
{
  "CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES": "true"
}
```

**It can sync between computers.** Cloud Sync costs $12 a month or $99 a year, and the monthly plan starts with 30 free days ([pricing](https://cmem.ai/pricing)). For the occasional move, [export and import](https://docs.claude-mem.ai/usage/export-import) is free.

If one of those was your problem, stay.

## Good reasons to leave

- **You don't want everything captured.** Automatic capture is the point of claude-mem. Its `<private>` tags keep marked text out, but you have to remember to use them.
- **Your plan's usage matters.** Something has to write those observations. On the Anthropic plan option, claude-mem [shares your Claude plan usage](https://docs.claude-mem.ai/installation). You can point it at another provider or a local model instead.
- **Your prompts can't leave the computer, but you need two computers.** Cloud Sync [uploads your observations and full prompt text](https://docs.claude-mem.ai/cloud-sync).
- **You need to know what's left to do, not what was said.** A record of past sessions doesn't tell the next one which task is open or who has it.

## The alternatives at a glance

| | What it saves | Where it lives | Reaches another computer | Cost |
|---|---|---|---|---|
| Built-in memory | Notes on the project, automatically in Claude Code; off by default in Codex | Files on your computer | No | Free |
| Basic Memory | Markdown notes; automatic capture is optional | Files on your computer, or its cloud | With the cloud, or your own file sync | Free; cloud from $19 a month |
| agentmemory | Session activity and decisions, automatically | A server on your computer | If you host it where both can reach it | Free |
| Supermemory | Facts from conversations, automatically | Its cloud | Yes | Free with $5 of credits a month; Pro $19 |
| Mem0 | Facts from conversations, automatically | Its cloud | Yes | Free tier, then usage-based |
| Versolle | Rules, notes, tasks and handoffs the agent saves on purpose | Hosted, or your own Cloudflare account | Yes | Free alone or self-hosted; teams $19 a month |

## Nothing to install: built-in memory

Claude Code saves its own notes by default, in `~/.claude/projects/<project>/memory/`, and loads the index at the start of each session ([docs](https://code.claude.com/docs/en/memory)). Codex has [memories](https://learn.chatgpt.com/docs/customization/memories), which you turn on yourself. If you added claude-mem before you knew about these, try a week without it. [How Claude Code memory works](/guides/claude-code-memory) covers what loads and how to clean it up.

The limit: each agent has its own, on one computer.

## Notes you can open and edit: Basic Memory

[Basic Memory](https://github.com/basicmachines-co/basic-memory) keeps everything as Markdown files that you and your agent both edit, and that open in Obsidian. The Claude Code plugin adds a briefing at the start of a session and a checkpoint before compaction. It's free on your own computer (AGPL-3.0) and needs Python. The cloud version starts at [$19 a month](https://basicmemory.com/pricing) per workspace, for two people.

Choose it if you left claude-mem because you couldn't easily read or correct what it stored.

## The closest match, kept local: agentmemory

[agentmemory](https://github.com/rohitg00/agentmemory) also captures sessions through hooks and shares one store between Claude Code, Codex and other agents. Keyword search works without an API key, and having a model rewrite the observations is off until you turn it on. It's Apache 2.0, with a viewer for editing and deleting what it saved.

Choose it if you like how claude-mem works and want capture that doesn't spend model usage by default. It's a server that you run and keep updated.

## Hosted memory on every computer: Supermemory and Mem0

Both have plugins for Claude Code and Codex, capture conversations on their own, and keep the results in their cloud, so a second computer only needs the same account.

- **[Supermemory](https://github.com/supermemoryai/claude-supermemory)** keys memory to the repo, and Claude Code, Codex and OpenCode all use the same store for it. The free plan includes the plugins and $5 of credits a month; Pro is $19 ([pricing](https://supermemory.ai/pricing)).
- **[Mem0](https://docs.mem0.ai/integrations/claude-code)** covers model calls for the first 30 days. After that, the free plan needs your own model API key, and use past its limits is billed up to a cap that you set ([pricing](https://mem0.ai/pricing)).

Choose one of these if you want claude-mem's automatic recall without running anything. Your conversation content goes to their servers.

## The work, not the conversation: Versolle

[Versolle](/) is ours, and it takes the opposite approach to capture. Your conversation is never recorded. The agent saves what a later session needs, on purpose: the project's **rules**, short **notes**, a **task** it claims before changing code, and a **handoff** with what's done, what remains and the next action.

A new session in Claude Code, Codex or another MCP client makes one call, and gets all of that for the repo it's in, on any computer. A second agent that asks for a claimed task is told who has it.

What you give up compared with claude-mem:

- there's no search over past conversations, because they're never recorded;
- a session that ends without saving leaves no summary or next step. With the [Claude Code plugin](/docs#claude-code), the next session still gets its branch, commits, changed files and test results;
- there's no importer for claude-mem's database. Ask your agent to look through it and save the few facts that still matter.

It's free to use alone and [free to self-host](/use-cases/self-hosted) on your own Cloudflare account. Teams pay $19 a month or $199 a year for the workspace ([pricing](/pricing)).

## Which one to choose

- **Codex doesn't see Claude Code's memory:** stay, and change the setting above.
- **You only use one agent on one computer:** built-in memory.
- **You want to read and correct every note:** Basic Memory.
- **You want automatic capture on your own computer:** agentmemory.
- **You want automatic capture on every computer:** Supermemory, Mem0, or claude-mem with Cloud Sync.
- **You keep losing track of where the work stopped:** Versolle.

You can combine them. A capture tool answers "how did we fix this in October?", and a handoff answers "what do I do next?" [Memory MCP servers compared](/guides/memory-mcp-for-claude-code-and-codex) covers more of the first kind.

## Questions

### Is claude-mem free?

Yes, on one computer. The model that writes the observations may cost something, depending on the provider you choose. Syncing between computers is $12 a month or $99 a year.

### Does claude-mem work with Codex?

Yes. Run `npx claude-mem install` and select Codex. To have Codex start with what Claude Code saved, set `CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES` to `"true"`.

### claude-mem or Mem0?

claude-mem keeps its database on your computer and was made for coding agents. Mem0 is a hosted memory service for many kinds of apps, with plugins for coding agents. Choose by where you want the data to live.

### What is the best free claude-mem alternative?

For one agent, the memory already built into Claude Code. For several agents on one computer, agentmemory or Basic Memory. For several computers, Versolle is free for one person, and Supermemory and Mem0 have free tiers with limits.
