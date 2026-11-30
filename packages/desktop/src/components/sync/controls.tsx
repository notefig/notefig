/**
 * The sync surfaces' small controls, shared by the Remote tool and the
 * open-from-remote dialog: one action at a time, a quiet button, a link.
 */
import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@notefig/ui/button";

/** One action at a time, with its error; `busy` names the one running. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (name: string, work: () => unknown) => {
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

export type Runner = ReturnType<typeof useAction>;

/** The tool's one kind of button, sized as the sidebar's (Sessions' new
 *  session): small, quiet, outlined. */
export function Small({
  busy,
  children,
  ...props
}: { busy?: boolean; children: ReactNode } & Omit<
  React.ComponentProps<typeof Button>,
  "variant" | "size"
>) {
  return (
    <Button
      variant="outline"
      className="h-6 gap-1 px-2 text-xs font-normal [&_svg]:size-3"
      {...props}
    >
      {busy && <Loader2 className="animate-spin" />}
      {children}
    </Button>
  );
}

/** A quiet inline link, for switching how it signs in. */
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
