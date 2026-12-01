/**
 * Which menu a right-click opens, decided in one place, so it never
 * depends on which pixel was hit:
 *
 * - on text (an editable field, or a selection under the pointer) the
 *   system's own menu: spelling, Look Up, Copy and Paste;
 * - on a thing the app knows (a file, a session) that thing's menu, which
 *   its view opens and claims with `preventDefault`;
 * - anywhere else, none. The webview's Reload / Back / Inspect Element
 *   mean nothing in an app. Shift+right-click still opens it, for the
 *   inspector.
 */
import { defineModule } from "@notefig/core";

/** Whether a right-click at `event` is on text, where the system's menu
 *  is the one to open. */
function isTextContext(event: MouseEvent): boolean {
  const target = event.target;
  if (!(target instanceof Node)) return false;
  const element = target instanceof Element ? target : target.parentElement;
  if (
    element?.closest(
      "input, textarea, [contenteditable]:not([contenteditable='false'])",
    )
  )
    return true;
  const selection = target.ownerDocument?.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; i += 1) {
    if (selection.getRangeAt(i).intersectsNode(target)) return true;
  }
  return false;
}

/** Keep the webview's menu to text on `target`. Returns the stop. */
export function createContextMenuPolicy(target: EventTarget): () => void {
  const onContextMenu = (event: Event) => {
    if (!(event instanceof MouseEvent)) return;
    // A view's own menu already claimed it.
    if (event.defaultPrevented) return;
    if (event.shiftKey || isTextContext(event)) return;
    event.preventDefault();
  };
  // Bubbling, on the window: after every view's handler has had its say.
  target.addEventListener("contextmenu", onContextMenu);
  return () => target.removeEventListener("contextmenu", onContextMenu);
}

export const contextMenuModule = defineModule({
  name: "context-menu",
  boot: () => createContextMenuPolicy(window),
});
