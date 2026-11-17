import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  exerciseHeading, placeTile, removeTile, reviewFrench, reviewOptionsLine, stars, tileAnswer, tiles, TYPE_LABELS,
} from '../public/lib/exercises.js';

describe('exercise headings', () => {
  test('stars shows one ★ per level', () => {
    assert.deepEqual([1, 2, 3].map(stars), ['★', '★★', '★★★']);
  });

  test('heading: Exercice {position} · {stars} · {label}', () => {
    assert.equal(exerciseHeading({ position: 3, level: 2, type: 'conjugate' }), 'Exercice 3 · ★★ · Conjugate');
    assert.equal(exerciseHeading({ position: 1, level: 1, type: 'fill' }), `Exercice 1 · ★ · ${TYPE_LABELS.fill}`);
  });
});

describe('order tiles', () => {
  test('placing tiles 2 then 0, then removing the first placed one, leaves [0]', () => {
    let state = tiles(['pas', 'ne', 'je', 'travaille']);
    assert.deepEqual(state, { tiles: ['pas', 'ne', 'je', 'travaille'], placed: [] });
    state = placeTile(state, 2);
    state = placeTile(state, 0);
    assert.deepEqual(state.placed, [2, 0]);
    state = removeTile(state, 0);
    assert.deepEqual(state.placed, [0]);
  });

  test('a placed tile cannot be placed twice; out-of-range tiles are ignored', () => {
    let state = placeTile(tiles(['a', 'b']), 1);
    assert.deepEqual(placeTile(state, 1).placed, [1]);
    assert.deepEqual(placeTile(state, 5).placed, [1]);
    assert.deepEqual(removeTile(state, 3).placed, [1]);
  });

  test('state is not mutated', () => {
    const start = tiles(['a', 'b']);
    placeTile(start, 0);
    assert.deepEqual(start.placed, []);
  });

  test('tileAnswer joins the placed tiles in placed order', () => {
    let state = tiles(['pas.', 'ne', 'Je', 'travaille']);
    for (const i of [2, 1, 3, 0]) state = placeTile(state, i);
    assert.equal(tileAnswer(state), 'Je ne travaille pas.');
    assert.equal(tileAnswer(tiles(['a'])), '');
  });

  test('duplicate words are separate tiles', () => {
    let state = tiles(['la', 'la', 'vois', 'je']);
    state = placeTile(placeTile(state, 0), 1);
    assert.equal(tileAnswer(state), 'la la');
  });
});

describe('reviewOptionsLine', () => {
  test('choice cards show their options in brackets', () => {
    assert.equal(reviewOptionsLine({ direction: 'drill', exerciseType: 'choice', options: ['un', 'de', 'du'] }), '(un / de / du)');
  });

  test('other cards show nothing: order prompts are already the tiles', () => {
    assert.equal(reviewOptionsLine({ direction: 'drill', exerciseType: 'order', options: ['pas', 'ne', 'je'] }), null);
    assert.equal(reviewOptionsLine({ direction: 'drill', exerciseType: 'fill', options: null }), null);
    assert.equal(reviewOptionsLine({ direction: 'recog', exerciseType: null, options: null }), null);
    assert.equal(reviewOptionsLine({ direction: 'drill', exerciseType: 'choice', options: null }), null);
  });
});

describe('reviewFrench', () => {
  const conjugate = { direction: 'drill', exerciseType: 'conjugate', prompt: 'Le professeur (être) ___ dans la classe.', audioUrl: null };

  test('a conjugate card speaks its sentence without the cue in brackets, wherever it is', () => {
    assert.deepEqual(reviewFrench(conjugate, 'est'), { fr: 'Le professeur est dans la classe.', audioUrl: null });
    const twoCues = { ...conjugate, prompt: 'Je (finir) ___ mon travail (present).' };
    assert.deepEqual(reviewFrench(twoCues, 'finis'), { fr: 'Je finis mon travail.', audioUrl: null });
    const end = { ...conjugate, prompt: 'Il ___ une pomme. (manger)' };
    assert.equal(reviewFrench(end, 'mange').fr, 'Il mange une pomme.');
  });

  test('nothing to say for a drill or production card until the answer is known', () => {
    assert.equal(reviewFrench(conjugate, null), null);
    assert.equal(reviewFrench({ direction: 'prod', prompt: 'cat', audioUrl: '/a.mp3' }, null), null);
  });

  test('recognition cards say the prompt; whole-answer drills and production cards say the answer', () => {
    assert.deepEqual(reviewFrench({ direction: 'recog', prompt: 'chat', audioUrl: '/a.mp3' }, null), { fr: 'chat', audioUrl: '/a.mp3' });
    assert.deepEqual(reviewFrench({ direction: 'prod', prompt: 'cat', audioUrl: '/a.mp3' }, 'chat'), { fr: 'chat', audioUrl: '/a.mp3' });
    const fix = { direction: 'drill', exerciseType: 'fix', prompt: 'Nous mangons une pizza.', audioUrl: null };
    assert.deepEqual(reviewFrench(fix, 'Nous mangeons une pizza.'), { fr: 'Nous mangeons une pizza.', audioUrl: null });
  });
});
