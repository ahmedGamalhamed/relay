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

export async function readJson<T>(request: Request): Promise<T> {
  return (await request.json()) as T;
}
