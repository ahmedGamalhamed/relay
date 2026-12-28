import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEPLOY_COMMAND, problems } from "../scripts/deploy.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

// The Worker that would be deployed, given these settings and nothing from the developer's own shell.
function worker(settings: Record<string, string> = {}) {
  const code = `const { default: config } = await import("./apps/web/cloudflare.config.ts"); console.log(JSON.stringify(config.worker));`;
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...settings };
  const out = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], { cwd: root, env, encoding: "utf8" });
  return JSON.parse(out);
}

// Cloudflare's build sets WORKERS_CI.
const inCloudflareBuild = { WORKERS_CI: "1", PUBLIC_APP_URL: "https://relay.example.com", RELAY_D1_ID: "d1-id" };
const deployed = (settings: Record<string, string> = {}) => worker({ ...inCloudflareBuild, ...settings }).env;
const local = () => worker().env;

const runtimeSettings = [
  "SESSION_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GITHUB_TOKEN",
  "EMAIL_FROM",
  "FIREBASE_API_KEY",
  "FIREBASE_AUTH_DOMAIN",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_APP_ID",
  "PADDLE_API_KEY",
  "PADDLE_WEBHOOK_SECRET",
  "PADDLE_PRICE_ID",
  "PADDLE_YEARLY_PRICE_ID",
  "PADDLE_ENV",
  "PUBLIC_PADDLE_CLIENT_TOKEN",
  "RELAY_HOSTED",
  "RELAY_ADMIN_EMAIL",
  "PUBLIC_GA_ID",
  "RELAY_DEV_LOGIN",
  "RELAY_REQUESTS_WORKSPACE",
];

// Cloudflare keeps a Worker's secrets across deploys, so the ones set in its dashboard survive only if a deploy leaves them out.
test("a deploy declares no secrets, so it keeps the ones set in Cloudflare", () => {
  const env = deployed({ SESSION_SECRET: "from-the-build", RELAY_DEV_LOGIN: "true", FIREBASE_PROJECT_ID: "x" });
  for (const name of runtimeSettings) assert.equal(env[name], undefined, name);
  assert.deepEqual(Object.keys(env).filter((name) => env[name].type === "secret"), []);
});

test("local development declares every setting, so .dev.vars can set them", () => {
  const env = local();
  for (const name of runtimeSettings) assert.equal(env[name]?.type, "secret", name);
});

test("a deploy uses the database and address from the build variables", () => {
  const env = deployed();
  assert.equal(env.DB.id, "d1-id");
  assert.deepEqual(env.PUBLIC_APP_URL, { type: "text", value: "https://relay.example.com" });
});

test("a deploy to your own domain connects it", () => {
  assert.deepEqual(worker({ PUBLIC_APP_URL: "https://relay.example.com" }).domains, ["relay.example.com"]);
});

test("a workers.dev address and local development connect no domain", () => {
  assert.equal(worker({ PUBLIC_APP_URL: "https://relay.me.workers.dev" }).domains, undefined);
  assert.equal(worker({ PUBLIC_APP_URL: "http://localhost:4321" }).domains, undefined);
  assert.equal(worker().domains, undefined);
});

test("the deploy command accepts the build variables Cloudflare's build has", () => {
  assert.deepEqual(problems(inCloudflareBuild), []);
});

test("the deploy command stops and names everything missing", () => {
  const found = problems({ WORKERS_CI: "1" }).join("\n");
  assert.match(found, /PUBLIC_APP_URL/);
  assert.match(found, /RELAY_D1_ID/);
});

test("the deploy command refuses a local address and running outside Cloudflare's build", () => {
  assert.equal(problems({ ...inCloudflareBuild, PUBLIC_APP_URL: "http://localhost:4321" }).length, 1);
  assert.match(problems({ ...inCloudflareBuild, WORKERS_CI: "" }).join("\n"), /Merge to main/);
});

// Without --force, any difference from the dashboard (an empty plain-text variable, a binding added there) stops the
// deploy in Cloudflare's build, which can't answer the prompt.
test("the deploy replaces settings changed in the dashboard instead of stopping", () => {
  assert.deepEqual(DEPLOY_COMMAND.slice(-4), ["cf", "deploy", "--prebuilt", "--force"]);
});

test("email goes through Cloudflare's send_email binding, with no Resend key", () => {
  for (const env of [deployed(), local()]) {
    assert.deepEqual(env.EMAIL, { type: "send-email" });
    assert.equal(env.RESEND_API_KEY, undefined);
  }
});

test("a deploy keeps Workers Logs on, without query strings", () => {
  const { observability } = worker(inCloudflareBuild);
  assert.equal(observability.enabled, true);
  assert.equal(observability.redactQueryString, true);
});
