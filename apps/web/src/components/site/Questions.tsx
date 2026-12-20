import { Plus } from "lucide-react";
import { shell } from "./SiteFrame";

export default function Questions({ title, items }: { title: string; items: [string, string][] }) {
  return (
    <section className={`${shell} grid gap-10 pt-32 sm:pt-40 lg:grid-cols-[1fr_1.6fr] lg:gap-20`}>
      <h2 className="text-3xl leading-tight font-medium tracking-[-0.03em] text-balance sm:text-4xl">{title}</h2>
      <div className="divide-y divide-line border-y border-line">
        {items.map(([question, answer]) => (
          <details key={question} className="group">
            <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 text-[17px] font-medium [&::-webkit-details-marker]:hidden">{question}<Plus aria-hidden className="size-4 shrink-0 text-faint transition-transform group-open:rotate-45" /></summary>
            <p className="max-w-[600px] pb-6 leading-relaxed text-muted">{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
