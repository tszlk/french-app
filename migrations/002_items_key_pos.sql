-- Homographs with different parts of speech (la det / la pron) are separate items,
-- so pos joins the natural key the seed upserts on.
drop index items_natural_key;
create unique index items_natural_key on items (fr, kind, cefr_level, coalesce(pos, ''), coalesce(prompt, ''));
