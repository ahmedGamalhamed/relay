import type { APIRoute } from "astro";
import { authorizationServerMetadata, preflight } from "../../lib/oauth";

export const GET: APIRoute = async ({ request }) => authorizationServerMetadata(request);
export const OPTIONS: APIRoute = async () => preflight();
