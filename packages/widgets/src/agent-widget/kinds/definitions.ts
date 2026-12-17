/**
 * Every agent widget kind's definition (MET-322): its `use`, schemas and
 * title, each from its folder's kind.ts. Worker-safe and free of React,
 * for what only reads kinds (the placing tool); the editor widgets built
 * over them are in ./index.ts. A new kind is listed in both.
 */
import { proposalKind } from "./proposal/kind";

export const AGENT_WIDGET_KINDS = [proposalKind];
