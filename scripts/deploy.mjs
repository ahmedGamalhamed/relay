// The deploy command in Cloudflare's build (Workers Builds), run after `pnpm test && pnpm run build` on every push
// to main. It checks the build variables, deploys the built Worker, and tells IndexNow which public pages changed.
// Usage: pnpm run deploy   (Cloudflare runs it; don't run it by hand: merging to main is the only way to deploy)
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const WHERE = "the Worker's Settings > Build > Variables and secrets in the Cloudflare dashboard";

/** What's wrong with the build variables, in words people can act on. */
export function problems(env) {
  const found = [];
  if (!/^https:\/\/[^/]+$/.test(env.PUBLIC_APP_URL || "")) {
    found.push("The variable PUBLIC_APP_URL must be Versolle's address, like https://relay.example.com.");
  }
  if (!env.RELAY_D1_ID) found.push("The variable RELAY_D1_ID must be the id of the D1 database.");
  if (!env.WORKERS_CI) found.push("This runs only in Cloudflare's build. Merge to main to deploy.");
  return found;
}

// --force: a change in the dashboard (a secret, a plain-text variable, a binding) makes the deploy compare this config
// with the Worker's and refuse to replace it, and the build can't answer that prompt. This config is the source of
// truth, and secrets are never part of that comparison: deploys keep them.
export const DEPLOY_COMMAND = ["pnpm", "--filter", "@relay/web", "exec", "cf", "deploy", "--prebuilt", "--force"];

function run(args) {
  return spawnSync(args[0], args.slice(1), { cwd: root, stdio: "inherit", shell: process.platform === "win32" }).status;
}

function main() {
  const found = problems(process.env);
  if (found.length) {
    console.error(`Not deployed. Fix these in ${WHERE}:\n- ${found.join("\n- ")}`);
    process.exit(1);
  }
  // IndexNow: the public pages are read before and after the deploy, and the ones that changed are submitted.
  // It only ever warns: a failed submission must not fail a deploy that already went out.
  const snapshot = join(tmpdir(), `relay-indexnow-${process.env.WORKERS_CI_BUILD_UUID || process.pid}.json`);
  run(["node", "scripts/indexnow.mjs", "before", snapshot]);
  const status = run(DEPLOY_COMMAND);
  if (status !== 0) process.exit(status ?? 1);
  run(["node", "scripts/indexnow.mjs", "after", snapshot]);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
