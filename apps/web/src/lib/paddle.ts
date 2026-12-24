import { env } from "cloudflare:workers";
import { eq, lte, sql } from "drizzle-orm";
import type { Db } from "../db";
import { paddleEvents, paddleSubscriptions, workspaces } from "../db/schema";
import { now } from "./ids";
import { verifyPaddleSignature } from "./paddle-signature";
import { paddleTime } from "./paddle-time";

export { verifyPaddleSignature };

const SUBSCRIPTION_EVENTS = ["subscription.created", "subscription.updated", "subscription.canceled", "subscription.past_due"];

type PaddleItems = Array<{ price?: { id?: string } }> | undefined;
type PaddleEvent = {
  event_id: string;
  event_type: string;
  occurred_at?: string;
  data?: {
    id?: string;
    status?: string;
    customer_id?: string;
    custom_data?: { workspace_id?: unknown } | null;
    items?: PaddleItems;
  };
};

export async function handlePaddleWebhook(db: Db, request: Request) {
  const secret = env.PADDLE_WEBHOOK_SECRET;
  if (!secret) return new Response("Paddle is not configured", { status: 503 });
  const rawBody = await request.text();
  const ok = await verifyPaddleSignature(rawBody, request.headers.get("paddle-signature"), secret);
  if (!ok) return new Response("Invalid signature", { status: 401 });

  const event = JSON.parse(rawBody) as PaddleEvent;
  const data = event.data;
  if (!data?.id || !SUBSCRIPTION_EVENTS.includes(event.event_type)) return new Response("ok");

  // The same Paddle account sells other products, and their events arrive here too. A subscription counts once it has
  // had one of this site's prices, and keeps counting if that price is later replaced by a new one.
  const known = await db.select().from(paddleSubscriptions).where(eq(paddleSubscriptions.id, data.id)).get();
  const workspaceId = known?.workspaceId ?? (sellsHostedPlan(data.items) ? data.custom_data?.workspace_id : undefined);
  if (!workspaceId || typeof workspaceId !== "string") return new Response("ok");
  // Its account was deleted, and a late cancellation must not bring the customer's id back.
  const workspace = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  if (!workspace) return new Response("ok");

  const existing = await db.select().from(paddleEvents).where(eq(paddleEvents.eventId, event.event_id)).get();
  if (existing) return new Response("ok");

  const occurredAt = paddleTime(event.occurred_at);
  if (occurredAt === null) return new Response("Missing or invalid occurred_at", { status: 400 });

  // Paddle doesn't deliver events in order, so an older one never replaces a newer one.
  const latest = {
    customerId: data.customer_id || null,
    status: event.event_type === "subscription.canceled" ? "canceled" : data.status || "inactive",
    occurredAt,
  };
  await db
    .insert(paddleSubscriptions)
    .values({ id: data.id, workspaceId, ...latest })
    .onConflictDoUpdate({
      target: paddleSubscriptions.id,
      set: latest,
      setWhere: lte(paddleSubscriptions.occurredAt, occurredAt),
    });
  await applySubscriptions(db, workspaceId);

  // Last, so an event that failed part-way is applied in full when Paddle sends it again.
  await db.insert(paddleEvents).values({ eventId: event.event_id, processedAt: now() }).onConflictDoNothing();
  return new Response("ok");
}

// Sets the workspace's plan from its subscriptions: a paid one first, then the one it already has, then the newest.
// One statement, so two events handled at the same moment can't leave the older answer behind.
function applySubscriptions(db: Db, workspaceId: string) {
  return db.run(sql`
    UPDATE workspaces SET (plan, subscription_status, paddle_customer_id, paddle_subscription_id) = (
      SELECT CASE WHEN s.status IN ('active', 'trialing') THEN 'hosted' ELSE 'free' END, s.status, s.customer_id, s.id
      FROM paddle_subscriptions s
      WHERE s.workspace_id = workspaces.id
      ORDER BY s.status IN ('active', 'trialing') DESC, s.id = workspaces.paddle_subscription_id DESC, s.occurred_at DESC
      LIMIT 1
    )
    WHERE id = ${workspaceId}`);
}

function sellsHostedPlan(items: PaddleItems) {
  const prices = [env.PADDLE_PRICE_ID, env.PADDLE_YEARLY_PRICE_ID].filter(Boolean);
  return Boolean(items?.some((item) => prices.includes(item.price?.id)));
}

export function paddlePublicConfig() {
  return {
    // Both plans go on sale together, so the site never offers a plan it can't sell.
    enabled: Boolean(env.PUBLIC_PADDLE_CLIENT_TOKEN && env.PADDLE_PRICE_ID && env.PADDLE_YEARLY_PRICE_ID),
    clientToken: env.PUBLIC_PADDLE_CLIENT_TOKEN || null,
    environment: env.PADDLE_ENV === "production" ? ("production" as const) : ("sandbox" as const),
    prices: { monthly: env.PADDLE_PRICE_ID || null, yearly: env.PADDLE_YEARLY_PRICE_ID || null },
  };
}

export function hostedBillingEnabled() {
  return env.RELAY_HOSTED === "true" || paddlePublicConfig().enabled;
}

export function workspaceHasHostedPlan(workspace: { plan: string; subscriptionStatus: string }) {
  return workspace.plan === "hosted" && (workspace.subscriptionStatus === "active" || workspace.subscriptionStatus === "trialing");
}

// A renewal payment failed. Paddle keeps trying the card, so the fix is a new card, never a second subscription.
export function workspacePaymentOverdue(workspace: { subscriptionStatus: string }) {
  return workspace.subscriptionStatus === "past_due";
}

export function paddleApiBase() {
  return env.PADDLE_ENV === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
}

type PortalUrls = {
  general?: { overview?: string };
  subscriptions?: Array<{ id: string; update_subscription_payment_method?: string }>;
};

// A link to Paddle's customer portal: to its card form for this subscription when updateCard is set.
export async function createCustomerPortalSession(customerId: string, subscriptionId?: string | null, updateCard = false) {
  if (!env.PADDLE_API_KEY) throw new Error("Paddle API key is not configured");
  const res = await fetch(`${paddleApiBase()}/customers/${customerId}/portal-sessions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.PADDLE_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(subscriptionId ? { subscription_ids: [subscriptionId] } : {}),
  });
  const payload = (await res.json()) as {
    data?: { urls?: PortalUrls };
    error?: { detail?: string };
  };
  const urls = payload.data?.urls;
  if (!res.ok || !urls?.general?.overview) {
    throw new Error(payload.error?.detail || "Could not create a Paddle portal session");
  }
  const card = urls.subscriptions?.find((item) => item.id === subscriptionId)?.update_subscription_payment_method;
  return (updateCard && card) || urls.general.overview;
}
