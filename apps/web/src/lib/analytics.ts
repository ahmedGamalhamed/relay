// Google Analytics 4. Base.astro adds <meta name="ga-id"> only when PUBLIC_GA_ID is set, so a copy of Versolle
// without it loads nothing from Google, and every call here does nothing.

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

// The kinds of screen in the app, by the first part of their address. Google learns these names and nothing more.
const screens = new Map([
  ["", "Home"],
  ["inbox", "Triage"],
  ["needs-you", "Needs you"],
  ["in-flight", "In flight"],
  ["context", "Context and rules"],
  ["topics", "Topics"],
  ["requests", "Requests"],
  ["notifications", "Notifications"],
  ["connect", "Connect"],
  ["settings", "Settings"],
]);
// The same for the ones that show one thing. Its name in the address is the underscore.
const named = new Map([
  ["repos/_", "Repo"],
  ["projects/_", "Repo"], // its address from before, which leads to the one above
  ["work/_", "Ticket"],
  ["topics/_", "Topic"],
  ["team/_", "Board"],
  ["team/_/triage", "Triage"],
  ["settings/teams/_", "Team settings"],
]);

const inApp = (path: string) => /^\/app(\/|$)/.test(path);

/** An app screen without the ticket, repo, team or topic it shows. An address we don't know may hold anything, so none of it is kept. */
function appScreen(path: string) {
  const parts = path.split("/").slice(2);
  const [first = "", name, ...more] = parts;
  // The owner's area names people and workspaces in its addresses, at any depth.
  if (first === "admin") return { path: "/app/admin", title: "Admin" };
  if (!name && !more.length && screens.has(first)) return { path: first ? `/app/${first}` : "/app", title: screens.get(first)! };
  for (const [screen, title] of named) {
    const pattern = screen.split("/");
    if (parts.length === pattern.length && pattern.every((part, i) => (part === "_" ? parts[i] : parts[i] === part))) return { path: `/app/${screen}`, title };
  }
  return { path: "/app/_", title: "Other" };
}

/** The address Google may see: an app address becomes its kind of screen, also inside ?next=. Any other stays as it is. */
export function cleanAddress(address: string, site: string) {
  if (!URL.canParse(address)) return address;
  const url = new URL(address);
  if (url.origin !== site) return address;
  if (inApp(url.pathname)) return site + appScreen(url.pathname).path;
  const next = url.searchParams.get("next");
  if (next?.startsWith("/")) {
    const clean = cleanAddress(site + next, site).slice(site.length);
    // Rewriting the query changes how the rest of it is written, so only do it when there was something to hide.
    if (inApp(clean) && clean !== next) {
      url.searchParams.set("next", clean);
      return url.href;
    }
  }
  return redactInvites(address);
}

const cleanHere = () => cleanAddress(location.href, location.origin);

/** Pages where Google's tag must not look for itself: all of the app, and a page whose address names something in it. */
const isPrivate = () => inApp(location.pathname) || cleanHere() !== location.href;

/**
 * Google's tag queues events of its own when someone moves between screens, presses an outside link or fills in a form,
 * with the real addresses written into them, where no setting of ours reaches. All of them pass through this queue's
 * push, so on private pages only the tag's start-up gets by. Anything new that Google adds is stopped too.
 */
function guardQueue() {
  const queue = (window.dataLayer ??= []);
  const startUp = /^gtm\.(init_consent|init|js|dom|load)$/;
  const guard = (push: typeof queue.push) => (...items: unknown[]) => {
    const allowed = items.filter((item) => {
      const event = (item as { event?: unknown } | null)?.event;
      return event === undefined || startUp.test(String(event)) || !isPrivate();
    });
    return push.apply(queue, allowed);
  };
  // The tag puts its own push in place of the queue's, and calls the one it found from it.
  // So each push gets a guard of its own: one guard around whichever is current would call itself forever.
  let push = guard(queue.push);
  Object.defineProperty(queue, "push", { configurable: true, get: () => push, set: (next: typeof push) => void (push = guard(next)) });
}

/** Where this page is and what it's called, for every event on it. Google fills in the real value of a missing field. */
function pageFields() {
  const fields: Record<string, string> = {};
  if (isPrivate()) fields.page_location = cleanHere();
  if (inApp(location.pathname)) fields.page_title = appScreen(location.pathname).title;
  return fields;
}

let lastAddress = "";

export function startAnalytics() {
  const id = gaId();
  if (!id) return;
  guardQueue();
  const fields = pageFields();
  const referrer = cleanAddress(document.referrer, location.origin);
  if (referrer !== document.referrer) fields.page_referrer = referrer;
  lastAddress = cleanHere();
  // Not in config, whose values would beat the ones a later screen sets.
  if (Object.keys(fields).length) gtag("set", fields);
  gtag("js", new Date());
  gtag("config", id);
  // Last, and never in the page's HTML: a tag that gets there first sends the real address and title before any of this.
  const tag = document.createElement("script");
  tag.async = true;
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
  document.head.append(tag);
}

/** Call after moving to another app screen. Google's own page view for that is stopped, since it carries the real address. */
export function trackScreen() {
  if (!gaId()) return;
  const fields = { ...pageFields(), page_referrer: lastAddress };
  lastAddress = cleanHere();
  gtag("set", fields);
  gtag("event", "page_view", fields);
}

export function track(event: string, params: Record<string, unknown> = {}) {
  if (gaId()) gtag("event", event, params);
}

/** The server marks a finished sign-in with a short-lived cookie, like `sign_up.github`. This sends it once. */
export function trackSignIn() {
  const match = document.cookie.match(/(?:^|;\s*)relay_signed_in=(sign_up|login)\.(\w+)/);
  if (!match) return;
  document.cookie = "relay_signed_in=; Path=/; Max-Age=0; SameSite=Lax";
  track(match[1], { method: match[2] });
}
