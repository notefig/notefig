import * as React from "react";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import { Check, ChevronRight, Circle } from "lucide-react";

import { cn } from "./utils";

/** The menu's surface, shared by the menu and its submenus. */
const contextMenuSurfaceClass =
  "min-w-[7rem] rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md";
const contextMenuItemClass =
  "flex items-center gap-2 whitespace-nowrap rounded-sm px-1.5 py-1 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0";
const contextMenuSeparatorClass = "-mx-1 my-1 h-px bg-border";

/** A menu opened this soon after another closed is a switch between
 *  menus (a right-click elsewhere closes the open one on its way down). */
const MENU_SWITCH_MS = 150;
/** When the last menu, any menu, closed. The one moment menus share, as
 *  Radix's own layers share theirs; not app state. */
let lastMenuClosedAt = Number.NEGATIVE_INFINITY;
/** Whether this menu opened as a switch from another, so it skips the
 *  enter animation. */
const SwitchedContext = React.createContext(false);

/**
 * Non-modal, as the system's menus are: a right-click elsewhere while one
 * is open opens the menu there in the same gesture, instead of only
 * closing this one (a modal menu blocks the page's pointer events).
 */
function ContextMenu({
  modal = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  const [switched, setSwitched] = React.useState(false);
  return (
    <SwitchedContext.Provider value={switched}>
      <ContextMenuPrimitive.Root
        modal={modal}
        onOpenChange={(open) => {
          if (open) {
            setSwitched(performance.now() - lastMenuClosedAt < MENU_SWITCH_MS);
          } else {
            lastMenuClosedAt = performance.now();
          }
          onOpenChange?.(open);
        }}
        {...props}
      />
    </SwitchedContext.Provider>
  );
}

const ContextMenuTrigger = ContextMenuPrimitive.Trigger;

const ContextMenuGroup = ContextMenuPrimitive.Group;

const ContextMenuPortal = ContextMenuPrimitive.Portal;

const ContextMenuSub = ContextMenuPrimitive.Sub;

const ContextMenuRadioGroup = ContextMenuPrimitive.RadioGroup;

const ContextMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubTrigger> & {
    inset?: boolean;
  }
>(({ className, inset, children, ...props }, ref) => (
  <ContextMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(
      "flex cursor-default select-none items-center gap-2 rounded-sm px-1.5 py-1 text-xs outline-none focus:bg-accent focus:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground [&_svg]:size-3.5 [&_svg]:shrink-0",
      inset && "pl-7",
      className,
    )}
    {...props}
  >
    {children}
    <ChevronRight className="ml-auto" />
  </ContextMenuPrimitive.SubTrigger>
));
ContextMenuSubTrigger.displayName = ContextMenuPrimitive.SubTrigger.displayName;

const ContextMenuSubContent = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.SubContent
    ref={ref}
    className={cn(contextMenuSurfaceClass, "z-50 overflow-hidden", className)}
    {...props}
  />
));
ContextMenuSubContent.displayName = ContextMenuPrimitive.SubContent.displayName;

const ContextMenuContent = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>
>(({ className, alignOffset = -2, ...props }, ref) => {
  // Fix: Prevent macOS trackpad phantom click.
  // A two-finger tap fires contextmenu + an orphan pointerup (no preceding pointerdown
  // on the menu). Radix MenuItem's onPointerUp handler calls .click() when
  // isPointerDownRef is false, triggering whichever item appears under the cursor.
  // We intercept pointerup events in the capture phase and preventDefault if no
  // pointerdown occurred inside this menu content, which is deterministic and
  // event-based (no timers).
  const hadPointerDownRef = React.useRef(false);
  const switched = React.useContext(SwitchedContext);

  const onPointerDownCapture = React.useCallback(() => {
    hadPointerDownRef.current = true;
  }, []);

  const onPointerUpCapture = React.useCallback((e: React.PointerEvent) => {
    if (!hadPointerDownRef.current) {
      e.preventDefault();
    }
    hadPointerDownRef.current = false;
  }, []);

  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={ref}
        alignOffset={alignOffset}
        className={cn(
          contextMenuSurfaceClass,
          "z-50 max-h-[--radix-context-menu-content-available-height] overflow-y-auto overflow-x-hidden",
          // A short enter from the pointer's corner, and none on the way
          // out. A menu opened while switching from another is there at
          // once, as neighbouring tooltips are.
          !switched &&
            "origin-[--radix-context-menu-content-transform-origin] animate-in fade-in-0 zoom-in-95 duration-[120ms] ease-out motion-reduce:animate-none",
          className,
        )}
        onPointerDownCapture={onPointerDownCapture}
        onPointerUpCapture={onPointerUpCapture}
        {...props}
        // Non-modal, the menu would close whenever focus moved out of it,
        // and the app moves focus on its own (a row, an editor). It closes
        // as the system's do: a click outside, Escape, or a choice.
        onFocusOutside={(event) => {
          props.onFocusOutside?.(event);
          event.preventDefault();
        }}
      />
    </ContextMenuPrimitive.Portal>
  );
});
ContextMenuContent.displayName = ContextMenuPrimitive.Content.displayName;

const ContextMenuItem = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> & {
    inset?: boolean;
  }
>(({ className, inset, ...props }, ref) => (
  <ContextMenuPrimitive.Item
    ref={ref}
    className={cn(
      contextMenuItemClass,
      "relative cursor-default select-none outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
      inset && "pl-7",
      className,
    )}
    {...props}
  />
));
ContextMenuItem.displayName = ContextMenuPrimitive.Item.displayName;

const ContextMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.CheckboxItem>
>(({ className, children, checked, ...props }, ref) => (
  <ContextMenuPrimitive.CheckboxItem
    ref={ref}
    className={cn(
      "relative flex cursor-default select-none items-center rounded-sm py-1 pl-7 pr-1.5 text-xs outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
      className,
    )}
    checked={checked}
    {...props}
  >
    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
      <ContextMenuPrimitive.ItemIndicator>
        <Check className="h-3.5 w-3.5" />
      </ContextMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </ContextMenuPrimitive.CheckboxItem>
));
ContextMenuCheckboxItem.displayName =
  ContextMenuPrimitive.CheckboxItem.displayName;

const ContextMenuRadioItem = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.RadioItem>
>(({ className, children, ...props }, ref) => (
  <ContextMenuPrimitive.RadioItem
    ref={ref}
    className={cn(
      "relative flex cursor-default select-none items-center rounded-sm py-1 pl-7 pr-1.5 text-xs outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
      className,
    )}
    {...props}
  >
    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
      <ContextMenuPrimitive.ItemIndicator>
        <Circle className="h-2 w-2 fill-current" />
      </ContextMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </ContextMenuPrimitive.RadioItem>
));
ContextMenuRadioItem.displayName = ContextMenuPrimitive.RadioItem.displayName;

const ContextMenuLabel = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Label> & {
    inset?: boolean;
  }
>(({ className, inset, ...props }, ref) => (
  <ContextMenuPrimitive.Label
    ref={ref}
    className={cn(
      "px-1.5 py-1 text-xs font-semibold text-foreground",
      inset && "pl-7",
      className,
    )}
    {...props}
  />
));
ContextMenuLabel.displayName = ContextMenuPrimitive.Label.displayName;

const ContextMenuSeparator = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.Separator
    ref={ref}
    className={cn(contextMenuSeparatorClass, className)}
    {...props}
  />
));
ContextMenuSeparator.displayName = ContextMenuPrimitive.Separator.displayName;

const ContextMenuShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <span
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
};
ContextMenuShortcut.displayName = "ContextMenuShortcut";

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
};
