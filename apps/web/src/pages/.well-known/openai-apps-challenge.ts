import type { APIRoute } from "astro";

// OpenAI reads this to check that the plugin's publisher runs this domain. The token isn't a secret, since anyone can
// open this address, and it must be the whole answer. docs/plugin-directories.md says where it comes from.
const token = "xnd9313hSNcryYwzFnux6PTIVYip9FbSQZhWiRjjq7U";

export const GET: APIRoute = () => new Response(token, { headers: { "content-type": "text/plain; charset=utf-8" } });
