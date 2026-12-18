/**
 * A kind's queued send taken back (Stop before it ran), read off the
 * widgets service: so it works from whichever card is mounted when the
 * user stops it, not only the one that sent.
 */
import { describe, expect, it, vi } from "vitest";
import { testPrompts } from "../../testing/test-prompts";
import { takeBackSend } from "../interaction-kind";

const ROUND = { taskId: "task_1", turnId: "trn_1" };

function draft(text = "") {
  let current = text;
  return { read: () => current, write: (next: string) => void (current = next), text: () => current };
}

describe("takeBackSend", () => {
  it("puts back what the send recorded and what was typed for it, once", async () => {
    const t = testPrompts();
    await t.send("blob", "New Linear ticket: Accepted — Not yet", ROUND);
    t.prompts.holdTakeBack("blob", { typed: "Not yet", restore: { state: null } });
    expect(t.prompts.stop("blob", t.commands)).toBe("withdrawn");

    const withdrawn = vi.fn();
    const field = draft();
    takeBackSend(t.prompts, "blob", { withdrawn }, field);
    expect(withdrawn).toHaveBeenCalledWith({ state: null });
    expect(field.text()).toBe("Not yet");
    expect(t.prompts.get("blob").takeBack).toBeNull();

    // Nothing left to take back a second time.
    takeBackSend(t.prompts, "blob", { withdrawn }, field);
    expect(withdrawn).toHaveBeenCalledTimes(1);
  });

  it("leaves a draft already being typed as it is; a reply restores nothing of the kind's", async () => {
    const t = testPrompts();
    await t.send("blob", "also X", ROUND);
    t.prompts.holdTakeBack("blob", { typed: "also X", restore: undefined });
    t.prompts.stop("blob", t.commands);

    const withdrawn = vi.fn();
    const field = draft("half a thought");
    takeBackSend(t.prompts, "blob", { withdrawn }, field);
    expect(withdrawn).toHaveBeenCalledWith(undefined);
    expect(field.text()).toBe("half a thought");
  });
});
