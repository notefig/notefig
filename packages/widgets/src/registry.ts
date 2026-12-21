/**
 * Every widget this package ships, and the two collectors the host editor
 * consumes. This array is THE place a new kind of in-document block is
 * registered — the user's or an agent's alike; there is no second registry.
 * An explicit array rather than a glob: widgets are few and their
 * registration ORDER can influence schema construction, so it is worth
 * reading in one place.
 *
 * Agent-placed widgets (MET-322) are one entry per kind (`AGENT_WIDGETS`,
 * ./agent-widget/kinds), each its own node made with `createAgentWidget`,
 * then the fallback that keeps a kind this build doesn't have. An agent
 * places one with the app's one placing tool (`place_widget`), never by
 * writing it. The file holds the whole widget, as one `notefig:widget`
 * comment: the kind's data and what the user did with it. It is bound to
 * the placing session, which acting on it prompts. A new kind is a folder
 * in ./agent-widget/kinds and an entry in its list — no new tool. (The
 * prompt widget keeps its own node for now.)
 */
import type {
  EditorWidgetDefinition,
  WidgetRendererOptions,
} from "./define-widget";
import {
  inertPromptWidgets,
  type PromptWidgetsApi,
} from "./prompt/widgets-service";
import { promptWidget } from "./prompt";
import { AGENT_WIDGETS, unknownAgentWidget } from "./agent-widget";
import { WidgetMinimapExtension } from "./minimap/extension";
import type { MinimapSource } from "./minimap/contract";
import type { EditorView } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

export const editorWidgets: EditorWidgetDefinition[] = [promptWidget, ...AGENT_WIDGETS, unknownAgentWidget];

/**
 * The worker-safe halves — schema + markdown spec only. This is what the
 * markdown conversion codec builds its schema from, and it must be
 * constructible without React, a live DOM, or a host.
 */
export function widgetSchemaNodes() {
  return editorWidgets.flatMap((widget) => [
    ...(widget.support?.bases ?? []),
    widget.base,
  ]);
}

/**
 * The renderer halves, scoped to one document. Every widget takes the same
 * facts — which file it sits in, which workspace that file belongs to, and
 * the services owning widget state — and nothing else; anything further
 * reaches the app through the host, from React context inside the node
 * view. Without `prompts` (tests, schema-only editors) the widgets get a
 * service with no agent behind it. Their plugins read the node index
 * (./node-index.ts), which the editor installs once.
 */
export function widgetRendererNodes(options: {
  filePath: string;
  basePath: string;
  prompts?: PromptWidgetsApi;
}) {
  const resolved: WidgetRendererOptions = {
    ...options,
    prompts: options.prompts ?? inertPromptWidgets(),
  };
  return editorWidgets.flatMap((widget) => [
    ...(widget.support?.views(resolved) ?? []),
    widget.view.configure(resolved),
  ]);
}

/**
 * Reveal the widget instance at `pos`, beyond bringing it into view: run its
 * widget's `reveal` slot (the prompt focuses its composer). Every way to
 * reveal a widget ends here — the host's go-to-location and the minimap —
 * so what revealing means is declared once, by the widget. False when no
 * widget sits there or it has nothing more to do.
 */
export function revealWidget(view: EditorView, pos: number): boolean {
  const name = view.state.doc.nodeAt(pos)?.type.name;
  const widget = editorWidgets.find((candidate) => candidate.name === name);
  return widget?.reveal?.(view, pos) ?? false;
}

/** The position of the first widget instance carrying `id` (its `blobId`
 *  attribute — what `data-blob-id` and a go-to-location target name). */
export function findWidgetPos(doc: PMNode, id: string): number | null {
  const names = new Set(editorWidgets.map((widget) => widget.name));
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (names.has(node.type.name) && node.attrs.blobId === id) found = pos;
    return found === null;
  });
  return found;
}

/**
 * The document minimap, configured with every widget that declared a
 * `minimap` slot. The rail mounts itself inside the editor (plugin view),
 * so adding this to an editor's extensions is the whole installation. A
 * dot's jump ends in `revealWidget`, like every other reveal.
 */
export function widgetMinimapExtension(
  options: { prompts?: PromptWidgetsApi } = {},
) {
  const services = { prompts: options.prompts ?? inertPromptWidgets() };
  const sources: Record<string, MinimapSource> = {};
  for (const widget of editorWidgets) {
    if (widget.minimap) sources[widget.name] = widget.minimap(services);
  }
  return WidgetMinimapExtension.configure({ sources, reveal: revealWidget });
}
