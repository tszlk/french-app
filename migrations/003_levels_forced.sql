-- Set by the dev-only POST /api/dev/force-level: while true, computeMastery leaves the
-- row's mastered_pct and completed_at alone. Cleared by force-level {level, clear: true}.
alter table levels_state add column forced boolean not null default false;
