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
  /** "use-case" answers a job people are doing; "compare" helps someone choose a tool. */
  kind: "use-case" | "compare";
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
    kind: "use-case",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "claude-code-usage-limit",
    title: "Claude Code Usage Limit Hit? Switch to Codex | Versolle",
    description: "Hit the Claude Code usage limit mid-task? See how the 5-hour and weekly limits work, what each option costs, and how to carry on in Codex without starting over.",
    h1: "Claude Code usage limit reached: how to keep working",
    short: "Claude Code usage limit",
    summary: "How the 5-hour and weekly limits work, your options when you hit one, and how to carry on in Codex without starting over.",
    kind: "use-case",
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
    kind: "use-case",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "recover-lost-claude-code-session",
    title: "Claude Code Lost Session? Recover the Work | Versolle",
    description: "Get a lost Claude Code session back with --continue or /resume, find out why it's missing, and recover the work from git when the transcript is gone for good.",
    h1: "How to recover a lost Claude Code session",
    short: "Recover a lost session",
    summary: "Reopen the session, find out why it's missing, and recover the work from git and memory files when the chat is gone.",
    kind: "use-case",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "claude-code-multiple-computers",
    title: "Claude Code on Multiple Computers: What Syncs | Versolle",
    description: "Use Claude Code on a laptop and a desktop without losing track: what syncs, what stays on each machine, how to carry setup across, and how to pick up a task.",
    h1: "How to use Claude Code on more than one computer",
    short: "Multiple computers",
    summary: "What stays on each machine, what syncs, how to carry your setup across, and how to continue a task on another computer.",
    kind: "use-case",
    published: "2026-12-21",
    checked: "2026-12-21",
  },
  {
    slug: "claude-code-multiple-accounts",
    title: "Claude Code Multiple Accounts: Work and Personal | Versolle",
    description: "Run Claude Code with a work and a personal account: switch with /login, keep both signed in with CLAUDE_CONFIG_DIR, and check which account a session is using.",
    h1: "How to use Claude Code with a work and a personal account",
    short: "Multiple accounts",
    summary: "Switch with /login, keep both signed in with separate config folders, and see which account or API key is in use.",
    kind: "use-case",
    published: "2026-12-21",
    checked: "2026-12-21",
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
    checked: "2026-12-21",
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
];

export const guidePath = (slug: string) => `/guides/${slug}`;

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
    "Practical guides for working with Claude Code and Codex: hand off between sessions, switch agents at a usage limit, recover lost work and compare memory tools.",
} satisfies PublicPage;
