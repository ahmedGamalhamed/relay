export const siteName = "Versolle";
export const repoUrl = "https://github.com/ahmedGamalhamed/relay";

export const shareImage = {
  // Share sites keep a picture by its address, so a new picture needs a new file name.
  path: "/share-2.png",
  width: 1200,
  height: 630,
  alt: "Versolle: switch coding agents without explaining your project again",
};

export type PublicPage = { path: string; title: string; description: string };

// The hosted team plan, per workspace. Keep each amount equal to its Paddle price:
// PADDLE_PRICE_ID for monthly, PADDLE_YEARLY_PRICE_ID for yearly.
const monthly = 19;
const yearly = 199;
export const teamPrice = {
  currency: "USD",
  monthly: { amount: monthly, text: `$${monthly} a month` },
  yearly: { amount: yearly, text: `$${yearly} a year`, saving: `$${monthly * 12 - yearly}` },
  text: `$${monthly} a month or $${yearly} a year per workspace`,
};

// The pages search engines may list. Every other page is noindex and stays out of the sitemap.
export const publicPages = {
  home: {
    path: "/",
    title: "AI Coding Agent Handoffs and Shared Context | Versolle",
    description:
      "Switch between Claude, Codex, Grok and your own computers without explaining the project again. Versolle keeps context, rules, tasks and handoffs together.",
  },
  pricing: {
    path: "/pricing",
    title: "Pricing: Free to Self-Host, Open Source | Versolle",
    description:
      "See what Versolle costs. Run the full open source workspace for coding agents on your own Cloudflare account for free, or let us host it and just sign in.",
  },
  docs: {
    path: "/docs",
    title: "Connect Claude Code or Codex Over MCP | Versolle Docs",
    description:
      "Connect Claude Code, Codex or another MCP client to Versolle with a token and one command. Each session then starts from your rules, context and latest handoff.",
  },
} satisfies Record<string, PublicPage>;

// The pricing page's title and description while the team plan is on sale, so search results show the price.
export const pricingOnSale = {
  ...publicPages.pricing,
  title: "Pricing: $19 a Month for Teams, Free to Self-Host | Versolle",
  description:
    "Versolle is $19 a month or $199 a year per workspace, so your team and its agents share one context, rules and handoffs. Use it alone or self-host it free.",
} satisfies PublicPage;

export function siteUrl(path: string, appUrl: string | undefined, requestUrl: URL) {
  return new URL(path, appUrl || requestUrl.origin).href;
}
