// Google Analytics 4. Base.astro adds Google's tag and <meta name="ga-id"> only when PUBLIC_GA_ID is set, so a copy
// of Versolle without it loads nothing from Google, and every call here does nothing.

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

const gaId = () => document.querySelector<HTMLMetaElement>('meta[name="ga-id"]')?.content || null;

// Google's tag reads its queue as Arguments objects, so this pushes `arguments`, not an array.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function gtag(..._args: unknown[]) {
  // eslint-disable-next-line prefer-rest-params
  (window.dataLayer ??= []).push(arguments);
}

/** Invite links carry a secret token. It never reaches Google, even inside ?next= or the referrer. */
export function redactInvites(url: string) {
  return url.replace(/(\/|%2F)invite(\/|%2F)[^/?#&%]+/gi, "$1invite$2_");
}

export function startAnalytics() {
  const id = gaId();
  if (!id) return;
  const fields: Record<string, string> = {};
  // Set only when there was something to hide: a fixed page_location would also label the app's later page views.
  if (redactInvites(location.href) !== location.href) fields.page_location = redactInvites(location.href);
  if (redactInvites(document.referrer) !== document.referrer) fields.page_referrer = redactInvites(document.referrer);
  gtag("js", new Date());
  gtag("config", id, fields);
}

export function track(event: string, params: Record<string, unknown> = {}) {
  if (gaId()) gtag("event", event, params);
}

/** For a ticket's page. Google adds the page's address, title and referrer to an event that lacks them, and they name the ticket. */
export function trackOnTicket(event: string, params: Record<string, unknown> = {}) {
  track(event, { ...params, page_location: `${location.origin}/app/work/_`, page_title: "Ticket", page_referrer: `${location.origin}/` });
}

/** The server marks a finished sign-in with a short-lived cookie, like `sign_up.github`. This sends it once. */
export function trackSignIn() {
  const match = document.cookie.match(/(?:^|;\s*)relay_signed_in=(sign_up|login)\.(\w+)/);
  if (!match) return;
  document.cookie = "relay_signed_in=; Path=/; Max-Age=0; SameSite=Lax";
  track(match[1], { method: match[2] });
}
