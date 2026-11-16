-- A lesson's textbook exercises; their items stay items rows (kind 'grammar_drill') linked by exercise_id.
create table exercises (
  id serial primary key,
  lesson_slug text not null references lessons (slug) on delete cascade,
  position int not null,
  type text not null check (type in ('fill','choice','conjugate','transform','fix','order','translate')),
  level smallint not null check (level between 1 and 3),
  instruction text not null,
  unique (lesson_slug, position)
);

create table exercise_attempts (
  id serial primary key,
  exercise_id int not null references exercises (id) on delete cascade,
  ts timestamptz not null default now(),
  score int,            -- null until every self-marked item is marked
  total int not null,
  correct int not null default 0,          -- items marked right so far
  pending int[] not null default '{}'      -- item ids still awaiting a self mark
);
create index exercise_attempts_exercise_id on exercise_attempts (exercise_id);

alter table items
  add column exercise_id int references exercises (id) on delete set null,
  add column options text[],
  add column note text;

-- Cards created by an exercise Check don't count towards new_per_day.
alter table cards add column from_exercise boolean not null default false;
