import { env } from "cloudflare:workers";
import { defineMiddleware } from "astro:middleware";
import { httpsRedirect } from "./lib/https";

export const onRequest = defineMiddleware(({ request }, next) => {
  const to = httpsRedirect(request.url, env.PUBLIC_APP_URL);
  if (!to) return next();
  // 308 keeps the method and body, which a 301 may drop.
  return new Response(null, { status: request.method === "GET" || request.method === "HEAD" ? 301 : 308, headers: { location: to } });
});
