import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "relay",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    env: {
      DB: bindings.d1({
        name: "relay",
        id: process.env.RELAY_D1_ID || "7e1a9c20-4b3d-4f8a-9c11-2d6f0a8b5e31",
      }),
      SESSION_SECRET: bindings.secret(),
      GITHUB_CLIENT_ID: bindings.secret(),
      GITHUB_CLIENT_SECRET: bindings.secret(),
      GITHUB_TOKEN: bindings.secret(),
      RESEND_API_KEY: bindings.secret(),
      EMAIL_FROM: bindings.text(""),
      PADDLE_ENV: bindings.text(process.env.PADDLE_ENV || "sandbox"),
      RELAY_DEV_LOGIN: bindings.text(process.env.RELAY_DEV_LOGIN || "true"),
      PUBLIC_APP_URL: bindings.text(process.env.PUBLIC_APP_URL || "http://localhost:4321"),
      PADDLE_API_KEY: bindings.secret(),
      PADDLE_WEBHOOK_SECRET: bindings.secret(),
      PADDLE_PRICE_ID: bindings.secret(),
      PUBLIC_PADDLE_CLIENT_TOKEN: bindings.text(""),
      RELAY_HOSTED: bindings.text(process.env.RELAY_HOSTED || "false"),
    },
  },
});
