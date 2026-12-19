import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { paddleEvents, workspaces } from "../db/schema";
import { now } from "./ids";

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPaddleSignature(rawBody: string, header: string | null, secret: string) {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(";").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key.trim(), rest.join("=").trim()];
    }),
  );
  const ts = parts.ts;
  const h1 = parts.h1;
  if (!ts || !h1) return false;
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > 60 * 5) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}:${rawBody}`));
  const digest = [...new Uint8Array(signed)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(digest, h1);
}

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
    enabled: Boolean(env.PUBLIC_PADDLE_CLIENT_TOKEN && env.PADDLE_PRICE_ID),
    clientToken: env.PUBLIC_PADDLE_CLIENT_TOKEN || null,
    priceId: env.PADDLE_PRICE_ID || null,
  };
}

export function hostedBillingEnabled() {
  return env.RELAY_HOSTED === "true" || paddlePublicConfig().enabled;
}

export function workspaceHasHostedPlan(workspace: { plan: string; subscriptionStatus: string }) {
  return workspace.plan === "hosted" && (workspace.subscriptionStatus === "active" || workspace.subscriptionStatus === "trialing");
}
