import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startRelay } from "./support/relay.mts";
import { seed } from "../scripts/seed-review-workspace.mjs";

const plugin = fileURLToPath(new URL("../packages/openai-plugin", import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(join(plugin, path), "utf8"));
const manifest = json(".codex-plugin/plugin.json");
const { review } = manifest.extensions["com.openai"];

test("the listing keeps to the limits OpenAI checks at submission", () => {
  const { interface: listing } = manifest;
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  for (const field of ["displayName", "shortDescription"]) assert.ok(listing[field].length > 0 && listing[field].length <= 30, field);
  assert.ok(listing.longDescription.length <= 4000);
  assert.ok(listing.defaultPrompt.length <= 3 && listing.defaultPrompt.every((prompt: string) => prompt.length <= 128));
  for (const field of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) assert.match(listing[field], /^https:\/\/versolle\.com/, field);
  for (const field of ["logo", "composerIcon"]) assert.ok(existsSync(join(plugin, listing[field])), field);
  // Its rules refuse prices, plans and trials in a listing.
  assert.doesNotMatch(JSON.stringify(listing), /\$\d|\bfree\b|\bpric(e|ing)\b|\btrial\b|subscri/i);
});

test("the package has a remote server that people sign in to, and none of what OpenAI refuses", async () => {
  // Hooks, app references and headers are refused, so nothing else may slip in.
  assert.deepEqual(readdirSync(plugin).sort(), [".codex-plugin", ".mcp.json", "assets"]);
  const { versolle, ...others } = json(".mcp.json").mcpServers;
  assert.deepEqual(Object.keys(others), []);
  assert.equal(versolle.headers, undefined);
  const { auth } = versolle.extensions["com.openai"];
  assert.deepEqual([auth.type, auth.client], ["oauth", { mode: "dcr" }]);
  // The same addresses as the server's own description of its sign-in.
  const { authorizationServerMetadata } = await import("../apps/web/src/lib/oauth.ts");
  const metadata = await authorizationServerMetadata(new Request(versolle.url)).json();
  assert.deepEqual(
    [auth.authorizationUrl, auth.tokenUrl, auth.registrationUrl],
    [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint],
  );
});

test("the review cases work on the sample workspace", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token();
  const call = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await relay.call(token, name, args);
    assert.equal(error, undefined, `${name}: ${error}`);
    return data;
  };
  await seed(call);
  await assert.rejects(seed(call), /already has tea-shop/);

  const tools = (await relay.mcp(token, "tools/list")).body.result.tools.map((tool: { name: string }) => tool.name);
  assert.deepEqual([review.test_cases.positive.length, review.test_cases.negative.length], [5, 3]);
  for (const { tools_triggered: names } of review.test_cases.positive) for (const name of names.split(", ")) assert.ok(tools.includes(name), name);

  const now = JSON.stringify(await call("get_now", {}));
  for (const title of ["Choose a payment provider", "Import products from a CSV file", "Show delivery dates at checkout"]) assert.ok(now.includes(title), title);
  const { work } = await call("list_work", { query: "CSV" });
  assert.equal(work.length, 1);
  assert.match(JSON.stringify(await call("get_work", { id: work[0].id })), /Save the valid rows in batches of 100/);
  const brief = JSON.stringify(await call("get_workspace_brief", { repo: "tea-shop" }));
  assert.match(brief, /Prices are stored in cents/);
  assert.match(brief, /SQLite/);
  await call("create_work", { type: "task", title: "Fix the login error on Safari", repo: "tea-shop", priority: "high" });
  await call("save_note", { scope: "repo", repo: "tea-shop", title: "Product photos", body: "Under 2 MB." });
});

test("the domain check answers with OpenAI's token and nothing else", async () => {
  const { GET } = await import("../apps/web/src/pages/.well-known/openai-apps-challenge.ts");
  const response = await (GET as unknown as () => Response)();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/plain/);
  assert.match(await response.text(), /^[\w-]{43}$/);
});
