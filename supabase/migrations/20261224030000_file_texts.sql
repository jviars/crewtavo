-- What the files in Drive and in Plans and files say, so Tavo can find a file by its words and read
-- it (the beta Assistant: apps/api/src/assistant-tools/storedFiles.ts). The server reads each stored
-- file once, in the background (apps/api/src/services/files/storedText.ts, the "file_texts" task),
-- or on the spot when Tavo opens one that hasn't been read yet, and keeps its words here. Nothing
-- outside Crewtavo reads them: Postgres full-text search, as the knowledge base and team chat use.
--
-- The words are readable under exactly the rules of their file: a row is seen only by someone who
-- can see its plan_files row (the office every file; crew leads and crews the current ones marked
-- for them; nobody what's in the Trash, by plan_files_live). Only the server writes them.
--
-- A stored file never changes (a different file is a new version, with a new row and path), so a
-- file is read again only when the path its words came from isn't its path any more, or when a read
-- that failed for a reason that may pass (Storage didn't answer) is due to be tried again.

create table public.file_texts (
  file_id uuid primary key,
  company_id uuid not null references public.companies (id) on delete cascade,
  -- The stored file the words were read from.
  path text not null,
  -- How it was read: words of its own (text, html), a document (pdf, doc, sheet), or no words to
  -- read (a photo, or a kind of file Crewtavo can't read).
  kind text not null check (kind in ('text', 'html', 'pdf', 'doc', 'sheet', 'photo', 'other')),
  text text not null default '' check (length(text) <= 120000),
  -- The file says more than is kept.
  cut boolean not null default false,
  search tsvector generated always as (to_tsvector('english'::regconfig, text)) stored,
  read_at timestamptz not null default now(),
  -- Why no words could be read, in a sentence; null when they were (or there are none to read).
  error text check (length(error) <= 500),
  tries smallint not null default 1 check (tries >= 1),
  -- When a read that failed for a reason that may pass is tried again; null: not again.
  retry_after timestamptz,
  -- The words of one of this company's files: never another company's.
  foreign key (company_id, file_id) references public.plan_files (company_id, id) on delete cascade
);
create index file_texts_search_idx on public.file_texts using gin (search);
create index file_texts_company_idx on public.file_texts (company_id);
create index file_texts_retry_idx on public.file_texts (retry_after) where retry_after is not null;

comment on table public.file_texts is 'The words of each Drive and Plans and files file, read by the server, for Tavo''s file search. Readable as its file is.';
comment on column public.file_texts.path is 'The stored file the words were read from: read again if the file''s path is no longer this.';
comment on column public.file_texts.kind is 'How it was read: text, html, pdf, doc, sheet; photo and other have no words to read.';
comment on column public.file_texts.cut is 'The file says more than is kept here.';
comment on column public.file_texts.retry_after is 'When a read that failed for a reason that may pass is tried again; null: not again.';

alter table public.file_texts enable row level security;
-- Whoever can see the file (plan_files' own policies, the Trash included) can read its words.
create policy file_texts_read on public.file_texts for select to authenticated
  using (exists (select 1 from public.plan_files f where f.id = file_id));

revoke all on public.file_texts from anon;
revoke insert, update, delete on public.file_texts from authenticated;
grant select on public.file_texts to authenticated;
grant all on public.file_texts to service_role;

-- ---------------------------------------------------------------------------------------------
-- Searching, as the person searching
-- ---------------------------------------------------------------------------------------------

-- The files whose name, title, notes, folder, the record they're on or words match, best first,
-- with a few words around the match. It runs as the person (security invoker), so their row-level
-- security on plan_files and file_texts decides every row. Versions that were replaced and archived
-- files are left out; the Trash is left out by plan_files' own policy. A record (client, property,
-- request, quote or job) narrows it to the files there; with one, no words at all lists them all.
-- Like Drive's own lists, it's the team's: a sub finds nothing here, even the plan they can open.
--   p_any: match any of the words rather than all of them.
create function public.search_files(
  p_company uuid,
  p_query text default null,
  p_client uuid default null,
  p_property uuid default null,
  p_request uuid default null,
  p_quote uuid default null,
  p_job uuid default null,
  p_limit integer default 10,
  p_any boolean default false
) returns table (
  id uuid, title text, file_name text, content_type text, size_bytes bigint, updated_at timestamptz,
  folder_id uuid, folder_name text, property_id uuid, property_label text, client_id uuid, client_name text,
  request_id uuid, request_title text, quote_id uuid, quote_number bigint, quote_title text,
  job_id uuid, job_number bigint, job_title text, read boolean, snippet text, rank real
)
language sql stable security invoker set search_path = '' as $$
  -- Any word: the words without stop words, joined with OR (as search_sops does). Blank, or only
  -- stop words: no words to match, which only lists a record's files.
  with q as (
    select case
      when coalesce(trim(p_query), '') = '' then null
      when p_any then replace(plainto_tsquery('english', left(p_query, 400))::text, ' & ', ' | ')::tsquery
      else websearch_to_tsquery('english', left(p_query, 400))
    end as tsq
  ),
  w as (select case when tsq is not null and numnode(tsq) > 0 then tsq end as tsq from q),
  found as (
    select f.id, f.title, f.file_name, f.content_type, f.size_bytes, f.updated_at, f.folder_id, f.folder_name,
      f.property_id, f.property_label, f.client_id, f.client_name, f.request_id, f.request_title,
      f.quote_id, f.quote_number, f.quote_title, f.job_id, f.job_number, f.job_title,
      t.text as words, t.search, t.file_id is not null as is_read,
      to_tsvector('english', concat_ws(' ', f.title, regexp_replace(f.file_name, '[._-]+', ' ', 'g'), f.revision, f.notes,
        f.folder_name, f.property_label, f.client_name, f.request_title, f.quote_title, f.job_title)) as about
    from private.drive_files f
    left join public.file_texts t on t.file_id = f.id
    where f.company_id = p_company
      and private.is_member(p_company)
      and f.superseded_at is null
      and not f.archived
      and (p_client is null or f.client_id = p_client)
      and (p_property is null or f.property_id = p_property)
      and (p_request is null or f.request_id = p_request)
      and (p_quote is null or f.quote_id = p_quote)
      and (p_job is null or f.job_id = p_job)
  )
  select x.id, x.title, x.file_name, x.content_type, x.size_bytes, x.updated_at,
    x.folder_id, x.folder_name, x.property_id, x.property_label, x.client_id, x.client_name,
    x.request_id, x.request_title, x.quote_id, x.quote_number, x.quote_title,
    x.job_id, x.job_number, x.job_title, x.is_read,
    case when w.tsq is not null and x.search @@ w.tsq
      then ts_headline('english', x.words, w.tsq, 'StartSel="",StopSel="",MaxWords=35,MinWords=15,MaxFragments=2,FragmentDelimiter=" … "')
    end,
    (case when w.tsq is null then 0
      else ts_rank(x.about, w.tsq) * 2 + coalesce(ts_rank(x.search, w.tsq), 0) end)::real
  from found x
  cross join w
  where case
    when w.tsq is null then p_client is not null or p_property is not null or p_request is not null or p_quote is not null or p_job is not null
    else x.about @@ w.tsq or coalesce(x.search @@ w.tsq, false)
  end
  order by 23 desc, x.updated_at desc, x.id
  limit least(greatest(coalesce(p_limit, 10), 1), 25)
$$;
revoke all on function public.search_files(uuid, text, uuid, uuid, uuid, uuid, uuid, integer, boolean) from public, anon;
grant execute on function public.search_files(uuid, text, uuid, uuid, uuid, uuid, uuid, integer, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- What the server reads next
-- ---------------------------------------------------------------------------------------------

-- The files whose words haven't been read (or are due to be read again), oldest first: the current
-- versions, out of the Trash and not archived. Only the server asks; a few at a time.
create function public.file_texts_due(p_limit integer default 10)
returns table (id uuid, company_id uuid, path text, file_name text, content_type text, size_bytes bigint, tries smallint)
language sql stable security invoker set search_path = '' as $$
  select f.id, f.company_id, f.path, f.file_name, f.content_type, f.size_bytes, t.tries
  from public.plan_files f
  left join public.file_texts t on t.file_id = f.id
  where f.deleted_at is null and f.superseded_at is null and not f.archived
    and (t.file_id is null or t.path is distinct from f.path or t.retry_after <= now())
  order by f.created_at, f.id
  limit least(greatest(coalesce(p_limit, 10), 1), 100)
$$;
revoke all on function public.file_texts_due(integer) from public, anon, authenticated;
grant execute on function public.file_texts_due(integer) to service_role;

notify pgrst, 'reload schema';
