import { GitCommitHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { featuredGuides, guidePath } from "../../lib/guides";
import { useCasePath, useCases } from "../../lib/use-cases";
import { LinkButton } from "../ui/Button";
import HeroFlow from "./HeroFlow";
import Hosting, { teamAnswer, type Billing } from "./Hosting";
import Questions from "./Questions";
import SiteFrame, { selfHostUrl, shell } from "./SiteFrame";

function Hero() {
  return (
    <section className={`${shell} pt-16 sm:pt-24`}>
      <div className="max-w-[820px]">
        <h1 className="text-[40px] leading-[1.06] font-medium tracking-[-0.035em] text-balance sm:text-[60px]">Switch coding agents without explaining your project again</h1>
        <p className="mt-6 max-w-[640px] text-lg leading-relaxed text-pretty text-muted">Versolle keeps your project's context, rules, tasks and latest handoff in one place. The next agent picks up where the last one stopped, on any of your computers.</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <LinkButton href="/login">Start your workspace</LinkButton>
          <LinkButton href={selfHostUrl} kind="quiet">Host it yourself for free</LinkButton>
        </div>
        <p className="mt-5 text-sm text-faint">Open source. Works with Claude Code, Codex, Grok and other MCP clients.</p>
      </div>
      <div className="relative mt-16 before:absolute before:inset-x-[20%] before:top-0 before:h-full before:bg-[radial-gradient(closest-side,rgb(240_176_64/0.13),transparent)]">
        <HeroFlow />
      </div>
    </section>
  );
}

const board: { status: string; dot: string; cards: { type: string; number: string; title: string; who: string; note?: string }[] }[] = [
  { status: "Next", dot: "border border-faint", cards: [
    { type: "Feature", number: "ENG-45", title: "Export invoices as CSV", who: "Unassigned" },
    { type: "Task", number: "ENG-44", title: "Move image uploads to R2", who: "Unassigned" }] },
  { status: "Active", dot: "bg-handoff", cards: [
    { type: "Issue", number: "ENG-42", title: "Retry failed webhooks", who: "You", note: "Claimed by Codex, 12 min ago" }] },
  { status: "Blocked", dot: "bg-bad", cards: [
    { type: "Task", number: "ENG-39", title: "Switch to the live payment keys", who: "You", note: "Add the live keys in the dashboard" }] },
  { status: "Built", dot: "bg-ok", cards: [
    { type: "Feature", number: "ENG-37", title: "Invite teammates by link", who: "You", note: "Verified · PR 34" },
    { type: "Issue", number: "ENG-41", title: "Login loops on Safari", who: "You", note: "Unverified · PR 36" }] },
];

function Board() {
  return (
    <section className={`${shell} pt-32 sm:pt-40`}>
      <div className="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
        <h2 className="text-3xl leading-tight font-medium tracking-[-0.03em] text-balance sm:text-[42px]">See what you and your agents are working on</h2>
        <p className="max-w-[520px] text-[17px] leading-relaxed text-muted">Issues, tasks, ideas and features share one board. Each card shows who has it and where it stands, so you can spot what needs you and what's ready to ship. Put Next in order, and agents get it in that order. Tell an agent to finish ENG-42, and it opens that ticket.</p>
      </div>
      <div className="mt-12 overflow-x-auto rounded-xl border border-line bg-surface shadow-window" tabIndex={0} role="region" aria-label="Example board">
        <div className="grid min-w-[900px] grid-cols-4 divide-x divide-line">
          {board.map((column) => (
            <div key={column.status} className="min-h-[340px] p-4">
              <p className="flex items-center gap-2 text-sm font-medium"><span className={`size-2 rounded-full ${column.dot}`} />{column.status}<span className="font-normal text-faint">{column.cards.length}</span></p>
              <div className="mt-4 space-y-2.5">
                {column.cards.map((card) => (
                  <div key={card.title} className="rounded-lg border border-line bg-raised p-3.5">
                    <p className="text-xs text-faint">{card.type}</p>
                    <p className="mt-1 text-sm leading-snug font-medium"><span className="font-normal whitespace-nowrap text-muted">{card.number}</span> {card.title}</p>
                    {card.note && <p className="mt-2 text-[13px] leading-snug text-muted">{card.note}</p>}
                    <p className="mt-3 text-xs text-faint">{card.who}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Split({ title, body, flip, children }: { title: string; body: string; flip?: boolean; children: ReactNode }) {
  return (
    <section className={`${shell} grid items-center gap-10 pt-32 sm:pt-40 lg:grid-cols-2 lg:gap-20`}>
      <div className={flip ? "lg:order-2" : ""}>
        <h2 className="text-3xl leading-tight font-medium tracking-[-0.03em] text-balance sm:text-4xl">{title}</h2>
        <p className="mt-5 max-w-[480px] text-[17px] leading-relaxed text-muted">{body}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

const rules = [
  ["Run the tests before every commit", "Workspace"],
  ["Use pnpm for every install", "Workspace"],
  ["Ask before changing the database schema", "Repo"],
  ["Keep API errors in plain language", "Repo"],
];

function Brief() {
  return (
    <div className="rounded-xl border border-line bg-surface shadow-window">
      <p className="border-b border-line px-5 py-3.5 text-sm font-medium">Rules</p>
      <ul className="divide-y divide-line">
        {rules.map(([rule, scope]) => <li key={rule} className="flex items-center justify-between gap-4 px-5 py-3.5 text-sm"><span>{rule}</span><span className="text-[13px] text-faint">{scope}</span></li>)}
      </ul>
      <p className="border-y border-line px-5 py-3.5 text-sm font-medium">Context</p>
      <div className="px-5 py-4">
        <p className="text-sm font-medium">How billing works</p>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">Payments come in through webhooks. Each one is checked, saved once, then applied to the workspace's plan.</p>
      </div>
    </div>
  );
}

function Recovery() {
  const commits = [["c93be10", "Add the import form"], ["41fa7d8", "Read CSV files in chunks"], ["e07b25c", "Show rows that failed"]];
  return (
    <div className="rounded-xl border border-line bg-surface p-5 shadow-window">
      <p className="flex items-center justify-between text-sm"><span className="font-medium">Import customers from CSV</span><span className="text-bad">Session lost</span></p>
      <ol className="mt-5 space-y-4 border-l border-line pl-5">
        {commits.map(([hash, text]) => (
          <li key={hash} className="relative text-sm">
            <GitCommitHorizontal aria-hidden className="absolute top-0.5 -left-[28.5px] size-4 bg-surface text-faint" />
            {text} <span className="ml-1.5 font-mono text-xs text-faint">{hash}</span>
          </li>
        ))}
      </ol>
      <div className="mt-6 rounded-lg border border-handoff-line bg-handoff-surface p-4">
        <p className="text-sm font-medium text-handoff">Handoff recovered from git</p>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">3 commits, the last one “Show rows that failed”. Read them, then carry on from there.</p>
      </div>
    </div>
  );
}

const questions: [string, string][] = [
  ["What does Versolle see of my code?", "The Claude Code plugin and the git hook never send your files. They send names and results: the repo address, branch, commit messages, file names and computer name, and from the plugin also which checks passed. From a repo you haven't added, the plugin reports only that a session started: the repo's address, your computer's name and a few technical ids. The privacy policy lists every field. Notes, tasks, comments and handoffs hold whatever your agent writes in them. Signing in with GitHub grants access to your repos, which Versolle uses to show branches, pull requests and issues."],
  ["Can two agents take the same task?", "Only one session can hold a task. The next one can claim it once a handoff is saved, or take over if the first session is gone."],
  ["How many tokens does it use?", "A normal session makes two or three Versolle calls: one to claim the task, one to leave the handoff, and sometimes one to pick from the list. The git hook records commits without using tokens."],
];

/** `children` is the connect box, which the page gives its own script. */
export default function HomePage({ billing, children }: { billing: Billing; children?: ReactNode }) {
  return (
    <SiteFrame path="/">
      <Hero />
      <Board />
      <Split title="Write the brief once and every agent starts from it" body="Keep your project's context and rules in Versolle. An agent gets them with its task when it claims work, so you don't paste them into each new chat."><Brief /></Split>
      <Split flip title="Keep the work when a session dies" body="An agent that crashes can't leave a handoff. With the git hook installed, Versolle already has its commits, and the next agent can take over from the last one."><Recovery /></Split>
      <section className={`${shell} pt-32 sm:pt-40`}>
        <div className="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
          <h2 className="text-3xl leading-tight font-medium tracking-[-0.03em] text-balance sm:text-[42px]">Pick up any project without a briefing</h2>
          <p className="max-w-[520px] text-[17px] leading-relaxed text-muted">For work that moves between teammates, between clients, or has to stay in your own account.</p>
        </div>
        <ul className="mt-12 grid gap-4 md:grid-cols-3">
          {useCases.map((item) => (
            <li key={item.slug}>
              <a href={useCasePath(item.slug)} className="flex h-full flex-col rounded-xl border border-line bg-surface p-6 transition-colors hover:bg-raised">
                <span className="text-lg leading-snug font-medium">{item.short}</span>
                <span className="mt-2 leading-relaxed text-muted">{item.summary}</span>
              </a>
            </li>
          ))}
        </ul>
        <a href="/use-cases" className="mt-6 inline-flex min-h-11 items-center font-medium">All use cases</a>
      </section>
      <Split title="Connect once, and every repo on that computer is covered" body="Create a token in Settings and run the commands for your agent. It can then claim tasks, read your rules and leave handoffs. In Claude Code, a finished task also shows whether your checks passed.">{children}</Split>
      <section className={`${shell} pt-32 sm:pt-40`}>
        <h2 className="mb-12 max-w-[640px] text-3xl leading-tight font-medium tracking-[-0.03em] text-balance sm:text-[42px]">Sign in and start, or keep it on your own account</h2>
        <Hosting {...billing} cta={{ href: "/pricing", label: "See pricing" }} />
      </section>
      <section className={`${shell} pt-32 sm:pt-40`}>
        <div className="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
          <h2 className="text-3xl leading-tight font-medium tracking-[-0.03em] text-balance sm:text-4xl">Guides for Claude Code and Codex, with or without Versolle</h2>
          <p className="max-w-[520px] text-[17px] leading-relaxed text-muted">Carry work between agents and computers, make your rules stick, and check that done means done.</p>
        </div>
        <ul className="mt-10 grid divide-y divide-line border-y border-line md:grid-cols-2 md:divide-y-0">
          {featuredGuides.slice(0, 6).map((guide) => (
            <li key={guide.slug} className="md:border-b md:border-line md:odd:pr-10 md:even:pl-10 md:[&:nth-last-child(-n+2)]:border-b-0">
              <a href={guidePath(guide.slug)} className="block py-6">
                <span className="text-lg leading-snug font-medium">{guide.h1}</span>
                <span className="mt-1.5 block leading-relaxed text-muted">{guide.summary}</span>
              </a>
            </li>
          ))}
        </ul>
        <a href="/guides" className="mt-6 inline-flex min-h-11 items-center font-medium">All guides</a>
      </section>
      <Questions title="Before you connect an agent" items={[...questions, ["Can my team use it?", teamAnswer(billing)]]} />
      <section className={`${shell} py-32 sm:py-44`}>
        <h2 className="max-w-[760px] text-4xl leading-[1.08] font-medium tracking-[-0.035em] text-balance sm:text-[56px]">Let your next agent start where the last one stopped</h2>
        <div className="mt-9 flex flex-wrap gap-3"><LinkButton href="/login">Start your workspace</LinkButton><LinkButton href="/docs" kind="quiet">Read the docs</LinkButton></div>
      </section>
    </SiteFrame>
  );
}
