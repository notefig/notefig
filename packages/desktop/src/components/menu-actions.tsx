/**
 * A thing's actions (`MenuActions`, from `@/modules/action-contexts`),
 * drawn: as its right-click menu, or as command palette rows named after
 * their context ("notes.md › Copy path").
 */
import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import { CommandItem, CommandShortcut } from "@notefig/ui/command";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@notefig/ui/context-menu";
import { cn } from "@notefig/ui/utils";
import type { MenuAction, MenuActions } from "@/modules/action-contexts";

/** Run `action`; a menu or palette click has nowhere to throw to. */
export function runAction(action: MenuAction): void {
  Promise.resolve(action.onSelect()).catch((error: unknown) => {
    console.error(`Failed to run ${action.id}:`, error);
  });
}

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
            onSelect={() => runAction(action)}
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
 * The same actions as palette rows; a thing's own lead with its name
 * ("notes.md › Copy path") and are found by either half. Only what can
 * run now: a disabled row is noise in a list the user is typing to narrow.
 */
export function CommandActionItems({
  context,
  actions,
  onRun,
}: {
  context?: string;
  actions: MenuActions;
  onRun: (action: MenuAction) => void;
}) {
  return actions.flat().map(
    (action) =>
      !action.disabled && (
        <CommandItem
          key={action.id}
          value={context ? `${context} › ${action.label}` : action.label}
          keywords={action.keywords}
          onSelect={() => onRun(action)}
          className="cursor-pointer"
        >
          {context && (
            <>
              <span className="max-w-[40%] shrink-0 truncate text-muted-foreground">
                {context}
              </span>
              <ChevronRight className="size-3.5! text-muted-foreground/60" />
            </>
          )}
          <action.icon className="text-muted-foreground" />
          <span
            className={cn("truncate", action.destructive && "text-destructive")}
          >
            {action.label}
          </span>
          {action.shortcut && (
            <CommandShortcut>{action.shortcut}</CommandShortcut>
          )}
        </CommandItem>
      ),
  );
}
