/**
 * A markdown value edited as it reads (an agent widget's markdown field,
 * MET-322): the document's own schema and markdown, so it renders while
 * it's typed into, and the typed shortcuts and pasted markdown work as in a
 * file. It reports markdown on every change.
 *
 * It sits inside a widget in the document, so the widget's keys reach it
 * the way they reach any of its fields (../../../../widgets caret.ts): an
 * arrow up or down goes on to the widget's next field only from its first
 * or last line, ⌘/Ctrl+Enter is the widget's (no line break), and Escape,
 * ⌥ and a digit pass through.
 */
import { useEffect, useRef } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { cn } from "@notefig/ui/utils";
import { createSchemaExtensions, STARTER_KIT_OPTIONS } from "./editor-schema-kit";
import { getEditorMarkdown } from "./use-editor-file-sync";

/** The document's schema, without the empty paragraph a document keeps
 *  last for the caret: a field ends where its text does. */
let fieldExtensions: ReturnType<typeof createSchemaExtensions> | null = null;
function FIELD_EXTENSIONS() {
  // Built once: a new list each render would have every field's editor
  // reconfigure itself on every keystroke.
  fieldExtensions ??= createSchemaExtensions().map((extension) =>
    extension.name === StarterKit.name ? StarterKit.configure({ ...STARTER_KIT_OPTIONS, trailingNode: false }) : extension,
  );
  return fieldExtensions;
}

/** Whether the caret is on the editor's first (up) or last (down) line,
 *  so an arrow that way leaves it. */
function atEdge(view: EditorView, direction: "up" | "down"): boolean {
  const { $from, $to } = view.state.selection;
  // All of it selected, or a block as a whole: no line to walk from.
  if ($from.depth === 0 || $to.depth === 0) return true;
  if (!view.endOfTextblock(direction)) return false;
  const beyond =
    direction === "up"
      ? Selection.findFrom(view.state.doc.resolve($from.before($from.depth)), -1, true)
      : Selection.findFrom(view.state.doc.resolve($to.after($to.depth)), 1, true);
  return beyond === null;
}

/** The keys the widget around it takes, or that stay in here. */
function handleKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  // The widget's: answering, not a line break.
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) return true;
  const direction = event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down" : null;
  // Inside, a line at a time: the widget never sees it. A modified arrow
  // (⌥ jumps between widgets) is never a line's.
  const plain = !(event.shiftKey || event.altKey || event.metaKey || event.ctrlKey);
  if (direction && plain && !atEdge(view, direction)) event.stopPropagation();
  return false;
}

export function MarkdownFieldEditor({
  id,
  value,
  label,
  onChange,
  className,
}: {
  id: string;
  value: string;
  label: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  // What it last reported: a value that differs came from elsewhere.
  const reported = useRef(value);
  const report = useRef(onChange);
  report.current = onChange;
  const editor = useEditor({
    extensions: FIELD_EXTENSIONS(),
    content: value,
    editorProps: {
      handleKeyDown,
      attributes: {
        id,
        "aria-label": label,
        // Important: tiptap.css's unlayered `.ProseMirror` min-height and
        // gap between blocks would otherwise win over the utilities.
        class: cn("min-h-0! cursor-text outline-none [&>*+*]:mt-1!", className),
      },
    },
    onUpdate: ({ editor }) => {
      const next = getEditorMarkdown(editor);
      reported.current = next;
      report.current(next);
    },
  });

  useEffect(() => {
    if (!editor || value === reported.current) return;
    reported.current = value;
    editor.commands.setContent(value, { emitUpdate: false });
  }, [editor, value]);

  return <EditorContent editor={editor} className="markdown-field-editor" />;
}
