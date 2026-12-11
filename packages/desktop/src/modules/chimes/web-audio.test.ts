import { describe, expect, it } from "vitest";
import { CHIMES } from "./chimes";
import { createWebAudioPlayer } from "./web-audio";

/** A context as WKWebView makes one: suspended, and a resume() outside a
 *  press or key (or the few seconds after one) waits until one wakes it. */
function fakeWebKit() {
  let gesture = false;
  let made = 0;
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
    createContext: () => (made++, context as unknown as AudioContext),
    afterPaint: (run) => setTimeout(run),
  });
  const press = async () => {
    gesture = true;
    events.dispatchEvent(new Event("keydown"));
    // Nothing is made in the press itself, only after its frame.
    const madeInPress = made;
    await new Promise((settle) => setTimeout(settle));
    gesture = false;
    return madeInPress;
  };
  return { player, context, press, started, made: () => made };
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
    const { player, context, press, started, made } = fakeWebKit();
    expect(await press()).toBe(0);
    expect(made()).toBe(1);
    await press();
    expect(context.resumes).toBe(1);
    expect(player.play(CHIMES.news)).toBe(true);
    expect(started).toHaveLength(1);
  });
});
