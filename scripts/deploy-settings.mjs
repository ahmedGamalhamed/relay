// Used by the deploy job in .github/workflows/ci.yml. Checks the settings, saves the secrets for
// `cf deploy --secrets-file`, and tells the build which secrets there are.
// Usage: node scripts/deploy-settings.mjs <secrets file to write>
import { appendFileSync, writeFileSync } from "node:fs";

// GitHub doesn't allow its own secrets to start with GITHUB_, so those have another name there.
const NAME_ON_GITHUB = {
  GITHUB_CLIENT_ID: "RELAY_GITHUB_CLIENT_ID",
  GITHUB_CLIENT_SECRET: "RELAY_GITHUB_CLIENT_SECRET",
  GITHUB_TOKEN: "RELAY_GITHUB_TOKEN",
};
const REQUIRED = ["SESSION_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"];
// Paid-plan settings are not here: they are kept in Cloudflare (see apps/web/cloudflare.config.ts).
const OPTIONAL = ["GITHUB_TOKEN", "RESEND_API_KEY"];

const { env } = process;
const problems = REQUIRED.filter((name) => !env[name]).map((name) => `The secret ${NAME_ON_GITHUB[name] || name} is missing.`);
if (env.SESSION_SECRET && env.SESSION_SECRET.length < 32) problems.push("The secret SESSION_SECRET needs at least 32 characters.");
if (!/^https:\/\/[^/]+$/.test(env.PUBLIC_APP_URL || "")) {
  problems.push("The variable PUBLIC_APP_URL must be Versolle's address, like https://relay.example.com.");
}

if (problems.length) {
  console.error(`Not deployed. Fix these in the repository's Settings > Secrets and variables > Actions:\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
} else {
  const names = [...REQUIRED, ...OPTIONAL].filter((name) => env[name]);
  writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(names.map((name) => [name, env[name]]))), { mode: 0o600 });
  appendFileSync(env.GITHUB_ENV, `RELAY_SECRETS=${names.join(",")}\n`);
  console.log(`Deploying with ${names.join(", ")}.`);
}
