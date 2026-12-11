/** Chimes played as sine tones through Web Audio: no sound file to ship. */
import type { Chime } from "./chimes";

export function createWebAudioPlayer(deps: {
  /** Where the user's presses and keys land: the window. */
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  createContext: () => AudioContext;
  /** Runs a task once the frame being made now has painted; returns the
   *  cancel (utils/after-paint). */
  afterPaint: (task: () => void) => () => void;
}) {
  // The release build's WKWebView holds a context silent ("suspended") until
  // the page has had a press or a key, whatever wry's `autoplay` says: a
  // resume() from a notification (no gesture) waits for one. So the first
  // press or key resumes it, and then it is left running, as a chime may come
  // at any moment; once woken in a gesture, WebKit lets it resume without one
  // (`play`, after a system suspend). It is made after boot's first frame
  // (a press before that makes it), not in the press: the first context in a
  // process takes ~100 ms to make in Chromium (WebView2, the perf SLOs), 1 ms
  // in WebKit, whose first resume() takes 14 ms instead. Made outside a
  // gesture, it starts suspended.
  let context: AudioContext | null = null;
  const open = () => (context ??= deps.createContext());
  const cancelOpen = deps.afterPaint(open);
  const options = { capture: true, passive: true } as const;
  const unlisten = () => {
    deps.events.removeEventListener("pointerdown", wake, options);
    deps.events.removeEventListener("keydown", wake, options);
  };
  function wake() {
    const audio = open();
    void audio.resume().then(
      () => audio.state === "running" && unlisten(),
      () => {},
    );
  }
  deps.events.addEventListener("pointerdown", wake, options);
  deps.events.addEventListener("keydown", wake, options);

  return {
    play(chime: Chime): boolean {
      const audio = context;
      // Notes scheduled on a stopped clock, or after a resume() that waits
      // for a press, would sound long after the news: this one is dropped.
      if (audio?.state !== "running") {
        void audio?.resume().catch(() => {});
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
      cancelOpen();
      unlisten();
      void context?.close();
    },
  };
}
