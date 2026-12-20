import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { siteUrl } from "../lib/site";

// Sign-in, invite and app pages aren't blocked here: crawlers must open them to see their noindex.
export const GET: APIRoute = ({ url }) =>
  new Response(`User-agent: *\nDisallow: /api/\nDisallow: /mcp\n\nSitemap: ${siteUrl("/sitemap.xml", env.PUBLIC_APP_URL, url)}\n`, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
