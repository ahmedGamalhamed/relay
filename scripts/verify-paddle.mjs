import { createHmac } from "node:crypto";

const secret = "pdl_test_secret";
const body = JSON.stringify({
  event_id: `evt_test_${Date.now()}`,
  event_type: "subscription.updated",
  data: {
    id: "sub_123",
    status: "active",
    customer_id: "ctm_123",
    custom_data: { workspace_id: "missing" },
  },
});

function sign(raw) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const h1 = createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex");
  return `ts=${ts};h1=${h1}`;
}

const bad = await fetch("http://localhost:4321/api/billing/webhook", {
  method: "POST",
  headers: { "paddle-signature": "ts=1;h1=deadbeef" },
  body,
});
const good = await fetch("http://localhost:4321/api/billing/webhook", {
  method: "POST",
  headers: { "paddle-signature": sign(body) },
  body,
});
const replay = await fetch("http://localhost:4321/api/billing/webhook", {
  method: "POST",
  headers: { "paddle-signature": sign(body) },
  body,
});

console.log(
  JSON.stringify(
    {
      badStatus: bad.status,
      goodStatus: good.status,
      replayStatus: replay.status,
      goodBody: await good.text(),
      replayBody: await replay.text(),
    },
    null,
    2,
  ),
);
