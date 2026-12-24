import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const SECRET = "pdl_test_secret";
const MONTHLY = "pri_versolle_monthly";
const YEARLY = "pri_versolle_yearly";

type Change = {
  id?: string;
  type?: string;
  at?: string | null;
  sub?: string;
  customer?: string;
  status?: string;
  prices?: string[];
  workspace?: unknown;
};

async function startBilling() {
  const relay = startRelay();
  Object.assign(relay.env, { PADDLE_WEBHOOK_SECRET: SECRET, PADDLE_PRICE_ID: MONTHLY, PADDLE_YEARLY_PRICE_ID: YEARLY });
  await relay.devSignIn("owner@example.com");
  const workspaceId = ((await (await relay.api("me")).json()) as any).workspace.id as string;
  let sent = 0;
  const send = async (change: Change = {}) => {
    sent += 1;
    const status = change.status ?? "active";
    const body = {
      event_id: change.id ?? `evt_${sent}`,
      event_type: change.type ?? (status === "canceled" ? "subscription.canceled" : "subscription.updated"),
      ...(change.at === null ? {} : { occurred_at: change.at ?? `2026-12-01T10:00:${String(sent).padStart(2, "0")}.000000Z` }),
      data: {
        id: change.sub ?? "sub_a",
        status,
        customer_id: change.customer ?? "ctm_a",
        custom_data: "workspace" in change ? change.workspace : { workspace_id: workspaceId },
        // Paddle keeps the items, still marked active, on a subscription that was canceled.
        items: (change.prices ?? [MONTHLY]).map((id) => ({ status: "active", quantity: 1, price: { id } })),
      },
    };
    const ts = Math.floor(Date.now() / 1000);
    const h1 = createHmac("sha256", SECRET).update(`${ts}:${JSON.stringify(body)}`).digest("hex");
    return relay.api("billing/webhook", { method: "POST", body, headers: { "paddle-signature": `ts=${ts};h1=${h1}` } });
  };
  const plan = () => {
    const row = relay.sqlite.prepare("SELECT * FROM workspaces WHERE id = ?").get(workspaceId) as Record<string, any>;
    return [row.plan, row.subscription_status, row.paddle_subscription_id, row.paddle_customer_id];
  };
  const events = () => (relay.sqlite.prepare("SELECT COUNT(*) AS n FROM paddle_events").get() as { n: number }).n;
  return { relay, workspaceId, send, plan, events };
}

const FREE = ["free", "inactive", null, null];

test("the monthly and the yearly price each turn the plan on", async () => {
  for (const price of [MONTHLY, YEARLY]) {
    const { send, plan } = await startBilling();
    assert.equal((await send({ type: "subscription.created", prices: [price] })).status, 200);
    assert.deepEqual(plan(), ["hosted", "active", "sub_a", "ctm_a"]);
  }
});

test("another product's subscription is acknowledged and changes nothing", async () => {
  const { send, plan, events } = await startBilling();
  assert.equal((await send({ prices: ["pri_other_product"] })).status, 200);
  assert.equal((await send({ prices: [] })).status, 200);
  assert.deepEqual(plan(), FREE);
  assert.equal(events(), 0);
});

test("another product's subscription can't end a paid plan", async () => {
  const { send, plan } = await startBilling();
  await send();
  await send({ sub: "sub_other", customer: "ctm_other", status: "canceled", prices: ["pri_other_product"] });
  assert.deepEqual(plan(), ["hosted", "active", "sub_a", "ctm_a"]);
});

test("without price settings no subscription turns the plan on", async () => {
  const { relay, send, plan } = await startBilling();
  delete relay.env.PADDLE_PRICE_ID;
  delete relay.env.PADDLE_YEARLY_PRICE_ID;
  assert.equal((await send()).status, 200);
  assert.equal((await send({ prices: [undefined as unknown as string] })).status, 200);
  assert.deepEqual(plan(), FREE);
});

test("a late event never overwrites a newer one", async () => {
  const { send, plan } = await startBilling();
  await send({ at: "2026-12-01T10:00:00.000000Z" });
  await send({ at: "2026-12-03T10:00:00.000000Z", status: "canceled" });
  assert.equal((await send({ at: "2026-12-02T10:00:00.000000Z" })).status, 200);
  assert.deepEqual(plan(), ["free", "canceled", "sub_a", "ctm_a"]);
});

test("a cancellation that arrives before the first payment's event still stands", async () => {
  const { send, plan } = await startBilling();
  await send({ at: "2026-12-03T10:00:00Z", status: "canceled" });
  await send({ at: "2026-12-01T10:00:00Z", type: "subscription.created" });
  assert.deepEqual(plan(), ["free", "canceled", "sub_a", "ctm_a"]);
});

