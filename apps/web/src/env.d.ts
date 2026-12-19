/// <reference types="astro/client" />

type RelayEnv = {
  DB: D1Database;
  SESSION_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  RELAY_DEV_LOGIN?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_PRICE_ID?: string;
  PUBLIC_PADDLE_CLIENT_TOKEN?: string;
  PUBLIC_APP_URL?: string;
  RELAY_HOSTED?: string;
};

declare module "cloudflare:workers" {
  export const env: RelayEnv;
}
