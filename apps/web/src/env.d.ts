/// <reference types="astro/client" />

type RelayEnv = {
  DB: D1Database;
  SESSION_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_TOKEN?: string;
  // Cloudflare Email Service's send_email binding: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
  EMAIL?: {
    send(message: {
      to: string | string[];
      from: string | { email: string; name: string };
      subject: string;
      text?: string;
      html?: string;
    }): Promise<{ messageId: string }>;
  };
  EMAIL_FROM?: string;
  PADDLE_ENV?: string;
  RELAY_DEV_LOGIN?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_PRICE_ID?: string;
  PADDLE_YEARLY_PRICE_ID?: string;
  PUBLIC_PADDLE_CLIENT_TOKEN?: string;
  PUBLIC_APP_URL?: string;
  PUBLIC_GA_ID?: string;
  RELAY_HOSTED?: string;
  // The one account that can open /app/admin. See lib/admin.ts.
  RELAY_ADMIN_EMAIL?: string;
  // The workspace whose owners review the requests board. No board without it.
  RELAY_REQUESTS_WORKSPACE?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_AUTH_DOMAIN?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_APP_ID?: string;
};

declare module "cloudflare:workers" {
  export const env: RelayEnv;
  export function waitUntil(promise: Promise<unknown>): void;
}
