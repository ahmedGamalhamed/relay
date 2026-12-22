import { teamPrice } from "../../lib/site";
import { useCasePath, useCases } from "../../lib/use-cases";
import Hosting, { teamAnswer, type Billing } from "./Hosting";
import Questions from "./Questions";
import SiteFrame, { shell } from "./SiteFrame";

// The same promises as src/legal/terms.md: change both together.
const plan: [string, string][] = [
  ["Can I get my money back?", "Yes. Ask within 14 days of any payment, first or renewal, monthly or yearly, and you get that payment back in full. Email support@versolle.com or reply to Paddle's receipt."],
  ["What happens when I cancel?", "Cancel any time with Manage subscription in Settings. The plan stays on until the end of the period you paid for. After that your workspace and its content stay, and people already in it keep their access. You need the plan again to invite someone new."],
];

export default function PricingPage({ billing }: { billing: Billing }) {
  const hostedCost = billing.onSale
    ? `${teamPrice.monthly.text}, or ${teamPrice.yearly.text} (you save ${teamPrice.yearly.saving}), per workspace, billed through Paddle, with every teammate included. Working alone in a hosted workspace costs nothing: the plan is what lets you invite teammates. Paddle shows any tax before you pay, and you manage or cancel the plan in Settings.`
    : "Nothing today. There is no paid plan on sale.";
  return (
    <SiteFrame path="/pricing">
      <section className={`${shell} pt-16 sm:pt-24`}>
        <h1 className="max-w-[820px] text-[40px] leading-[1.06] font-medium tracking-[-0.035em] text-balance sm:text-[56px]">Run it yourself for free, or skip the setup</h1>
        <p className="mt-6 max-w-[600px] text-lg leading-relaxed text-pretty text-muted">Both ways give you the same workspace: context, rules, tasks and handoffs for every coding agent you use.</p>
        <h2 className="sr-only">Ways to use Versolle</h2>
        <div className="mt-16"><Hosting {...billing} cta={{ href: "/app/settings", label: "Subscribe in Settings" }} /></div>
      </section>
      <section className={`${shell} pt-24 sm:pt-32`}>
        <h2 className="text-2xl font-medium tracking-[-0.025em]">See which one fits</h2>
        <ul className="mt-6 grid gap-4 md:grid-cols-3">
          {useCases.map((item) => (
            <li key={item.slug}>
              <a href={useCasePath(item.slug)} className="flex h-full flex-col rounded-xl border border-line bg-surface p-6 transition-colors hover:bg-raised">
                <span className="text-lg leading-snug font-medium">{item.short}</span>
                <span className="mt-2 leading-relaxed text-muted">{item.summary}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <div className="pb-32 sm:pb-44">
        <Questions title="What you pay for" items={[
          ["What does the hosted workspace cost?", hostedCost],
          ["What do I need to host it myself?", "A Cloudflare account and a GitHub OAuth app for sign-in. Versolle is free to run. If you go past Cloudflare's free limits, Cloudflare bills you directly."],
          ["Can my team use it?", teamAnswer(billing)],
          ...(billing.onSale ? plan : []),
        ]} />
      </div>
    </SiteFrame>
  );
}
