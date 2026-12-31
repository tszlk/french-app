-- Lexique 3 noun and adjective forms → gender: 'm', 'f', or 'mf' when the word is either. top: this is
-- the form's most frequent part of speech (ferme is a verb more often than a noun). Filled on start-up
-- from data/Lexique383.tsv (server/genders.js).
create table word_genders (
  form text not null,
  pos text not null check (pos in ('noun', 'adj')),
  gender text not null check (gender in ('m', 'f', 'mf')),
  top boolean not null,
  primary key (form, pos)
);
