/**
 * @notefig/widgets — custom ProseMirror nodes that carry their own markdown
 * form and render as interactive chrome.
 *
 * Start at define-widget.ts: it states the shape every widget in here
 * conforms to, and why. The prompt widget (prompt/) is the reference
 * implementation.
 */
export {
  defineEditorWidget,
  UI_ONLY_TRANSACTION_META,
  type EditorWidgetDefinition,
  type WidgetMarkerCodec,
} from "./define-widget";

export {
  editorWidgets,
  widgetRendererNodes,
  widgetSchemaNodes,
} from "./registry";

// ─── the prompt widget ────────────────────────────────────────────────────
export { promptWidget, selectWidget } from "./prompt";
/** The prompt widget's tool calls as the agent chat shows them. */
export { renderPromptToolCall } from "./prompt/transcript";
export { isInteractionWidget, PROMPT_DRAFT_NODE_NAME, PROMPT_NODE_NAME } from "./prompt/node";
export {
  PromptWidgetHostProvider,
  usePromptWidgetHost,
} from "./prompt/host-context";
export type {
  MentionCandidate,
  PromptRound,
  PromptWidgetHost,
  SessionOption,
  WidgetPromptTarget,
} from "./prompt/host";

/** The on-disk marker (MET-163) — read by the app's emptiness checks. */
export {
  parsePromptMarker,
  serializePromptMarker,
  stripPromptMarkers,
  type PromptMarker,
} from "./prompt/marker-codec";

/** A widget an agent placed (MET-322): its file form, for the placing tool,
 *  and the faces' translation keys. */
export {
  mintAgentWidgetId,
  serializeAgentWidget,
  type AgentWidgetMarker,
} from "./agent-widget/marker-codec";
export { AGENT_WIDGET_I18N_KEYS } from "./agent-widget/kinds";
export { isAgentWidgetNode } from "./agent-widget/node";

/**
 * Document helpers the host editor also needs: `docHasRealContent` gates the
 * editor's own emptiness decisions, and `registerContentlessNodeName` is how
 * the app declares its own no-content nodes (frontmatter).
 */
export {
  captureSelectionReference,
  collectWidgets,
  deleteWidgetTr,
  docHasPromptNode,
  docHasRealContent,
  findPromptNodeId,
  findPromptNodePos,
  MAX_REFERENCE_CHARS,
  promptDraftRange,
  registerContentlessNodeName,
  removeToParagraphTr,
  restoreDroppedWidgets,
  revertToSlashTr,
  selectionDraft,
  selectionSummonTr,
  type PromptReference,
} from "./prompt/doc-helpers";

/** The standalone composer and its copy affordance, for the chat tab —
 *  which has no host document to put a draft in. */
export {
  PromptEditor,
  type PromptEditorHandle,
} from "./prompt/composer/prompt-editor";
export { extractMentionPaths, segmentMentions } from "./prompt/composer/draft-text";
export {
  findDirective,
  type DirectiveCandidate,
  type DirectiveSource,
  type MentionRow,
} from "./prompt/composer/mention-suggestion";
export { CopyTextButton } from "./prompt/ui/copy-text-button";
export { ChoiceChip } from "./prompt/ui/choice-chip";
export { PermissionAsk, PermissionChips } from "./prompt/ui/permission-ask";

/** The document's mention popup: mounted beside the editor, like the link
 *  and table menus, because the suggestion lives on the document. The
 *  service registration is the popup's seam with the widget's key handling
 *  (an open popup claims Enter/Escape and the vertical arrows), exported so
 *  the app's tests can stand in for a mounted menu. */
export { PromptMentionMenu } from "./prompt/composer/mention-menu";
export {
  registerMentionService,
  type MentionService,
} from "./prompt/composer/mention-bridge";

/** "@" page links (MET-78) for the host editor's ordinary prose — the
 *  complement of the widget's draft-scoped mention suggestion, sharing its
 *  popup service. The application injects its href policy via `buildHref`. */
export {
  PageLinkSuggestion,
  pageLinkLabel,
  type PageLinkSuggestionOptions,
} from "./page-link";

/** Every prompt widget's state: the service the app registers as a core
 *  module, and the state machine it runs. */
export {
  createPromptWidgets,
  roundStatus,
  type PromptRoundObserverFactory,
  type PromptRoundSnapshot,
  type PromptWidget,
  type PromptWidgetLocation,
  type PromptWidgetsApi,
  type RoundStart,
  type SessionDirectory,
  type SessionFacts,
  type StopCommands,
  type StoredRound,
  type StoredRoundObservation,
} from "./prompt/widgets-service";
export { capabilitiesOf, type WidgetState } from "./prompt/machine";

/** Prompt change tracking: the app tags a session's edits, the widget
 *  keeps and shows them. */
export {
  PROMPT_CHANGE_META,
  type PromptChange,
  type PromptChangeAttribution,
  type ReviewRangeStore,
  type SavedReviewRanges,
} from "./prompt/change-store";
/** A session's mark (MET-284): its widgets and the sessions panel. */
export { SessionMarkIcon } from "./prompt/session-mark";
export {
  deriveRoundOutcome,
  deriveTouchedFiles,
  isMutatingToolCall,
  type RoundOutcome,
} from "./prompt/state";

/** Where a document's indexed nodes are, without a walk. */
export { indexedNodes, NodeIndex, type IndexedNode } from "./node-index";

/** The document minimap (MET-172): the collector the editor registers. */
export {
  findWidgetPos,
  revealWidget,
  widgetMinimapExtension,
} from "./registry";
export { jumpToWidget } from "./widget-jump";
export {
  deriveMinimapEntries,
  type MinimapDotState,
  type MinimapEntry,
  type MinimapSource,
} from "./minimap/contract";

/** Dictation: the editor end of push-to-talk (`@notefig/dictation` is the
 *  service and its contract). */
export { dictationExtension } from "./dictation/extension";

/**
 * The translation keys this package resolves — the host application owns the
 * strings, and asserts against this list that it defines every one.
 */
export { PROMPT_WIDGET_I18N_KEYS } from "./prompt/i18n-keys";

/** Pure state derivations, reused by the app's chat composer. */
export {
  deriveComposerButton,
  deriveComposerKeyAction,
  type ComposerButtonMode,
  type ComposerKeyAction,
} from "./prompt/state";
export {
  SELECTION_ANCHORS_ATTRIBUTE,
  SelectionAnchors,
} from "./selection-anchors";
