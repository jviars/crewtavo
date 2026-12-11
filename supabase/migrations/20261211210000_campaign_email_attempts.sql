-- A campaign email could go to the same person twice: it went, recording that it went failed (the
-- database didn't answer, or the server stopped right then), and the recipient stayed claimed.
-- Five minutes later the claim ran out and the next run, finding a recipient nobody had finished,
-- emailed them again.
--
-- A campaign's texts already guard against that with text_attempted_at
-- (20261211130000_text_campaigns.sql): the time is noted before the text is handed over, and a
-- recipient picked up again with it set isn't texted. Emails now do the same.

alter table public.campaign_recipients
  -- When the email was handed to the mail service. A run that stopped before recording how it went,
  -- or that couldn't record it, leaves it set, so the row picked up again once its claim runs out
  -- isn't emailed a second time (apps/api/src/services/campaigns.ts).
  add column email_attempted_at timestamptz;
