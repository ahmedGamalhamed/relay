import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { publicPages, siteUrl } from "../lib/site";

export const GET: APIRoute = ({ url }) => {
  const urls = Object.values(publicPages).map((page) => `  <url><loc>${siteUrl(page.path, env.PUBLIC_APP_URL, url)}</loc></url>`);
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
    { headers: { "content-type": "application/xml; charset=utf-8" } },
  );
};
