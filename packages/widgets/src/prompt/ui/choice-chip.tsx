/**
 * A chip that answers the agent: a permission request's options
 * (./permission-ask.tsx), a sign-in's ways in. Where the chips are a
 * block's controls (`control`, the prompt widget), they are the "choice"
 * family: ⌥⇧ and a digit runs one, with its keycap
 * (../../block-controls/controls.ts). Elsewhere they are the same chips
 * without keys.
 */
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@notefig/ui/utils";
import { ControlKey } from "../../block-controls/control-button";
import { CONTROL_ATTRIBUTE, type ControlFamily } from "../../block-controls/controls";
import { choiceChipClass } from "./widget-response-view";

/** A picked choice's look; the option a user most often wants wears it too. */
export const pickedChipClass = "border-foreground/30 bg-accent text-foreground";

export function ChoiceChip({
  control = false,
  proposed = false,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  /** One of its block's choice controls. */
  control?: boolean;
  /** The one most often wanted. */
  proposed?: boolean;
}) {
  // A control only while it can be used: a disabled chip has no chord.
  const keyed = control && !props.disabled;
  return (
    <button
      type="button"
      {...(keyed ? { [CONTROL_ATTRIBUTE]: "choice" satisfies ControlFamily } : {})}
      className={cn(
        choiceChipClass,
        "disabled:pointer-events-none disabled:opacity-50",
        proposed && pickedChipClass,
        className,
      )}
      {...props}
    >
      {keyed && <ControlKey />}
      {children}
    </button>
  );
}
