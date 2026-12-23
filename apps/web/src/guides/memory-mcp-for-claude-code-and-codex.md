A memory MCP server gives a coding agent somewhere to keep what it learns, outside the conversation, so the next session can read it. Since Claude Code and Codex both speak MCP, one server can serve both. The options differ a lot in what they store, where it lives, and whether it reaches your other computers.

We make Versolle, one of the five options below. To keep that from tilting the comparison, they're grouped by the job they do instead of ranked, and every fact was read from each tool's own docs or repo on December 23, 2026. Prices and features change, so check the links before you decide.

## First: what Claude Code and Codex already remember

You may not need a server at all.

- **Claude Code** loads your CLAUDE.md files every session and keeps an **auto memory**, on by default: notes Claude saves about the project and your preferences, in `~/.claude/projects/<project>/memory/` ([docs](https://code.claude.com/docs/en/memory)).
- **Codex** loads AGENTS.md and has **memories**, off by default, saved as local files in `$CODEX_HOME/memories_v2/` ([docs](https://learn.chatgpt.com/docs/customization/memories?surface=cli)).

Both are free and need no setup. Their limits: each agent's memory is its own, and it stays on the computer where it was written. Codex can import Claude Code's project memories, and the ChatGPT desktop app can keep that import up to date ([import docs](https://learn.chatgpt.com/docs/import)). What Codex learns doesn't go back to Claude Code.

A memory server earns its place when the same memory has to reach **both agents**, **several computers** or **several people**.

## The options at a glance

| | Stores | Where | Cost | Best for |
|---|---|---|---|---|
| Knowledge Graph Memory Server | Entities, relations, observations | One local JSONL file | Free | Trying memory on one computer |
| Basic Memory | Markdown notes | `~/basic-memory`, optional cloud | Free locally; cloud from $19 a month | Notes you also read and edit yourself |
| Mem0 | Memories extracted from conversations | Mem0's cloud, or self-hosted | Free tier, then usage-based | Memory the agent writes and recalls on its own |
| Versolle | Rules, notes, context, tasks and handoffs per project | Hosted, or your own Cloudflare account | Free alone or self-hosted; teams $19 a month | Picking up the same project across agents and computers |

## Local memory for one computer

### Knowledge Graph Memory Server

The MCP project's own reference server ([source](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)). It stores a graph of entities, relations and observations in a single JSONL file, and works with any MCP client, including Claude Code and Codex. It's free and runs locally; recent versions need Node 24 or later.

Set `MEMORY_FILE_PATH` to a file you control: the default location sits in the npx cache, which a reinstall can wipe. Good for learning what agent memory is like. It has no idea of projects, tasks or sessions, so you decide what goes in.

## Notes you can read yourself

### Basic Memory

Basic Memory ([site](https://basicmemory.com), [repo](https://github.com/basicmachines-co/basic-memory)) keeps memory as plain Markdown files in `~/basic-memory`, so you can open, edit and search them like any notes, and put them under version control. The README has setup for both Claude Code and Codex. The local version is free and open source (AGPL-3.0). Basic Memory Cloud syncs the notes, from $19 a month at the time of writing.

A good fit if you want to see and edit exactly what your agents remember. It's general-purpose: notes don't know which task they belong to or where the last session stopped.

## Memory the agent manages itself

### Mem0

Mem0 ([docs](https://docs.mem0.ai/platform/mem0-mcp)) extracts memories from conversations and recalls the relevant ones later. The hosted platform has an MCP server and official setup guides for Claude Code and [Codex](https://docs.mem0.ai/integrations/codex), with an API key. The free tier covers model calls for 30 days, then needs your own model API key, and use past its limits is billed up to a cap you set ([pricing](https://mem0.ai/pricing)). The open-source Mem0 (Apache 2.0) can be self-hosted.

Strong when you want the agent to decide what's worth remembering. Less suited to rules that must be followed exactly, because recall picks what seems relevant to the current request. (Mem0's older "OpenMemory" MCP server has been archived; the `openmemory` name now belongs to a tool that moves coding sessions between Claude Code, Codex and OpenCode.)

## Project memory with tasks and handoffs

### Versolle

[Versolle](/) is ours. It stores memory per project, matched by the repo's git remote, in the shapes a coding session needs:

- **Rules**, for the workspace and for each project, that every session gets;
- **Notes**: single facts a later session needs and can't get from the code;
- **Context**: a page describing the project, its stack and goals;
- **Tasks and handoffs**: a board of issues, tasks, ideas and features, where a session claims a task and leaves a handoff (done, remaining, next action) before it stops.

Each session's first call, `open_project`, returns all of it. Only one session can hold a task, and the optional git hook records commits so a session that dies without a handoff can be taken over. Notes, rules and context are versioned and restorable. Connect Claude Code with one command and Codex with one `config.toml` block, once per computer ([docs](/docs)). It's free to use alone on our hosted workspace and free to self-host on Cloudflare (AGPL-3.0); teams pay $19 a month or $199 a year per workspace ([pricing](/pricing)).

What it doesn't do: semantic search over past conversations, or memory for chat assistants outside coding. Notes are short facts the agent saves on purpose.

## How to choose

- **One computer, one agent, curious:** start with the built-in memory, then try the Knowledge Graph server.
- **You want to read and edit the memory yourself:** Basic Memory.
- **You want the agent to remember on its own, across apps:** Mem0.
- **You switch between Claude Code and Codex, or between computers, on the same projects:** Versolle, because what you lose when switching is mostly where the work stopped, and that's what handoffs carry. See [how to use Claude Code and Codex together](/guides/claude-code-and-codex).

If you want every session recorded automatically, that's a different kind of tool: [claude-mem and its alternatives](/guides/claude-mem-alternatives) compares those.

You can combine them. A general memory server for your preferences and Versolle for project work don't get in each other's way.

Related: [AGENTS.md vs CLAUDE.md](/guides/agents-md-vs-claude-md) covers the instruction files both agents read before any memory, and [task management for Claude Code across sessions](/guides/claude-code-task-management) covers keeping the work itself on track.

## Questions

### Does Claude Code have memory?

Yes. CLAUDE.md files hold instructions you write, and auto memory holds notes Claude saves itself. Both stay on your computer and are specific to Claude Code.

### Can Claude Code and Codex use the same memory MCP server?

Yes. Every option here works with both, because both agents connect to MCP servers. Add the server to each agent's config on each computer.

### What is the best memory for Claude Code?

Start with what's built in: CLAUDE.md for rules and auto memory for notes, both free. Add a tool when memory has to go further. Basic Memory suits notes you edit yourself, Mem0 suits recall that runs on its own, and Versolle suits work that moves between agents, computers or people.

### Do I need a memory server if I have CLAUDE.md?

Not for one agent on one computer. CLAUDE.md is the better place for rules. A server helps when memory has to reach another agent, another computer or a teammate.
