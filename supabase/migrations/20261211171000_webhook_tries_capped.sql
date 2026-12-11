-- A webhook delivery is tried eight times at most, whether or not each try's result was kept.
--
-- Claiming a delivery counts the try, but only webhook_delivery_result ended one: it marks a
-- delivery failed after its eighth. When a result couldn't be saved (an answer Postgres won't take
-- as text, the server stopping mid-send) the delivery stayed pending, its claim ran out two minutes
-- later, and it was claimed and sent again, without end. Now a delivery that has had its eight tries
-- isn't claimed again: once its last claim has run out it has failed, as one whose eighth failure
-- was recorded has.
--
-- supabase/tests/api_keys_webhooks_test.sql covers it.

-- As in supabase/schema/public/functions/claim_webhook_deliveries.sql, with the tries capped.
create or replace function public.claim_webhook_deliveries(p_limit integer default 50, p_company uuid default null) returns setof public.webhook_deliveries
language sql security definer set search_path = '' as $$
  with spent as (
    update public.webhook_deliveries x
       set status = 'failed', locked_until = null,
           error = coalesce(x.error, 'Given up after 8 tries: what the endpoint answered couldn''t be saved.')
     where x.status = 'pending' and not x.manual and x.attempts >= 8
       and (x.locked_until is null or x.locked_until < now())
       and (p_company is null or x.company_id = p_company)
  ), ranked as (
    select x.id, row_number() over (partition by x.endpoint_id order by x.run_after, x.created_at) as n
    from public.webhook_deliveries x
    join public.webhook_endpoints e on e.id = x.endpoint_id and e.enabled
    where x.status = 'pending' and not x.manual and x.run_after <= now()
      and x.attempts < 8
      and (x.locked_until is null or x.locked_until < now())
      and (p_company is null or x.company_id = p_company)
  ), picked as (
    select d.id from public.webhook_deliveries d
    where d.id in (select id from ranked where n <= 5)
    order by d.run_after, d.created_at
    limit greatest(least(p_limit, 200), 1)
    for update of d skip locked
  )
  update public.webhook_deliveries d
  set locked_until = now() + interval '2 minutes', attempts = d.attempts + 1, last_attempt_at = now()
  from picked
  where d.id = picked.id
  returning d.*
$$;
