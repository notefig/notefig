import type { ReactNode } from "react";
import { cn } from "@notefig/ui/utils";

/** A widget's heading row text, one line: what a running prompt widget says
 *  it is doing, an agent widget's title. Every widget's heading reads alike. */
export function HeadingLine({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cn("min-w-0 flex-1 truncate text-xs text-muted-foreground", className)}>{children}</span>;
}
