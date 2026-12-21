import { bindings, defineConfig } from "cf/config";

// Cloudflare refuses a deploy when a declared secret has no value, so a deploy lists the ones it has.
// Without the list, as in local development, all of them are declared.
const given = process.env.RELAY_SECRETS?.split(",");
const secrets = (...names: string[]) =>
  Object.fromEntries(names.filter((name) => !given || given.includes(name)).map((name) => [name, bindings.secret()]));

// Paid-plan settings live in the Cloudflare dashboard as secrets, which every deploy keeps. A deploy leaves them out,
// so it never overwrites them. Local development declares them, so .dev.vars can set them.
const inCloudflare = (...names: string[]) => (given ? {} : Object.fromEntries(names.map((name) => [name, bindings.secret()])));

// Public settings, such as Firebase's web app values for Google and email sign-in. A deploy takes them from GitHub
// variables as plain text. Local development declares them as secrets, so .dev.vars can set them.
const publicSettings = (...names: string[]) =>
  Object.fromEntries(names.map((name) => [name, given ? bindings.text(process.env[name] || "") : bindings.secret()]));

// Your own domain is connected by the deploy, which also makes its DNS record and certificate.
// A workers.dev address needs nothing, and local development has no domain.
const { protocol, hostname } = new URL(process.env.PUBLIC_APP_URL || "http://localhost:4321");
const domains = protocol === "https:" && !hostname.endsWith(".workers.dev") ? [hostname] : undefined;

export default defineConfig({
  worker: {
    name: "relay",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    domains,
    env: {
      DB: bindings.d1({
        name: "relay",
        id: process.env.RELAY_D1_ID || "7e1a9c20-4b3d-4f8a-9c11-2d6f0a8b5e31",
      }),
      ...secrets(
        "SESSION_SECRET",
        "GITHUB_CLIENT_ID",
        "GITHUB_CLIENT_SECRET",
        "GITHUB_TOKEN",
        "RESEND_API_KEY",
        // Signs in anyone, as anyone. Only .dev.vars can turn it on, and a deploy never includes it.
        "RELAY_DEV_LOGIN",
      ),
      ...inCloudflare(
        "PADDLE_API_KEY",
        "PADDLE_WEBHOOK_SECRET",
        "PADDLE_PRICE_ID",
        "PADDLE_YEARLY_PRICE_ID",
        "PADDLE_ENV",
        "PUBLIC_PADDLE_CLIENT_TOKEN",
        "RELAY_HOSTED",
      ),
      EMAIL_FROM: bindings.text(process.env.EMAIL_FROM || ""),
      ...publicSettings("FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "FIREBASE_APP_ID"),
      PUBLIC_APP_URL: bindings.text(process.env.PUBLIC_APP_URL || "http://localhost:4321"),
    },
  },
});
