/** Chimes played as sine tones through Web Audio: no sound file to ship. */
import type { Chime } from "./chimes";

export function createWebAudioPlayer(deps: {
  /** Where the user's presses and keys land: the window. */
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  createContext: () => AudioContext;
  /** Runs `run` once the frame a press paints is out. */
  afterPaint: (run: () => void) => void;
}) {
  // The release build's WKWebView holds a context silent ("suspended") until
  // the page has had a press or a key, whatever wry's `autoplay` says: a
  // resume() from a notification (no gesture) waits for one. So the context
  // is made and woken by the first press or key, and then left running, as
  // a chime may come at any moment; once woken in a gesture, WebKit lets it
  // resume without one (`play`, after a system suspend).
  let context: AudioContext | null = null;
  const open = () => (context ??= deps.createContext());
  const options = { capture: true, passive: true } as const;
  const unlisten = () => {
    deps.events.removeEventListener("pointerdown", wake, options);
    deps.events.removeEventListener("keydown", wake, options);
  };
  // After the press's frame, not in it: the first context in a process
  // takes ~100 ms to make (Chromium). A press still counts as a gesture for
  // a few seconds after it (transient activation).
  const wake = () =>
    deps.afterPaint(() => {
      const audio = open();
      void audio.resume().then(
        () => audio.state === "running" && unlisten(),
        () => {},
      );
    });
  deps.events.addEventListener("pointerdown", wake, options);
  deps.events.addEventListener("keydown", wake, options);

  return {
    play(chime: Chime): boolean {
      const audio = open();
      // Notes scheduled on a stopped clock, or after a resume() that waits
      // for a press, would sound long after the news: this one is dropped.
      if (audio.state !== "running") {
        void audio.resume().catch(() => {});
        return false;
      }
      const start = audio.currentTime + 0.01;
      for (const note of chime.notes) {
        const at = start + note.at / 1000;
        const peak = at + chime.attack / 1000;
        const end = peak + chime.decay / 1000;
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        oscillator.frequency.value = note.hz;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(chime.volume, peak);
        gain.gain.exponentialRampToValueAtTime(0.0001, end);
        oscillator.connect(gain).connect(audio.destination);
        oscillator.start(at);
        oscillator.stop(end);
      }
      return true;
    },
    dispose() {
      unlisten();
      void context?.close();
    },
  };
}
