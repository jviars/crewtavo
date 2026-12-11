# Memberships (service plans): design note

10 December 2026. First version. Plan templates, enrolling clients, member prices, renewals, a
member badge and the plan in the Client Hub. The test case is a lawn company's 6-step fertilizer
program: a yearly plan billed monthly, with 10% off other work for members.

## What's there already

- **Monthly plans.** A recurring job priced `fixed` and invoiced `monthly` is a monthly plan
  (`20261104000800_recurring_billing.sql`, `20261104000900_monthly_plan_autopay.sql`). On its
  invoice day the hourly upkeep (`emit_invoice_reminders`) makes the month's reminder. With autopay
  on, `autopay_queue_month` queues the charge, and the 5-minute autopay task makes the invoice
  (`create_invoice_for_job` with `p_month`) and charges the saved card, with the receipts, retries,
  failure notices and office approvals autopay has. Without autopay the office is told to invoice it.
- **Recurring visits.** A recurring job's visits are made a year ahead from its RRULE, its season
  (`active_months`) and its `ends_on` (`materializeJob` in `apps/api/src/tasks.ts`; the office's
  `POST /jobs/:id/generate-visits`; nightly at 6:15).
- **The price list** is `public.services`. Quote, job and invoice lines carry `service_id`. A quote
  line sold for less shows its regular price struck through (`quote_line_items.list_price`,
  `20261207100100_line_regular_price.sql`, core `regularPrice`), on the page, the PDF and the Hub.
- `public.memberships` is taken: it's people on a business's team. The new tables are named
  `membership_plans`, `membership_plan_services` and `client_memberships`.

## The model

**A plan** (`membership_plans`, Settings → Memberships): name, description, price, billing
(`monthly`: the price is per month; `term`: the price is per term, invoiced up front), term length
in months (12 by default), renewal (`auto` or `lapse`), how many days before the end to remind (30),
a member discount (percent off price-list items), whether clients may cancel from the Client Hub,
and archived or not.

**What's included and member prices** (`membership_plan_services`): price-list items, each with how
many visits or applications a term includes (0 for none) and an optional member price for that item,
which wins over the percent.

**A membership** (`client_memberships`): a client on a plan, at a property. It keeps the term
(`term_starts_on`, `term_ends_on`), whether it renews, its status (`active`, `lapsed`, `cancelled`)
and its **job**: one recurring job made at enrolment, which is both how it's billed and how the
included visits get done:

- `kind recurring`, `pricing fixed`, one line ("6-Step Fertilizer Program") at the plan's price, and
  nothing else: the price list's "Add to every job" items aren't put on it, and its invoices take no
  minimum charge (`20261211160000_membership_price_is_the_plans.sql`);
- billed `monthly` on the day before the start day (so a plan starting the 15th bills on the 14th
  for the month just served, 12 invoices a year, as every monthly plan does), or `as_needed` for a
  plan paid by the term, whose invoice the server makes at the start of each term;
- autopay on (the guard leaves it off when the office can't switch autopay, and a client without a
  card the office invoices as any monthly job);
- the schedule the office picks when enrolling (first visit, how often, season), ending at the term's
  end (`ends_on`), so a plan that lapses stops making visits and invoices on its own.

A season on a membership's job limits its visits, not its billing: `emit_invoice_reminders` bills
it every month of the term, so 6 applications from March to October are still 12 payments. A plan
with nothing included gets a job with no visits (`FREQ=YEARLY;COUNT=0`), only the billing.

**Used and remaining**: the visits on the membership's job finished within the term count against
the visits the plan includes (all its included items added up). `membership_usage` works it out.
Visits aren't tied to one included item yet, so a plan with several items shows one count.

## Member prices

A database trigger on quote, job and invoice lines (`private.member_price_line`): a line added from
the price list, at the item's own price, for a client with an active membership whose plan prices
that item (its member price, else the percent off) goes on at the member price, with the regular
price kept in `list_price` (struck through, as a quote line's discount is) and `member_priced` set
(the office's line says "Member price"). Being in the database it holds wherever a line is added:
the line editor, Tavo, lines added to an invoice from work, a visit's extra work billed on its
invoice, and a job priced at the regular price before the client joined, billed after.

It never applies twice: a line already at another price (a price someone typed, a member price
carried on) or with a regular price already keeps its price. A member price carried on by what
copies the price alone (a quote made a job, a job invoiced) gets its regular price and mark back
from the line it came from: the job's source quote's line, or the invoice's job's line, with the
same item at the same price. `list_price` and `member_priced` are added to job and invoice lines,
and the invoice's page, PDF and Hub page strike the regular price through as the quote's do.

## Renewals

`membership_upkeep`, run by the hourly upkeep:

- **The reminder**, `remind_days` before the term ends, once a term: the office's bell ("Pat Lee's
  6-Step Fertilizer Program renews on March 1") and the `membership.renewing` automation event, so a
  business can email the client with an automation.
- **The end of the term**: one that renews starts its next term (the job's `ends_on` moves a term on
  and the nightly run makes its visits; a plan paid by the term gets the term's invoice, the office
  told to send or charge it). One that doesn't renew lapses; its job already ended with the term.

The office can turn renewal off or on, or end a membership now (its job ends today, its waiting
visits come off, and a month already started is still billed; ended before its start day, its job
ends the day before that, so nothing is billed). A client may cancel from the Hub when the plan allows it: it then doesn't renew,
and runs to the end of the term already started.

## Screens

- **Settings → Memberships**: plans, and a plan's dialog with what's included and member prices.
- **Client page**: a Membership card (plan, term, renews or ends, visits used and left, its job;
  Enroll, Don't renew or Renew, End now), and a Member badge by the client's name.
- **Approved quote**: ⋯ → Add the client to a plan opens the same dialog for the quote's client and
  property. The membership keeps the quote, and the quote is converted into the plan's job (as
  Convert to job leaves it: its request converted, a lead made a client), so it can't become a
  second job for the same work. Only an approved quote can be sold as a plan.
- **Field visit**: a Member badge with the plan's name. Crews see the plan's name, never its price.
- **Client Hub home**: Your plan: what's included, used and left this term, the next renewal (or
  when it ends), and Cancel when the plan allows it.

## Not in this version

- Visits tied to one included item (a plan with fertilizer and aeration counts visits together).
- A plan changed after clients joined: the price stays what the job says; the included visits,
  discount and renewal follow the plan.
- Charging a by-the-term invoice automatically: it's made and the office sends or charges it.
- Prorating, pausing a membership on its own, and clients joining from the Hub or a quote's
  approval page.
