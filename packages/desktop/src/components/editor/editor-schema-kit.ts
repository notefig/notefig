/**
 * Worker-safe editor kit: every extension that affects the document schema
 * or the markdown round-trip, and nothing that needs React or a live DOM.
 *
 * This module is imported both by the renderer editor (tiptap-editor-kit.tsx
 * adds node views and UI-only extensions on top) and by the markdown codec
 * that runs inside the conversion Web Worker. Keeping one source of truth
 * here is what guarantees the worker's schema — and therefore its parse and
 * serialize output — is identical to the editor's.
 */

import { Extension, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { ListItem } from "@tiptap/extension-list";
import { Markdown } from "tiptap-markdown";
import type MarkdownIt from "markdown-it";
import Underline from "@tiptap/extension-underline";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
// With a diff beside its language (```ts diff=src/app.ts).
import { DiffCodeBlock as CodeBlock } from "@notefig/widgets/diff-block/schema";
import {
  editorWidgets,
  registerContentlessNodeName,
  widgetSchemaNodes,
} from "@notefig/widgets";

// A document carrying only frontmatter is still an empty document, so the
// prompt widget's keeper must fire there (MET-137). The widget package knows
// its own contentless nodes; this one is ours to declare.
registerContentlessNodeName("frontmatter");

export { CodeBlock };

// The widget protocol owns this constant (widgets are why it exists);
// re-exported so editor-store.ts / use-editor-file-sync.ts keep importing
// the whole schema vocabulary from one place.
export { UI_ONLY_TRANSACTION_META } from "@notefig/widgets";

/**
 * The widget node names that may stand in for a list item's leading
 * paragraph, as an alternation for a content expression: `paragraph|aiPrompt`.
 * Composed from the widget definitions rather than written out, so adding a
 * summonable widget doesn't mean remembering to edit two content strings
 * here (see EditorWidgetDefinition.inlineHostable).
 */
const LEADING_BLOCK = [
  "paragraph",
  ...editorWidgets.filter((widget) => widget.inlineHostable).map((w) => w.name),
].join(" | ");

// html must stay on: underline/highlight/sub/sup have no markdown syntax
// and serialize as inline HTML tags (which is also what the previous
// Plate editor wrote to disk). With html off they are silently dropped
// from the file on save.
export const markdownOptions = {
  html: true,
  tightLists: true,
  bulletListMarker: "-",
  linkify: false,
  breaks: false,
  transformPastedText: true,
  transformCopiedText: false,
} as const;

/**
 * tiptap-markdown only maintains its `tight` list attribute on bulletList and
 * orderedList, so taskList always serializes loose (blank lines between
 * items). Mirror the same attribute semantics here so task lists round-trip.
 */
export const MarkdownTaskList = TaskList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      tight: {
        default: true,
        parseHTML: (element) =>
          element.getAttribute("data-tight") === "true" ||
          !element.querySelector("p"),
        renderHTML: (attributes) => ({
          "data-tight": attributes.tight ? "true" : null,
        }),
      },
    };
  },
});

/**
 * markdown-it-task-lists only recognizes "[ ] " / "[x] " with a trailing
 * space, so an empty task item ("- [ ]") re-parses as a plain bullet with
 * literal "[ ]" text and the checkbox is destroyed on the next save. Serialize
 * empty items without the dangling space and convert the ones the plugin
 * missed during parse.
 */
