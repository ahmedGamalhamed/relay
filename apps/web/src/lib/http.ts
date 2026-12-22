export function json(data: unknown, status = 200, headers?: HeadersInit) {
  const next = new Headers(headers);
  next.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers: next });
}

export function redirect(location: string, headers?: HeadersInit) {
  const next = new Headers(headers);
  next.set("location", location);
  return new Response(null, { status: 302, headers: next });
}

/** The body as text, or null when it is over `limit` bytes, whatever its content-length says. */
export async function readText(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > limit) return null;
  const bytes = await request.arrayBuffer();
  return bytes.byteLength > limit ? null : new TextDecoder().decode(bytes);
}

export async function readJson<T>(request: Request): Promise<T> {
  return (await request.json()) as T;
}
