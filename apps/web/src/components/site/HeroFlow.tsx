import { Check, GitCommitHorizontal } from "lucide-react";
import type { ReactNode } from "react";

function Pane({ agent, machine, status, live, className = "", inset, children }: {
  agent: string; machine: string; status: string; live?: boolean; className?: string; inset: string; children: ReactNode;
}) {
  return (
    <div className={`overflow-hidden rounded-xl border border-line bg-surface shadow-window ${className}`}>
      <div className={`flex items-center justify-between gap-4 border-b border-line px-4 pt-3 pb-3! text-[13px] ${inset}`}>
        <span className="font-medium text-fg">{agent} <span className="ml-1 font-normal text-faint">{machine}</span></span>
        <span className={`flex items-center gap-1.5 ${live ? "text-ok" : "text-faint"}`}>
          <span className={`size-1.5 rounded-full ${live ? "bg-ok" : "border border-faint"}`} />{status}
        </span>
      </div>
      <div className={`space-y-3 p-4 font-mono text-[12.5px] leading-relaxed text-muted ${inset}`}>{children}</div>
    </div>
  );
}

const Call = ({ name, children }: { name: string; children: ReactNode }) => (
  <p className="flex gap-2.5"><Check aria-hidden className="mt-[3px] size-3.5 shrink-0 text-ok" /><span><span className="text-fg">{name}</span> {children}</span></p>
);
const Commit = ({ hash, children }: { hash: string; children: ReactNode }) => (
  <p className="flex gap-2.5"><GitCommitHorizontal aria-hidden className="mt-[3px] size-3.5 shrink-0 text-faint" /><span><span className="text-faint">{hash}</span> {children}</span></p>
);

export default function HeroFlow() {
  return (
    <figure className="m-0">
      <div className="relative lg:grid lg:min-h-[340px] lg:grid-cols-2 lg:gap-6">
        <Pane agent="Claude Code" machine="on your laptop" status="Ended" inset="pb-8 lg:pb-4 lg:pr-[188px]">
          <Call name="claim_work">Retry failed webhooks</Call>
          <Commit hash="a41f9c2">Add a retry queue</Commit>
          <Commit hash="5d0c7ee">Store each failed delivery</Commit>
          <Commit hash="7be03d1">Wait longer after each failure</Commit>
          <Call name="leave_handoff">Saved</Call>
        </Pane>

        <div className="relative z-10 mx-auto -mt-4 mb-4 w-[92%] max-w-[350px] rounded-xl border border-handoff-line bg-handoff-surface p-5 shadow-lift motion-safe:animate-handover lg:absolute lg:inset-x-0 lg:top-11 lg:my-0">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-medium text-handoff">Handoff</p>
            <p className="font-mono text-xs text-faint">webhook-retries</p>
          </div>
          <p className="mt-3 text-[17px] leading-snug font-medium text-fg">Failed webhooks now retry. The dashboard doesn't show them yet.</p>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="grid grid-cols-[76px_1fr]"><dt className="text-faint">Done</dt><dd className="text-muted">Retry queue, wait times</dd></div>
            <div className="grid grid-cols-[76px_1fr]"><dt className="text-faint">Left</dt><dd className="text-muted">Retries list, tests</dd></div>
            <div className="grid grid-cols-[76px_1fr] border-t border-handoff-line pt-3"><dt className="text-faint">Next</dt><dd className="font-medium text-fg">Add a Retries tab to the webhook page</dd></div>
          </dl>
        </div>

        <Pane agent="Codex" machine="on your desktop" status="Working" live className="lg:mt-16" inset="lg:pl-[188px]">
          <Call name="claim_work">Retry failed webhooks</Call>
          <p className="pl-6 text-faint">Loaded 6 rules, 3 context pages and the latest handoff</p>
          <p className="pl-6 text-fg">Commit 7be03d1 has the retry queue. I'll add the Retries tab to the webhook page next.<span aria-hidden className="ml-1 inline-block h-3.5 w-[7px] translate-y-0.5 bg-fg motion-safe:animate-caret" /></p>
        </Pane>
      </div>
      <figcaption className="sr-only">Example: Claude Code finishes a session and leaves a handoff. Codex claims the same task on another computer and starts from the handoff's next step.</figcaption>
    </figure>
  );
}
