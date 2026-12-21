import assert from "node:assert/strict";
import test from "node:test";
import { startRelay } from "./support/relay.mts";

test("initialize sends the routine in the first 512 characters", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token();
  const { body } = await relay.mcp(token, "initialize", {});
  const head = body.result.instructions.slice(0, 512);
  for (const name of ["open_project", "save_note", "claim_work", "create_work", "leave_handoff"]) {
    assert.ok(head.includes(name), `${name} missing from the first 512 characters`);
  }
});

test("the first initialize records which agent connected", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { id, token } = await relay.token();
  await relay.mcp(token, "initialize", { clientInfo: { name: "claude-code" } });
  const row = (await (await relay.api(`tokens/${id}`)).json()) as any;
  assert.equal(row.clientName, "claude-code");
  assert.notEqual(row.lastUsedAt, null);
});

test("a token from another workspace can't be read", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { id } = await relay.token();
  await relay.devSignIn("other@relay.local", "Other");
  assert.equal((await relay.api(`tokens/${id}`)).status, 404);
});
