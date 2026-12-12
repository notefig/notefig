/**
 * Presses on a title bar the page draws (MET-305). On macOS the window has
 * no title bar of its own (`titleBarStyle: "Overlay"`), and Tauri's drag
 * script only drags from the very element carrying `data-tauri-drag-region`,
 * so a press on anything inside one (or on the row's padding) did nothing.
 * These handlers go on the title bar's own surfaces (`useTitleBarSurface`,
 * components/titlebar.tsx), never on the document: a press is the title
 * bar's unless it lands on a control inside it.
 */
import type { MouseEvent } from "react";
import type { PlatformWindowFrame } from "@/adapters/platform-adapter.interface";

/** What a press on is the control's, not the title bar's. */
const CONTROL_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "label",
  "[role=button]",
  "[role=tab]",
  "[role=menuitem]",
  "[contenteditable=true]",
  "[data-resize-handle]",
].join(",");

export interface TitleBarPressHandlers {
  onMouseDown: (event: MouseEvent<Element>) => void;
  onMouseUp: (event: MouseEvent<Element>) => void;
}

/**
 * Drag on a press, and answer a double click as the user's macOS setting
 * says (`frame.titleBarDoubleClick`), as Tauri's drag script does on macOS:
 * the double click waits for the mouseup, and moving between the press and
 * the release cancels it. A surface inside another (the lights' spacer in
 * the sidebar's header card) handles the press first; the outer one sees
 * it already taken.
 */
export function createTitleBarPress(frame: PlatformWindowFrame): TitleBarPressHandlers {
  let pressX = 0;
  let pressY = 0;
  const isTitleBarPress = (event: MouseEvent<Element>) =>
    event.button === 0 &&
    !event.defaultPrevented &&
    !(event.target instanceof Element && event.target.closest(CONTROL_SELECTOR));
  return {
    onMouseDown: (event) => {
      const clicks = event.detail;
      if ((clicks !== 1 && clicks !== 2) || !isTitleBarPress(event)) return;
      // No text selection, no focus change: this press is the window's.
      event.preventDefault();
      if (clicks === 2) {
        [pressX, pressY] = [event.clientX, event.clientY];
        return;
      }
      frame.startDragging().catch((error: unknown) => console.warn("[titlebar] drag failed", error));
    },
    onMouseUp: (event) => {
      if (event.detail !== 2 || !isTitleBarPress(event)) return;
      if (event.clientX !== pressX || event.clientY !== pressY) return;
      event.preventDefault();
      frame
        .titleBarDoubleClick()
        .catch((error: unknown) => console.warn("[titlebar] double click failed", error));
    },
  };
}