test("event times are compared as times, however many digits they carry", async () => {
  // As text, the first of each pair sorts after the second.
  for (const [older, newer] of [
    ["2026-12-01T10:00:00.52Z", "2026-12-01T10:00:00.520001Z"],
    ["2026-12-01T10:00:00Z", "2026-12-01T10:00:00.5Z"],
    ["2026-12-01T12:00:00+03:00", "2026-12-01T10:00:00Z"],
  ]) {
    const { send, plan } = await startBilling();
    await send({ at: newer, status: "canceled" });
    await send({ at: older });
    assert.equal(plan()[1], "canceled", `${older} is older than ${newer}`);
    const inOrder = await startBilling();
    await inOrder.send({ at: older });
    await inOrder.send({ at: newer, status: "canceled" });
    assert.equal(inOrder.plan()[1], "canceled", `${newer} is newer than ${older}`);
  }
});

test("one subscription ending doesn't switch off another that is paid", async () => {
  const { send, plan } = await startBilling();
  await send({ sub: "sub_a", customer: "ctm_a" });
  await send({ sub: "sub_b", customer: "ctm_b" });
  assert.deepEqual(plan(), ["hosted", "active", "sub_a", "ctm_a"]);
  await send({ sub: "sub_b", customer: "ctm_b", status: "canceled" });
  assert.deepEqual(plan(), ["hosted", "active", "sub_a", "ctm_a"]);
});

test("someone who paid twice and cancels the first keeps the plan", async () => {
  const { send, plan } = await startBilling();
  await send({ sub: "sub_a" });
  await send({ sub: "sub_b", prices: [YEARLY] });
  await send({ sub: "sub_a", status: "canceled" });
  assert.deepEqual(plan(), ["hosted", "active", "sub_b", "ctm_a"]);
  await send({ sub: "sub_b", status: "canceled", prices: [YEARLY] });
  assert.deepEqual(plan(), ["free", "canceled", "sub_b", "ctm_a"]);
});

test("subscribing again after a cancellation turns the plan back on", async () => {
  const { send, plan } = await startBilling();
  await send({ sub: "sub_a" });
  await send({ sub: "sub_a", status: "canceled" });
  await send({ sub: "sub_b", type: "subscription.created" });
  assert.deepEqual(plan(), ["hosted", "active", "sub_b", "ctm_a"]);
});

test("a failed payment pauses the plan, and paying brings it back", async () => {
  const { send, plan } = await startBilling();
  await send();
  await send({ status: "past_due", type: "subscription.past_due" });
  assert.deepEqual(plan(), ["free", "past_due", "sub_a", "ctm_a"]);
  await send();
  assert.deepEqual(plan(), ["hosted", "active", "sub_a", "ctm_a"]);
});

test("a subscriber on a price that was since replaced can still renew and cancel", async () => {
  const { relay, send, plan } = await startBilling();
  await send();
  relay.env.PADDLE_PRICE_ID = "pri_versolle_monthly_2";
  await send({ status: "past_due", type: "subscription.past_due" });
  await send();
  assert.equal(plan()[0], "hosted");
  await send({ status: "canceled" });
  assert.deepEqual(plan(), ["free", "canceled", "sub_a", "ctm_a"]);
});

test("a subscription stays with the workspace it was bought for", async () => {
  const { relay, send, plan } = await startBilling();
  await send();
  relay.sqlite.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES ('wsp_other', 'Other', 'other', 1)").run();
  await send({ status: "canceled", workspace: { workspace_id: "wsp_other" } });
  assert.deepEqual(plan(), ["free", "canceled", "sub_a", "ctm_a"]);
  const other = relay.sqlite.prepare("SELECT plan, subscription_status FROM workspaces WHERE id = 'wsp_other'").get() as Record<string, string>;
  assert.deepEqual({ ...other }, { plan: "free", subscription_status: "inactive" });
});

test("an event for a workspace that was deleted is acknowledged and stores nothing", async () => {
  const { relay, workspaceId, send, events } = await startBilling();
  await send();
  relay.sqlite.prepare("DELETE FROM paddle_subscriptions WHERE workspace_id = ?").run(workspaceId);
  relay.sqlite.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
  const before = events();
  for (const status of ["active", "canceled"]) assert.equal((await send({ status })).status, 200);
  assert.deepEqual(relay.sqlite.prepare("SELECT * FROM paddle_subscriptions").all(), []);
  assert.equal(events(), before);
});

test("an event delivered twice is applied once", async () => {
  const { send, plan, events } = await startBilling();
  await send({ id: "evt_same", at: "2026-12-01T10:00:00Z" });
  assert.equal((await send({ id: "evt_same", at: "2026-12-01T10:00:00Z" })).status, 200);
  assert.equal(events(), 1);
  assert.equal(plan()[0], "hosted");
});

