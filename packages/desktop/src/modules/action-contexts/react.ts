import { useEffect, useLayoutEffect, useRef } from "react";
import { useCore } from "@notefig/core/react";
import type { MenuActions } from "./action-contexts";

/**
 * Offer `actions` as the context `id` for as long as the caller is mounted.
 * They are built from the latest render's closure when asked for, so the
 * caller passes a plain arrow and registers once per id and name.
 */
export function useActionContext(
  id: string,
  name: string,
  actions: () => MenuActions,
): void {
  const { actionContexts } = useCore();
  const latest = useRef(actions);
  // After commit, so a render React discards never leaves its closure here.
  useLayoutEffect(() => {
    latest.current = actions;
  });
  useEffect(
    () =>
      actionContexts.register(id, { name, actions: () => latest.current() }),
    [actionContexts, id, name],
  );
}
