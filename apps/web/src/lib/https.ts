/**
 * Where to send a request that came over plain http, or undefined to answer it as it is. Only a site whose own
 * address is https redirects, and only for its own host, so local development and preview addresses are left alone.
 */
export function httpsRedirect(requestUrl: string, appUrl: string | undefined): string | undefined {
  if (!appUrl?.startsWith("https://")) return undefined;
  const url = new URL(requestUrl);
  if (url.protocol !== "http:" || url.host !== new URL(appUrl).host) return undefined;
  url.protocol = "https:";
  return url.href;
}
