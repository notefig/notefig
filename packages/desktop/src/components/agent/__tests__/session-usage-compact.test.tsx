import { describe, it, expect, afterEach, vi } from "vitest";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty" as const, init: () => {} },
}));

import type { SessionUsage } from "@notefig/shared/agent";
import type { PromptEditorHandle } from "@notefig/widgets";
import { TooltipProvider } from "@notefig/ui/tooltip";
import { SessionUsageChip, type CompactionOffer } from "../session-usage";

const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, thought: 0 };
const usage = (used: number): SessionUsage => ({
  turns: 1,
  total: { tokens: zero, cost: null },
  byModel: [],
  context: { used, size: 100_000 },
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = container = null;
});

function render(used: number, compaction: CompactionOffer) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(
        TooltipProvider,
        null,
        createElement(SessionUsageChip, {
          usage: usage(used),
          composerRef: createRef<PromptEditorHandle>(),
          compaction,
        }),
      ),
    ),
  );
  return {
    chip: container.querySelector<HTMLElement>('[data-testid="session-usage"]')!,
    compact: container.querySelector<HTMLElement>('[data-testid="session-compact"]'),
  };
}

describe("the context chip's compaction", () => {
  it("stays quiet with room left", () => {
    const { chip, compact } = render(50_000, { fill: 0.5, suggested: false, onCompact: () => {} });
    expect(chip.className).toContain("text-muted-foreground");
    expect(compact).toBeNull();
  });

  it("colors a full context and offers to compact it, by an icon beside it", () => {
    const onCompact = vi.fn();
    const { chip, compact } = render(75_000, { fill: 0.75, suggested: true, onCompact });
    expect(chip.className).toContain("text-warning");
    expect(compact!.textContent).toBe("");
    expect(compact!.getAttribute("aria-label")).toBe("agentCompact");
    act(() => compact!.click());
    expect(onCompact).toHaveBeenCalledOnce();
  });

  it("warns of a nearly full one, and offers nothing while the session can't compact", () => {
    const { chip, compact } = render(95_000, { fill: 0.95, suggested: true });
    expect(chip.className).toContain("text-destructive");
    expect(compact).toBeNull();
  });
});
