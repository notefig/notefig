/**
 * React 19.2's `Activity`, which the runtime has and @types/react 18 lacks:
 * a boundary that keeps its tree rendered while hidden (display: none,
 * effects paused, updates at idle priority) so showing it again is cheap.
 * Drop this once @types/react is 19.
 */
import "react";

declare module "react" {
  export const Activity: React.ComponentType<{
    mode?: "visible" | "hidden";
    children?: React.ReactNode;
  }>;
}
