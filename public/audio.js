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

function voiceAt(voiceIndex) {
  const voices = frenchVoices();
  return voices.length ? voices[voiceIndex % voices.length] : null;
}

// The name of the voice `speak` uses for this index (null when no French voice is installed).
export function voiceName(voiceIndex) {
  return voiceAt(voiceIndex)?.name ?? null;
}

export function stopAudio() {
  synth?.cancel();
  const stopped = recording;
  recording = null;
  if (stopped) {
    stopped.audio.pause();
    stopped.settle('stopped');
  }
}

// Plays an audio file; resolves with 'ended', 'error' or 'stopped' (by stopAudio or other audio).
function playFile(url, rate) {
  stopAudio();
  const audio = new Audio(url);
  audio.playbackRate = rate;
  return new Promise((resolve) => {
    const entry = { audio, settle: resolve };
    recording = entry;
    const finish = (how) => {
      if (recording === entry) recording = null;
      resolve(how);
    };
    audio.onended = () => finish('ended');
    audio.onerror = () => finish('error');
    audio.play().catch(() => finish('error'));
  });
}

// A learner's own recording (an object URL).
export function playRecording(url) {
  return playFile(url, 1);
}

// Resolves with the voice name once speech ends (null when no voice could speak).
export function speak(text, { slow = false, voiceIndex } = {}) {
  stopAudio();
  if (!synth || !text) return Promise.resolve({ voice: null });
  const voice = voiceAt(voiceIndex ?? nextVoiceIndex());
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
// Resolves once playback ends or is stopped.
export async function play(item, { slow = false, voiceIndex } = {}) {
  const text = item.fr ?? item.prompt;
  if (!item.audioUrl) return speak(text, { slow, voiceIndex });
  const how = await playFile(item.audioUrl, slow ? slowRate : 1);
  return how === 'error' ? speak(text, { slow, voiceIndex }) : { voice: 'recording' };
}

// What to `play` for an item's example sentence: its own native recording when there is one
// (exampleAudioUrl, never the word's audioUrl), otherwise speech.
export function exampleSource(item) {
  return { fr: item.exampleFr, audioUrl: item.exampleAudioUrl ?? null };
}

export function playExample(item, options) {
  return play(exampleSource(item), options);
}
