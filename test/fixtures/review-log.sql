-- Learner history over three local (Asia/Hong_Kong) days: 2026-11-04, 2026-11-05 and 2026-11-06.
-- The only activity on 2026-11-06 is at 00:30 HKT (2026-11-05 16:30 UTC), so grouping by UTC
-- would find two days, not three.
-- A self-graded answer logs two rows (the attempt with rating null, then the rating), and a
-- wrong first attempt logs a row with rating null before the final one.

insert into lessons (slug, cefr_level, unit, sort_order, title, body_md) values
  ('a1-01-etre', 'A1', 1, 1, 'Être — to be', '# Être'),
  ('a1-02-avoir', 'A1', 2, 2, 'Avoir — to have', '# Avoir');

insert into items (id, kind, fr, en, prompt, lesson_slug, cefr_level, unit, pos, gender, source) values
  (1, 'word', 'le chat', '{cat}', null, null, 'A1', 1, 'noun', 'm', 'curated'),
  (2, 'phrase', 'ma maison est rouge', '{my house is red}', null, null, 'A1', 1, null, null, 'curated'),
  (3, 'word', 'rouge', '{red}', null, null, 'A1', 1, 'adj', null, 'curated'),
  (4, 'grammar_drill', 'je suis', '{I am}', 'être, je', 'a1-01-etre', 'A1', 1, null, null, 'curated'),
  (5, 'grammar_drill', 'tu es', '{you are}', 'être, tu', 'a1-01-etre', 'A1', 1, null, null, 'curated'),
  (6, 'grammar_drill', 'j''ai', '{I have}', 'avoir, je', 'a1-02-avoir', 'A1', 2, null, null, 'curated');

-- Card 2 (le chat, production) is the leech: 5 lapses.
insert into cards (id, item_id, direction, stability, reps, lapses, state, introduced_at) values
  (1, 1, 'recog', 30, 4, 0, 2, '2026-11-01 09:00:00+08'),
  (2, 1, 'prod', 1, 8, 5, 3, '2026-11-01 09:00:00+08'),
  (3, 2, 'recog', 4, 3, 1, 2, '2026-11-02 09:00:00+08'),
  (4, 2, 'prod', 3, 2, 0, 2, '2026-11-02 09:00:00+08'),
  (5, 3, 'recog', 2, 1, 0, 1, '2026-11-03 09:00:00+08'),
  (6, 4, 'drill', 5, 4, 2, 2, '2026-11-01 09:00:00+08'),
  (7, 5, 'drill', 2, 3, 1, 3, '2026-11-01 09:00:00+08'),
  (8, 6, 'drill', 6, 5, 0, 2, '2026-11-02 09:00:00+08');

insert into review_log (card_id, ts, rating, answer_given, correct, error_type, hint_used, ms_taken, graded_by) values
  -- 2026-11-04: 6 rows, 5 rated; 90 s capped to 60 s.
  (1, '2026-11-04 09:00:00+08', 'good', 'cat', true, null, false, 5000, 'rule'),
  (2, '2026-11-04 09:01:00+08', null, 'la chat', false, 'gender', false, 8000, 'rule'),
  (2, '2026-11-04 09:01:30+08', 'again', 'la chat', false, 'gender', true, 7000, 'rule'),
  (3, '2026-11-04 09:02:00+08', 'good', 'my house is red', true, null, false, 4000, 'rule'),
  (6, '2026-11-04 09:03:00+08', 'good', 'je suis', true, null, false, 90000, 'rule'),
  (7, '2026-11-04 09:04:00+08', 'again', 'tu est', false, 'conjugation', true, 6000, 'rule'),
  -- 2026-11-05: 8 rows, 6 rated; card 4 is a self-graded answer (attempt row + rating row).
  (1, '2026-11-05 19:00:00+08', 'good', 'cat', true, null, false, 5000, 'rule'),
  (2, '2026-11-05 19:01:00+08', null, 'la chat', false, 'gender', false, 6000, 'rule'),
  (2, '2026-11-05 19:01:30+08', 'again', 'la chat', false, 'gender', true, 6000, 'rule'),
  (4, '2026-11-05 19:02:00+08', null, 'Ma maison, elle est rouge', null, null, false, 12000, 'self'),
  (4, '2026-11-05 19:02:20+08', 'good', 'Ma maison, elle est rouge', true, null, false, 3000, 'self'),
  (6, '2026-11-05 19:03:00+08', 'good', 'je suis', true, null, false, 5000, 'rule'),
  (7, '2026-11-05 19:04:00+08', 'good', 'tu es', true, null, false, 5000, 'rule'),
  (8, '2026-11-05 19:05:00+08', 'good', 'j''ai', true, null, false, 4000, 'rule'),
  -- 2026-11-06, just after local midnight: 3 rated rows.
  (3, '2026-11-06 00:30:00+08', 'again', 'my home is red', false, 'gender', false, 7000, 'rule'),
  (5, '2026-11-06 00:31:00+08', 'good', 'red', true, null, false, 3000, 'rule'),
  (7, '2026-11-06 00:32:00+08', 'again', 'tu est', false, 'conjugation', true, 6000, 'rule');

