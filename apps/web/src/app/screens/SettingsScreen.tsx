import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button, dimmed, touch } from "../../components/ui/Button";
import { CopyButton } from "../../components/ui/CodeBox";
import Dialog from "../../components/ui/Dialog";
import { Field, Input, Select } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { track } from "../../lib/analytics";
import { teamPrice } from "../../lib/site";
import { api, useAction, useApi, useWorkspace } from "../api";
import { forgetPrefs } from "../board/prefs";
import { forgetAll, forgetWiped } from "../forget";
import FormDialog from "../FormDialog";
import { useLeaving } from "../Leave";
import { capitalize } from "../logic";
import { useMessage } from "../Message";
import { PageHead, Panel } from "../parts";
import type { Invite, Me, Token } from "../types";
import { Movers, NewTeamDialog } from "./TeamSettings";

export default function SettingsScreen() {
  const { me } = useWorkspace();
  const { run, busy, error } = useAction();
  const leave = useLeaving();
  const signOut = () =>
    run(async () => {
      await api("auth/logout", { method: "POST" });
      forgetAll();
      forgetPrefs(me.user.id);
      location.assign("/");
    });
  return (
    <div className="max-w-[760px]">
      <PageHead title="Settings" note={<span className="break-words">{me.user.email}</span>}>
        <Button kind="quiet" disabled={busy} onClick={() => leave("sign out", signOut)}>Sign out</Button>
      </PageHead>
      <ErrorNote message={error} className="mb-6" />
      <div className="grid gap-6"><Tokens /><People /><Teams /><Requests /><Billing /><Wipe /></div>
    </div>
  );
}

function Secret({ value }: { value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg py-1 pr-1 pl-3">
      <code className="min-w-0 font-mono text-[12.5px] break-all">{value}</code>
      <CopyButton text={value} />
    </div>
  );
}

/** The last step of a popup that made something to copy. A click outside doesn't close it: a token is shown only once. */
function CopyDialog({ title, value, onClose, children }: { title: string; value: string; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog keep title={title} onClose={onClose}>
      <p className="mb-3 text-sm leading-relaxed text-muted">{children}</p>
      <div data-first><Secret value={value} /></div>
      <div className="mt-6 flex justify-end"><Button onClick={onClose}>Done</Button></div>
    </Dialog>
  );
}

function TokenDialog({ onCreated, onClose }: { onCreated: () => Promise<void>; onClose: () => void }) {
  const [access, setAccess] = useState("full");
  const [created, setCreated] = useState<string | null>(null);
  if (created) return <CopyDialog title="Copy your token" value={created} onClose={onClose}>Copy this token now. It won't be shown again.</CopyDialog>;
  return (
    <FormDialog
      stay
      title="Create token"
      action="Create token"
      onClose={onClose}
      save={async (workspaceId) => {
        const { token } = await api<{ token: string }>("tokens", { method: "POST", workspaceId, body: { name: "Coding agent", access } });
        setCreated(token);
        await onCreated();
      }}
    >
      <Field label="What the token can do">
        <Select value={access} onChange={(event) => setAccess(event.target.value)}>
          <option value="full">Full access</option>
          <option value="read">Read only</option>
        </Select>
      </Field>
    </FormDialog>
  );
}

function InviteDialog({ onSent, onClose }: { onSent: () => Promise<void>; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ url: string; emailed: boolean } | null>(null);
  if (sent) return <CopyDialog title="Invite link" value={sent.url} onClose={onClose}>{sent.emailed ? "The invite was emailed. You can also share this link:" : "Email isn't set up, so send them this link:"}</CopyDialog>;
  return (
    <FormDialog
      stay
      title="Invite a teammate"
      action="Invite"
      onClose={onClose}
      save={async (workspaceId) => {
        setSent(await api<{ url: string; emailed: boolean }>("invites", { method: "POST", workspaceId, body: { email } }));
        await onSent();
      }}
    >
      <Field label="Teammate's email"><Input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="teammate@example.com" /></Field>
    </FormDialog>
  );
}

