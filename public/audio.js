import { pickFrenchVoices } from './lib/voices.js';

const PREFERRED_KEY = 'carnet.preferredVoices';
const synth = globalThis.speechSynthesis ?? null;

let slowRate = 0.75;
let rotation = 0;
let recording = null;

export function configureAudio({ slowRate: rate } = {}) {
  if (typeof rate === 'number' && rate > 0) slowRate = rate;
}

export function preferredVoices() {
  try {
    const names = JSON.parse(localStorage.getItem(PREFERRED_KEY));
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

export function setPreferredVoices(names) {
  localStorage.setItem(PREFERRED_KEY, JSON.stringify(names));
}

export function frenchVoices() {
  return synth ? pickFrenchVoices(synth.getVoices(), preferredVoices()) : [];
}

export function hasFrenchVoice() {
  return frenchVoices().length > 0;
}

// Browsers load voices asynchronously; resolves once they are listed (or after 2 s).
export const voicesReady = new Promise((resolve) => {
  if (!synth || synth.getVoices().length > 0) return resolve();
  synth.addEventListener('voiceschanged', () => resolve(), { once: true });
  setTimeout(resolve, 2000);
});

// One index per item, so replays of an item keep its voice while items rotate voices.
export function nextVoiceIndex() {
  return rotation++;
}

export function stopAudio() {
  synth?.cancel();
  recording?.pause();
  recording = null;
}

// Resolves with the voice name once speech ends (null when no voice could speak).
export function speak(text, { slow = false, voiceIndex } = {}) {
  stopAudio();
  if (!synth || !text) return Promise.resolve({ voice: null });
  const voices = frenchVoices();
  const voice = voices.length ? voices[(voiceIndex ?? nextVoiceIndex()) % voices.length] : null;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = voice?.lang ?? 'fr-FR';
  if (voice) utterance.voice = voice;
  utterance.rate = slow ? slowRate : 1;
  return new Promise((resolve) => {
    const done = () => resolve({ voice: voice?.name ?? null });
    utterance.onend = done;
    utterance.onerror = done;
    synth.speak(utterance);
  });
}

// `item` has `fr` (or a French `prompt`) and maybe `audioUrl`, a native recording that wins over speech.
export function play(item, { slow = false, voiceIndex } = {}) {
  const text = item.fr ?? item.prompt;
  if (!item.audioUrl) return speak(text, { slow, voiceIndex });
  stopAudio();
  const audio = new Audio(item.audioUrl);
  audio.playbackRate = slow ? slowRate : 1;
  recording = audio;
  return new Promise((resolve) => {
    let fellBack = false;
    const fallBack = () => {
      if (fellBack) return;
      fellBack = true;
      resolve(speak(text, { slow, voiceIndex }));
    };
    audio.onended = () => resolve({ voice: 'recording' });
    audio.onerror = fallBack;
    audio.play().catch(fallBack);
  });
}
