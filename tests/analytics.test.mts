import assert from "node:assert/strict";
import { test } from "node:test";
import { redactInvites } from "../apps/web/src/lib/analytics.ts";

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
