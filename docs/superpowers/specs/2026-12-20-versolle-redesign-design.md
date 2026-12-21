# Versolle redesign: dark, React and Tailwind

Status: waiting for approval
Mockup: `apps/web/src/pages/mock/dark.astro` on branch `redesign-landing` (run `pnpm run dev`, open `/mock/dark`)

## Why

The owner says the current design looks cheap, and asked for a look at Linear and its competitors. The comparison found the causes: the product is never shown, the headline is very heavy, every menu link is a boxed button, the colors are muddy, and the page is one screen long with no footer.

Success is a site and app that a developer who uses Linear would take seriously, and a home page that shows in a few seconds what a handoff is.

## What the owner decided

1. The dark mockup is the direction.
2. All interface code is React and Tailwind.
3. Astro server pages are only for the pages search engines list.

Everything else here is a proposal, approved along with this document. Calls worth checking are marked **(call)**.

## Goals

- Home, pricing, docs, sign-in, invite and every workspace screen share one look.
- The public pages keep their addresses, titles, descriptions and search tags, and their content is in the HTML before any script runs.
- The old stylesheet (`global.css`) and Google Fonts are gone at the end.
- Everything people can do today still works.

## Not in this work

- A light theme. The light mockup is deleted.
- Changes to the database, MCP tools, git hook or billing. The API changes only where pull request 2 lists it.
- New product features.
- Renaming `relay` in code, commands or settings.

## What would make it a failure

- It reads as a copy of Linear. The handoff and its amber color are what make it ours.
- It shows something untrue: invented customers, quotes or numbers, or a feature that doesn't exist. Example tasks in pictures are fine.
- Someone loses work or can't sign in after the app moves over.

## Constraints

- pnpm only. Tests run with `pnpm test` (Node's test runner, which can't load `.tsx`, so logic worth testing goes in `.ts` files).
- Runs on Cloudflare Workers through Astro 7 and `@astrojs/cloudflare`. React 19 and Tailwind 4.
- **Merging to `main` deploys**, so each pull request must be complete and safe by itself.
- People host their own copies. Nothing may assume `versolle.com`: addresses come from `PUBLIC_APP_URL` through `siteUrl`.
- `tests/site.test.mts` checks titles, descriptions, the share image and that only listed pages can be indexed. Those rules stay.

## Approaches considered

**Look**

| Option | Trade-off |
| --- | --- |
| **Dark (picked)** | The handoff card is the only strong color, so it draws the eye. Closer to Linear |
| Light | Less like Linear, but its amber panel competes with the handoff card |

**How the app is served**

| Option | Trade-off |
| --- | --- |
| **One React app, opened by thin Astro routes (proposed)** | The routes for `/login`, `/invite/*` and `/app/*` only return an empty page that starts the React app. They render no interface. One build and one deploy, as now |
| A separate Vite app next to Astro | No Astro file at all for the app, but two builds, two dev servers and extra routing in the Worker, with no difference visitors can see |
| Keep a page load for every screen, as now | Least work, but every click reloads the whole workspace |

**Delivery**

Two pull requests: public pages first, then the app. One large pull request would be harder to review, and it would hold back the public pages until the whole app is done. Between the two, the public pages are new and the app still has the old look. That is expected.

## The shared look

The values are in the mockup's `landing.css`, `data-theme="dark"`. They become the only theme.

- **Color:** near-black background, two slightly lighter surfaces, thin translucent borders, off-white text, two grays. Main buttons are off-white with dark text.
- **Amber means handoff.** Used on handoff cards, the Active status dot, the logo and the keyboard focus ring. Never on ordinary buttons or links. Green means done or live, red means blocked or failed.
- **Type:** Geist for text, Geist Mono for code, commits and tool names. Hosted with the site. Headings are medium weight with slightly tight letters.
- **Shape:** 8px corners on buttons and cards, 12px on panels. Shadows only on things that float.
- **Icons:** `lucide-react`, 16px in the app.
- **Motion:** the handoff card slides in once on the home page. Elsewhere only short hover and open transitions. All of it is off for people who ask for reduced motion.
- **Logo:** the mockup's two-stroke V, with the second stroke in amber. **(call)** It replaces the V in a square everywhere, including the icon files.

Shared parts live in `apps/web/src/components/ui/`: button, text field, select, panel, status, dialog, tabs, code box with copy, empty state, error message, logo. Use the browser's own `<dialog>`, `<select>` and `<details>` rather than a component library. **(call)**

## Pull request 1: public pages

**Setup**
- Tailwind through `@tailwindcss/vite`, with one stylesheet of tokens for the new pages.
- `Base.astro` keeps the head tags and stops importing a stylesheet or fonts. Each page imports its own, so the old app keeps `global.css` and its fonts until pull request 2. No page loads both stylesheets.
- The mock pages, the light values and the theme switch are deleted.

**Every public page**
- An Astro file that reads settings and passes them to React components, which render on the server. Only parts that need a script load one: copy buttons, agent tabs and the phone menu.
- Header: logo, Docs, Pricing, GitHub, Open workspace. On phones the links move into a menu button; Open workspace stays visible.
- Footer: as in the mockup.

**Home:** the mockup's sections, order and words. Two parts depend on settings, as the pricing page does today:
- "Hosted by us" says "Free today" while no paid plan is on sale. This replaces the mockup's "Free until a paid plan opens", which suggests everyone will have to pay: in the code, the plan only unlocks inviting teammates. When a plan is on sale, it says the plan is for inviting your team, and links to pricing.
- "Can my team use it?" says inviting needs the paid plan when `hostedBillingEnabled()` is true. On versolle.com `RELAY_HOSTED` is unset, so today the answer is yes and invites are free. It stays unset until Paddle works.

