import { createHmac } from "node:crypto";

const jar = new Map();

function storeCookies(res) {
  for (const cookie of res.headers.getSetCookie?.() || []) {
    const [pair] = cookie.split(";");
    const idx = pair.indexOf("=");
    jar.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
}

async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await fetch(`http://localhost:4321${path}`, { ...init, headers });
  storeCookies(res);
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

await req("/api/auth/dev", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Local developer", email: "dev@relay.local" }),
});
const before = await req("/api/me");
const secret = "pdl_test_secret";
const body = JSON.stringify({
  event_id: `evt_m6_${Date.now()}`,
  event_type: "subscription.updated",
  data: {
    id: "sub_m6",
    status: "active",
    customer_id: "ctm_m6",
    custom_data: { workspace_id: before.data.workspace.id },
  },
});
const ts = Math.floor(Date.now() / 1000).toString();
const h1 = createHmac("sha256", secret).update(`${ts}:${body}`).digest("hex");
const webhook = await fetch("http://localhost:4321/api/billing/webhook", {
  method: "POST",
  headers: { "paddle-signature": `ts=${ts};h1=${h1}` },
  body,
});
const after = await req("/api/me");
const invite = await req("/api/invites", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: `m6-${Date.now()}@relay.local` }),
});

console.log(JSON.stringify({
  selfHostFree: before.data.billing?.hosted === false,
  webhookStatus: webhook.status,
  plan: after.data.workspace.plan,
  subscriptionStatus: after.data.workspace.subscriptionStatus,
  paid: after.data.billing?.paid,
  selfHostInvite: invite.res.ok,
}, null, 2));
