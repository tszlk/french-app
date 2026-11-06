-- Native recording of example_fr. Kept apart from audio_url, which play() uses for the item's own fr,
-- so a word's 🔊 never plays a whole example sentence.
alter table items add column example_audio_url text;
