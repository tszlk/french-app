import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exampleSource } from '../public/audio.js';

test('exampleSource plays the example’s own recording, never the word’s', () => {
  assert.deepEqual(
    exampleSource({ fr: 'chat', audioUrl: '/chat.mp3', exampleFr: 'Le chat dort.', exampleAudioUrl: '/ex.mp3' }),
    { fr: 'Le chat dort.', audioUrl: '/ex.mp3' },
  );
  assert.deepEqual(
    exampleSource({ fr: 'chat', audioUrl: '/chat.mp3', exampleFr: 'Le chat dort.' }),
    { fr: 'Le chat dort.', audioUrl: null },
    'without a recording the example is spoken',
  );
});