export const MarkdownTaskItem = TaskItem.extend({
  // Widened like PromptHostListItem below: the "/" summon may replace the
  // item's only paragraph with a summonable widget (MET-93). Static override
  // is safe because this app always configures `nested: false` (stock
  // content would be `paragraph+`).
  content: `(${LEADING_BLOCK}) paragraph*`,

  addStorage() {
    return {
      markdown: {
        serialize(
          state: {
            write: (s: string) => void;
            renderContent: (node: unknown) => void;
          },
          node: { attrs: { checked: boolean }; textContent: string },
        ) {
          const check = node.attrs.checked ? "[x]" : "[ ]";
          state.write(node.textContent ? `${check} ` : check);
          state.renderContent(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            // items matched by markdown-it-task-lists
            element.querySelectorAll(".task-list-item").forEach((item) => {
              const input = item.querySelector("input");
              item.setAttribute("data-type", "taskItem");
              if (input) {
                // Attribute, not the .checked property: for parser-generated
                // HTML they are equivalent in a real DOM, and the linkedom
                // shim in the conversion worker only implements the attribute.
                item.setAttribute(
                  "data-checked",
                  String(
                    input.hasAttribute("checked") || input.checked === true,
                  ),
                );
                input.remove();
              }
            });
            // empty items the plugin's trailing-space requirement missed
            element
              .querySelectorAll("ul > li:not([data-type])")
              .forEach((item) => {
                const match = item.textContent?.trim().match(/^\[( |x|X)\]$/);
                if (!match) return;
                item.setAttribute("data-type", "taskItem");
                item.setAttribute(
                  "data-checked",
                  String(match[1].toLowerCase() === "x"),
                );
                const textHolder = item.querySelector("p") ?? item;
                textHolder.textContent = "";
                item.parentElement?.setAttribute("data-type", "taskList");
              });
          },
        },
      },
    };
  },
});

/**
 * tiptap-markdown reuses prosemirror-markdown's image serializer, which is
 * written for schemas where image is an inline node. Tiptap's Image is a
 * block node, so without closeBlock the following block gets glued onto the
 * image line ("![x](y)After").
 *
 * This base carries only the schema + markdown spec; the renderer kit extends
 * it with the React node view (which is presentation-only and leaves the
 * schema, and therefore doc JSON compatibility, unchanged).
 */
