/**
 * A block's control (./controls.ts): the app's `Button`, made compact and
 * quiet so every control looks and behaves the same — no frame at rest,
 * the accent behind it on hover. Three shapes, one height (20px):
 *
 * - `icon`: an icon alone, square.
 * - `label`: an icon with words (a file's name), as quiet as `icon`.
 * - `tag`: a filled chip (a file the round touched).
 *
 * It marks itself as a control while it can be used, and carries its
 * keycap: a `Kbd` with its chord (⌥3) before its content, shown while the
 * keys are on its block and ⌥ is held, or as they flash (./controls.ts).
 */
import { forwardRef, useLayoutEffect, useRef } from "react";
import { Button, type ButtonProps } from "@notefig/ui/button";
import { Kbd } from "@notefig/ui/kbd";
import { cn } from "@notefig/ui/utils";
import { CONTROL_ATTRIBUTE, relabelControls } from "./controls";

const SHAPES = {
  icon: "h-5 min-w-5 p-0",
  label: "px-1",
  tag: "px-1.5 rounded-md bg-muted hover:bg-accent",
} as const;

/** A control's keycap, first in it. Its chord is written on it as it shows
 *  (./controls.ts) and drawn by ./controls.css, so it adds no text to the
 *  control's own; folded away until then, its width, padding and the gap
 *  after it are ./controls.css's to open and close. Coming and going, it
 *  renumbers its block's keycaps, so one that shows up with ⌥ held has its
 *  chord too. */
export function ControlKey() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const scope = ref.current && relabelControls(ref.current);
    return () => {
      if (scope) relabelControls(scope);
    };
  }, []);
  return (
    <Kbd
      ref={ref}
      aria-hidden
      data-control-key=""
      className="h-3 min-w-0 gap-0 rounded-[3px] px-0 text-[0.5rem] leading-none"
    />
  );
}

export type ControlButtonProps = Omit<ButtonProps, "variant" | "size" | "asChild"> & {
  shape?: keyof typeof SHAPES;
};

export const ControlButton = forwardRef<HTMLButtonElement, ControlButtonProps>(
  function ControlButton({ shape = "icon", className, children, ...props }, ref) {
    // A control only while it can be used: held in place unseen, it is no
    // number.
    const usable = !props.disabled;
    return (
      <Button
        ref={ref}
        type="button"
        variant="ghost"
        {...(usable ? { [CONTROL_ATTRIBUTE]: "" } : {})}
        data-control-shape={shape}
        className={cn(
          "h-5 shrink-0 gap-(--control-gap) rounded py-0 [--control-gap:0.25rem] text-[0.6875rem] font-normal text-muted-foreground hover:text-foreground [&_svg]:size-3",
          SHAPES[shape],
          className,
        )}
        {...props}
      >
        {usable && <ControlKey />}
        {children}
      </Button>
    );
  },
);