function Tokens() {
  const { me } = useWorkspace();
  const { data, error, reload } = useApi<Token[]>("tokens");
  const [creating, setCreating] = useState(false);
  const revoke = useAction();
  const drop = (token: Token) => {
    if (!confirm(`Revoke "${token.name}"? Agents using it lose access right away.`)) return;
    void revoke.run(async () => {
      await api(`tokens/${token.id}`, { method: "DELETE" });
      await reload();
    });
  };
  return (
    <Panel title="Agent tokens">
      <p className="text-sm leading-relaxed text-muted">An agent signs in with a token. <a href="/docs" className="text-fg underline decoration-faint underline-offset-4 hover:decoration-fg">See how to connect one</a></p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button onClick={() => setCreating(true)}>Create token</Button>
        <Link to="/app/connect" className="text-sm text-fg underline decoration-faint underline-offset-4 hover:decoration-fg">Connect a computer</Link>
      </div>
      <ErrorNote message={revoke.error} className="mt-4" />
      <ErrorNote message={error?.message} retry={reload} className="mt-4" />
      {!data && !error && <Loading what="tokens" />}
      {!!data?.length && (
        <ul className="mt-4 divide-y divide-line border-t border-line text-sm">
          {data.map((token) => <li key={token.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5"><span className="min-w-0 break-words">{token.name}</span><span className="flex shrink-0 items-center gap-3">{token.access !== null && <span className="rounded border border-line px-1.5 py-0.5 text-xs text-muted">Read only</span>}<span className="font-mono text-[12.5px] text-faint">{token.prefix}…</span>{(token.userId === me.user.id || me.user.role === "owner") && <Button kind="quiet" disabled={revoke.busy} onClick={() => drop(token)}>Revoke</Button>}</span></li>)}
        </ul>
      )}
      {creating && <TokenDialog onCreated={reload} onClose={() => setCreating(false)} />}
    </Panel>
  );
}

function People() {
  const { me, refresh } = useWorkspace();
  const invites = useApi<Invite[]>("invites");
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<Me["members"][number] | null>(null);
  const { run, busy, error } = useAction();
  const owner = me.user.role === "owner";
  const setRole = (id: string, role: string) =>
    run(async () => {
      await api(`members/${id}`, { method: "PATCH", body: { role } });
      await refresh();
    });
  const remove = (id: string) =>
    run(async () => {
      await api(`members/${id}`, { method: "DELETE" });
      await refresh();
    });
  const revoke = ({ id }: Invite) =>
    run(async () => {
      await api(`invites/${id}`, { method: "DELETE" });
      await invites.reload();
    });
  return (
    <Panel title="People">
      <ul className="divide-y divide-line">
        {me.members.map((member) => {
          const name = member.user?.name || "Member";
          return (
            <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
              <div className="min-w-0 text-sm"><p className="font-medium break-words">{name}</p><p className="break-words text-faint">{member.user?.email}</p></div>
              {owner ? (
                <div className="flex gap-2">
                  <Select aria-label={`Role of ${name}`} className="w-auto!" disabled={busy} value={member.role} onChange={(event) => void setRole(member.id, event.target.value)}>
                    <option value="owner">Owner</option>
                    <option value="member">Member</option>
                  </Select>
                  {member.user?.id !== me.user.id && <Button kind="quiet" disabled={busy} onClick={() => setRemoving(member)}>Remove</Button>}
                </div>
              ) : <span className="text-sm text-faint">{capitalize(member.role)}</span>}
            </li>
          );
        })}
      </ul>
      <Button className="mt-4" onClick={() => setInviting(true)}>Invite teammate</Button>
      <ErrorNote message={error} className="mt-4" />
      <ErrorNote message={invites.error?.message} retry={invites.reload} className="mt-4" />
      {!!invites.data?.length && (
        <div className="mt-6">
          <h3 className="text-sm text-faint">Waiting to join</h3>
          <ul className="mt-2 divide-y divide-line">
            {invites.data.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-sm break-words">{entry.email}</span>
                <span className="flex gap-2"><CopyButton text={entry.url} label="Copy link" /><Button kind="quiet" disabled={busy} onClick={() => revoke(entry)}>Revoke</Button></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {inviting && <InviteDialog onSent={invites.reload} onClose={() => setInviting(false)} />}
      {removing && (
        <Dialog title={`Remove ${removing.user?.name || "this teammate"}?`} onClose={() => setRemoving(null)}>
          <p className="text-sm leading-relaxed text-muted">They lose access to {me.workspace.name} right away. To add them back, you'd send a new invite.</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button kind="quiet" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button kind="danger" onClick={() => { setRemoving(null); void remove(removing.id); }}>Remove</Button>
          </div>
        </Dialog>
      )}
    </Panel>
  );
}

/** The switch for what agents may send. Only with a requests board. */
function Requests() {
  const { me, refresh } = useWorkspace();
  const { run, busy, error } = useAction();
  if (!me.requests) return null;
  const owner = me.user.role === "owner";
  const set = (agentsMaySend: boolean) =>
    run(async () => {
      await api("requests/settings", { method: "PATCH", workspaceId: me.workspace.id, body: { agentsMaySend } });
      await refresh();
    });
  return (
    <Panel title="Requests to Versolle">
      <label className="flex min-h-11 items-center gap-2.5 text-sm">
        {/* Not disabled while it saves, which would drop focus. */}
        <input type="checkbox" className="size-4 shrink-0 accent-fg" disabled={!owner} checked={me.requests.agentsMaySend} onChange={(event) => !busy && void set(event.target.checked)} />
        Agents can send requests to Versolle
      </label>
      {!owner && <p className="text-[13px] text-faint">Only owners can change this.</p>}
      <ErrorNote message={error} className="mt-4" />
    </Panel>
  );
}

function Teams() {
  const { me, refresh } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const { run, busy, error } = useAction();
  const several = me.teams.length > 1;
  const send = (path: string, options: Parameters<typeof api>[1]) => {
    if (busy) return;
    void run(async () => {
      await api(`teams/${path}`, options);
      await refresh();
    });
  };
  if (!me.teams.length) return null; // An old Worker's reply, during a deploy.
  return (
    <Panel title="Teams">
      <p className="text-sm leading-relaxed text-muted">A team has its own board, columns and ticket numbers. {several ? "Your sidebar shows the teams you're in, or all of them when you're in none. Everyone can open every team." : "Add one for people who work apart from the rest, such as design."}</p>
      <ErrorNote message={error} className="mt-4" />
      <ul className="mt-3 divide-y divide-line">
        {me.teams.map(({ id, name, key, mine }, at) => (
          <li key={id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
            <Link to={`/app/settings/teams/${key}`} className="flex min-h-11 min-w-0 items-center gap-2 text-sm hover:underline lg:min-h-9"><span className="min-w-0 font-medium break-words">{name}</span><span className="text-faint">{key}</span></Link>
            {several && (
              <div className="flex items-center gap-2">
                <Movers name={name} at={at} last={me.teams.length - 1} busy={busy} onMove={(position) => send(id, { method: "PATCH", body: { position } })} />
                <Button kind="quiet" className={`${dimmed} ${touch}`} aria-disabled={busy} aria-label={`${mine ? "Leave" : "Join"} ${name}`} onClick={() => send(`${id}/members/me`, { method: mine ? "DELETE" : "POST" })}>{mine ? "Leave" : "Join"}</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <Button className={`mt-4 ${touch}`} onClick={() => setCreating(true)}>New team</Button>
      {creating && <NewTeamDialog onClose={() => setCreating(false)} />}
    </Panel>
  );
}

type Paddle = {
  Environment: { set: (environment: "sandbox") => void };
  Initialize: (options: { token: string; eventCallback: (event: { name?: string; data?: CheckoutData }) => void }) => void;
  Checkout: { open: (options: object) => void };
};
const paddleJs = () => (window as { Paddle?: Paddle }).Paddle;
type CheckoutData = { transaction_id?: string; currency_code?: string; totals?: { subtotal?: number } };
// Paddle.js takes one callback for the whole page and is set up once, so its events go out here to whichever
// Billing panel is showing.
const paddleEvents = new EventTarget();
// After a payment, the plan turns on when Paddle's webhook reaches the server, usually within seconds.
const SETUP_CHECK_MS = 2000;
const SETUP_CHECKS = 30;

function Billing() {
  const { me, refresh } = useWorkspace();
  const { enabled, clientToken, environment, prices } = me.paddle;
  const { paid, hosted, overdue } = me.billing;
  const subscribed = paid || overdue;
  const owner = me.user.role === "owner";
  const canPay = enabled && owner;
  const { run, busy, error } = useAction();
  const [setup, setSetup] = useState<"waiting" | "slow" | null>(null);
  const period = useRef<"monthly" | "yearly">("monthly");
  useEffect(() => {
    if (!canPay || !clientToken || paddleJs()) return;
    const script = document.createElement("script");
    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    script.async = true;
    script.onload = () => {
      const paddle = paddleJs();
      if (!paddle) return;
      // Paddle.js assumes production, so a sandbox token works only after this.
      if (environment === "sandbox") paddle.Environment.set("sandbox");
      paddle.Initialize({
        token: clientToken,
        eventCallback: (event) => event.name && paddleEvents.dispatchEvent(new CustomEvent(event.name, { detail: event.data })),
      });
    };
    document.body.appendChild(script);
  }, [canPay, clientToken, environment]);
  useEffect(() => {
    const completed = (event: Event) => {
      setSetup("waiting");
      const data = (event as CustomEvent<CheckoutData | undefined>).detail;
      const plan = teamPrice[period.current];
      track("purchase", {
        transaction_id: data?.transaction_id,
        currency: data?.currency_code || teamPrice.currency,
        value: data?.totals?.subtotal ?? plan.amount,
        items: [{ item_id: `team_${period.current}`, item_name: `Team plan, ${period.current}`, price: plan.amount, quantity: 1 }],
      });
    };
    paddleEvents.addEventListener("checkout.completed", completed);
    return () => paddleEvents.removeEventListener("checkout.completed", completed);
  }, []);
  useEffect(() => {
    if (setup !== "waiting" || paid) return;
    let checks = 0;
    const timer = setInterval(() => {
      checks += 1;
      if (checks > SETUP_CHECKS) {
        clearInterval(timer);
        setSetup("slow");
      } else void refresh();
    }, SETUP_CHECK_MS);
    return () => clearInterval(timer);
  }, [setup, paid, refresh]);
  const open = (choice: "monthly" | "yearly" = "monthly") =>
    run(async () => {
      if (subscribed) {
        const { url } = await api<{ url: string }>("billing/portal", { method: "POST" });
        location.assign(url);
        return;
      }
      const paddle = paddleJs();
      if (!paddle) throw new Error("The payment window is still loading. Try again in a moment.");
      period.current = choice;
      const plan = teamPrice[choice];
      track("begin_checkout", {
        currency: teamPrice.currency,
        value: plan.amount,
        items: [{ item_id: `team_${choice}`, item_name: `Team plan, ${choice}`, price: plan.amount, quantity: 1 }],
      });
      paddle.Checkout.open({ items: [{ priceId: prices[choice], quantity: 1 }], customData: { workspace_id: me.workspace.id } });
    });
  let text = "There's no paid plan on this site, so there's nothing to pay.";
  if (!owner && paid) text = `This workspace has the ${me.workspace.plan} plan (${me.workspace.subscriptionStatus}). An owner manages it.`;
  else if (!owner && overdue) text = "The last payment didn't go through, so the plan is off for now. An owner can update the card here.";
  else if (!owner && enabled) text = "Inviting teammates needs the paid plan. An owner can subscribe here.";
  else if (paid) text = `This workspace has the ${me.workspace.plan} plan (${me.workspace.subscriptionStatus}).`;
  else if (overdue) text = "Your last payment didn't go through, so the plan is off for now. Update your card, and the plan comes back on once the payment goes through.";
  else if (setup === "waiting") text = "Payment received. Turning on your plan, which takes a few seconds…";
  else if (setup === "slow") text = "Your payment went through and Paddle has emailed your receipt, but the plan isn't on yet. Reload this page in a minute.";
  else if (enabled) text = `Subscribe to invite teammates to this workspace: ${teamPrice.monthly.text}, or ${teamPrice.yearly.text}, which saves ${teamPrice.yearly.saving}.`;
  else if (hosted) text = `Inviting teammates opens with the paid plan, ${teamPrice.text}, which isn't on sale yet.`;
  return (
    <Panel title="Billing">
      <p className="text-sm leading-relaxed text-muted">{text}</p>
      {canPay && subscribed && <Button className="mt-4" disabled={busy} onClick={() => open()}>{overdue ? "Update your card" : "Manage subscription"}</Button>}
      {canPay && !subscribed && !setup && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => open("yearly")}>Pay yearly, {teamPrice.yearly.text}</Button>
          <Button kind="quiet" disabled={busy} onClick={() => open("monthly")}>Pay monthly, {teamPrice.monthly.text}</Button>
        </div>
      )}
      <ErrorNote message={error} className="mt-4" />
    </Panel>
  );
}

/** Empties the workspace, for owners. */
function Wipe() {
  const { me } = useWorkspace();
  const [asking, setAsking] = useState(false);
  const [wiped, setWiped] = useState(false);
  if (me.user.role !== "owner") return null;
  return (
    <Panel title="Wipe workspace">
      <p className="text-sm leading-relaxed text-muted">Start over with an empty workspace. People, invites, agent tokens and your subscription stay.</p>
      <Button kind="danger" className={`mt-4 ${touch}`} onClick={() => { setWiped(false); setAsking(true); }}>Wipe workspace</Button>
      <p role="status" className="text-sm">{wiped && <span className="mt-4 block">The workspace is empty now.</span>}</p>
      {asking && <WipeDialog onWiped={() => setWiped(true)} onClose={() => setAsking(false)} />}
    </Panel>
  );
}

function WipeDialog({ onWiped, onClose }: { onWiped: () => void; onClose: () => void }) {
  const { me, refresh } = useWorkspace();
  const say = useMessage();
  const [name, setName] = useState("");
  return (
    <FormDialog
      title={`Wipe ${me.workspace.name}?`}
      action="Wipe workspace"
      onClose={onClose}
      save={async (workspaceId) => {
        await api("workspace/wipe", { method: "POST", workspaceId, body: { name } });
        forgetWiped();
        say(null); // It can offer to undo a change to a ticket that is gone.
        onWiped();
        await refresh();
      }}
    >
      <div className="grid gap-3 text-sm leading-relaxed text-muted">
        <p>This deletes, for everyone in the workspace:</p>
        <ul className="list-disc pl-5">
          <li>all tickets, with their comments, history and handoffs</li>
          <li>all notes, topics, rules and context pages, with their earlier versions</li>
          <li>all repos, and what agents reported about their work</li>
          <li>all teams and columns. You get one new team, and its ticket numbers go on from the last one</li>
        </ul>
        <p>Agents stay connected, so one that is still working can add things again. Stop them first.</p>
        <p className="text-fg">This can't be undone.</p>
      </div>
      <Field label={`Type "${me.workspace.name}" to confirm`}><Input required autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} /></Field>
    </FormDialog>
  );
}
