import { describe, expect, it } from "vitest";
import { CHIMES } from "./chimes";
import { createWebAudioPlayer } from "./web-audio";

/** A context as WKWebView makes one: suspended, and a resume() outside a
 *  press or key waits until one wakes it. */
function fakeWebKit() {
  let gesture = false;
  let waiting: (() => void)[] = [];
  const started: number[] = [];
  const node = () => ({
    connect: (next: unknown) => next,
    gain: {
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
    },
    frequency: {},
    start: (at: number) => started.push(at),
    stop() {},
  });
  const context = {
    state: "suspended",
    currentTime: 0,
    resumes: 0,
    resume: () => {
      context.resumes++;
      if (gesture) context.state = "running";
      if (context.state !== "running")
        return new Promise<void>((done) => waiting.push(done));
      for (const done of waiting) done();
      waiting = [];
      return Promise.resolve();
    },
    createOscillator: node,
    createGain: node,
  };
  const events = new EventTarget();
  const player = createWebAudioPlayer({
    events,
    createContext: () => context as unknown as AudioContext,
  });
  const press = async () => {
    gesture = true;
    events.dispatchEvent(new Event("keydown"));
    gesture = false;
    await new Promise((settle) => setTimeout(settle));
  };
  return { player, context, press, started };
}

describe("web audio chimes", () => {
  it("drops a chime before the first press, rather than playing it on the press", async () => {
    const { player, press, started } = fakeWebKit();
    expect(player.play(CHIMES.ask)).toBe(false);
    await press();
    expect(started).toEqual([]);
    expect(player.play(CHIMES.news)).toBe(true);
    expect(started).toHaveLength(1);
  });

  it("the first press wakes the audio, and later presses are left alone", async () => {
    const { player, context, press, started } = fakeWebKit();
    await press();
    await press();
    expect(context.resumes).toBe(1);
    expect(player.play(CHIMES.news)).toBe(true);
    expect(started).toHaveLength(1);
  });
});
