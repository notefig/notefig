import type { ContentBlock } from "./acp-types";

/**
 * Builds the ACP `ContentBlock[]` for a prompt. One shared function so the
 * panel, the floating prompt (Stage 4), blob continuations (Stage 2), and
 * tests all compose identically. Capability-gated: `embeddedContext` degrades
 * to inline fenced text when the harness doesn't advertise the capability
 * (per the Stage 0 capability matrix).
 */
export interface PromptContextPart {
  kind: "resource_link" | "embedded";
  path: string;
  content?: string;
  /** Display name for resource_link blocks; defaults to the path/URI. */
  name?: string;
}

/** A command or skill a prompt runs. Where its `/name` goes in the prompt
 *  is the harness's (its adapter's `placeCommand`). */
export interface PromptCommand {
  name: string;
}

/** A session setting switched to just before a prompt's turn, by the
 *  setting's category (`model`, `thought_level`). */
export interface PromptConfigChange {
  category: string;
  value: string;
}

/** What a prompt carries besides its text, and keeps while it is queued. */
export interface PromptExtras {
  contextParts?: PromptContextPart[];
  commands?: PromptCommand[];
  config?: PromptConfigChange[];
  /** Compact the session's context, with the prompt's text as what the
   *  summary should keep. Run as the harness's own compaction command. */
  compact?: boolean;
  /** How the session's permission requests are answered from this prompt
   *  on: granted without asking ("auto"), or asked ("ask"). */
  approval?: "auto" | "ask";
}

export interface ComposePromptInput {
  text: string;
  contextParts?: PromptContextPart[];
  capabilities: { embeddedContext: boolean };
}

export function composePrompt(input: ComposePromptInput): ContentBlock[] {
  const blocks: ContentBlock[] = [{ type: "text", text: input.text }];

  for (const part of input.contextParts ?? []) {
    if (part.kind === "resource_link") {
      blocks.push({
        type: "resource_link",
        uri: part.path,
        name: part.name ?? part.path,
      });
      continue;
    }

    // kind === "embedded"
    if (input.capabilities.embeddedContext) {
      blocks.push({
        type: "resource",
        resource: {
          uri: part.path,
          text: part.content ?? "",
        },
      });
    } else {
      // Degrade path: no embeddedContext capability, inline as fenced text.
      blocks.push({
        type: "text",
        text: `\n\n\`\`\`${part.path}\n${part.content ?? ""}\n\`\`\`\n`,
      });
    }
  }

  return blocks;
}
