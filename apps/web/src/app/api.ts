import { WORKSPACE_HEADER } from "@relay/shared";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { keepLoaded, withData, type Loaded } from "./live";
import { errorText, isMissing, signInPath } from "./logic";
import type { Me } from "./types";
import { hasUnsaved } from "./unsaved";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type Options = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /** The workspace that a save is for, where the address doesn't tell. It is refused once another tab has opened a different one. */
  workspaceId?: string;
};

/** Calls the API. `ApiError` has a message people can read. */
export async function request<T>(path: string, { method = "GET", body, signal, workspaceId }: Options = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      credentials: "include",
      headers: { "content-type": "application/json", ...(workspaceId !== undefined && { [WORKSPACE_HEADER]: workspaceId }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch {
    throw new ApiError("Couldn't reach the server. Check your connection and try again.", 0);
  }
  if (!res.ok) throw new ApiError(errorText(await res.text(), res.status), res.status);
  return res.json() as Promise<T>;
}

/**
 * The same, for signed-in screens. When the session has ended, loading a screen goes to sign-in and comes back.
 * Saving doesn't, and neither does loading while a text isn't saved, because leaving the page would lose what was typed.
 */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  try {
    return await request<T>(path, options);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    if (!options.method || options.method === "GET") {
      if (hasUnsaved()) throw new ApiError("You've been signed out. Sign in again in another tab, then try again here.", 401);
      location.assign(signInPath(location));
      return new Promise<T>(() => undefined);
    }
    throw new ApiError("You've been signed out, so this wasn't saved. Sign in again in another tab, then try again here.", 401);
  }
}

export type Workspace = {
  me: Me;
  /** Goes up with every `refresh`, and the screens load again. */
  version: number;
  /** After this person saved something. */
  refresh: () => Promise<void>;
  /** Only `me`, when a screen shows something new that the sidebar doesn't have. The screen has it already. */
  refreshMe: () => Promise<void>;
};
export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace needs the workspace frame around it");
  return workspace;
}

/**
 * Loads a screen's data, and loads it again after `refresh()`. The old data stays up meanwhile. With `live` it also
 * asks for changes by itself. `paused` holds new data back while the person is in the middle of something. `onShown`, always
 * the same function, hears when (by `performance.now`) an answer that is shown was asked for, and what it is.
 */
export function useApi<T>(path: string, { live = false, paused = false, onShown }: { live?: boolean; paused?: boolean; onShown?: (askedAt: number, data: T) => void } = {}) {
  const version = useContext(WorkspaceContext)?.version ?? 0;
  const [state, setState] = useState<Loaded<T, ApiError>>({ path, data: null, error: null });
  const screen = useMemo(() => {
    const timed = async (answer: Promise<T>) => ({ askedAt: performance.now(), data: await answer });
    return keepLoaded<{ askedAt: number; data: T }>({
      load: () => timed(api<T>(path)),
      // Not `api`, which leaves the page when the session has ended.
      refresh: live ? (signal) => timed(request<T>(path, { signal })) : undefined,
      show: ({ askedAt, data }) => {
        setState((old) => withData(old, path, data));
        onShown?.(askedAt, data);
      },
      fail: (error) => setState((old) => ({ path, data: old.path === path ? old.data : null, error: error as ApiError })),
      isGone: (error) => isMissing(error as ApiError),
      visible: () => !document.hidden,
    });
  }, [path, live, onShown]);
  // Before the load below: a save ends its pause and calls `refresh()` together, and that should load once.
  useEffect(() => screen.pause(paused), [screen, paused]);
  useEffect(() => void screen.load(), [screen, version]);
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) screen.restored();
    };
    document.addEventListener("visibilitychange", screen.seen);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", screen.seen);
      window.removeEventListener("pageshow", restored);
      screen.leave();
    };
  }, [screen]);
  const current = state.path === path;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    reload: screen.load,
    setData: (data: T) => {
      screen.changed();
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