-- Bulk rated reviews early on 2026-11-04 with no timing recorded (minutes unchanged), so
-- recognition and production both reach 20 rated reviews: recognition 19/20, production 14/20.
insert into review_log (card_id, ts, rating, answer_given, correct, error_type, hint_used, ms_taken, graded_by)
select 5, timestamptz '2026-11-04 08:00:00+08' + i * interval '1 minute', 'good', 'red', true, null, false, null, 'rule'
  from generate_series(1, 15) as i;
insert into review_log (card_id, ts, rating, answer_given, correct, error_type, hint_used, ms_taken, graded_by)
select 4, timestamptz '2026-11-04 08:20:00+08' + i * interval '1 minute',
       case when i <= 13 then 'good' else 'again' end, 'Ma maison est rouge', i <= 13, null, false, null, 'rule'
  from generate_series(1, 17) as i;

insert into minimal_pairs (id, contrast, cefr_level, words, groups) values
  (1, 'u/ou', 'A1', '[{"fr":"tu","en":"you"},{"fr":"tout","en":"all"}]', '[[0,1]]'),
  (2, 'é/è', 'A1', '[{"fr":"thé","en":"tea"},{"fr":"tais","en":"(you) are quiet"}]', '[[0,1]]');

-- u/ou: 2 of 5 correct (40%); é/è: 4 of 5 (80%). Denise 4/5, Henri 2/5.
insert into pair_log (pair_id, ts, played, chosen, correct, voice) values
  (1, '2026-11-04 09:15:00+08', 'tu', 'tu', true, 'fr-FR-DeniseNeural'),
  (1, '2026-11-04 09:15:10+08', 'tout', 'tout', true, 'fr-FR-DeniseNeural'),
  (1, '2026-11-04 09:15:20+08', 'tu', 'tout', false, 'fr-FR-DeniseNeural'),
  (2, '2026-11-04 09:15:30+08', 'thé', 'thé', true, 'fr-FR-DeniseNeural'),
  (2, '2026-11-04 09:15:40+08', 'tais', 'tais', true, 'fr-FR-DeniseNeural'),
  (1, '2026-11-05 19:20:00+08', 'tout', 'tu', false, 'fr-FR-HenriNeural'),
  (1, '2026-11-05 19:20:10+08', 'tu', 'tout', false, 'fr-FR-HenriNeural'),
  (2, '2026-11-05 19:20:20+08', 'thé', 'thé', true, 'fr-FR-HenriNeural'),
  (2, '2026-11-05 19:20:30+08', 'tais', 'thé', false, 'fr-FR-HenriNeural'),
  (2, '2026-11-05 19:20:40+08', 'thé', 'thé', true, 'fr-FR-HenriNeural');

insert into chat_sessions (id, scenario_id, started_at) values (1, 'cafe', '2026-11-05 20:00:00+08');

-- 4 user turns, 1 without an error; 2 gender corrections and 1 conjugation.
insert into chat_messages (session_id, ts, role, content, content_en, correction) values
  (1, '2026-11-05 20:00:00+08', 'user', 'Je voudrais un baguette.', null,
   '{"has_error":true,"corrected":"Je voudrais une baguette.","error_type":"gender","explanation_en":"Baguette is feminine."}'),
  (1, '2026-11-05 20:00:05+08', 'assistant', 'Bien sûr !', 'Of course!', null),
  (1, '2026-11-05 20:01:00+08', 'user', 'Merci beaucoup.', null,
   '{"has_error":false,"corrected":null,"error_type":null,"explanation_en":null}'),
  (1, '2026-11-05 20:01:05+08', 'assistant', 'Autre chose ?', 'Anything else?', null),
  (1, '2026-11-05 20:02:00+08', 'user', 'Le table est libre ?', null,
   '{"has_error":true,"corrected":"La table est libre ?","error_type":"gender","explanation_en":"Table is feminine."}'),
  (1, '2026-11-05 20:02:05+08', 'assistant', 'Oui, asseyez-vous.', 'Yes, sit down.', null),
  (1, '2026-11-05 20:03:00+08', 'user', 'Nous avons allé au café hier.', null,
   '{"has_error":true,"corrected":"Nous sommes allés au café hier.","error_type":"conjugation","explanation_en":"Aller takes être."}'),
  (1, '2026-11-05 20:03:05+08', 'assistant', 'Ah, très bien !', 'Ah, very good!', null);

insert into feedback (ts, screen, context, text) values
  ('2026-11-04 09:20:00+08', 'review', '{"cardId":2}', 'Prod cards for nouns should show the gender after a miss.'),
  ('2026-11-05 19:25:00+08', 'pairs', '{}', 'Henri''s voice is hard to hear on u/ou.');
