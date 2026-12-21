import type { ReactNode } from "react";
import { repoUrl } from "../../lib/site";
import SiteFrame, { selfHostUrl, shell } from "./SiteFrame";

const link = "text-fg underline decoration-faint underline-offset-4 transition-colors hover:decoration-fg";
const InlineCode = ({ children }: { children: string }) => <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-[0.88em] text-fg">{children}</code>;

/** Each box is a command with its own copy script, passed in by the page. */
export default function DocsPage({ claude, codex, bridge, hook }: { claude?: ReactNode; codex?: ReactNode; bridge?: ReactNode; hook?: ReactNode }) {
  const sections: { id: string; title: string; text: ReactNode; box?: ReactNode }[] = [
    { id: "claude-code", title: "Claude Code", text: "Run this in a terminal, with your token in place of rly_...", box: claude },
    { id: "codex", title: "Codex", text: <>Paste this into <InlineCode>~/.codex/config.toml</InlineCode>, with your token in place of rly_...</>, box: codex },
    { id: "local-clients", title: "Clients that only run local servers", text: <>Clone <a className={link} href={repoUrl}>the repository</a>, run <InlineCode>pnpm install</InlineCode> in it, then start the bridge there:</>, box: bridge },
    { id: "git-hook", title: "Save commits automatically", text: "Optional. If an agent stops without a handoff, the next one can take over from its last commit. In a cloned repo, install the git hook and Versolle records every commit against the open session without using tokens.", box: hook },
    { id: "self-hosting", title: "Host it yourself", text: <>To keep everything in your own Cloudflare account, follow the <a className={link} href={selfHostUrl}>self-hosting guide</a>.</> },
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
          <p className="mt-4 text-lg leading-relaxed text-muted">First, create a token in <a className={link} href="/app/settings">Settings</a>. Then run the command for your agent once on each computer; it covers every repo on that computer.</p>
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
