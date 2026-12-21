import type { APIRoute } from "astro";
import { handleOAuth } from "../../lib/oauth";

export const ALL: APIRoute = async ({ request, params }) => handleOAuth(request, params.path || "");
