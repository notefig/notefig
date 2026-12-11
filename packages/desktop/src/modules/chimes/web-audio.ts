/** Chimes played as sine tones through Web Audio: no sound file to ship. */
import type { Chime } from "./chimes";

export function webAudioPlayer(deps: {
  /** Where the user's presses and keys land: the window. */
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  createContext: () => AudioContext;
}) {
  // The release build's WKWebView holds a context silent ("suspended") until
  // the page has had a press or a key, whatever wry's `autoplay` says, and a
  // resume() from a notification (no gesture) is refused. So the context is
  // made and woken by the first press or key, and woken again by a later one
  // if the system suspended it (sleep, an output device change).
  let context: AudioContext | null = null;
  const open = () => (context ??= deps.createContext());
  const wake = () => {
    const audio = open();
    if (audio.state !== "running") void audio.resume().catch(() => {});
  };
  const options = { capture: true, passive: true } as const;
  deps.events.addEventListener("pointerdown", wake, options);
  deps.events.addEventListener("keydown", wake, options);

  return {
    async play(chime: Chime) {
      const audio = open();
      if (audio.state !== "running") await audio.resume().catch(() => {});
      // Notes scheduled on a stopped clock would all sound at once whenever
      // it next runs, long after the news: no chime is better than a late one.
      if (audio.state !== "running") {
        throw new Error(`audio is ${audio.state} (no press or key yet)`);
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
    },
    dispose() {
      deps.events.removeEventListener("pointerdown", wake, options);
      deps.events.removeEventListener("keydown", wake, options);
      void context?.close();
    },
  };
}
