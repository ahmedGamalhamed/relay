import { teamPrice } from "../../lib/site";
import Hosting, { teamAnswer, type Billing } from "./Hosting";
import Questions from "./Questions";
import SiteFrame, { shell } from "./SiteFrame";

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
      <div className="pb-32 sm:pb-44">
        <Questions title="What you pay for" items={[
          ["What does the hosted workspace cost?", hostedCost],
          ["What do I need to host it myself?", "A Cloudflare account and a GitHub OAuth app for sign-in. Versolle is free to run. If you go past Cloudflare's free limits, Cloudflare bills you directly."],
          ["Can my team use it?", teamAnswer(billing)],
        ]} />
      </div>
    </SiteFrame>
  );
}
