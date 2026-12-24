import type { PublicPage } from "./site";

/**
 * The guides at /guides/<slug>. Each guide's body is apps/web/src/guides/<slug>.md; everything search engines
 * and the site's menus show about it lives here, so the sitemap, the footer and the tests read one list.
 * `checked` is the day the facts about other tools were last read from their own pages: re-read them before
 * changing it.
 */
export type Guide = {
  slug: string;
  /** The search result title, 45 to 60 characters, search phrase first and the brand last. */
  title: string;
  /** The search result description, 150 to 160 characters, saying what the reader gets. */
  description: string;
  /** The page heading. */
  h1: string;
  /** The short name used in menus and link lists. */
  short: string;
  /** One sentence for the guides page. */
  summary: string;
  /** "continue" carries work across sessions, agents and computers; "control" is about what agents follow and check;
   * "compare" helps someone choose a tool. The guides page shows one group per kind. */
  kind: "continue" | "control" | "compare";
  /** Shown on the home page and in the footer. */
  featured?: true;
  published: string;
  checked: string;
};

export const guides: Guide[] = [
  {
    slug: "claude-code-and-codex",
    title: "Claude Code and Codex Together: Share One Context | Versolle",
    description: "Use Claude Code and Codex on one repo without repeating yourself: what each agent reads, how to copy setup across, and how to share rules, notes and handoffs.",
    h1: "How to use Claude Code and Codex together on one project",
    short: "Claude Code and Codex",
    summary: "What each agent reads, the built-in ways to move setup and sessions across, and how to keep one shared memory between them.",
    kind: "continue",
    featured: true,
    published: "2026-12-21",
    checked: "2026-12-23",
  },
  {
    slug: "claude-code-to-codex-migration",
    title: "Claude Code to Codex Migration: Keep Your Work | Versolle",
    description: "Move from Claude Code to Codex, or back, in one command each way. See what the import copies, five things to check after it, and how to bring unfinished work.",
    h1: "Claude Code to Codex migration: move your setup and your work",
    short: "Move from Claude Code to Codex",
    summary: "What the import copies in each direction, what to check afterwards, and how to bring unfinished work along.",
    kind: "continue",
    published: "2026-12-23",
    checked: "2026-12-23",
  },
  {
    slug: "claude-code-usage-limit",
    title: "Claude Code Usage Limit Hit? Switch to Codex | Versolle",
    description: "Hit the Claude Code usage limit mid-task? See how the 5-hour and weekly limits work, what each option costs, and how to carry on in Codex without starting over.",
    h1: "Claude Code usage limit reached: how to keep working",
    short: "Claude Code usage limit",
    summary: "How the 5-hour and weekly limits work, your options when you hit one, and how to carry on in Codex without starting over.",
    kind: "continue",
    featured: true,
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "claude-code-handoff",
    title: "Claude Code Handoff: New Session, Same Progress | Versolle",
    description: "Start a fresh Claude Code session without losing the plan: when to hand off instead of /compact, a prompt to paste, and how to make the next session read it.",
    h1: "How to write a Claude Code handoff for the next session",
    short: "Claude Code handoff",
    summary: "When to hand off instead of compacting, a prompt to paste, and three ways to make the next session read the note.",
    kind: "continue",
    featured: true,
    published: "2026-12-21",
    checked: "2026-12-22",
  },
  {
    slug: "claude-code-compact-vs-clear",
    title: "Claude Code Compact vs Clear: Keep the Task | Versolle",
    description: "Choose between /compact, /clear and a new session in Claude Code: what each keeps, why auto-compact runs so often, and how to start fresh without losing work.",
    h1: "Claude Code compact vs clear: which to use, and how to keep the task",
    short: "Compact vs clear",
    summary: "What /compact and /clear each keep, why Claude Code compacts so often, and when a handoff works better than both.",
    kind: "continue",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "recover-lost-claude-code-session",
    title: "Claude Code Lost Session? Recover the Work | Versolle",
    description: "Get a lost Claude Code session back with --continue or /resume, find out why it's missing, and recover the work from git when the transcript is gone for good.",
    h1: "How to recover a lost Claude Code session",
    short: "Recover a lost session",
    summary: "Reopen the session, find out why it's missing, and recover the work from git and memory files when the chat is gone.",
    kind: "continue",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "claude-code-multiple-computers",
    title: "Claude Code Sync Across Devices: What Syncs | Versolle",
    description: "Use Claude Code across devices without losing track: which settings, skills and sessions sync, how to carry the rest over, and how to pick up a task elsewhere.",
    h1: "How to use Claude Code on more than one computer",
    short: "Multiple computers",
    summary: "What stays on each machine, what syncs, how to carry your setup across, and how to continue a task on another computer.",
    kind: "continue",
    featured: true,
    published: "2026-12-21",
    checked: "2026-12-22",
  },
  {
    slug: "claude-code-multiple-accounts",
    title: "Claude Code Multiple Accounts: Work and Personal | Versolle",
    description: "Run Claude Code with a work and a personal account: switch with /login, keep both signed in with CLAUDE_CONFIG_DIR, and check which account a session is using.",
    h1: "How to use Claude Code with a work and a personal account",
    short: "Multiple accounts",
    summary: "Switch with /login, keep both signed in with separate config folders, and see which account or API key is in use.",
    kind: "continue",
    published: "2026-12-21",
    checked: "2026-12-23",
  },
  {
    slug: "resume-codex-session",
    title: "Codex Resume: Reopen a Session or Move the Task | Versolle",
    description: "Resume a Codex session with the right command, find one missing from the list, and carry the task on when the chat is on another PC or too long to be worth it.",
    h1: "How to resume a Codex session, and carry on when you can't",
    short: "Resume a Codex session",
    summary: "Every resume command, why a session goes missing from the list, and how to continue on another computer.",
    kind: "continue",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "codex-context-compaction",
    title: "Codex Context Compaction: Keep the Task Intact | Versolle",
    description: "See what Codex keeps when it compacts context, when it happens for each model, which settings change it, and how to stop a long task losing its place after.",
    h1: "Codex context compaction: keep the task when the window fills",
    short: "Codex context compaction",
    summary: "What Codex keeps when the context window fills, the settings that change it, and how to keep a long task on track.",
    kind: "continue",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "sync-codex-between-computers",
    title: "How to Sync Codex Between Computers: What Works | Versolle",
    description: "Codex has no built-in sync for chats or settings. See what stays on each computer, which files to carry across, and how to continue a Codex task on another one.",
    h1: "How to sync Codex between two computers",
    short: "Sync Codex between computers",
    summary: "What Codex keeps on each computer, which files are safe to carry across, and how to continue a task on the other one.",
    kind: "continue",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "claude-code-search-history",
    title: "Claude Code History: Search Your Past Sessions | Versolle",
    description: "Find an old Claude Code conversation: search the session picker, look in the transcript files, keep history past 30 days, and save what you'll need again.",
    h1: "How to search your Claude Code history and past sessions",
    short: "Search Claude Code history",
    summary: "Search the session picker, look inside the transcript files, and keep history longer than 30 days.",
    kind: "continue",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "claude-code-ignores-claude-md",
    title: "Claude Code Ignores CLAUDE.md? How to Fix It | Versolle",
    description: "Find out why Claude Code ignores your CLAUDE.md rules: check the file loads, rewrite the rules it skips, and turn the ones that matter into hooks that block.",
    h1: "Claude Code ignores CLAUDE.md: why, and how to fix it",
    short: "Claude Code ignores CLAUDE.md",
    summary: "Check that the file loads, fix the rules Claude skips, and turn the ones that matter into hooks.",
    kind: "control",
    featured: true,
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "claude-code-verify-work",
    title: "Make Claude Code Verify Its Work Before Done | Versolle",
    description: "Stop Claude Code saying done when the tests fail: give it a check it can run, set a goal, and add a tested Stop hook that sends failures back in Codex as well.",
    h1: "How to make Claude Code verify its work before it says done",
    short: "Verify work before done",
    summary: "Give Claude a check it can run, use /goal for one task, and add a Stop hook that sends failing tests back.",
    kind: "control",
    featured: true,
    published: "2026-12-22",
    checked: "2026-12-23",
  },
  {
    slug: "claude-code-multiple-agents",
    title: "Run Multiple Claude Code Agents on One Repo | Versolle",
    description: "Run several Claude Code agents at once without clashes: which built-in way to use, how worktrees keep edits apart, and how to stop two doing the same job.",
    h1: "How to run multiple Claude Code agents without duplicate work",
    short: "Run multiple agents",
    summary: "Subagents, agent view, teams and worktrees: which to use, and how to stop two agents doing the same job.",
    kind: "control",
    featured: true,
    published: "2026-12-22",
    checked: "2026-12-23",
  },
  {
    slug: "claude-code-memory",
    title: "Claude Code Memory: How It Works, How to Clean It | Versolle",
    description: "See what Claude Code remembers between sessions, where the files are, why some of it never loads, and how to clean out old notes before they mislead the agent.",
    h1: "How Claude Code memory works, and how to clean it up",
    short: "How Claude Code memory works",
    summary: "What CLAUDE.md and auto memory each keep, what loads at the start of a session, and how to clear out stale notes.",
    kind: "control",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
  {
    slug: "agents-md-vs-claude-md",
    title: "AGENTS.md vs CLAUDE.md: Keep One Set of Rules | Versolle",
    description: "See which file Claude Code and Codex each read, the AGENTS.md and CLAUDE.md setup that works for both, and what to keep out so your instructions stay true.",
    h1: "AGENTS.md vs CLAUDE.md: one set of rules for every agent",
    short: "AGENTS.md vs CLAUDE.md",
    summary: "Which file each agent loads, the setup that works for Claude Code and Codex, and what instruction files can't do.",
    kind: "compare",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "memory-mcp-for-claude-code-and-codex",
    title: "Memory MCP for Claude Code and Codex: 5 Options | Versolle",
    description: "Compare five ways to give Claude Code and Codex memory that lasts: what each stores, where it lives, what it costs, and which fits when you switch agents.",
    h1: "Memory MCP servers for Claude Code and Codex, compared",
    short: "Memory MCP servers",
    summary: "Built-in memory, the Knowledge Graph server, Basic Memory, Mem0 and Versolle: what each stores, where, and for whom.",
    kind: "compare",
    published: "2026-12-21",
    checked: "2026-12-23",
  },
  {
    slug: "claude-mem-alternatives",
    title: "claude-mem Alternatives for Claude Code and Codex | Versolle",
    description: "Compare six claude-mem alternatives by what they save, where it lives and what sync costs, plus the setting that lets Codex see what Claude Code remembered.",
    h1: "claude-mem alternatives, and when you should stay",
    short: "claude-mem alternatives",
    summary: "Six other ways to give your agents memory, by what each saves, where it lives and what it costs to sync.",
    kind: "compare",
    published: "2026-12-23",
    checked: "2026-12-23",
  },
  {
    slug: "claude-code-task-management",
    title: "Claude Code Task Management Across Sessions | Versolle",
    description: "Track Claude Code and Codex work across sessions: the built-in task list, TODO files, GitHub Issues or Linear over MCP, Task Master and Versolle, side by side.",
    h1: "Task management for Claude Code across sessions",
    short: "Task management",
    summary: "The built-in task list, TODO files, issue trackers over MCP, Task Master and Versolle, compared by how far they reach.",
    kind: "compare",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "beads-alternatives",
    title: "Beads Alternatives for Claude Code and Codex | Versolle",
    description: "Compare Beads alternatives for tracking agent work: what changed in Beads, why Claude Code tasks may be off for you, and which tool fits your team and repo.",
    h1: "Beads alternatives for Claude Code and Codex",
    short: "Beads alternatives",
    summary: "What changed in Beads, and other ways to track agent work, by where the tasks live and who can see them.",
    kind: "compare",
    published: "2026-12-23",
    checked: "2026-12-23",
  },
  {
    slug: "vibe-kanban-alternatives",
    title: "Vibe Kanban Alternatives After the Shutdown | Versolle",
    description: "Vibe Kanban's company closed, but the local app is still maintained. See what stopped working, whether to stay, and four alternatives for the board you used.",
    h1: "Vibe Kanban alternatives, and whether you need one",
    short: "Vibe Kanban alternatives",
    summary: "What the shutdown removed, what still works, and four other boards for coding agents, by the job you need done.",
    kind: "compare",
    published: "2026-12-22",
    checked: "2026-12-22",
  },
];

export const guidePath = (slug: string) => `/guides/${slug}`;

export const featuredGuides = guides.filter((guide) => guide.featured);

/** Three guides to read next: the ones after this in its own group, starting again at the top, so each gets links. */
export function relatedGuides(slug: string): Guide[] {
  const guide = guides.find((item) => item.slug === slug);
  const group = guides.filter((item) => item.kind === guide?.kind);
  const at = group.findIndex((item) => item.slug === slug);
  return [...group.slice(at + 1), ...group.slice(0, Math.max(at, 0))].slice(0, 3);
}

// Share sites keep a picture by its address: bump this when the pictures change, and run scripts/guide-images.mjs.
export const guideImageVersion = 1;

/** A guide's share image, drawn by scripts/guide-images.mjs from apps/web/art/guide-share.html. */
export function guideImage(slug: string) {
  const guide = guides.find((item) => item.slug === slug);
  return { path: `/share/guides/v${guideImageVersion}/${slug}.png`, width: 1200, height: 630, alt: guide ? `${guide.h1}, a Versolle guide` : "A Versolle guide" };
}

export const guidesHub = {
  path: "/guides",
  title: "Guides for Claude Code and Codex Workflows | Versolle",
  description:
    "Practical guides for Claude Code and Codex: hand off between sessions, switch at a usage limit, make rules stick, run agents in parallel and compare tools.",
} satisfies PublicPage;
