import { describe, expect, it } from "vitest";
import { CHIMES } from "./chimes";
import { createWebAudioPlayer } from "./web-audio";

/** A context as WKWebView makes one: suspended, and a resume() outside a
 *  press or key waits until one wakes it. */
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
    createContext: () => {
      made++;
      return context as unknown as AudioContext;
    },
    afterPaint: (task) => {
      const timer = setTimeout(task);
      return () => clearTimeout(timer);
    },
  });
  const tick = () => new Promise((settle) => setTimeout(settle));
  /** A key; Escape is not a gesture. */
  const press = async (key = "a") => {
    gesture = key !== "Escape";
    events.dispatchEvent(new Event("keydown"));
    gesture = false;
    await tick();
  };
  return { player, context, press, started, tick, made: () => made };
}

describe("web audio chimes", () => {
  it("drops a chime before the first press, rather than playing it on the press", async () => {
    const { player, press, started, tick } = fakeWebKit();
    await tick();
    expect(player.play(CHIMES.ask)).toBe(false);
    await press();
    expect(started).toEqual([]);
    expect(player.play(CHIMES.news)).toBe(true);
    expect(started).toHaveLength(1);
  });

  it("is made after the first frame, so the first press only resumes it, once", async () => {
    const { context, press, tick, made } = fakeWebKit();
    await tick();
    expect(made()).toBe(1);
    await press();
    await press();
    expect(made()).toBe(1);
    expect(context.resumes).toBe(1);
  });

  it("disposed, it makes nothing and stops listening", async () => {
    const { player, context, press, made } = fakeWebKit();
    player.dispose();
    await press();
    expect(made()).toBe(0);
    expect(context.resumes).toBe(0);
  });

  it("a key that isn't a gesture leaves it listening for one that is", async () => {
    const { player, press } = fakeWebKit();
    await press("Escape");
    expect(player.play(CHIMES.news)).toBe(false);
    await press();
    expect(player.play(CHIMES.news)).toBe(true);
  });
});
