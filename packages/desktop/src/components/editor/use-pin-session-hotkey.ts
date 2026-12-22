/**
 * ⌥P pins a session in the document (MET-327): the session of the prompt
 * widget the caret is in, or else of the nearest one above the caret. On
 * the session already pinned, it unpins. Talking to a session pins it too;
 * this is the way to pin one without saying anything to it.
 *
 * Bound globally but guarded by whether the focus is in the editor, as the
 * widget navigation keys are (./use-prompt-widget-navigation.ts).
 */
import { useCallback } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { Editor } from "@tiptap/core";
import { PROMPT_NODE_NAME, type PromptWidgetsApi } from "@notefig/widgets";

/** The session of the prompt widget at or above `pos`, if any is bound. */
export function sessionAtOrAbove(editor: Editor, pos: number): string | null {
  let found: string | null = null;
  editor.state.doc.descendants((node, at) => {
    if (at > pos) return false;
    if (node.type.name !== PROMPT_NODE_NAME) return true;
    const taskId = node.attrs.taskId as string | null;
    if (taskId) found = taskId;
    return false;
  });
  return found;
}

export function usePinSessionHotkey(
  editor: Editor,
  documentPath: string,
  prompts: Pick<PromptWidgetsApi, "pinned" | "pin">,
): void {
  const toggle = useCallback(() => {
    if (!editor.view.dom.contains(document.activeElement)) return;
    const taskId = sessionAtOrAbove(editor, editor.state.selection.from);
    if (!taskId) return;
    prompts.pin(documentPath, prompts.pinned(documentPath) === taskId ? null : taskId);
  }, [editor, documentPath, prompts]);
  // In the editor, which is editable: an ⌥ hotkey is ignored there unless
  // told otherwise. Matched by the physical key, so ⌥P is not "π".
  useHotkey({ key: "P", alt: true }, toggle, { ignoreInputs: false });
}
