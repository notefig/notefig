/** Chimes played as sine tones through Web Audio: no sound file to ship. */
import type { Chime } from "./chimes";

export function webAudioPlayer() {
  // Made on the first chime, not before: an app that never chimes holds
  // no audio. Tauri's webview lets it sound without a press first (wry's
  // `autoplay`, on by default); one the webview suspended is woken.
  let context: AudioContext | null = null;

  return {
    play(chime: Chime) {
      const audio = (context ??= new AudioContext());
      if (audio.state === "suspended") void audio.resume();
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
      void context?.close();
    },
  };
}
