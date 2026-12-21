import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts", "deploy-settings.mjs");

// The Worker that would be deployed, given these settings and nothing from the developer's own shell.
function worker(settings: Record<string, string> = {}) {
  const code = `const { default: config } = await import("./apps/web/cloudflare.config.ts"); console.log(JSON.stringify(config.worker));`;
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...settings };
  const out = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], { cwd: root, env, encoding: "utf8" });
  return JSON.parse(out);
}

const deployed = (settings?: Record<string, string>) => worker(settings).env;

const required = {
  PUBLIC_APP_URL: "https://relay.example.com",
  SESSION_SECRET: "a".repeat(32),
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "client-secret",
};

function settings(values: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "relay-deploy-"));
  const file = join(dir, "secrets.json");
  const exported = join(dir, "env");
  const run = spawnSync(process.execPath, [script, file], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GITHUB_ENV: exported, ...values },
    encoding: "utf8",
  });
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  const result = { status: run.status, output: run.stdout + run.stderr, secrets: read(file), exported: read(exported) };
  rmSync(dir, { recursive: true, force: true });
  return result;
}

test("a deploy never carries the developer login, even when the shell asks for it", () => {
  assert.equal(deployed({ RELAY_SECRETS: "SESSION_SECRET", RELAY_DEV_LOGIN: "true" }).RELAY_DEV_LOGIN, undefined);
});

test("local development reads the developer login from .dev.vars", () => {
  assert.equal(deployed().RELAY_DEV_LOGIN.type, "secret");
});

test("settings ignores a developer login", () => {
  assert.doesNotMatch(settings({ ...required, RELAY_DEV_LOGIN: "true" }).exported, /DEV_LOGIN/);
});

test("a deploy asks only for the secrets that were given", () => {
  const env = deployed({ RELAY_SECRETS: "SESSION_SECRET,GITHUB_CLIENT_ID" });
  const secrets = Object.keys(env).filter((name) => env[name].type === "secret");
  assert.deepEqual(secrets, ["SESSION_SECRET", "GITHUB_CLIENT_ID"]);
});

test("local development still declares every secret", () => {
  const env = deployed();
  assert.equal(env.RESEND_API_KEY.type, "secret");
  assert.equal(env.PADDLE_API_KEY.type, "secret");
});

test("the email sender reaches the deploy", () => {
  assert.equal(deployed({ EMAIL_FROM: "relay@example.com" }).EMAIL_FROM.value, "relay@example.com");
});

test("the Firebase sign-in settings reach the deploy as plain text, and .dev.vars can set them locally", () => {
  const env = deployed({ RELAY_SECRETS: "SESSION_SECRET", FIREBASE_PROJECT_ID: "versolle-test" });
  assert.deepEqual(env.FIREBASE_PROJECT_ID, { type: "text", value: "versolle-test" });
  assert.equal(env.FIREBASE_API_KEY.type, "text");
  assert.equal(deployed().FIREBASE_PROJECT_ID.type, "secret");
});

// Cloudflare keeps a Worker's secrets across deploys, so the ones set in its dashboard survive only if a deploy leaves them out.
const paidPlanSettings = ["PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET", "PADDLE_PRICE_ID", "PADDLE_YEARLY_PRICE_ID", "PADDLE_ENV", "PUBLIC_PADDLE_CLIENT_TOKEN", "RELAY_HOSTED"];

test("a deploy leaves the paid-plan settings kept in Cloudflare alone", () => {
  const env = deployed({ RELAY_SECRETS: "SESSION_SECRET", PADDLE_ENV: "sandbox", PUBLIC_PADDLE_CLIENT_TOKEN: "live_x", RELAY_HOSTED: "false" });
  for (const name of paidPlanSettings) assert.equal(env[name], undefined, name);
});

test("local development reads the paid-plan settings from .dev.vars", () => {
  const env = deployed();
  for (const name of paidPlanSettings) assert.equal(env[name]?.type, "secret", name);
});

test("settings never sends paid-plan settings from GitHub", () => {
  const result = settings({ ...required, PADDLE_API_KEY: "pdl", PADDLE_PRICE_ID: "pri_x" });
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.secrets + result.exported, /PADDLE|pdl/);
});

test("a deploy to your own domain connects it", () => {
  assert.deepEqual(worker({ PUBLIC_APP_URL: "https://relay.example.com" }).domains, ["relay.example.com"]);
});

test("a workers.dev address and local development connect no domain", () => {
  assert.equal(worker({ PUBLIC_APP_URL: "https://relay.me.workers.dev" }).domains, undefined);
  assert.equal(worker({ PUBLIC_APP_URL: "http://localhost:4321" }).domains, undefined);
  assert.equal(worker().domains, undefined);
});

test("settings saves the given secrets and names them for the build", () => {
  const result = settings({ ...required, GITHUB_TOKEN: "", RESEND_API_KEY: "re_key" });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(result.secrets), {
    SESSION_SECRET: required.SESSION_SECRET,
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "client-secret",
    RESEND_API_KEY: "re_key",
  });
  assert.equal(result.exported, "RELAY_SECRETS=SESSION_SECRET,GITHUB_CLIENT_ID,GITHUB_CLIENT_SECRET,RESEND_API_KEY\n");
  assert.doesNotMatch(result.output, /client-secret|re_key/);
});

test("settings stops the deploy and names everything missing", () => {
  const result = settings({ ...required, SESSION_SECRET: "", PUBLIC_APP_URL: "" });
  assert.equal(result.status, 1);
  assert.match(result.output, /PUBLIC_APP_URL/);
  assert.match(result.output, /SESSION_SECRET/);
  assert.equal(result.secrets, "");
});

test("settings uses the names GitHub allows when it reports what is missing", () => {
  assert.match(settings({ ...required, GITHUB_CLIENT_ID: "" }).output, /RELAY_GITHUB_CLIENT_ID/);
});

test("settings refuses a short session secret and a local address", () => {
  assert.equal(settings({ ...required, SESSION_SECRET: "change-me" }).status, 1);
  assert.equal(settings({ ...required, PUBLIC_APP_URL: "http://localhost:4321" }).status, 1);
});
