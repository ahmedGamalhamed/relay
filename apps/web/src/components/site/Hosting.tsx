import { ArrowRight } from "lucide-react";
import { teamPrice } from "../../lib/site";
import { selfHostUrl } from "./SiteFrame";

export type Billing = { onSale: boolean; invitesNeedPlan: boolean };

export const teamAnswer = ({ onSale, invitesNeedPlan }: Billing) =>
  !invitesNeedPlan
    ? "Yes. Invite teammates from Settings and they share the same projects, rules and handoffs."
    : onSale
      ? `Yes, for ${teamPrice.text}, with every teammate included. Subscribe in Settings, then invite them to share the same projects, rules and handoffs.`
      : `Inviting teammates opens with the paid plan, ${teamPrice.text}, which isn't on sale yet. You can use the workspace yourself today.`;

/** `cta` is where the hosted side leads when a plan is on sale: pricing from home, Settings from pricing. */
export default function Hosting({ onSale, invitesNeedPlan, cta }: Billing & { cta: { href: string; label: string } }) {
  const hosted = onSale
    ? { line: `${teamPrice.monthly.text} or ${teamPrice.yearly.text}, for your whole team`, body: "Your team and its agents share the same projects, rules and handoffs, on every computer, with nothing to deploy or update. Working alone costs nothing; subscribe in Settings when you invite teammates.", ...cta }
    : { line: "Free today", body: `Sign in with GitHub and use the same workspace on every computer. There's nothing to deploy or update.${invitesNeedPlan ? ` Inviting teammates opens with a paid plan, ${teamPrice.text}.` : ""}`, href: "/login", label: "Start your workspace" };
  const options = [
    { name: "Hosted by us", ...hosted },
    { name: "Hosted by you", line: "Free, open source under AGPL-3.0", body: "Run it on your own Cloudflare account, so your data stays there. Every feature is included.", href: selfHostUrl, label: "Read the setup steps" },
  ];
  return (
    <div className="grid divide-y divide-line border-y border-line md:grid-cols-2 md:divide-x md:divide-y-0">
      {options.map((option, index) => (
        <div key={option.name} className={`py-9 ${index ? "md:pl-12" : "md:pr-12"}`}>
          <h3 className="text-xl font-medium tracking-[-0.02em]">{option.name}</h3>
          <p className="mt-1.5 text-muted">{option.line}</p>
          <p className="mt-5 max-w-[440px] leading-relaxed text-muted">{option.body}</p>
          <a href={option.href} className="group mt-5 inline-flex min-h-11 items-center gap-2 font-medium">{option.label}<ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1" /></a>
        </div>
      ))}
    </div>
  );
}
