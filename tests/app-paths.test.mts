import assert from "node:assert/strict";
import { test } from "node:test";
import { afterSignIn, changedField, errorText, opensCapture, signInPath } from "../apps/web/src/app/logic.ts";

test("signing in again returns to the same screen", () => {
  const path = signInPath({ pathname: "/app/work/1", search: "?a=1" });
  assert.equal(path, "/login?next=%2Fapp%2Fwork%2F1%3Fa%3D1");
  assert.equal(afterSignIn(path.slice("/login".length)), "/app/work/1?a=1");
});

test("sign-in never sends people to another site", () => {
  for (const next of ["", "?next=", "?next=//evil.com", "?next=https://evil.com", "?next=/%5Cevil.com"]) {
    assert.equal(afterSignIn(next), "/app", next);
  }
});

test("only a plain C outside a text field opens Capture", () => {
  const c = { key: "c", ctrlKey: false, metaKey: false, altKey: false };
  assert.equal(opensCapture(c, false), true);
  assert.equal(opensCapture(c, true), false);
  for (const held of ["ctrlKey", "metaKey", "altKey"]) assert.equal(opensCapture({ ...c, [held]: true }, false), false, held);
});

test("an edit sends only the field that changed, and nothing when it didn't", () => {
  assert.deepEqual(changedField("body", "old", "new"), { body: "new" });
  assert.equal(changedField("title", "same", "same"), null);
});

test("a failed request shows the server's own words, or a plain message", () => {
  assert.equal(errorText('{"error":"Name is required"}', 400), "Name is required");
  assert.equal(errorText("<h1>Bad gateway</h1>", 502), "Something went wrong (error 502). Try again.");
});
