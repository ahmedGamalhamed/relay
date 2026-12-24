import type { PublicPage } from "./site";

/**
 * The pages at /use-cases/<slug>: who Versolle is for and what changes for them. Each body is
 * apps/web/src/use-cases/<slug>.md. A how-to that helps someone who never signs up is a guide instead (lib/guides.ts).
 */
export type UseCase = {
  slug: string;
  /** The search result title, 45 to 60 characters, search phrase first and the brand last. */
  title: string;
  /** The search result description, 150 to 160 characters, saying what the reader gets. */
  description: string;
  h1: string;
  /** The line under the heading. */
  lead: string;
  /** The short name used in menus and link lists. */
  short: string;
  /** One sentence for the use cases page and the home page. */
  summary: string;
  /** Guides that go into the how-to, by slug. */
  guides: string[];
  published: string;
  checked: string;
};

export const useCases: UseCase[] = [
  {
    slug: "teams",
    title: "Shared Context for Teams Using Coding Agents | Versolle",
    description: "Give every teammate's Claude Code or Codex the same rules, notes and tasks. See who has what, pick up each other's work, and pay one price for the workspace.",
    h1: "One shared context for your team's coding agents",
    lead: "Everyone's agent starts from the same rules, notes and open work, whichever agent they use. When someone stops halfway, a teammate's agent can carry on from their handoff.",
    short: "Small teams",
    summary: "Every teammate's agent gets the same rules, notes and open work, and can carry on from a colleague's handoff.",
    guides: ["claude-code-multiple-agents", "claude-code-ignores-claude-md", "claude-code-task-management"],
    published: "2026-12-22",
    checked: "2026-12-23",
  },
  {
    slug: "client-projects",
    title: "Claude Code for Freelancers and Client Projects | Versolle",
    description: "Move between client projects without briefing your agent again. Each repo keeps its own rules, notes, tasks and last handoff, ready when you come back to it.",
    h1: "Switch between client projects without briefing your agent again",
    lead: "Each client's repo keeps its own rules, notes, tasks and last handoff. Open it after three weeks away, and your agent starts from where you stopped.",
    short: "Client projects",
    summary: "Each client's repo keeps its own rules, notes and last handoff, ready when you come back to it weeks later.",
    guides: ["claude-code-multiple-accounts", "claude-code-handoff", "claude-code-multiple-computers"],
    published: "2026-12-22",
    checked: "2026-12-23",
  },
  {
    slug: "self-hosted",
    title: "Self-Hosted Memory and Tasks for Coding Agents | Versolle",
    description: "Keep your agents' notes, rules, tasks and handoffs in your own Cloudflare account. Every feature is included, the code is open source, and no plan is needed.",
    h1: "Self-host your coding agents' memory and task board",
    lead: "Run the whole of Versolle on your own Cloudflare account. Your project notes, rules and handoffs stay in your database, every feature is included, and there's no plan to buy.",
    short: "Self-hosting",
    summary: "Run every feature on your own Cloudflare account, so project notes and handoffs stay in your database.",
    guides: ["memory-mcp-for-claude-code-and-codex", "claude-code-and-codex", "vibe-kanban-alternatives"],
    published: "2026-12-22",
    checked: "2026-12-22",
  },
];

export const useCasePath = (slug: string) => `/use-cases/${slug}`;

/** A use case's share image, drawn by scripts/guide-images.mjs. Bump the version when a picture changes. */
export function useCaseImage(slug: string) {
  const page = useCases.find((item) => item.slug === slug);
  return { path: `/share/use-cases/v1/${slug}.png`, width: 1200, height: 630, alt: page ? `${page.h1}, with Versolle` : "Versolle" };
}

export const useCasesHub = {
  path: "/use-cases",
  title: "Use Cases: Teams, Client Work and Self-Hosting | Versolle",
  description:
    "See how Versolle fits the way you work with Claude Code and Codex: alone across computers, in a small team, between client projects, or on your own server.",
} satisfies PublicPage;
