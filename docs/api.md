# Crewtavo's API

Crewtavo has a small, versioned API for a business's own tools: Zapier, Make, n8n, a spreadsheet
script, or a program of your own. It lists, reads and adds **clients, requests, quotes, jobs,
visits, invoices and payments**, with the business's own API keys. To be told when something
happens instead of asking, use [webhooks](webhooks.md).

Crewtavo holds no sign-in of anyone else's for this: the business makes each key itself, and the
tool it gives the key to calls Crewtavo. Nothing is sent anywhere it didn't choose.

- [Keys](#keys)
- [Making a request](#making-a-request)
- [Errors](#errors)
- [Lists, pages and catching up](#lists-pages-and-catching-up)
- [Records](#records): [clients](#clients), [requests](#requests), [quotes](#quotes), [jobs](#jobs), [visits](#visits), [invoices](#invoices), [payments](#payments)
- [Adding records](#adding-records)
- [What the API doesn't do](#what-the-api-doesnt-do)

## Keys

An owner or admin makes keys under **Settings → API and webhooks → New key**, after entering their
password. Give each tool its own key, named after it ("Zapier", "Make"), so you can see when each
was last used and revoke one without touching the others.

A key is shown **once**, when it's made: copy it into your tool then. Crewtavo keeps only a hash of
it, so nobody can see it again, not even an owner. Lost it? Revoke it and make another.

Each key has one of three kinds of access:

| Access | Reads | Adds |
| --- | --- | --- |
| **Read only** | Everything below | Nothing |
| **Choose what it can add** | Everything below | Only the kinds of records you tick |
| **Full** | Everything below | Every kind below |

The kinds you can tick are the same areas as an AI assistant's ([Connecting Claude and ChatGPT](deploy.md#connecting-claude-and-chatgpt)):

| Area | Lets the key add |
| --- | --- |
| Clients and properties | clients |
| Requests | requests |
| Quotes | quotes |
| Jobs | jobs |
| Schedule | visits |
| Invoices and payments | invoices and payments |

A key acts for the whole business, not for the person who made it: what it adds shows in Crewtavo as
added through the API. It never sees costs, margins, pay or anyone's sign-in, and it can't change
or delete anything.

**Revoke** a key under Settings → API and webhooks. It stops working at once.

### Client links

A key **can't get links that open Crewtavo by themselves**: a client's Hub link, a quote's or
invoice's page, a referral link, a calendar feed. Such a link works without anyone signing in and
keeps working after the key is revoked, so, as for AI assistants, only a person signed in to
Crewtavo can copy one. The API has no routes that make them, its records never include the tokens
behind them, and a key isn't a sign-in for any other part of Crewtavo.

## Making a request

The API is at `https://<your Crewtavo address>/api/v1`. Settings → API and webhooks shows yours.
Send the key as a bearer token, and JSON bodies with `Content-Type: application/json`:

```sh
curl https://crew.example.com/api/v1/me \
  -H "Authorization: Bearer ctk_4f1c..."
```

`GET /api/v1/me` says which business the key is for and what it may do. Zapier and others call it
to test a connection:

```json
{
  "object": "api_key",
  "name": "Zapier",
  "access": { "level": "areas", "areas": ["clients", "records"], "description": "Reads everything, adds clients and properties, requests" },
  "company": { "id": "7c1e...", "name": "Green Lawn", "currency": "USD", "timezone": "America/Chicago", "country": "US" },
  "api_version": "v1"
}
```

**Versions.** Everything here is version 1, in the address (`/api/v1`). Within a version, fields
and kinds of records may be added, so ignore fields you don't know; nothing is renamed or taken
away. A change that would break a tool comes as `/api/v2`, with v1 kept alongside it.

**Rate limit.** Each key may make 120 requests a minute. Past that, the API answers `429` with a
`Retry-After` header (in seconds). Zapier, Make and n8n wait and try again by themselves.

**Times and money.** Times are ISO 8601 in UTC (`2026-12-10T15:04:05.123456+00:00`); dates are
`YYYY-MM-DD` in the business's own time zone. Amounts are numbers in the business's currency
(`84.5` is $84.50), never cents.

## Errors

An error answers with a status code and a body like this:

```json
{ "error": { "code": "invalid_request", "message": "line_items.0.unit_price: Invalid input: expected number, received string" } }
```

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_request` | Something in the request is wrong: the message says what, and where in the body |
| 401 | `unauthorized` | No key, a key that isn't one, or a revoked key |
| 403 | `forbidden` | The key may not add that kind of record |
| 404 | `not_found` | No such record for this business, or no such address |
| 409 | `conflict` | The `id` you gave is taken |
| 429 | `rate_limited` | Over 120 requests a minute: wait `Retry-After` seconds |
| 500, 503 | `server_error`, `unavailable` | Something on Crewtavo's side: try again shortly |

## Lists, pages and catching up

`GET /api/v1/<kind>` lists a kind of record, newest change first, 50 at a time:

```json
{ "object": "list", "data": [ { "object": "client", "...": "..." } ], "has_more": true, "next_cursor": "eyJ0Ijoi..." }
```

| Parameter | |
| --- | --- |
| `limit` | 1 to 100; 50 when left out |
| `cursor` | The `next_cursor` from the page before, as it was. Leave it out for the first page |
| `order` | `desc` (newest change first, the default) or `asc` (oldest first). Keep the same order for every page |
| `updated_since` | Only records added or changed at or after this time (ISO 8601), e.g. `2026-12-01T00:00:00Z` |
| Filters | Each kind's own, below: `status`, `client_id` ... |

To **keep a copy in step**, remember the `updated_at` of the last record you saw, and ask for
`order=asc&updated_since=<that time>` next time, following `next_cursor` until `has_more` is false.
You'll see the last record again; skip what you have. (Payments are never changed once recorded, so
their `updated_at` is when they were recorded.)

`GET /api/v1/<kind>/<id>` reads one record.

## Records

Each record has `object` (its kind), `id` (a UUID), `created_at` and `updated_at`. Webhook events
carry records exactly as the API shows them.

### Clients

`GET /api/v1/clients` · filters: `status` (`lead`, `active`, `archived`), `email` (any capitals)

```json
{
  "object": "client",
  "id": "5b0e...",
  "name": "Ann Lee",
  "company_name": null,
  "email": "ann@example.com",
  "phone": "+15125550134",
  "status": "active",
  "tags": ["weekly"],
  "lead_source": "Google",
  "notes": null,
  "billing_address": {},
  "custom_fields": {},
  "properties": [
    { "id": "a2d4...", "label": null, "line1": "12 Oak St", "line2": null, "city": "Austin", "region": "TX", "postal_code": "78701", "country": "US", "lat": 30.27, "lng": -97.74 }
  ],
  "created_at": "2026-12-01T15:00:00+00:00",
  "updated_at": "2026-12-03T09:12:00+00:00"
}
```

### Requests

Work a client asked for, before there's a quote. `GET /api/v1/requests` · filters: `status`, `client_id`

`number`, `client_id`, `property_id`, `title`, `details`, `status` (`new`, `assessment_scheduled`,
`assessment_complete`, `quoted`, `converted`, `archived`), `source` (`web_form`, `phone`, `api` ...), `answers` (a
booking form's answers), `preferred_times`.

### Quotes

`GET /api/v1/quotes` · filters: `status`, `client_id`, `request_id`

`number`, `client_id`, `property_id`, `request_id`, `title`, `status` (`draft`, `sent`,
`changes_requested`, `approved`, `converted`, `lost`, `archived`), `message`, `subtotal`,
`discount_amount`, `tax_rate` (`0.0825` is 8.25%), `tax_amount`, `total`, `deposit_amount`,
`valid_until`, `sent_at`, `approved_at`, `converted_at`, `custom_fields`, and `line_items`:

```json
{ "id": "…", "name": "Mow and edge", "description": null, "quantity": 1, "unit": "each", "unit_price": 45, "regular_price": 50, "taxable": true, "optional": false, "selected": true }
```

`regular_price` is the price before a line's own discount (null without one). An `optional` line
counts toward the total only when `selected`. Quote templates aren't listed.

### Jobs

`GET /api/v1/jobs` · filters: `status`, `client_id`, `quote_id`

`number`, `client_id`, `property_id`, `quote_id`, `title`, `status` (`active`,
`requires_invoicing`, `completed`, `archived`), `kind` (`one_off`, `recurring`), `starts_on`,
`ends_on`, `recurrence_rule`, `instructions`, `po_number`, `billing_mode` (`per_visit`,
`on_completion`, `fixed_schedule`, `progress`), `custom_fields`, and `line_items` (`id`, `name`, `description`, `quantity`, `unit`,
`unit_price`, `taxable`).

### Visits

A time the crew goes out. `GET /api/v1/visits` · filters: `status`, `job_id`, `scheduled_on` (`YYYY-MM-DD`)

`job_id`, `request_id`, `property_id`, `kind` (`job`, `assessment`, `task`, `event`), `title`,
`status` (`unscheduled`, `scheduled`, `en_route`, `in_progress`, `completed`, `cancelled`), `scheduled_on`, `starts_at`, `ends_at`
(null for "anytime that day"), `crew_id`, `address`, `notes`, `completed_at`, `invoice_id`.

### Invoices

`GET /api/v1/invoices` · filters: `status`, `client_id`, `job_id`

`number`, `client_id`, `job_id`, `kind` (`standard`, `deposit`, `progress`, `visits`, `retainage`),
`subject`, `status` (`draft`, `sent`, `partially_paid`, `paid`, `overdue`, `void`, `written_off`), `issued_on`, `due_on`, `sent_at`,
`subtotal`, `discount_amount`, `credit_amount`, `tax_rate`, `tax_amount`, `total`, `amount_paid`,
`balance_due`, `notes`, `custom_fields`, and `line_items` as a job's.

### Payments

`GET /api/v1/payments` · filters: `client_id`, `invoice_id`, `method`

`client_id`, `invoice_id`, `amount` (below zero for a refund), `tip_amount`, `fee_amount` (what
the card processor kept), `method` (`card`, `ach`, `cash`, `check`, `other`), `processor`,
`processor_ref` (the payment's id at Stripe, say), `received_at`, `notes`.

## Adding records

`POST /api/v1/<kind>` adds one record and answers `201` with it, as `GET` shows it. The key needs
the area for that kind ([Keys](#keys)).

**Retrying safely.** Every kind takes an optional `id`: a UUID you make. Send the same `id` again
(a retry after a timeout, a Zap run twice) and you get the record that's already there, with `200`
instead of `201`, rather than a second one. An `id` another business used answers `409`.

What's added is what Crewtavo would make itself, with the business's own settings, and Crewtavo
checks every id you name belongs to the business (and to the same client): an id it can't find
answers `404`, naming the field.

### Clients

```json
POST /api/v1/clients
{
  "name": "Ann Lee",
  "email": "ann@example.com",
  "phone": "+15125550134",
  "company_name": "Lee Holdings",
  "status": "lead",
  "lead_source": "Zapier",
  "tags": ["web"],
  "notes": "Has a dog",
  "property": { "line1": "12 Oak St", "city": "Austin", "region": "TX", "postal_code": "78701" }
}
```

Only `name` is needed. `status` is `lead` (the default) or `active`.

### Requests

Either `client_id`, for a client already in Crewtavo (with `property_id` for one of theirs; their
only property when left out, and none when they have several), or `client`, a client to add as above, with its `property`:

```json
POST /api/v1/requests
{ "client": { "name": "Ann Lee", "email": "ann@example.com", "property": { "line1": "12 Oak St" } }, "title": "Spring cleanup", "details": "Front and back beds" }
```

`title` (3 or more characters) is needed. It comes in as **new**, from the **API**, as a booking
form's would, and the office sees it with the others.

### Quotes

```json
POST /api/v1/quotes
{
  "client_id": "5b0e...",
  "request_id": "9f3a...",
  "title": "Weekly mowing",
  "message": "Thanks for asking!",
  "line_items": [
    { "name": "Mow and edge", "quantity": 1, "unit_price": 45 },
    { "name": "Hedge trim", "unit_price": 60, "optional": true }
  ]
}
```

A **draft**, with the business's sales tax and its usual days to accept (`valid_until` to set it),
at `property_id` when you give one, else its request's property, else the client's only property.
Send it from Crewtavo. A line takes `name`, `unit_price`, and optionally `quantity` (1), `unit`,
`description`, `taxable` and `optional`.

### Jobs

`client_id` and `title`; optionally `property_id` (the client's only property when left out),
`instructions`, `starts_on`, `po_number` and `line_items`. A one-off job; a client who was a lead
becomes active.

### Visits

```json
POST /api/v1/visits
{ "job_id": "c81d...", "date": "2026-12-15", "start_time": "09:30", "duration_min": 90, "crew_id": "e5a7...", "notes": "Gate code 1234" }
```

`job_id` is needed. With `date` and `start_time` (24-hour, the business's time zone) it's at that
time, for `duration_min` (the job's usual length when left out); with only `date`, anytime that day;
without `date`, on the waiting list to schedule.

### Invoices

`client_id` and at least one of `line_items`; optionally `job_id`, `subject`, `notes` and `due_on`.
A **draft**, with the business's sales tax (none for a client who doesn't pay it), due when the
client's or the business's terms say. Send it from Crewtavo.

### Payments

```json
POST /api/v1/payments
{ "invoice_id": "1d2e...", "amount": 84.5, "method": "check", "notes": "Check 1042", "received_at": "2026-12-10T15:00:00Z" }
```

A payment the client made outside Crewtavo's pay page: `method` is `cash`, `check`, `ach` or
`other` (card payments come through Stripe). Up to the invoice's balance due, with an optional
`tip_amount`; a draft invoice is marked sent first.

## What the API doesn't do

Version 1 is deliberately small. It doesn't:

- change or delete records (use Crewtavo, or ask for it on GitHub);
- send quotes or invoices, take card payments or make client links;
- reach people, pay, time, costs, Inventory, messages or settings.

**Coming later:** a Crewtavo app in Zapier's directory, so a business can pick Crewtavo there
instead of using webhooks and API calls by hand. Until then, use Zapier's **Webhooks by Zapier**
(a Catch Hook trigger for [webhooks](webhooks.md), and a Custom Request action with the key as an
`Authorization: Bearer` header), Make's **Webhooks** and **HTTP** modules, or n8n's **Webhook** and
**HTTP Request** nodes.