export const MarkdownImageBase = Image.extend({
  addStorage() {
    return {
      markdown: {
        serialize(
          state: {
            esc: (s: string) => string;
            write: (s: string) => void;
            closeBlock: (node: unknown) => void;
          },
          node: {
            attrs: { src: string; alt?: string | null; title?: string | null };
          },
        ) {
          const alt = state.esc(node.attrs.alt || "");
          const src = node.attrs.src.replace(/[()]/g, String.raw`\$&`);
          const title = node.attrs.title
            ? ` "${node.attrs.title.replace(/"/g, String.raw`\"`)}"`
            : "";
          state.write(`![${alt}](${src}${title})`);
          state.closeBlock(node);
        },
      },
    };
  },
});

/**
 * YAML frontmatter support (MET-137). The `---` fenced block at byte 0 is
 * document metadata, not markdown — without special handling markdown-it
 * parses it as a horizontal rule plus a setext heading of the raw YAML,
 * which the next save then destructively rewrites.
 *
 * Split of responsibilities:
 *  - splitFrontmatter: the one definition of "this file has frontmatter"
 *    (gray-matter convention: opening `---` at byte 0, closing `---` on its
 *    own line).
 *  - wrapParserWithFrontmatter: patches a tiptap-markdown parser so full-
 *    document parses emit a frontmatter node ahead of the parsed body.
 *    Inline parses (insertContentAt / the clipboard path) are left alone —
 *    pasted text must never grow a frontmatter node mid-document, and the
 *    doc's content expression (`frontmatter? block+`, DocWithFrontmatter
 *    below) would reject it anyway.
 *  - FrontmatterMarkdown applies the wrapper. It must be a subclass of the
 *    Markdown extension itself: Markdown runs at priority 50 (after every
 *    other hook) and parses the editor's initial content inside its own
 *    onBeforeCreate, immediately after constructing the parser — no other
 *    extension's hook can get between the two. The codec's fake editor
 *    invokes the same config.onBeforeCreate, so worker parses are wrapped
 *    identically by construction.
 *  - FrontmatterNodeBase.markdown.serialize re-emits the fences, so every
 *    serializer (worker codec and live getMarkdown()) round-trips it.
 *
 * The YAML text travels through the HTML hand-off URI-encoded in data-yaml:
 * it can contain any character, and encoding sidesteps entity-escaping
 * differences between the real DOM and the worker's linkedom shim.
 */
export function splitFrontmatter(markdown: string): {
  yaml: string | null;
  body: string;
} {
  const lines = markdown.split("\n");
  if (lines[0]?.trimEnd() !== "---") return { yaml: null, body: markdown };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() !== "---") continue;
    let bodyStart = i + 1;
    // The conventional blank line after the closing fence belongs to the
    // fence (the serializer's closeBlock re-emits it), not to the body.
    if (lines[bodyStart] === "") bodyStart++;
    return {
      yaml: lines.slice(1, i).join("\n"),
      body: lines.slice(bodyStart).join("\n"),
    };
  }
  // Opening fence with no closing fence: a horizontal rule, not frontmatter.
  return { yaml: null, body: markdown };
}

export function wrapParserWithFrontmatter(storage: {
  parser: { parse(content: string, options?: { inline?: boolean }): unknown };
}): void {
  const inner = storage.parser.parse.bind(storage.parser);
  storage.parser.parse = (content, options) => {
    if (options?.inline || typeof content !== "string") {
      return inner(content, options);
    }
    const { yaml, body } = splitFrontmatter(content);
    if (yaml === null) return inner(content, options);
    const html = inner(body, options);
    return (
      `<div data-type="frontmatter" data-yaml="${encodeURIComponent(yaml)}"></div>` +
      (typeof html === "string" ? html : "")
    );
  };
}

interface FrontmatterMarkdownEditor {
  options: { content: unknown; initialContent?: unknown };
  storage: {
    markdown?: {
      parser: {
        parse(content: unknown, options?: { inline?: boolean }): unknown;
        md: Parameters<typeof usePluginsOnce>[0];
      };
    };
  };
}

const baseMarkdownOnBeforeCreate = (
  Markdown.config as unknown as {
    onBeforeCreate: (this: { editor: unknown; options: unknown }) => void;
  }
).onBeforeCreate;

/**
 * tiptap-markdown's `MarkdownParser.parse` re-runs every extension's
 * `parse.setup(md)` on each call, and TaskList's setup is
 * `md.use(taskListPlugin)`: every parse added one more task-list core rule
 * to the parser's markdown-it instance, so parse cost grew with the
 * parser's lifetime (the codec in the conversion worker, a long-lived
 * editor's setContent). Applying each plugin once per instance makes the
 * repeated setup a no-op.
 */
export function usePluginsOnce(md: {
  use: (plugin: never, ...options: never[]) => unknown;
}): void {
  const applied = new Set<unknown>();
  const use = md.use.bind(md);
  md.use = ((plugin: never, ...options: never[]) => {
    if (applied.has(plugin)) return md;
    applied.add(plugin);
    return use(plugin, ...options);
  }) as typeof md.use;
}

/** A list item, after a line's quote markers: its indent, marker and gap. */
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]*)/;
/** The tabs before a list item's marker. */
const TAB_ITEM = /^\t+(?=(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
/** A heading, a thematic break, a fence or a quote, after its indent: a block that ends a list it isn't inside. */
const BLOCK_START = /^(?:#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$|`{3,}|~{3,}|>)/;
const FENCE = /^([ \t]*)(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

/** Where each of a line's quote markers (`>` and its one space) ends, read in one pass. */
function quoteEnds(line: string): number[] {
  const ends: number[] = [];
  for (let at = 0; ; ) {
    let i = at;
    while (i - at < 3 && line[i] === " ") i++;
    if (line[i] !== ">") return ends;
    i += line[i + 1] === " " ? 2 : 1;
    ends.push(i);
    at = i;
  }
}

/** How many columns leading whitespace takes, a tab reaching the next multiple of four. */
function columns(space: string): number {
  let column = 0;
  for (const char of space) column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

/**
 * A sub-item in a quote reads as one, as Obsidian writes it: a tab after
 * the quote's `> ` (MET-296). CommonMark counts that tab as two columns,
 * short of the three a numbered item's text starts at, so `> \t1. sub`
 * under `> 1. one` read as an item of the outer list, and a save wrote the
 * list flattened and renumbered. Inside a quoted item (its continuation
 * and blank lines included), each of those tabs reads as four spaces;
 * elsewhere (a quote's first line, after a block that ends the list, in a
 * code fence) nothing changes. Lines stay where they are, so token line
 * maps still point into the file.
 */
function quotedTabItems(md: MarkdownIt): void {
  md.core.ruler.after("normalize", "quoted_tab_items", (state) => {
    if (!state.src.includes(">\t") && !state.src.includes("> \t")) return;
    const fence = fenceTracker();
    const lists: ReturnType<typeof quotedListTracker>[] = []; // one per quote depth
    state.src = state.src
      .split("\n")
      .map((line) => {
        const ends = quoteEnds(line);
        if (fence.holds(line, ends)) return line;
        const depth = ends.length;
        const quote = line.slice(0, depth ? ends[depth - 1] : 0);
        const rest = line.slice(quote.length);
        lists.length = Math.min(lists.length, depth + 1); // deeper quotes ended
        // Each outer quote's list sees the inner quote as a block of its own.
        for (let outer = 1; outer < depth; outer++) lists[outer]?.next(line.slice(ends[outer - 1]));
        const list = depth ? (lists[depth] ??= quotedListTracker()) : undefined;
        const tabs = list?.next(rest);
        fence.opens(rest, depth, list?.fenceIndent() ?? 3);
        return tabs ? quote.replace(/>$/, "> ") + "    ".repeat(tabs.length) + rest.slice(tabs.length) : line;
      })
      .join("\n");
  });
}

/** Follows code fences line by line, quoted or not. */
function fenceTracker() {
  let fence: { depth: number; marker: string } | null = null;
  return {
    /** Whether the line is in a fence, its closing line included. */
    holds(line: string, ends: number[]): boolean {
      if (fence && ends.length < fence.depth) fence = null; // the quote holding it ended
      if (!fence) return false;
      const close = FENCE_CLOSE.exec(line.slice(fence.depth ? ends[fence.depth - 1] : 0))?.[1];
      if (close?.[0] === fence.marker[0] && close.length >= fence.marker.length) fence = null;
      return true;
    },
    /** Opens a fence at a line that starts one: indented no further than `maxIndent`, or it's indented code. */
    opens(text: string, depth: number, maxIndent: number): void {
      const open = FENCE.exec(text);
      if (open && columns(open[1]!) <= maxIndent) fence = { depth, marker: open[2]! };
    },
  };
}

/** Where a list item's text starts, or null when the line isn't an item. */
function itemContentColumn(line: string): number | null {
  const item = ITEM.exec(line);
  if (!item || (!item[3] && item[0].length < line.length)) return null;
  const gap = columns(item[3]!);
  return columns(item[1]!) + item[2]!.length + (gap === 0 || gap > 4 ? 1 : gap);
}

/**
 * Follows a quoted list line by line (what follows each line's quote
 * markers), and gives the tabs to read as indent: those before an item
 * inside an item, its continuation and blank lines included. A block
 * indented less than the list's first item's text (a heading, a break, a
 * fence, or a paragraph after a blank line) ends the list.
 */
function quotedListTracker() {
  let top = Infinity; // where the list's first item's text starts
  let content = -1; // where the last item's text starts
  let afterBlank = false;
  const leave = (): undefined => {
    [top, content] = [Infinity, -1];
    return undefined;
  };
  return {
    /** How far a fence may be indented here: three columns past its container's start. */
    fenceIndent: () => Math.max(content, 0) + 3,
    next(rest: string): string | undefined {
      if (!rest.trim()) {
        afterBlank = true;
        return undefined;
      }
      const blankBefore = afterBlank;
      afterBlank = false;
      const lead = /^[ \t]*/.exec(rest)![0];
      const outside = columns(lead) < top;
      if (outside && BLOCK_START.test(rest.slice(lead.length))) return leave();
      const itemContent = itemContentColumn(rest);
      if (itemContent === null) return blankBefore && outside ? leave() : undefined;
      const tabs = content >= 0 ? TAB_ITEM.exec(rest)?.[0] : undefined;
      content = itemContent;
      if (top === Infinity) top = content;
      return tabs;
    },
  };
}

export const FrontmatterMarkdown = Markdown.extend({
  onBeforeCreate() {
    const editor = this.editor as unknown as FrontmatterMarkdownEditor;
    // The base hook builds parser+serializer and immediately parses the
    // initial content — replay it against empty content, install the
    // frontmatter wrapper, then parse the real initial content through the
    // wrapped parser. (Explicit base call, not this.parent: the codec's
    // fake editor invokes this hook outside tiptap's extension plumbing,
    // where parent() doesn't exist.)
    const initialContent = editor.options.content;
    // Not a string, so the base hook's parse skips the extensions' setup:
    // the plugins are applied once, below, behind `usePluginsOnce`.
    editor.options.content = null;
    baseMarkdownOnBeforeCreate.call(this);
    const storage = editor.storage.markdown!;
    usePluginsOnce(storage.parser.md);
    storage.parser.md.use(quotedTabItems as never);
    wrapParserWithFrontmatter(storage);
    editor.options.initialContent = initialContent;
    editor.options.content = storage.parser.parse(initialContent);
  },
});

export const FrontmatterNodeBase = Node.create({
  name: "frontmatter",
  // Deliberately not in the "block" group: the only place the schema admits
  // it is the doc's own content expression (DocWithFrontmatter), which pins
  // it to position 0 — ProseMirror itself then forbids moving it, creating
  // a second one, or typing above it.
  atom: true,
  // Not selectable: the document opens with its selection at doc start,
  // which would otherwise resolve to a NodeSelection on this atom — the
  // browser paints the whole panel as selected and the first keystroke
  // would REPLACE the frontmatter with the typed text.
  selectable: false,
  draggable: false,

  addAttributes() {
    return {
      // The raw YAML between the fences, without them and without a
      // trailing newline. Byte-preserved: the panel UI edits it through the
      // yaml library's document API so comments, key order, and unknown
      // keys survive untouched.
      yaml: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="frontmatter"]',
        getAttrs: (element) => ({
          yaml: decodeURIComponent(element.getAttribute("data-yaml") ?? ""),
        }),
      },
    ];
  },

  renderHTML({ node }) {
    return [
      "div",
      {
        "data-type": "frontmatter",
        "data-yaml": encodeURIComponent(node.attrs.yaml as string),
      },
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize(
          state: {
            write: (s: string) => void;
            closeBlock: (node: unknown) => void;
          },
          node: { attrs: { yaml: string } },
        ) {
          // An empty node contributes nothing (like aiPrompt): deleting
          // the last property must remove the fences from the file, not
          // leave "---\n---" behind. Corollary: bare "---\n---" fences
          // normalize away on the first save.
          const yaml = node.attrs.yaml;
          if (!yaml) return;
          state.write(`---\n${yaml}\n---`);
          state.closeBlock(node);
        },
      },
    };
  },
});

/**
 * Top node admitting an optional frontmatter block at position 0 and
 * nothing else frontmatter-shaped anywhere else. Replaces StarterKit's
 * stock Document (content: "block+").
 */
export const DocWithFrontmatter = Node.create({
  name: "doc",
  topNode: true,
  content: "frontmatter? block+",
});

/**
 * ListItem whose content admits summonable widgets in place of the leading
 * paragraph. The stock `paragraph block*` expression forbids replacing an
 * item's only paragraph with the widget, which is exactly what the "/"
 * summon does inside a list (MET-93). Markdown output is unaffected: the
 * widget serializes to nothing, so a widget-only item round-trips the same
 * as an empty one.
 */
export const PromptHostListItem = ListItem.extend({
  content: `(${LEADING_BLOCK}) block*`,
});

/**
 * Wrapper node types whose own dir="auto" governs both text flow and
 * layout that depends on `direction` — list markers (bullets/numbers) and
 * indentation for list items, cell text alignment for table cells. These
 * always own their own dir="auto" via the static attribute below.
 */
const DIRECTION_OWNING_WRAPPERS = new Set([
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "blockquote",
  "tableCell",
  "tableHeader",
]);

/**
 * Per-block RTL: each block resolves its own direction from its first
 * strong character (Farsi/Arabic vs. Latin), whatever the workspace's.
 *
 * Two mechanisms, split by what follows `direction`:
 *
 * 1. DIRECTION_OWNING_WRAPPERS get a static dir="auto" attribute (always
 *    present, unconditional — the value is always "auto": parseHTML ignores
 *    whatever a pasted `dir` says and renderHTML always emits it, so this
 *    never becomes divergent persisted state). It has to be the attribute:
 *    list markers and indentation follow the box's computed `direction`,
 *    which only `dir` sets.
 *
 * 2. Paragraphs, headings and the prompt widget's draft get
 *    `unicode-bidi: plaintext` in tiptap.css. Their text has no marker, and
 *    plaintext lays it out (order and `text-align: start`) exactly as
 *    dir="auto" did, in Blink and WebKit alike. It is not an attribute, on
 *    purpose: a paragraph carrying its own dir would hide its text from its
 *    list item's dir="auto" scan, and the marker would stay pinned left.
 *    Before this, a decoration gave each such block dir="auto"; one per
 *    block, mapped on every keystroke, cost ~25 ms a keystroke in an
 *    8,000-line document. One difference: an empty block now takes the
 *    workspace's direction, where dir="auto" made it ltr.
 */
export const AutoDirection = Extension.create({
  name: "autoDirection",
  addGlobalAttributes() {
    return [
      {
        types: [...DIRECTION_OWNING_WRAPPERS],
        attributes: {
          dir: {
            default: "auto",
            parseHTML: () => "auto",
            renderHTML: () => ({ dir: "auto" }),
          },
        },
      },
    ];
  },
});

/** What the document takes from StarterKit. */
export const STARTER_KIT_OPTIONS = {
  codeBlock: false,
  // StarterKit bundles link and underline in Tiptap v3; disable them so
  // the standalone configured instances below are the only registrations.
  link: false,
  underline: false,
  // Replaced by PromptHostListItem below (same node name, widened
  // content expression).
  listItem: false,
  // Replaced by DocWithFrontmatter (same node name, content expression
  // admitting an optional leading frontmatter node).
  document: false,
} as const;

/**
 * The schema-defining extension list, in the same order the editor has
 * always registered them (order can influence schema construction). The
 * image, codeBlock, widget and frontmatter extensions are injectable so the
 * renderer can substitute their node-view-bearing subclasses without
 * duplicating the list. Widgets arrive as a list rather than one named
 * argument per widget: their identities live in @notefig/widgets, and the
 * default is the worker-safe halves (rule 1 of the widget protocol) — which
 * is exactly what markdown-codec.ts wants when it calls this with no
 * arguments at all.
 */
export function createSchemaExtensions(
  image: typeof MarkdownImageBase = MarkdownImageBase,
  codeBlock: Node = CodeBlock,
  widgets: Node[] = widgetSchemaNodes(),
  frontmatter: typeof FrontmatterNodeBase = FrontmatterNodeBase,
) {
  return [
    StarterKit.configure(STARTER_KIT_OPTIONS),
    DocWithFrontmatter,
    PromptHostListItem,
    AutoDirection,
    FrontmatterMarkdown.configure(markdownOptions),
    Underline,
    Subscript,
    Superscript,
    Highlight,
    Link.configure({
      openOnClick: false,
      autolink: false,
      linkOnPaste: false,
    }),
    MarkdownTaskList,
    MarkdownTaskItem.configure({ nested: false }),
    image.configure({ allowBase64: true }),
    Table.configure({ resizable: true }),
    TableRow,
    TableCell,
    TableHeader,
    codeBlock,
    ...widgets,
    // After Markdown: its onBeforeCreate patches the parser tiptap-markdown
    // constructs in its own onBeforeCreate, and hooks run in list order.
    frontmatter,
  ];
}
