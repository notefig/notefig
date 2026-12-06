/** Chimes played as sine tones through Web Audio: no sound file to ship. */
import type { Chime } from "./chimes";

export function webAudioPlayer() {
  let context: AudioContext | null = null;
  const open = () => (context ??= new AudioContext());
  // WebKit holds a context silent until the user has pressed or typed in
  // the page; waking it on the first one lets a later chime sound, even
  // with the window in the background.
  const unlisten = () => {
    window.removeEventListener("pointerdown", wake);
    window.removeEventListener("keydown", wake);
  };
  const wake = () => {
    void open().resume();
    unlisten();
  };
  window.addEventListener("pointerdown", wake);
  window.addEventListener("keydown", wake);

  return {
    play(chime: Chime) {
      const audio = open();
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
      unlisten();
      void context?.close();
    },
  };
}
