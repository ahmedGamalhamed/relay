import { siteName } from "../../lib/site";

export function LogoMark({ className = "size-[22px]" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className}>
      <path d="M2 4h5.5l6.3 16H8.3z" fill="currentColor" />
      <path d="M22 4h-5.5l-3.8 9.7 2.6 6.6z" className="fill-handoff" />
    </svg>
  );
}

export function Logo({ href = "/" }: { href?: string }) {
  return (
    <a href={href} className="inline-flex min-h-11 items-center gap-2.5 text-[17px] font-semibold tracking-[-0.02em]">
      <LogoMark />
      {siteName}
    </a>
  );
}
