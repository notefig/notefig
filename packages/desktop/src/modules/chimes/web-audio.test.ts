import { expect, it } from "vitest";
import { CHIMES } from "./chimes";
import { webAudioPlayer } from "./web-audio";

/** A context as WKWebView makes one: suspended until resumed in a gesture. */
function fakeWebKit() {
  let gesture = false;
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
    resume: async () => {
      context.resumes++;
      if (gesture) context.state = "running";
    },
    createOscillator: node,
    createGain: node,
  };
  const events = new EventTarget();
  const player = webAudioPlayer({
    events,
    createContext: () => context as unknown as AudioContext,
  });
  const press = async () => {
    gesture = true;
    events.dispatchEvent(new Event("keydown"));
    gesture = false;
    await Promise.resolve();
  };
  return { player, context, press, started };
}

it("plays nothing before a press, rather than a late chime", async () => {
  const { player, started } = fakeWebKit();
  await expect(player.play(CHIMES.ask)).rejects.toThrow("suspended");
  expect(started).toEqual([]);
});

it("the first press wakes the audio, and later presses are left alone", async () => {
  const { player, context, press, started } = fakeWebKit();
  await press();
  await press();
  expect(context.resumes).toBe(1);
  await player.play(CHIMES.news);
  expect(started).toHaveLength(1);
});
