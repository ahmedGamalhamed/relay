import type { APIRoute } from "astro";
import { handleMcp } from "../lib/mcp";

export const ALL: APIRoute = async ({ request }) => handleMcp(request);
