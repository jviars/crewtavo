-- The web pages an answer used (Phase 2), and whether a chat searches the web at all.
-- sources: [{url, title, host}] in the order they were first cited, written by the server alone
-- (the row's policies already keep people to reading). web: the chat's "Web on" pill, on to start.
alter table public.assistant_messages add column sources json not null default '[]'::json;
alter table public.assistant_chats add column web boolean not null default true;

comment on column public.assistant_messages.sources is 'The web pages the answer says it used: [{url, title, host}], in the order first cited.';
comment on column public.assistant_chats.web is 'The chat may search the web and read pages (its Web pill).';