test("events delivered at the same moment end on the newest", async () => {
  const { send, plan } = await startBilling();
  const replies = await Promise.all([
    send({ at: "2026-12-03T10:00:00Z", status: "canceled" }),
    send({ at: "2026-12-01T10:00:00Z", type: "subscription.created" }),
    send({ at: "2026-12-02T10:00:00Z" }),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status), [200, 200, 200]);
  assert.deepEqual(plan(), ["free", "canceled", "sub_a", "ctm_a"]);
});

test("a Versolle payment without a usable time or workspace", async () => {
  const { send, plan } = await startBilling();
  // Refused, so Paddle shows it as failed and sends it again.
  assert.equal((await send({ at: null })).status, 400);
  assert.equal((await send({ at: "yesterday" })).status, 400);
  // Not bought from a workspace's Settings, so there is nothing to turn on.
  for (const workspace of [undefined, null, {}, { workspace_id: 7 }]) assert.equal((await send({ workspace })).status, 200);
  assert.deepEqual(plan(), FREE);
});

const billing = async (relay: Awaited<ReturnType<typeof startBilling>>["relay"]) => ((await (await relay.api("me")).json()) as any).billing;

test("only a failed payment marks the plan as overdue", async () => {
  const { relay, send } = await startBilling();
  assert.equal((await billing(relay)).overdue, false);
  await send();
  assert.equal((await billing(relay)).overdue, false);
  await send({ status: "past_due", type: "subscription.past_due" });
  assert.deepEqual(await billing(relay), { hosted: false, paid: false, overdue: true });
  await send({ status: "canceled" });
  assert.equal((await billing(relay)).overdue, false);
});

test("inviting after a failed payment asks for a new card, not a new subscription", async () => {
  const { relay, send } = await startBilling();
  relay.env.RELAY_HOSTED = "true";
  const invite = async () => {
    const reply = await relay.api("invites", { method: "POST", body: { email: "pat@example.com" } });
    return [reply.status, ((await reply.json()) as any).error];
  };
  assert.deepEqual(await invite(), [402, "Subscribe to the hosted plan before inviting teammates"]);
  await send({ status: "past_due", type: "subscription.past_due" });
  const [status, error] = await invite();
  assert.equal(status, 402);
  assert.match(error, /payment didn't go through/);
  assert.doesNotMatch(error, /subscribe/i);
});

test("the billing button opens the card form while a payment is overdue, and the overview otherwise", async () => {
  const { relay, send } = await startBilling();
  relay.env.PADDLE_API_KEY = "pdl_test_key";
  const asked: Array<{ url: string; body: unknown }> = [];
  let subscriptions: unknown = [
    { id: "sub_other", update_subscription_payment_method: "https://paddle.test/other" },
    { id: "sub_a", update_subscription_payment_method: "https://paddle.test/card" },
  ];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return Response.json({ data: { urls: { general: { overview: "https://paddle.test/overview" }, subscriptions } } });
  }) as typeof fetch;
  const open = async () => ((await (await relay.api("billing/portal", { method: "POST" })).json()) as any).url;
  await send();
  assert.equal(await open(), "https://paddle.test/overview");
  await send({ status: "past_due", type: "subscription.past_due" });
  assert.equal(await open(), "https://paddle.test/card");
  assert.deepEqual(asked[1], { url: "https://sandbox-api.paddle.com/customers/ctm_a/portal-sessions", body: { subscription_ids: ["sub_a"] } });
  // Without a card link, the overview still lets them manage the subscription.
  for (const missing of [[], undefined, [{ id: "sub_a" }]]) {
    subscriptions = missing;
    assert.equal(await open(), "https://paddle.test/overview");
  }
});

test("only an owner can open billing", async () => {
  const { relay, workspaceId, send } = await startBilling();
  relay.env.PADDLE_API_KEY = "pdl_test_key";
  await send();
  let asked = 0;
  globalThis.fetch = (async () => {
    asked += 1;
    return Response.json({ data: { urls: { general: { overview: "https://paddle.test/overview" } } } });
  }) as typeof fetch;
  const open = async () => {
    const reply = await relay.api("billing/portal", { method: "POST" });
    return [reply.status, await reply.json()];
  };
  assert.deepEqual(await open(), [200, { url: "https://paddle.test/overview" }]);

  await relay.devSignIn("pat@example.com");
  await relay.joinWorkspace(workspaceId);
  for (const status of ["active", "past_due"]) {
    await send({ status });
    assert.deepEqual(await open(), [403, { error: "Only owners can open billing" }]);
  }
  assert.equal(asked, 1);

  // Made an owner, the same person can.
  relay.sqlite.prepare("UPDATE members SET role = 'owner' WHERE workspace_id = ?").run(workspaceId);
  assert.equal((await open())[0], 200);
});
