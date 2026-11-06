import { hasFrenchVoice, nextVoiceIndex, playExample, playRecording, stopAudio } from '../audio.js';
import { childSignal, el, onKeys } from '../lib/dom.js';
import { isSpace, shouldHandleKey } from '../lib/keys.js';
import { NO_VOICE } from './dashboard.js';
import { setFeedbackContext } from './feedback.js';
import { kbd } from './review-card.js';

const MAX_RECORD_MS = 10_000;
const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition ?? null;
const canRecord = Boolean(globalThis.MediaRecorder && navigator.mediaDevices?.getUserMedia);

function micMessage(err) {
  if (err?.name === 'NotAllowedError') return 'Microphone access is blocked. Allow it in the browser’s site settings to record.';
  if (err?.name === 'NotFoundError') return 'No microphone found.';
  return `Could not start the microphone: ${err?.message ?? err}`;
}

const RECOGNITION_ERRORS = {
  'no-speech': 'Heard nothing — try again, a little louder.',
  'not-allowed': 'Microphone access is blocked, so the check cannot listen.',
  'service-not-allowed': 'This browser does not allow speech recognition here.',
  network: 'Speech recognition needs an internet connection in this browser.',
  'audio-capture': 'No microphone found.',
};

// One sentence to shadow: hear the model, record yourself (up to 10 s), compare.
// Resolves when the learner moves on; never resolves if `signal` aborts first.
export function shadowSentence(root, item, { signal, voiceIndex, position, last }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    let playing = 0;
    let micBusy = false;
    let recorder = null;
    let mine = null;
    let timers = [];
    let recognition = null;

    const modelBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => model() }, '▶ Model ', kbd('Space'));
    const recordBtn = el('button', { type: 'button', class: 'btn btn-quiet btn-record', onclick: () => toggleRecording(), disabled: !canRecord });
    const mineBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => compare(), disabled: true }, '▶ Mine, then model ', kbd('M'));
    const status = el('p', { class: 'shadow-status muted small', 'aria-live': 'polite' },
      canRecord ? '' : 'Recording needs a microphone and a browser that supports it.');
    const nextBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => finish() },
      last ? 'Finish shadowing ' : 'Next sentence ', kbd('Enter'));
    const heard = el('p', { class: 'shadow-heard', 'aria-live': 'polite', hidden: true });
    const checkBtn = Recognition
      ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => check() }, 'Check what I said')
      : null;
    setRecordLabel();

    root.replaceChildren(el('article', { class: 'sheet card card-shadow' },
      el('header', { class: 'card-head' },
        el('span', { class: 'eyebrow' }, `Shadowing${position ? ` · ${position}` : ''}`),
        el('span', { class: 'tag', lang: 'fr' }, item.fr)),
      el('p', { class: 'shadow-line', lang: 'fr' }, item.exampleFr),
      item.exampleEn ? el('p', { class: 'example-en' }, item.exampleEn) : null,
      el('p', { class: 'muted small' }, 'Listen to the model, then record yourself saying it the same way — rhythm and melody first.'),
      hasFrenchVoice() || item.exampleAudioUrl ? null : el('p', { class: 'warn small' }, NO_VOICE),
      el('div', { class: 'card-audio shadow-controls' }, modelBtn, recordBtn, mineBtn),
      status,
      checkBtn
        ? el('div', { class: 'shadow-check' },
          checkBtn,
          el('span', { class: 'muted small' }, 'rough check, not a pronunciation score'),
          heard)
        : null,
      el('div', { class: 'card-actions' }, nextBtn)));
    nextBtn.focus({ preventScroll: true });
    model();

    keys.signal.addEventListener('abort', cleanup, { once: true });
    onKeys(keys.signal, (e) => {
      if (!shouldHandleKey(e, { owned: [nextBtn] })) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.repeat) finish();
      } else if (isSpace(e)) {
        e.preventDefault();
        model();
      } else if (e.ctrlKey || e.repeat) {
        // leave the browser's own shortcuts alone
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        if (canRecord) toggleRecording();
      } else if ((e.key === 'm' || e.key === 'M') && mine) {
        e.preventDefault();
        compare();
      }
    });

    // The model sentence at normal speed, then slow.
    async function model() {
      const run = ++playing;
      await playExample(item, { voiceIndex });
      if (run !== playing || keys.signal.aborted) return;
      await playExample(item, { slow: true, voiceIndex });
    }

    // My recording, then the model again.
    async function compare() {
      if (!mine || recorder) return;
      const run = ++playing;
      const how = await playRecording(mine);
      if (run !== playing || how === 'stopped' || keys.signal.aborted) return;
      await playExample(item, { voiceIndex });
    }

    function silence() {
      playing++;
      stopAudio();
    }

    function setRecordLabel(secondsLeft) {
      if (recorder) recordBtn.replaceChildren(`■ Stop · ${secondsLeft ?? 10} s `, kbd('R'));
      else recordBtn.replaceChildren(mine ? '● Record again ' : '● Record ', kbd('R'));
      recordBtn.classList.toggle('is-recording', Boolean(recorder));
    }

    async function toggleRecording() {
      if (recorder) return recorder.stop();
      if (micBusy) return;
      micBusy = true;
      silence();
      recognition?.abort();
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        status.textContent = micMessage(err);
        return;
      } finally {
        micBusy = false;
      }
      if (keys.signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const chunks = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        clearTimers();
        recorder = null;
        if (keys.signal.aborted) return;
        if (mine) URL.revokeObjectURL(mine);
        mine = chunks.length ? URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'audio/webm' })) : null;
        mineBtn.disabled = !mine;
        status.textContent = mine ? 'Recorded. Your take, then the model:' : 'Nothing was recorded — try again.';
        setRecordLabel();
        if (mine) compare();
      };
      recorder = rec;
      const started = Date.now();
      const tick = () => setRecordLabel(Math.max(0, Math.ceil((MAX_RECORD_MS - (Date.now() - started)) / 1000)));
      timers = [setTimeout(() => rec.state === 'recording' && rec.stop(), MAX_RECORD_MS), setInterval(tick, 250)];
      rec.start();
      mineBtn.disabled = true;
      status.textContent = 'Recording… (stops by itself after 10 s)';
      tick();
    }

    function clearTimers() {
      for (const t of timers) clearTimeout(t);
      timers = [];
    }

    function check() {
      if (recognition) return recognition.stop();
      if (recorder || micBusy) return;
      silence();
      const r = new Recognition();
      r.lang = 'fr-FR';
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onresult = (e) => {
        const said = e.results[0]?.[0]?.transcript?.trim();
        heard.replaceChildren(el('span', { class: 'label' }, 'Heard'),
          said ? el('q', { lang: 'fr' }, said) : el('span', { class: 'muted' }, 'nothing recognisable'));
        heard.hidden = false;
      };
      r.onerror = (e) => {
        if (e.error === 'aborted') return;
        heard.replaceChildren(el('span', { class: 'muted' }, RECOGNITION_ERRORS[e.error] ?? `The check failed (${e.error}).`));
        heard.hidden = false;
      };
      r.onend = () => {
        if (recognition === r) recognition = null;
        checkBtn.replaceChildren('Check what I said');
      };
      try {
        r.start();
      } catch (err) {
        heard.replaceChildren(el('span', { class: 'muted' }, `The check could not start: ${err.message}`));
        heard.hidden = false;
        return;
      }
      recognition = r;
      checkBtn.replaceChildren('Listening… click to stop');
    }

    function cleanup() {
      silence();
      clearTimers();
      if (recorder?.state === 'recording') recorder.stop();
      recognition?.abort();
      if (mine) URL.revokeObjectURL(mine);
      mine = null;
    }

    function finish() {
      keys.abort();
      resolve();
    }
  });
}

// Session step: the day's three sentences.
export async function runShadow(ctx) {
  const items = ctx.session.shadow.filter((item) => item.exampleFr);
  for (const [i, item] of items.entries()) {
    if (ctx.signal.aborted) return;
    ctx.progress(`${i + 1} / ${items.length}`);
    setFeedbackContext({ screen: 'shadow', itemId: item.itemId });
    await shadowSentence(ctx.stage, item, {
      signal: ctx.signal, voiceIndex: nextVoiceIndex(), position: `${i + 1} of ${items.length}`, last: i === items.length - 1,
    });
  }
}
