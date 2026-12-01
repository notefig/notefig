import { useEffect, useRef } from "react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type { NestedOptions } from "@tiptap/extension-drag-handle";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { GripVertical } from "lucide-react";
import { PROMPT_DRAFT_NODE_NAME } from "@notefig/widgets";

/**
 * The grip beside the hovered block. Its column is CSS (tiptap.css: a
 * gutter left of the text, clear of list markers and change bars); here it
 * is only put level with the block's first line.
 */

// Centred on the reference's height: the first line (see firstLine).
// A constant — the plugin re-registers whenever this object changes.
const POSITION = { placement: "left" } as const;

const NESTED: NestedOptions = {
  // The default prefers a block's parent within 12px of its top or left
  // edge: on a top-level block that is no block at all, so the handle stayed
  // on the block before; and walking left from a nested item to its handle
  // jumped to the parent item.
  edgeDetection: "none",
  // Dragging a widget's draft is inert by construction (the schema admits
  // `promptDraft` only inside its own widget), but a grip over composer text
  // reads as a bug. The widget itself stays a valid drag target.
  rules: [
    {
      id: "excludePromptDraft",
      evaluate: ({ node }) =>
        node.type.name === PROMPT_DRAFT_NODE_NAME ? 1000 : 0,
    },
  ],
};

export function EditorDragHandle({ editor }: { editor: Editor }) {
  // The plugin reports the hovered block, then asks where to put the
  // handle, every time it moves: the block is read when asked.
  const block = useRef<Node | null>(null);
  useEffect(() => {
    // Ahead of the handle's own plugin, so its mousemove never runs while
    // this one holds the event (the first handler returning true wins).
    editor.registerPlugin(stayInGutter(block), (p, plugins) => [p, ...plugins]);
    return () => {
      editor.unregisterPlugin(GUTTER);
    };
  }, [editor]);
  return (
    <DragHandle
      editor={editor}
      nested={NESTED}
      computePositionConfig={POSITION}
      onNodeChange={({ pos }) => {
        block.current = pos < 0 ? null : editor.view.nodeDOM(pos);
      }}
      getReferencedVirtualElement={() => {
        const dom = block.current;
        return dom instanceof HTMLElement
          ? { getBoundingClientRect: () => firstLine(dom) }
          : null;
      }}
    >
      <GripVertical className="w-4 h-4" />
    </DragHandle>
  );
}

const GUTTER = new PluginKey("dragHandleGutter");

/**
 * Left of the hovered block and within its rows, the pointer is on its way
 * to the handle: the handle keeps that block. The plugin would read the
 * point instead, and left of a list item's second block (a paragraph, a
 * heading) that is the item, whose first line is a row up.
 */
function stayInGutter(block: { current: Node | null }) {
  return new Plugin({
    key: GUTTER,
    props: {
      handleDOMEvents: {
        mousemove: (_view, event) => {
          const dom = block.current;
          if (!(dom instanceof HTMLElement)) return false;
          const box = dom.getBoundingClientRect();
          return (
            event.clientX < box.left &&
            event.clientY >= box.top &&
            event.clientY <= box.bottom
          );
        },
      },
    },
  });
}

/**
 * The block's first line of text: an H1's tall line, a list item's text
 * below its own top. A block with no text (an image, an empty line) is
 * its own box.
 */
function firstLine(block: HTMLElement): DOMRect {
  const box = block.getBoundingClientRect();
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const line = range.getClientRects()[0];
    if (line) return new DOMRect(box.left, line.top, box.width, line.height);
  }
  return box;
}
