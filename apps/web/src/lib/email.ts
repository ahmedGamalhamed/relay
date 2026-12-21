// Invite and notification email, sent through Cloudflare Email Service with the Worker's EMAIL binding.
// The sender's domain must be onboarded for sending in Cloudflare first: see docs/DEPLOY.md.
import { env } from "cloudflare:workers";

export function emailConfigured() {
  return Boolean(env.EMAIL && env.EMAIL_FROM);
}

/** EMAIL_FROM is an address, or "Name <address>" for a display name. */
export function sender(value: string): string | { email: string; name: string } {
  const named = value.trim().match(/^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/);
  if (!named) return value.trim();
  const name = named[1].replace(/^"(.*)"$/, "$1").trim();
  return name ? { email: named[2], name } : named[2];
}

export async function sendEmail(input: { to: string; subject: string; text: string }) {
  if (!emailConfigured()) return { sent: false as const, reason: "Email is not configured" };
  try {
    await env.EMAIL!.send({ from: sender(env.EMAIL_FROM!), to: input.to, subject: input.subject, text: input.text });
    return { sent: true as const };
  } catch (error) {
    // Errors from Email Service carry a code, such as E_SENDER_DOMAIN_NOT_AVAILABLE for a domain not set up to send.
    const code = error instanceof Error && "code" in error ? `${String(error.code)}: ` : "";
    const reason = `${code}${error instanceof Error ? error.message : String(error)}`;
    console.error("Email not sent:", reason);
    return { sent: false as const, reason };
  }
}
