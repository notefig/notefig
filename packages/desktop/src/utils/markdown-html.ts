/**
 * Pure markdown → HTML rendering for chat/LLM output. No editor, no DOM:
 * callable from the main thread and the conversion worker alike (the codec
 * shape — see blob-codec.ts / markdown-codec.ts).
 */

import MarkdownIt from "markdown-it";
import { drawnDiffFences } from "@notefig/widgets/diff-block/markdown";
import { drawnMermaidFences } from "@notefig/widgets/mermaid-block/markdown";
import { isDiffInfo } from "@notefig/widgets/diff-block/syntax";
import { isMermaidInfo } from "@notefig/widgets/mermaid-block/syntax";

/** Marks a code block's copy button in rendered output; the `Markdown`
 *  component's click handler copies the block's code when it's clicked. */
export const COPY_CODE_ATTRIBUTE = "data-copy-code";

// Lucide's copy and check glyphs. The check shows while the button carries
// `data-copied`, which the click handler sets for a beat.
const GLYPH =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const COPY_BUTTON =
  `<button type="button" ${COPY_CODE_ATTRIBUTE} title="Copy code" aria-label="Copy code" ` +
  'class="group/copy absolute right-1 top-1 flex cursor-pointer items-center rounded bg-background/80 p-0.5 text-muted-foreground opacity-0 backdrop-blur-sm transition-colors hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100">' +
  `<svg ${GLYPH} data-glyph="copy" class="size-3 group-data-[copied]/copy:hidden"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>` +
  `<svg ${GLYPH} data-glyph="check" class="hidden size-3 group-data-[copied]/copy:block"><path d="M20 6 9 17l-5-5"/></svg>` +
  "</button>";

/** Each plain code block, fenced or indented, comes out with a copy button
 *  over its top-right corner, shown while the pointer is on the block. A
 *  drawn fence (a diff, a diagram) has its own chrome and stays as it is.
 *  The label is written here, in the worker, so it isn't translated; the
 *  app ships English alone. */
function copyableCodeBlocks(md: MarkdownIt): void {
  for (const rule of ["fence", "code_block"] as const) {
    const render = md.renderer.rules[rule]!;
    md.renderer.rules[rule] = (tokens, idx, options, env, self) => {
      const html = render(tokens, idx, options, env, self);
      return html.startsWith("<pre")
        ? `<div class="group/code relative">${html}${COPY_BUTTON}</div>\n`
        : html;
    };
  }
}

// html: false keeps raw HTML in model output escaped (rendered as text), so
// no sanitizer pass is needed; breaks matches the chat's old pre-wrap feel
// where a single newline was a visible line break. A diff fence, and a
// mermaid one, comes out as the element that draws it; any other code
// block comes out with a copy button.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
  .use(drawnDiffFences)
  .use(drawnMermaidFences)
  .use(copyableCodeBlocks);

// linkify-it with fuzzyLink enabled treats local file references such as
// "2026-10-23.md" as .md (Moldova) domains and turns them into external
// http://2026-10-23.md links. Keep linkification for explicit schemes
// (https://...) but disable schemaless/fuzzy URLs in LLM output.
md.linkify.set({ fuzzyLink: false });

export function renderMarkdownHtml(text: string): string {
  return md.render(text);
}

/**
 * Inline-only rendering: no wrapping <p>, so a fragment (one bullet's text,
 * a heading) can be dropped straight into an existing element. Same `html:
 * false` renderer, so raw HTML stays escaped here too.
 */
export function renderMarkdownInline(text: string): string {
  return md.renderInline(text);
}

/**
 * The first block `text` would draw as a card, a diff or a diagram: read as
 * this renderer reads it, so a fence in a quote or a list counts, and an
 * indented example, or prose naming the syntax, does not.
 */
export function drawnBlockIn(text: string): "diff" | "mermaid" | null {
  for (const token of md.parse(text, {})) {
    if (token.type !== "fence") continue;
    if (isDiffInfo(token.info)) return "diff";
    if (isMermaidInfo(token.info)) return "mermaid";
  }
  return null;
}