**(call)** The pages don't promise that working alone stays free forever, because that is a pricing decision nobody has made.

**Pricing:** the same facts and the same three states as today, with the "Free today" wording above, in the home page's two-column hosting layout, followed by the questions about cost and teams.

**Docs:** one page with the same content. A section list stays beside the text on wide screens. Each command is in a code box with a copy button. Claude Code and Codex commands use the site's own address.

**Icons and share image:** new `favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, and `share-2.png` drawn from an updated `art/share.html`. A new file name is needed because share sites cache pictures. `theme-color` becomes the new background. Someone opens the share image and looks at it before merging.

**After it deploys:** submit `/`, `/pricing` and `/docs` to IndexNow.

## Pull request 2: the app

**Structure**
- Three thin Astro routes, `login`, `invite/[token]` and `app/[...slug]`, start the same React app. All stay `noindex`.
- React Router, used only in the browser, moves between screens without reloading. Every current address keeps working, because emails, notifications and bookmarks use them.
- `RelayApp.tsx` (about 1,000 lines) is split: one file per screen, plus one for API calls and their types.
- `global.css`, `Brand.astro`, the old fonts and `app/index.astro` are deleted.

**Frame**

```
┌───────────────┬──────────────────────────────────────────────┐
│ V  Acme    ▾  │ Billing                        [+ Add work]  │
│ Search  Ctrl K│ Board  List  Issues  GitHub  Context         │
│ Home          ├────────────┬────────────┬──────────┬─────────┤
│ Inbox         │ ○ Next   2 │ ● Active 1 │ ● Blocked│ ● Built │
│ Needs you     │ ┌────────┐ │ ┌────────┐ │          │         │
│ In flight     │ │ task   │ │ │ task   │ │          │         │
│ Notifications │ └────────┘ │ │ handoff│ │          │         │
│ Projects      │            │ └────────┘ │          │         │
│  Billing      │            │            │          │         │
│ Settings      │            │            │          │         │
└───────────────┴────────────┴────────────┴──────────┴─────────┘
```

On phones the sidebar opens from a menu button, and the board scrolls sideways.

**Screens.** Each keeps its current content and actions.
- **Sign in:** GitHub button, and the local developer form only when the server says it's on.
- **Invite:** the same four outcomes: missing, sign in first, wrong account, accept.
- **Home, Inbox, Needs you, In flight:** compact rows with status, title, project, who has it and the latest handoff.
- **Notifications:** the same compact rows with title, text and read state.
- **Project:** name and tabs on top. **(call)** Description and repo address move behind an Edit button instead of always being a form.
- **Board:** all seven statuses, drag to move, the same filters.
- **Work item:** title, text, activity and comments on the left. Status, assignee, priority, rules and the Claim, Resume or Take over button on the right. The latest handoff sits at the top in the amber card from the home page, because it's what people come to read.
- **Leave a handoff:** **(call)** shows summary and next action first, with the other eight fields behind "Add details".
- **Context and rules, Settings:** the same content in the new look.

**API changes**, all in `apps/web/src/lib/api.ts`:
- `GET /api/home` returns its work items with the latest handoff and last session, as `/api/work` already does, and gives each session in flight its work item's title and status. Fields are only added.
- The handoff and session lookup (`withLatestHandoffs`) runs in batches. It sends one value per work item, and Cloudflare D1 allows 100 per query, so a project with more than 100 items probably fails to load today. Not reproduced yet: the builder confirms it first.
- Notifications keep their current fields, so those rows show title, text and read state only.

**Problems fixed on the way**, because these screens are being rewritten anyway:
1. Editing a context page's or rule's title and then its text puts the old title back, and the reverse. Send only the field that changed; the API already accepts that.
2. Ctrl+C outside a text field opens Capture and blocks copying. Only a plain C should open it.
3. Failed requests are ignored, so a screen can say "Loading…" forever. Every screen gets loading, empty and error states, with a way to try again. If a save fails, say so and keep what was typed.
4. When a session runs out, sign-in forgets where you were. It should return you there.
5. Removing a teammate happens at once. Ask first.
6. Browser `alert` and `confirm` boxes become in-page messages and dialogs.

## Quality bar for both

- Works from 360px wide, with no sideways page scrolling.
- Text contrast is at least 4.5:1. Everything works by keyboard, with visible focus. Dialogs hold focus and close with Escape. The board isn't the only way to change status: the work item's status menu does it too.
- Public pages can be read and followed with scripts off.

## Checks

**Both:** `pnpm test`, `pnpm run build`, and a look at every changed page at 375px and 1440px with no console errors.

**Pull request 1:** the site tests still pass, updated for the new file layout. Built pages are checked for title, description, canonical and share tags. Pricing and home are checked with billing off, hosted without a plan on sale, and on sale.

**Pull request 2:** new tests for the pure logic: what each address opens, the return address after sign-in, and what an edit sends. API tests cover the added home fields and a project with more than 100 items. Then a walk through the local app: sign in, create a project, add work, drag it, claim it, leave a handoff, comment, edit a title and then its text, create a token, invite someone and accept as them, switch workspace, sign out. Sign-in with the real GitHub is checked by the owner after deploy, since it needs a real account.

## Left to the builder

File names inside the folders above, exact spacing, hover details, how screens load data, and the order of work within each pull request.
