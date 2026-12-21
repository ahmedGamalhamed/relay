import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { errorText, signInPath } from "./logic";
import type { Me } from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

type Options = { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown };

/** Calls the API. `ApiError` has a message people can read. */
export async function request<T>(path: string, { method = "GET", body }: Options = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Couldn't reach the server. Check your connection and try again.", 0);
  }
  if (!res.ok) throw new ApiError(errorText(await res.text(), res.status), res.status);
  return res.json() as Promise<T>;
}

/**
 * The same, for signed-in screens. When the session has ended, loading a screen goes to sign-in and comes back.
 * Saving doesn't, because leaving the page would lose what was typed.
 */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  try {
    return await request<T>(path, options);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    if (!options.method || options.method === "GET") {
      location.assign(signInPath(location));
      return new Promise<T>(() => undefined);
    }
    throw new ApiError("You've been signed out, so this wasn't saved. Sign in again in another tab, then try again here.", 401);
  }
}

export type Workspace = { me: Me; version: number; refresh: () => Promise<void> };
export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace needs the workspace frame around it");
  return workspace;
}

/** Loads a screen's data, and loads it again after `refresh()`. The old data stays up meanwhile. */
export function useApi<T>(path: string) {
  const version = useContext(WorkspaceContext)?.version ?? 0;
  const [state, setState] = useState<{ path: string; data: T | null; error: ApiError | null }>({ path, data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const call = ++latest.current;
    try {
      const data = await api<T>(path);
      if (call === latest.current) setState({ path, data, error: null });
    } catch (error) {
      if (call === latest.current) setState((old) => ({ path, data: old.path === path ? old.data : null, error: error as ApiError }));
    }
  }, [path]);
  useEffect(() => {
    void reload();
    return () => {
      latest.current++;
    };
  }, [reload, version]);
  const current = state.path === path;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    reload,
    setData: (data: T) => {
      latest.current++;
      setState({ path, data, error: null });
    },
  };
}

/** Loads again when `refresh` changes, in place. The first load is `useApi`'s own. */
export function useReloadOn(refresh: number | undefined, reload: () => Promise<void>) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else void reload();
  }, [refresh, reload]);
}

/** Runs something the person asked for, and keeps the reason when it fails. Resolves to whether it worked. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, setError };
}
