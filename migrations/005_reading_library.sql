-- Lexique 3 word forms → base word (the most frequent lemma of an ambiguous form), and each lemma's
-- book + film frequency. Filled by npm run import:readings.
create table word_forms (
  form text primary key,
  lemma text not null
);

create table lemma_freq (
  lemma text primary key,
  freq real not null
);

-- Curated rows keep their (cefr_level, title) key; imported and tutor-written ones are keyed by (source, source_id).
alter table readings
  drop constraint readings_cefr_level_title_key,
  drop constraint if exists readings_source_check,
  add constraint readings_source_check
    check (source in ('curated', 'storybooks', 'storyweaver', 'vikidia', 'wikisource', 'llm')),
  add column source_id text,
  add column source_url text,
  add column credits text,
  add column licence text,
  add column licence_url text,
  add column source_level text,
  add column audio_url text,
  add column adapted_from int references readings (id) on delete set null,
  add column target_band text,
  add column lemmas text[],
  add column word_count int,
  add column genre text,
  add column sentences_en jsonb not null default '{}';

create unique index readings_curated_key on readings (cefr_level, title) where source = 'curated';
create unique index readings_source_key on readings (source, source_id) where source <> 'curated';

create table reading_lookups (
  id serial primary key,
  reading_id int not null references readings (id) on delete cascade,
  sentence_index int not null,
  sentence_fr text not null,
  text text not null,
  lemma text,
  meaning_en text,
  note_en text,
  pos text,
  gender text,
  dictionary_en text[] not null default '{}',
  looked_up_at timestamptz not null default now(),
  recap_result text check (recap_result in ('knew', 'didnt')),
  added_item_id int references items (id) on delete set null,
  unique (reading_id, sentence_index, text)
);

-- Every question in both languages, so any band's mix of English and French is served without asking again.
create table reading_questions (
  id serial primary key,
  reading_id int not null references readings (id) on delete cascade,
  position int not null,
  question_en text not null,
  options_en text[] not null,
  question_fr text not null,
  options_fr text[] not null,
  answer int not null check (answer between 0 and 3),
  evidence_sentence int not null,
  unique (reading_id, position)
);

create table reading_attempts (
  id serial primary key,
  reading_id int not null references readings (id) on delete cascade,
  band text not null,
  finished_at timestamptz not null default now(),
  correct_en int not null default 0,
  total_en int not null default 0,
  correct_fr int not null default 0,
  total_fr int not null default 0
);

-- Set when a reading recap moves an item forward; queued items are introduced first.
alter table items add column queued_at timestamptz;
