import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { paddleEvents, workspaces } from "../db/schema";
import { now } from "./ids";
import { verifyPaddleSignature } from "./paddle-signature";

export { verifyPaddleSignature };

export async function handlePaddleWebhook(db: Db, request: Request) {
  const secret = env.PADDLE_WEBHOOK_SECRET;
  if (!secret) return new Response("Paddle is not configured", { status: 503 });
  const rawBody = await request.text();
  const ok = await verifyPaddleSignature(rawBody, request.headers.get("paddle-signature"), secret);
  if (!ok) return new Response("Invalid signature", { status: 401 });

  const event = JSON.parse(rawBody) as {
    event_id: string;
    event_type: string;
    data?: {
      id?: string;
      status?: string;
      customer_id?: string;
      custom_data?: { workspace_id?: string };
    };
  };

  const existing = await db.select().from(paddleEvents).where(eq(paddleEvents.eventId, event.event_id)).get();
  if (existing) return new Response("ok");

  const workspaceId = event.data?.custom_data?.workspace_id;
  const subscriptionEvents = [
    "subscription.created",
    "subscription.updated",
    "subscription.canceled",
    "subscription.past_due",
  ];
  if (workspaceId && subscriptionEvents.includes(event.event_type)) {
    const status = event.event_type === "subscription.canceled" ? "canceled" : event.data?.status || "inactive";
    await db
      .update(workspaces)
      .set({
        plan: status === "active" || status === "trialing" ? "hosted" : "free",
        subscriptionStatus: status,
        paddleCustomerId: event.data?.customer_id || null,
        paddleSubscriptionId: event.data?.id || null,
      })
      .where(eq(workspaces.id, workspaceId));
  }

  await db.insert(paddleEvents).values({ eventId: event.event_id, processedAt: now() });
  return new Response("ok");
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

export function paddleApiBase() {
  return env.PADDLE_ENV === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
}

export async function createCustomerPortalSession(customerId: string, subscriptionId?: string | null) {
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
    data?: { urls?: { general?: { overview?: string } } };
    error?: { detail?: string };
  };
  if (!res.ok || !payload.data?.urls?.general?.overview) {
    throw new Error(payload.error?.detail || "Could not create a Paddle portal session");
  }
  return payload.data.urls.general.overview;
}
