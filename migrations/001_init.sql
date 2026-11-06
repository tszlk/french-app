create table items (
  id serial primary key,
  kind text not null check (kind in ('word', 'phrase', 'grammar_drill')),
  fr text not null,
  alt_fr text[] not null default '{}',
  en text[] not null,
  prompt text,
  lesson_slug text,
  cefr_level text not null,
  unit int,
  freq_rank int,
  pos text,
  gender text,
  example_fr text,
  example_en text,
  audio_url text,
  source text not null check (source in ('curated', 'lexique', 'tatoeba', 'llm', 'user')),
  tags text[] default '{}'
);
create unique index items_natural_key on items (fr, kind, cefr_level, coalesce(prompt, ''));
create index items_level_unit on items (cefr_level, unit);
create index items_lesson_slug on items (lesson_slug);

create table lessons (
  id serial primary key,
  slug text not null unique,
  cefr_level text not null,
  unit int,
  sort_order int not null default 0,
  title text not null,
  body_md text not null,
  seen_at timestamptz
);

create table minimal_pairs (
  id serial primary key,
  contrast text not null,
  cefr_level text not null,
  words jsonb not null,
  groups jsonb,
  unique (contrast, cefr_level)
);

create table readings (
  id serial primary key,
  cefr_level text not null,
  title text not null,
  body_fr text not null,
  body_en text,
  source text not null default 'curated',
  read_at timestamptz,
  unique (cefr_level, title)
);

-- FSRS columns mirror the ts-fsrs Card fields (snake_case).
create table cards (
  id serial primary key,
  item_id int not null references items (id) on delete cascade,
  direction text not null check (direction in ('recog', 'prod', 'drill')),
  due timestamptz not null default now(),
  stability double precision not null default 0,
  difficulty double precision not null default 0,
  scheduled_days int not null default 0,
  learning_steps int not null default 0,
  reps int not null default 0,
  lapses int not null default 0,
  state smallint not null default 0,
  last_review timestamptz,
  introduced_at timestamptz not null default now(),
  unique (item_id, direction)
);
create index cards_due on cards (due);
create index cards_introduced_at on cards (introduced_at);

create table review_log (
  id bigserial primary key,
  card_id int not null references cards (id) on delete cascade,
  ts timestamptz not null default now(),
  rating text check (rating in ('again', 'hard', 'good', 'easy')),
  answer_given text,
  correct boolean,
  error_type text check (error_type in ('gender', 'agreement', 'conjugation', 'word_order', 'vocab', 'spelling', 'accent', 'other')),
  hint_used boolean not null default false,
  ms_taken int,
  graded_by text not null check (graded_by in ('rule', 'llm', 'self'))
);
create index review_log_card_id on review_log (card_id);
create index review_log_ts on review_log (ts);

create table pair_log (
  id bigserial primary key,
  pair_id int not null references minimal_pairs (id) on delete cascade,
  ts timestamptz not null default now(),
  played text not null,
  chosen text not null,
  correct boolean not null,
  voice text
);
create index pair_log_ts on pair_log (ts);

create table chat_sessions (
  id serial primary key,
  scenario_id text not null,
  started_at timestamptz not null default now()
);

create table chat_messages (
  id bigserial primary key,
  session_id int not null references chat_sessions (id) on delete cascade,
  ts timestamptz not null default now(),
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  content_en text,
  correction jsonb
);
create index chat_messages_session_id on chat_messages (session_id);

create table feedback (
  id serial primary key,
  ts timestamptz not null default now(),
  screen text not null,
  context jsonb not null default '{}',
  text text not null
);

create table levels_state (
  cefr_level text primary key,
  mastered_pct real default 0,
  warned_70_at timestamptz,
  placement_passed_at timestamptz,
  completed_at timestamptz
);

create table settings (
  key text primary key,
  value jsonb
);
insert into settings (key, value) values
  ('new_per_day', '12'),
  ('retention', '0.9'),
  ('slow_rate', '0.75'),
  ('session_minutes', '25'),
  ('built_up_to', '"A2"'),
  ('phase', '1')
on conflict do nothing;

-- Days are local days in the timezone set per connection as app.tz (see server/db.js).
-- minutes = review time (each review capped at 60 s) + 3 s per minimal-pair trial.
-- new = items introduced that day (recog and drill cards; prod cards are their twins).
create view daily_stats as
with r as (
  select (ts at time zone current_setting('app.tz'))::date as date,
         count(*)::int as reviews,
         sum(least(coalesce(ms_taken, 0), 60000)) as ms,
         avg(case when correct then 1.0 when not correct then 0.0 end) as accuracy
    from review_log
   group by 1
), p as (
  select (ts at time zone current_setting('app.tz'))::date as date,
         count(*)::int as trials
    from pair_log
   group by 1
), n as (
  select (introduced_at at time zone current_setting('app.tz'))::date as date,
         count(*)::int as new_items
    from cards
   where direction in ('recog', 'drill')
   group by 1
), d as (
  select date from r union select date from p union select date from n
)
select d.date,
       round((coalesce(r.ms, 0) + coalesce(p.trials, 0) * 3000) / 60000.0, 1)::float8 as minutes,
       coalesce(r.reviews, 0) as reviews,
       coalesce(n.new_items, 0) as new,
       r.accuracy::float8 as accuracy
  from d
  left join r using (date)
  left join p using (date)
  left join n using (date);
