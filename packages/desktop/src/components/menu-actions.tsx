/**
 * What a thing the app knows (a file, a session, a workspace) offers to do,
 * written once and shown in two places: its right-click menu, and, while
 * its tab or workspace is the one in front, the command palette
 * ("notes.md › Copy Path"). A view builds the list from a hook next to the
 * thing (`useFileActions`, `useSessionMenuActions`), never item by item.
 */
import { Fragment, type ElementType } from "react";
import { CommandItem } from "@notefig/ui/command";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@notefig/ui/context-menu";
import { cn } from "@notefig/ui/utils";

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
            className={cn(
              action.destructive && "text-destructive focus:text-destructive",
            )}
          >
            <action.icon />
            {action.label}
          </ContextMenuItem>
        ))}
      </Fragment>
    ));
}

/**
 * The same actions as command palette items, named after their context
 * ("notes.md › Copy path") and found by either. Only what can run now: a
 * disabled item is noise in a list the user is typing to narrow.
 */
export function CommandActionItems({
  context,
  actions,
  onRun,
}: {
  context: string;
  actions: MenuActions;
  /** Run the action; the palette closes after. */
  onRun: (run: () => void) => void;
}) {
  return actions.flat().map(
    (action) =>
      !action.disabled && (
        <CommandItem
          key={action.id}
          value={`${context} › ${action.label}`}
          onSelect={() => onRun(action.onSelect)}
          className={cn(
            "flex items-center gap-2 cursor-pointer",
            action.destructive &&
              "text-destructive data-[selected=true]:text-destructive",
          )}
        >
          <action.icon className="w-4 h-4 text-muted-foreground shrink-0" />
          <span className="min-w-0 max-w-[45%] truncate text-muted-foreground">
            {context} ›
          </span>
          <span className="truncate">{action.label}</span>
        </CommandItem>
      ),
  );
}
