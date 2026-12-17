/**
 * The kinds of agent widget this build has (MET-322), each its own editor
 * widget made with `createAgentWidget` (../create-agent-widget.ts) in its
 * own folder. A new kind is a folder here and an entry in this list and in
 * ./definitions.ts (its definition alone, which the placing tool offers
 * to the agent without loading the views); the editor registers each
 * (../../registry.ts).
 */
import { proposalWidget } from "./proposal";

export const AGENT_WIDGETS = [proposalWidget];

/** The translation keys the widgets' shared chrome resolves. */
const CHROME_I18N_KEYS = [
  "agentWidgetRemove",
  "agentWidgetUnreadable",
  "agentWidgetQueued",
  "agentWidgetStopped",
  "agentWidgetFailed",
  "agentStop",
  "agentWidgetNote",
  "agentWidgetSent",
  "agentWidgetSessionEnded",
];

/** The translation keys the agent widgets resolve, the chrome's and each
 *  kind's (see ../../prompt/i18n-keys.ts for why the app asserts them). */
export const AGENT_WIDGET_I18N_KEYS: readonly string[] = [
  ...CHROME_I18N_KEYS,
  ...AGENT_WIDGETS.flatMap((widget) => widget.i18nKeys),
];
