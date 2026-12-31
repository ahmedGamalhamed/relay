// The browser's history as the board's filter and its open ticket use it.
import { useRef } from "react";
import { useNavigate } from "react-router";
import type { Browser } from "./open-ticket";

/** Always the same object. The router keeps its own number and state for each step in `history.state`. */
export function useBrowser(): Browser {
  const navigate = useNavigate();
  const now = useRef(navigate);
  now.current = navigate;
  return useRef<Browser>({
    here: () => ({ pathname: location.pathname, search: location.search, at: history.state?.idx ?? null, state: history.state?.usr ?? null }),
    replace: (search, state) => void now.current({ pathname: location.pathname, search, hash: location.hash }, { replace: true, state }),
    back: () => void now.current(-1),
  }).current;
}
