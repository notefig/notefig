/**
 * What a thing the app knows (a file, a session, a workspace) offers to do,
 * written once and shown in two places: its right-click menu, and, while
 * its tab or workspace is the one in front, the command palette
 * ("notes.md › Copy Path"). A view builds the list from a hook next to the
 * thing (`useFileActions`, `useSessionActions`), never item by item.
 */
import { Fragment, type ElementType } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@notefig/ui/context-menu";

export interface MenuAction {
  /** Stable within its list: the React key, and the palette's. */
  id: string;
  label: string;
  icon: ElementType;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

/** A thing's actions, in the groups a menu separates. */
export type MenuActions = MenuAction[][];

/** The items of a right-click menu, a separator between groups. */
export function MenuActionItems({ actions }: { actions: MenuActions }) {
  return actions
    .filter((group) => group.length > 0)
    .map((group, index) => (
      <Fragment key={group[0].id}>
        {index > 0 && <ContextMenuSeparator />}
        {group.map((action) => (
          <ContextMenuItem
            key={action.id}
            disabled={action.disabled}
            onSelect={action.onSelect}
            className={
              action.destructive
                ? "text-destructive focus:text-destructive"
                : undefined
            }
          >
            <action.icon />
            {action.label}
          </ContextMenuItem>
        ))}
      </Fragment>
    ));
}
