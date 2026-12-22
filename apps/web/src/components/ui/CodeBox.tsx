import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** `failedLabel` is for a page that doesn't show the text, where there is nothing to select. */
export function CopyButton({ text, label = "Copy", failedLabel = "Select it and copy", onCopied }: { text: string; label?: string; failedLabel?: string; onCopied?: () => void }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
      onCopied?.();
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <button type="button" onClick={copy} className="flex min-h-10 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm text-muted transition-colors hover:bg-raised hover:text-fg">
      {state === "copied" ? <Check aria-hidden className="size-4 text-ok" /> : <Copy aria-hidden className="size-4" />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? failedLabel : label}</span>
    </button>
  );
}

export function Code({ children }: { children: string }) {
  return <pre className="p-5 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap text-fg"><code>{children}</code></pre>;
}

/** A command with a copy button. */
export default function CodeBox({ code, label }: { code: string; label: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line py-1 pr-2 pl-5">
        <p className="text-sm text-muted">{label}</p>
        <CopyButton text={code} />
      </div>
      <Code>{code}</Code>
    </div>
  );
}
