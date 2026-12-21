# Versolle Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task.

**Goal:** Give the public pages and the app the approved dark look, with all interface code in React and Tailwind.

**Architecture:** Astro renders React components on the server for `/`, `/pricing` and `/docs`. `/login`, `/invite/*` and `/app/*` are thin Astro routes that start one browser-only React app using React Router. One Tailwind theme file holds the tokens.

**Tech Stack:** Astro 7, React 19, Tailwind 4, React Router, lucide-react, Geist, Cloudflare Workers and D1.

**Spec:** `docs/superpowers/specs/2026-12-20-versolle-redesign-design.md`

## Global Constraints

- pnpm only. Logic worth testing lives in `.ts` files, because the test runner can't load `.tsx`.
- Merging to `main` deploys. Tasks 1-2 are pull request 1 (branch `redesign-landing`), tasks 3-5 are pull request 2 (branch `redesign-app`, on top of it).
- No page loads both stylesheets. Addresses come from `siteUrl`, never a fixed host.
- Amber only for handoffs, the Active dot, the logo and focus rings.
- Page titles, descriptions and addresses don't change.

## Review Focus

1. A request fails while someone is typing: what they typed stays, and they see why it failed.
2. A session ends in the middle of work: sign-in returns to the same screen.
3. A project with more than 100 items loads.
4. An address that doesn't exist, or a deleted item, shows a message and a way back.
5. Long titles, branch names and tokens don't push the page sideways at 360px.

### Task 1: Theme and public pages

**Files:** create `src/styles/theme.css`, `src/components/ui/{Logo,Button,CodeBox}.tsx`, `src/components/site/{SiteFrame,Hosting,Questions,HomePage,HeroFlow,AgentTabs,PricingPage,DocsPage}.tsx`. Modify `Base.astro`, `index.astro`, `pricing.astro`, `docs.astro`. Delete `src/pages/mock`, `src/components/landing`, `landing.css`, `SiteNav.astro`.

**Produces:** `LinkButton({href, quiet, children})`, `Logo({href})`, `CodeBox({code, label})`, `SiteFrame({children})`. Settings passed as `{mcpUrl, onSale, invitesNeedPlan}`.

- [ ] Move the tokens to `:root`, build the pages, keep `global.css` only on sign-in, invite and app pages
- [ ] `pnpm test` passes, and the three billing states show the right words

### Task 2: Icons and share image

**Files:** `public/favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, `share-2.png`, `art/share.html`, `src/lib/site.ts` (`shareImage.path = "/share-2.png"`).

- [ ] Draw, open and look at each one. `site.test.mts` checks the size

### Task 3: Home data and large projects

**Files:** `src/lib/api.ts`, `tests/support/relay.mts` (refuse more than 100 values, as D1 does), `tests/work-lists.test.mts`.

- [ ] Failing tests: `GET projects/app` with 101 items returns 200 and the last item's handoff; `GET home` items have `latestHandoff` and `lastSession`, and `inFlight[0].workItem` is `{title, status}`
- [ ] Look up in batches of 90, then both pass

### Task 4: App core

**Files:** create `src/app/{paths,api,types}.ts`, `src/app/{App,Shell}.tsx`, `src/components/ui/{controls,feedback,Dialog}.tsx`, `tests/app-paths.test.mts`.

**Produces:** `signInPath(location: {pathname, search}): string`, `afterSignIn(search: string): string`, `opensCapture(event): boolean`, `api<T>(path, init?)`, `useApi<T>(path)` returning `{data, error, reload}`.

- [ ] Failing tests: `signInPath({pathname:"/app/work/1",search:"?a=1"})` is `/login?next=%2Fapp%2Fwork%2F1%3Fa%3D1`; `afterSignIn("?next=//evil.com")` is `/app`; Ctrl+C doesn't open Capture and C does
- [ ] Implement, then pass

### Task 5: Screens

**Files:** create `src/app/screens/*.tsx`, one per screen. Replace the three Astro routes. Delete `RelayApp.tsx`, `global.css`, `Brand.astro`, `app/index.astro`.

- [ ] Every action in the old `RelayApp.tsx` exists in the new screens
- [ ] Context and rule edits send only the field that changed
- [ ] Walk through the spec's list of actions in the local app at 1440px and 375px
