import { useMemo } from "react";
import { useWorkspace } from "../api";
import type { Names } from "./filters";

/** The names of the people and repos in the workspace. Who left, and what was removed, isn't in it any more. */
export function useNames() {
  const { me } = useWorkspace();
  return useMemo<Names>(
    () => ({
      people: new Map(me.members.flatMap(({ user }) => (user ? [[user.id, user.name]] : []))),
      repos: new Map(me.repos.map(({ id, name }) => [id, name])),
    }),
    [me.members, me.repos],
  );
}
