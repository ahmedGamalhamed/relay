import { bindings, defineConfig } from "cf/config";

// Deploys run in Cloudflare's own build (Workers Builds), which sets WORKERS_CI. See docs/DEPLOY.md.
const deploying = Boolean(process.env.WORKERS_CI);

// Every setting the Worker reads at runtime is a secret in the Worker's dashboard, which every deploy keeps. A deploy
// declares none of them, so it never needs their values and never overwrites them. Local development declares them
// all, so .dev.vars can set them.
const kept = (...names: string[]) => (deploying ? {} : Object.fromEntries(names.map((name) => [name, bindings.secret()])));

// Your own domain is connected by the deploy, which also makes its DNS record and certificate.
// A workers.dev address needs nothing, and local development has no domain.
const { protocol, hostname } = new URL(process.env.PUBLIC_APP_URL || "http://localhost:4321");
const domains = protocol === "https:" && !hostname.endsWith(".workers.dev") ? [hostname] : undefined;

export default defineConfig({
  worker: {
    name: "relay",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    // Workers Logs: the Worker's errors and console output, kept by Cloudflare and searchable in the dashboard.
    // Query strings are dropped from logged URLs, since sign-in codes and other one-time values travel in them.
    observability: { enabled: true, redactQueryString: true },
    domains,
    env: {
      DB: bindings.d1({
        name: "relay",
        id: process.env.RELAY_D1_ID || "7e1a9c20-4b3d-4f8a-9c11-2d6f0a8b5e31",
      }),
      ...kept(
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
        "RELAY_REQUESTS_WORKSPACE",
        // Signs in anyone, as anyone. Only .dev.vars may set it: never add it as a secret in the Cloudflare dashboard.
        "RELAY_DEV_LOGIN",
      ),
      // Invite and notification email, sent through Cloudflare Email Service from the EMAIL_FROM secret's address.
      EMAIL: bindings.sendEmail(),
      // Read by the build as well as at runtime, so it's a build variable in Cloudflare.
      PUBLIC_APP_URL: bindings.text(process.env.PUBLIC_APP_URL || "http://localhost:4321"),
    },
  },
});
