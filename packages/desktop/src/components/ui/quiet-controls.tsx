/**
 * Quiet controls for settings rows and dialogs (Git accounts, a project's
 * sync, open-from-remote): a small outlined button, an inline link.
 */
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@notefig/ui/button";

/** A small outlined button, showing a spinner while busy. */
export function SettingsButton({
  busy,
  children,
  ...props
}: { busy?: boolean; children: ReactNode } & Omit<
  React.ComponentProps<typeof Button>,
  "variant" | "size"
>) {
  return (
    <Button variant="outline" size="sm" {...props}>
      {busy && <Loader2 className="animate-spin" />}
      {children}
    </Button>
  );
}

/** A quiet inline link. */
export function Link({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="text-foreground/80 underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-foreground/40"
      onClick={onClick}
    >
      {children}
    </button>
  );
}
