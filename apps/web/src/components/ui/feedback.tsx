import type { ReactNode } from "react";
import { Button } from "./Button";

export function Loading({ what }: { what: string }) {
  return <p role="status" className="py-10 text-sm text-faint">Loading {what}…</p>;
}

export function Empty({ title, children, className = "" }: { title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-dashed border-line px-6 py-12 text-center ${className}`}>
      <p className="font-medium">{title}</p>
      {children && <div className="mx-auto mt-2 max-w-[440px] text-sm leading-relaxed text-muted">{children}</div>}
    </div>
  );
}

export function ErrorNote({ message, retry, className = "" }: { message: string | null | undefined; retry?: () => void; className?: string }) {
  if (!message) return null;
  return (
    <div role="alert" className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border border-bad/40 px-3.5 py-2.5 text-sm text-bad ${className}`}>
      <span className="min-w-0 break-words">{message}</span>
      {retry && <Button kind="quiet" onClick={retry}>Try again</Button>}
    </div>
  );
}
