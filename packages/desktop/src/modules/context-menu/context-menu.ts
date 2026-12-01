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
  // The node under the pointer, inside any shadow root (the tree's rename
  // input, the code viewer's lines); `target` is only their host here.
  const [clicked] = event.composedPath();
  if (!(clicked instanceof Node)) return false;
  const element = clicked instanceof Element ? clicked : clicked.parentElement;
  // `isContentEditable` stops at a `contenteditable="false"` island (a
  // prompt card's buttons), as typing does.
  if (
    element?.closest("input, textarea") ||
    (element instanceof HTMLElement && element.isContentEditable)
  ) {
    return true;
  }
  return isOnSelection(clicked, event.target);
}

/** Whether there is selected text under `clicked` (whose light-DOM
 *  stand-in is `target`). WebKit collapses a selection inside a shadow
 *  root to its host and reports it collapsed while text is selected, so
 *  the text is the signal, and the host stands for the lines in it. */
function isOnSelection(clicked: Node, target: EventTarget | null): boolean {
  const selection = clicked.ownerDocument?.getSelection();
  if (!selection?.anchorNode || !selection.toString().trim()) return false;
  const anchorHost = lightDomStandIn(selection.anchorNode);
  const inShadow = anchorHost !== selection.anchorNode;
  if (inShadow && target instanceof Node && anchorHost.contains(target)) {
    return true;
  }
  for (let i = 0; i < selection.rangeCount; i += 1) {
    if (selection.getRangeAt(i).intersectsNode(clicked)) return true;
  }
  return false;
}

/** `node`, or the host of the outermost shadow root it is in. */
function lightDomStandIn(node: Node): Node {
  let current = node;
  let root = current.getRootNode();
  while (root instanceof ShadowRoot) {
    current = root.host;
    root = current.getRootNode();
  }
  return current;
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
