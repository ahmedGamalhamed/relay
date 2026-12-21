import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import { repoUrl } from "../../lib/site";
import { LinkButton } from "../ui/Button";
import { Logo } from "../ui/Logo";

export const shell = "mx-auto w-full max-w-[1160px] px-5 sm:px-8";
export const selfHostUrl = `${repoUrl}/blob/main/docs/SELF_HOST.md`;
const links: [string, string][] = [["Docs", "/docs"], ["Pricing", "/pricing"], ["GitHub", repoUrl]];
const footer: [string, [string, string][]][] = [
  ["Product", [["Pricing", "/pricing"], ["Open workspace", "/login"]]],
  ["Developers", [["Docs", "/docs"], ["Self-hosting", selfHostUrl], ["GitHub", repoUrl]]],
];

/** The header and footer around every public page. The phone menu is a <details>, so it works without a script. */
export default function SiteFrame({ path, children }: { path: string; children: ReactNode }) {
  const current = (href: string) => (href === path ? ("page" as const) : undefined);
  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-bg/85 backdrop-blur-md">
        <nav aria-label="Main" className={`${shell} flex h-16 items-center justify-between`}>
          <Logo />
          <div className="flex items-center gap-2 text-sm sm:gap-7">
            {links.map(([name, href]) => (
              <a key={name} href={href} aria-current={current(href)} className="hidden min-h-11 items-center text-muted transition-colors hover:text-fg aria-[current]:text-fg sm:inline-flex">{name}</a>
            ))}
            <LinkButton href="/login" size="small">Open workspace</LinkButton>
            <details className="relative sm:hidden">
              <summary aria-label="Menu" className="flex size-11 cursor-pointer list-none items-center justify-center rounded-lg hover:bg-raised [&::-webkit-details-marker]:hidden"><Menu aria-hidden className="size-5" /></summary>
              <div className="absolute right-0 mt-2 w-48 rounded-xl border border-line bg-raised p-1.5 shadow-lift">
                {links.map(([name, href]) => <a key={name} href={href} aria-current={current(href)} className="flex min-h-11 items-center rounded-lg px-3 text-[15px] hover:bg-surface">{name}</a>)}
              </div>
            </details>
          </div>
        </nav>
      </header>
      <main>{children}</main>
      <footer className="border-t border-line">
        <div className={`${shell} flex flex-wrap justify-between gap-12 py-14`}>
          <div><Logo /><p className="mt-2 text-sm text-faint">Open source under AGPL-3.0</p></div>
          <div className="flex gap-16 sm:gap-24">
            {footer.map(([title, items]) => (
              <div key={title} className="text-sm">
                <p className="font-medium">{title}</p>
                <ul className="mt-2">{items.map(([name, href]) => <li key={name}><a className="inline-flex min-h-9 items-center text-muted transition-colors hover:text-fg" href={href}>{name}</a></li>)}</ul>
              </div>
            ))}
          </div>
        </div>
      </footer>
    </>
  );
}
