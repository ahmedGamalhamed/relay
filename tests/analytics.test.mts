import assert from "node:assert/strict";
import { test } from "node:test";
import { redactInvites, trackOnTicket } from "../apps/web/src/lib/analytics.ts";

test("invite tokens never reach Google Analytics, in the path, in ?next= or in the referrer", () => {
  assert.equal(redactInvites("https://versolle.com/invite/inv_s3cret"), "https://versolle.com/invite/_");
  assert.equal(redactInvites("https://versolle.com/invite/inv_s3cret?x=1#y"), "https://versolle.com/invite/_?x=1#y");
  assert.equal(redactInvites("https://versolle.com/login?next=%2Finvite%2Finv_s3cret"), "https://versolle.com/login?next=%2Finvite%2F_");
  assert.equal(redactInvites("https://versolle.com/login?next=%2finvite%2finv_s3cret&a=b"), "https://versolle.com/login?next=%2finvite%2f_&a=b");
});

test("addresses without an invite pass through unchanged", () => {
  for (const url of ["https://versolle.com/app/settings", "https://versolle.com/pricing?utm_source=x", "", "https://versolle.com/docs#invites"]) {
    assert.equal(redactInvites(url), url);
  }
});

test("an event on a ticket page never carries the ticket's title or id", () => {
  const page = globalThis as unknown as Record<string, unknown>;
  const dataLayer: IArguments[] = [];
  page.window = { dataLayer };
  page.document = { title: "Secret plan | Versolle", querySelector: () => ({ content: "G-TEST" }) };
  page.location = { origin: "https://versolle.com", href: "https://versolle.com/app/work/wrk_1" };
  try {
    trackOnTicket("start_from_ticket", { how: "claude" });
  } finally {
    for (const name of ["window", "document", "location"]) delete page[name];
  }
  const [command, event, fields] = Array.from(dataLayer[0]);
  assert.deepEqual([command, event], ["event", "start_from_ticket"]);
  // Google fills in any of the page fields that an event leaves out, so all three have to be here.
  assert.deepEqual(fields, { how: "claude", page_location: "https://versolle.com/app/work/_", page_title: "Ticket", page_referrer: "https://versolle.com/" });
});
