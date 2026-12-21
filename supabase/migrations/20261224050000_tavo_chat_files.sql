-- The files Tavo made in a Team chat reply (a spreadsheet, Word document or PDF), kept with its
-- words so they're read under the same rule: the person who asked, and those who see all they can
-- (chat_tavo_words_read). What each is, never where it's stored: the server reads that from the
-- reply's own answer when someone with the right to its words downloads one (routes/chatTavo.ts).
alter table public.chat_tavo_words
  add column files jsonb not null default '[]'::jsonb
  constraint chat_tavo_words_files_check check (
    jsonb_typeof(files) = 'array'
    and jsonb_array_length(files) <= 6
    and octet_length(files::text) <= 16000
  );
