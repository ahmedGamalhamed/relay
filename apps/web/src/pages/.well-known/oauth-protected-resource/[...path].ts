import type { APIRoute } from "astro";
import { preflight, protectedResourceMetadata } from "../../../lib/oauth";

// Both /.well-known/oauth-protected-resource and its /mcp form (RFC 9728 §3.1), which /mcp's 401 points to.
export const GET: APIRoute = async ({ request }) => protectedResourceMetadata(request);
export const OPTIONS: APIRoute = async () => preflight();
