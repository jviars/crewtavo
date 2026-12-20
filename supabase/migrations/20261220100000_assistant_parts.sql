-- Each answer's neutral pieces (text, thinking, tool calls and their results) beside the
-- service-shaped transcript: the history every service reads, whichever one wrote it. Written
-- next to the transcript for a release while reading falls back to the transcript, so an answer
-- written before this carries on as it did. json, as the transcript is: the order of a piece's
-- fields is kept as it was written.
alter table public.assistant_messages add column parts json not null default '[]'::json;
