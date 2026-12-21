import assert from "node:assert/strict";
import test from "node:test";
import { startRelay } from "./support/relay.mts";

const { sender } = await import("../apps/web/src/lib/email.ts");

// Stands in for Cloudflare Email Service's send_email binding.
function fakeEmail(fail?: { code: string; message: string }) {
  const sent: any[] = [];
  return {
    sent,
    binding: {
      async send(message: any) {
        if (fail) throw Object.assign(new Error(fail.message), { code: fail.code });
        sent.push(message);
        return { messageId: `msg-${sent.length}` };
      },
    },
  };
}

async function invite(relay: ReturnType<typeof startRelay>) {
  const res = await relay.api("invites", { method: "POST", body: { email: "Teammate@Example.com" } });
  assert.equal(res.status, 201);
  return (await res.json()) as any;
}

test("EMAIL_FROM is an address, or a display name and an address", () => {
  assert.equal(sender("support@versolle.com"), "support@versolle.com");
  assert.deepEqual(sender("Versolle <support@versolle.com>"), { email: "support@versolle.com", name: "Versolle" });
  assert.deepEqual(sender('"Versolle Team" <support@versolle.com>'), { email: "support@versolle.com", name: "Versolle Team" });
  assert.equal(sender("<support@versolle.com>"), "support@versolle.com");
});

test("an invite is emailed through the Cloudflare binding", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const email = fakeEmail();
  Object.assign(relay.env, { EMAIL: email.binding, EMAIL_FROM: "Versolle <support@versolle.com>" });
  const made = await invite(relay);
  assert.equal(made.emailed, true);
  assert.equal(email.sent.length, 1);
  const [message] = email.sent;
  assert.deepEqual(message.from, { email: "support@versolle.com", name: "Versolle" });
  assert.equal(message.to, "teammate@example.com");
  assert.match(message.subject, /^Join /);
  assert.ok(message.text.includes(made.url));
});

test("without EMAIL_FROM nothing is sent, and the invite link still works", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const email = fakeEmail();
  Object.assign(relay.env, { EMAIL: email.binding });
  const made = await invite(relay);
  assert.equal(made.emailed, false);
  assert.match(made.url, /\/invite\//);
  assert.equal(email.sent.length, 0);
});

test("a refused send doesn't fail the invite", async (t) => {
  const relay = startRelay();
  await relay.devSignIn();
  const email = fakeEmail({ code: "E_SENDER_DOMAIN_NOT_AVAILABLE", message: "Domain not onboarded" });
  Object.assign(relay.env, { EMAIL: email.binding, EMAIL_FROM: "support@versolle.com" });
  const logged = t.mock.method(console, "error", () => {});
  const made = await invite(relay);
  assert.equal(made.emailed, false);
  assert.match(String(logged.mock.calls[0].arguments.join(" ")), /E_SENDER_DOMAIN_NOT_AVAILABLE/);
});
