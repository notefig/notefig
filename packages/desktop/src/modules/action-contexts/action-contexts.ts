/**
 * What a thing the app shows (a file's tab, a session's tab, a workspace)
 * offers to do, registered by the thing itself while it is up, under its
 * own id: the tab id, the workspace path. The command palette lists the
 * contexts of the tab in front and of the sidebar's workspace as
 * "notes.md › Copy path", and knows nothing about what kinds there are.
 *
 * The actions are built when asked for (the palette opening), so a
 * registered context costs nothing while nobody looks, and reads what is
 * true then: an editor mounted since, a session id minted since.
 */
import type { ElementType } from "react";
import { defineModule } from "@notefig/core";

export interface MenuAction {
  /** Stable within its list: the React key, and the palette's. */
  id: string;
  label: string;
  icon: ElementType;
  onSelect: () => void | Promise<void>;
  disabled?: boolean;
  destructive?: boolean;
  /** More words the palette finds it by. */
  keywords?: string[];
  /** Its hotkey, as displayed. */
  shortcut?: string;
  /** It takes the focus somewhere of its own (a name field, a dialog), so
   *  the palette closing after it leaves the focus alone. */
  movesFocus?: boolean;
}

/** A thing's actions, in the groups a menu separates. */
export type MenuActions = MenuAction[][];

export interface ActionContext {
  /** What the palette calls it: a file's name, a session's title. */
  name: string;
  actions: () => MenuActions;
}

export interface ActionContextsApi {
  /** Offer `context` under `id` until the returned function is called. */
  register(id: string, context: ActionContext): () => void;
  get(id: string): ActionContext | undefined;
}

export function createActionContexts(): ActionContextsApi {
  const contexts = new Map<string, ActionContext>();
  return {
    register(id, context) {
      contexts.set(id, context);
      // A remount registers before the old one's cleanup runs: that cleanup
      // must not take the newer one with it.
      return () => {
        if (contexts.get(id) === context) contexts.delete(id);
      };
    },
    get: (id) => contexts.get(id),
  };
}

declare module "@notefig/core" {
  interface CoreModules {
    actionContexts: ActionContextsApi;
  }
}

export const actionContextsModule = defineModule({
  name: "actionContexts",
  register: () => createActionContexts(),
});
