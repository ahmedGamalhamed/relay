import { useCallback, useSyncExternalStore } from "react";

/** Whether the window is like this, such as "(min-width: 768px)". */
export function useMedia(query: string) {
  const subscribe = useCallback((changed: () => void) => {
    const media = matchMedia(query);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [query]);
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}

/** Room for columns side by side, and so for rows. */
export const useWide = () => useMedia("(min-width: 768px)");
