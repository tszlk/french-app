import { api } from '../api.js';
import { configureAudio, frenchVoices, preferredVoices, setPreferredVoices, speak, voicesReady } from '../audio.js';
import { el, toast } from '../lib/dom.js';
import { NO_VOICE } from './dashboard.js';

const FIELDS = [
  { key: 'new_per_day', label: 'New words per day', min: 0, max: 100, step: 1, help: 'Each new word adds two cards: recognition today, production from tomorrow.' },
  { key: 'session_minutes', label: 'Session length (minutes)', min: 5, max: 180, step: 1, help: 'When time is up, the session finishes the current card and moves on to ear training.' },
  { key: 'retention', label: 'Target retention', min: 0.7, max: 0.99, step: 0.01, help: 'Higher means more frequent reviews. 0.90 is a good balance.' },
  { key: 'slow_rate', label: 'Slow speech rate', min: 0.5, max: 1, step: 0.05, help: 'Speed of the “Slow” button (1 is normal).' },
];

const SAMPLE = 'Bonjour, je m’appelle Marie. Je suis contente de vous voir.';

function voicesSection() {
  const section = el('section', { class: 'panel' }, el('h2', { class: 'section-title' }, 'French voices'));
  const render = () => {
    const voices = frenchVoices();
    const preferred = preferredVoices();
    section.replaceChildren(section.firstChild);
    if (voices.length === 0) {
      section.append(el('p', { class: 'warn' }, el('span', { class: 'dot dot-warn' }), NO_VOICE),
        el('p', { class: 'muted small' }, 'Then restart the browser. The app still works without a voice, but you won’t hear the words.'));
      return;
    }
    section.append(
      el('p', { class: 'muted small' }, 'Cards rotate through these voices so your ear meets several speakers. Starred voices come first.'),
      el('ul', { class: 'voice-list' }, voices.map((v, i) => {
        const star = el('input', { type: 'checkbox', checked: preferred.includes(v.name), 'aria-label': `Prefer ${v.name}` });
        star.addEventListener('change', () => {
          const names = preferredVoices().filter((n) => n !== v.name);
          setPreferredVoices(star.checked ? [...names, v.name] : names);
          render();
        });
        return el('li', {},
          el('label', { class: 'voice-star' }, star, ' ★'),
          el('span', { class: 'voice-name' }, v.name),
          el('span', { class: 'muted small' }, `${v.lang}${v.localService ? '' : ' · online'}`),
          el('button', { type: 'button', class: 'btn-inline', onclick: () => speak(SAMPLE, { voiceIndex: i }) }, '▶ Try'));
      })));
  };
  render();
  return section;
}

export async function settingsView(root, { signal }) {
  const [settings] = await Promise.all([api.get('/settings'), voicesReady]);
  if (signal.aborted) return;

  // The LLM probe can take a few seconds; the rest of the page does not wait for it.
  const tutor = el('p', { class: 'muted' }, 'Checking the tutor…');
  api.get('/health').catch(() => ({ llm: false })).then(({ llm, llmModel }) => {
    tutor.className = '';
    tutor.replaceChildren(el('span', { class: `dot ${llm ? 'dot-on' : 'dot-off'}` }),
      llm
        ? `The tutor model is reachable${llmModel ? `: ${llmModel}` : ''}.`
        : 'No tutor model is reachable. Check LLM_BASE_URL and LLM_FALLBACK_BASE_URL in .env and that a model server is running.');
  });

  const inputs = Object.fromEntries(FIELDS.map((f) => [f.key, el('input', {
    type: 'number', id: `set-${f.key}`, min: String(f.min), max: String(f.max), step: String(f.step), value: String(settings[f.key]), required: true,
  })]));
  const save = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save settings');
  const form = el('form', { class: 'settings-form' },
    FIELDS.map((f) => el('div', { class: 'field' },
      el('label', { for: `set-${f.key}` }, f.label),
      inputs[f.key],
      el('p', { class: 'muted small' }, f.help))),
    el('div', { class: 'field' },
      el('span', { class: 'label' }, 'Built content'),
      el('p', {}, `Up to ${settings.built_up_to}, phase ${settings.phase}`)),
    el('div', { class: 'card-actions' },
      el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => speak(SAMPLE, { slow: true }) }, 'Try slow speech'),
      save));

  inputs.slow_rate.addEventListener('input', () => {
    const rate = Number(inputs.slow_rate.value);
    if (rate >= 0.5 && rate <= 1) configureAudio({ slowRate: rate });
  });
  // The rate above is a preview until saved.
  signal.addEventListener('abort', () => configureAudio({ slowRate: settings.slow_rate }), { once: true });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {};
    for (const f of FIELDS) {
      const value = Number(inputs[f.key].value);
      if (value !== settings[f.key]) patch[f.key] = value;
    }
    if (Object.keys(patch).length === 0) {
      toast('Nothing changed');
      return;
    }
    save.disabled = true;
    try {
      Object.assign(settings, await api.put('/settings', patch));
      configureAudio({ slowRate: settings.slow_rate });
      toast('Settings saved');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      save.disabled = false;
    }
  });

  root.replaceChildren(el('section', { class: 'page page-narrow' },
    el('h1', { class: 'page-title' }, 'Settings'),
    el('section', { class: 'panel' }, el('h2', { class: 'section-title' }, 'Study'), form),
    voicesSection(),
    el('section', { class: 'panel' },
      el('h2', { class: 'section-title' }, 'Tutor'),
      tutor)));
}
