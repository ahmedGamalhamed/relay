import type { APIRoute } from "astro";
import { handleApi } from "../../lib/api";

export const ALL: APIRoute = async ({ request, params }) => {
  const path = Array.isArray(params.path) ? params.path.join("/") : params.path || "";
  return handleApi(request, path);
};
