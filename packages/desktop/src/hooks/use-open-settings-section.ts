import { useCallback } from "react";
import { useSetSearchParams } from "@/modules/layout/react";

/** Opens Settings on a section (`?settings=<id>`), or scrolls the open
 *  modal to it. */
export function useOpenSettingsSection(): (section: string) => void {
  const setUrlSearchParams = useSetSearchParams();
  return useCallback(
    (section: string) => {
      setUrlSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("settings", section);
          return next;
        },
        { replace: true },
      );
    },
    [setUrlSearchParams],
  );
}
