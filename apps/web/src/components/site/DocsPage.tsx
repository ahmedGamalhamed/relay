import type { ReactNode } from "react";
import { guidePath, guides } from "../../lib/guides";
import { repoUrl } from "../../lib/site";
import SiteFrame, { selfHostUrl, shell } from "./SiteFrame";

const link = "text-fg underline decoration-faint underline-offset-4 transition-colors hover:decoration-fg";
const InlineCode = ({ children }: { children: string }) => <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-[0.88em] text-fg">{children}</code>;

// Guides that pick up where these steps stop, in the order a new user meets the problem.
const nextGuides = ["claude-code-and-codex", "claude-code-handoff", "claude-code-multiple-computers", "claude-code-usage-limit", "recover-lost-claude-code-session"]
  .map((slug) => guides.find((guide) => guide.slug === slug))
  .filter((guide) => guide !== undefined);
const recover = guides.find((guide) => guide.slug === "recover-lost-claude-code-session");

type Boxes = Record<"claude" | "codex" | "signInClaude" | "signInCodex" | "signInUrl" | "bridge" | "hook", ReactNode>;

/** Each box is a command with its own copy script, passed in by the page. */
export default function DocsPage({ claude, codex, signInClaude, signInCodex, signInUrl, bridge, hook }: Partial<Boxes>) {
  const signIn = (
    <div className="space-y-5 leading-relaxed text-muted">
      <div><p className="mb-3"><span className="text-fg">Claude Code:</span> run this once on each computer, then type <InlineCode>/mcp</InlineCode> in Claude Code, pick relay and choose Authenticate.</p>{signInClaude}</div>
      <div><p className="mb-3"><span className="text-fg">Codex:</span> paste this into <InlineCode>~/.codex/config.toml</InlineCode>, then run <InlineCode>codex mcp login relay</InlineCode>.</p>{signInCodex}</div>
      <div><p className="mb-3"><span className="text-fg">claude.ai and other apps that add a server by its address:</span> add this address and sign in when it asks.</p>{signInUrl}</div>
    </div>
  );
  const sections: { id: string; title: string; text: ReactNode; box?: ReactNode }[] = [
    { id: "claude-code", title: "Claude Code", text: "Run this in a terminal, with your token in place of rly_...", box: claude },
    { id: "codex", title: "Codex", text: <>Paste this into <InlineCode>~/.codex/config.toml</InlineCode>, with your token in place of rly_...</>, box: codex },
    {
      id: "sign-in",
      title: "Sign in instead of using a token",
      text: <>Nothing to copy or keep safe. Your agent opens a page where you approve it, then renews its own access. It shows up in <a className={link} href="/app/settings">Settings</a>, where you can disconnect it.</>,
      box: signIn,
    },
    { id: "read-only", title: "Let an agent look but not change anything", text: <>Choose Read only on the approval page, or when you create a token in <a className={link} href="/app/settings">Settings</a>. The agent sees your projects, rules, notes and work, and Versolle refuses every change it tries to make. To change an agent's access later, disconnect it and connect it again.</> },
    { id: "local-clients", title: "Clients that only run local servers", text: <>Clone <a className={link} href={repoUrl}>the repository</a>, run <InlineCode>pnpm install</InlineCode> in it, then start the bridge there:</>, box: bridge },
    { id: "git-hook", title: "Save commits automatically", text: <>Optional. If an agent stops without a handoff, the next one can take over from its last commit. In a cloned repo, install the git hook and Versolle records every commit against the open session without using tokens.{recover && <> When a session is lost anyway: <a className={link} href={guidePath(recover.slug)}>{recover.h1}</a>.</>}</>, box: hook },
    { id: "self-hosting", title: "Host it yourself", text: <>To keep everything in your own Cloudflare account, follow the <a className={link} href={selfHostUrl}>self-hosting guide</a>.</> },
    {
      id: "guides",
      title: "Next: working across agents and computers",
      text: "Once your agents are connected, these guides cover the jobs Versolle is built for.",
      box: (
        <ul className="divide-y divide-line border-y border-line">
          {nextGuides.map((guide) => (
            <li key={guide.slug}><a href={guidePath(guide.slug)} className="block py-4"><span className="font-medium">{guide.h1}</span><span className="mt-1 block text-sm leading-relaxed text-muted">{guide.summary}</span></a></li>
          ))}
          <li><a href="/guides" className="flex min-h-12 items-center font-medium">All guides</a></li>
        </ul>
      ),
    },
  ];
  return (
    <SiteFrame path="/docs">
      <div className={`${shell} grid gap-16 pt-16 pb-32 sm:pt-24 lg:grid-cols-[190px_minmax(0,720px)]`}>
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-28 text-sm">
            {sections.map(({ id, title }) => <li key={id}><a href={`#${id}`} className="flex min-h-9 items-center text-muted transition-colors hover:text-fg">{title}</a></li>)}
          </ul>
        </nav>
        <div className="min-w-0">
          <h1 className="text-[36px] leading-[1.08] font-medium tracking-[-0.035em] text-balance sm:text-[48px]">Connect Claude Code, Codex or another agent</h1>
          <p className="mt-6 text-lg leading-relaxed text-muted">Connect once on each computer. Every session then starts with what the last one learned: the project's rules, notes, context, open work and latest handoff.</p>
          <p className="mt-4 text-lg leading-relaxed text-muted">Connect once on each computer, and it covers every repo there. Either create a token in <a className={link} href="/app/settings">Settings</a> and run the command for your agent, or <a className={link} href="#sign-in">sign in from your agent</a> with no token at all.</p>
          <p className="mt-4 text-lg leading-relaxed text-muted">After that, the agent does the setup. Its first call in a repo is <InlineCode>open_project</InlineCode> with the git remote, which opens the project or creates it the first time. It saves notes (one fact a later session would need), writes the project's context, creates and claims work, and leaves a handoff before it stops. Changes to notes, context, rules and projects are versioned and can be restored in the app. Claude Code and Codex get this routine from the server when they connect.</p>
          {sections.map(({ id, title, text, box }) => (
            <section key={id} id={id} className="scroll-mt-24 pt-16">
              <h2 className="text-2xl font-medium tracking-[-0.025em]">{title}</h2>
              <p className="mt-3 leading-relaxed text-muted">{text}</p>
              {box && <div className="mt-5">{box}</div>}
            </section>
          ))}
        </div>
      </div>
    </SiteFrame>
  );
}
