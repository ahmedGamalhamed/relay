import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { guidePath, guides, guidesHub } from "../lib/guides";
import { legalUpdated, publicPages, siteUrl } from "../lib/site";

export const GET: APIRoute = ({ url }) => {
  const latest = guides.map((guide) => guide.checked).sort().at(-1);
  const pages: { path: string; lastmod?: string }[] = [
    ...Object.entries(publicPages).map(([name, page]) => ({ ...page, lastmod: legalUpdated[name as keyof typeof legalUpdated] })),
    { path: guidesHub.path, lastmod: latest },
    ...guides.map((guide) => ({ path: guidePath(guide.slug), lastmod: guide.checked })),
  ];
  const urls = pages.map(({ path, lastmod }) => `  <url><loc>${siteUrl(path, env.PUBLIC_APP_URL, url)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`);
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
    { headers: { "content-type": "application/xml; charset=utf-8" } },
  );
};
