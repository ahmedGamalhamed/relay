import { env } from "cloudflare:workers";

export function emailConfigured() {
  return Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
}

export async function sendEmail(input: { to: string; subject: string; text: string }) {
  if (!emailConfigured()) return { sent: false as const, reason: "Email is not configured" };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [input.to],
      subject: input.subject,
      text: input.text,
    }),
  });
  if (!res.ok) {
    return { sent: false as const, reason: await res.text() };
  }
  return { sent: true as const };
}
