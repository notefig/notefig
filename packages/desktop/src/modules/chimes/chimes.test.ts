import { describe, expect, it, vi } from "vitest";
import {
  CHIME_QUIET_MS,
  CHIMES,
  createChimes,
  type ChimesMutedUntil,
} from "@/modules/chimes";

function setup(muted: ChimesMutedUntil = null) {
  let now = 1_000_000;
  const play = vi.fn(() => true);
  const chimes = createChimes({ play, mutedUntil: async () => muted, now: () => now });
  return { chimes, play, wait: (ms: number) => (now += ms) };
}

describe("chimes", () => {
  it("one chime in any few seconds: a burst is one sound, the most pressing", async () => {
    const { chimes, play, wait } = setup();
    await Promise.all([chimes.ring("news"), chimes.ring("ask"), chimes.ring("error")]);
    expect(play.mock.calls).toEqual([[CHIMES.ask]]);

    wait(CHIME_QUIET_MS - 1);
    await chimes.ring("ask");
    expect(play).toHaveBeenCalledTimes(1);
    wait(1);
    await chimes.ring("news");
    expect(play.mock.calls.at(-1)).toEqual([CHIMES.news]);
  });

  it("is silent while muted, and rings again once the mute runs out", async () => {
    expect(await rang(setup("forever"))).toBe(false);
    expect(await rang(setup(1_000_000 + 60_000))).toBe(false);
    expect(await rang(setup(1_000_000 - 1))).toBe(true);
  });

  it("a chime that couldn't sound doesn't hold back the next", async () => {
    const { chimes, play } = setup();
    play.mockReturnValueOnce(false);
    await chimes.ring("news");
    await chimes.ring("ask");
    expect(play.mock.calls).toEqual([[CHIMES.news], [CHIMES.ask]]);
  });

  it("a failed mute read misses that chime only", async () => {
    const play = vi.fn(() => true);
    const reads = [Promise.reject(new Error("db")), Promise.resolve(null)];
    const chimes = createChimes({ play, mutedUntil: () => reads.shift()! });
    await expect(chimes.ring("ask")).rejects.toThrow("db");
    await chimes.ring("news");
    expect(play.mock.calls).toEqual([[CHIMES.news]]);
  });
});

async function rang({ chimes, play }: ReturnType<typeof setup>) {
  await chimes.ring("ask");
  return play.mock.calls.length > 0;
}
