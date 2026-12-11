# Webhooks

A webhook tells an address of yours when something happens in Crewtavo: a client is added, a quote
is approved, an invoice is paid. Point one at a Zapier **Catch Hook**, a Make or n8n **Webhook**,
or your own server, and it gets a signed JSON message within about a minute of each event it wants.

To ask Crewtavo for records instead, use the [API](api.md).

- [Adding an endpoint](#adding-an-endpoint)
- [Events](#events)
- [What's sent](#whats-sent)
- [Checking the signature](#checking-the-signature)
- [Answering, and when Crewtavo tries again](#answering-and-when-crewtavo-tries-again)
- [The delivery log, Send test event and Resend](#the-delivery-log-send-test-event-and-resend)
- [Where webhooks can go](#where-webhooks-can-go)

## Adding an endpoint

An owner or admin adds one under **Settings → API and webhooks → Add webhook**: paste the address
your tool gave you, tick the events it wants, and enter your password. A business can have 20.

Crewtavo then shows the endpoint's **signing secret** (`whsec_...`) once. Copy it into your tool or
server to [check each message](#checking-the-signature). Lost it? **New secret** makes another; the
old one stops at once.

Sending events to a **new address** asks for your password again, as adding one does: either lets
the business's records leave Crewtavo.

## Events

| Event | When |
| --- | --- |
| `client.created` | A client is added, however (in Crewtavo, a booking form, the API, an import) |
| `request.created` | A request comes in |
| `quote.sent` | A quote is sent to the client |
| `quote.approved` | The client approves a quote, or the office marks it approved or turns it straight into a job |
| `job.created` | A job is added, including from an approved quote |
| `visit.completed` | A visit is marked done |
| `invoice.sent` | An invoice leaves draft: sent, or paid before it was sent |
| `invoice.paid` | An invoice is paid in full |
| `payment.received` | A payment is recorded: by card through Stripe, autopay, or by hand |
| `payment.refunded` | A refund is recorded (a payment below zero) |

Each event happens once: a quote sent again after changes doesn't send `quote.sent` twice, and an
invoice that goes overdue isn't sent again.

## What's sent

Each event is a `POST` with a JSON body:

```json
{
  "id": "0e7c2d4a-5b1f-4c3e-9a8d-2f6b7c1e9d04",
  "type": "invoice.paid",
  "created_at": "2026-12-10T15:04:05.123456+00:00",
  "api_version": "v1",
  "company_id": "7c1e...",
  "data": {
    "object": "invoice",
    "id": "1d2e...",
    "number": 1042,
    "client_id": "5b0e...",
    "status": "paid",
    "total": 84.5,
    "amount_paid": 84.5,
    "balance_due": 0,
    "...": "..."
  }
}
```

`data` is the record exactly as the [API](api.md#records) shows it, as it was when the event was
first sent: every try and every resend of that event sends the same. A record deleted before its
event went out comes as `{"object": "client", "id": "...", "deleted": true}`.

And these headers:

| Header | |
| --- | --- |
| `Crewtavo-Signature` | `t=<unix seconds>,v1=<hex>`: [checking it](#checking-the-signature) |
| `Crewtavo-Event` | The event's type, `invoice.paid` |
| `Crewtavo-Event-Id` | The event's `id`. The same on every try: use it to skip one you've had |
| `Crewtavo-Delivery-Id` | This try's own id, as the delivery log shows it |
| `User-Agent` | `Crewtavo-Webhooks/1 (+https://crewtavo.com/docs/connections/webhooks/)` |

**Send test event** sends `webhook.test`, whose `data` is `{"object": "test", "message": "..."}`.

## Checking the signature

Anyone who learns your endpoint's address can send it JSON. The signature shows a message came from
your Crewtavo and wasn't changed on the way: an HMAC-SHA256, with the endpoint's signing secret, of
the timestamp, a dot and the body exactly as it came, in hex.

1. Read `t` and every `v1` from the `Crewtavo-Signature` header.
2. Compute HMAC-SHA256 of `<t>.<raw body>` with your secret, as hex.
3. Accept the message if it equals one of the `v1` values (compare in constant time), and `t` is
   within five minutes of now, so an old message can't be sent to you again.

Use the **raw** body: parsing the JSON and writing it out again changes it.

In Node:

```js
const crypto = require("node:crypto");

// rawBody: the request's body exactly as it came, as a string or Buffer.
// header: the Crewtavo-Signature header. secret: the endpoint's signing secret (whsec_...).
function verifyCrewtavoSignature(rawBody, header, secret, toleranceSeconds = 300) {
  let timestamp = null;
  const signatures = [];
  for (const part of String(header || "").split(",")) {
    const [key, value] = part.trim().split("=");
    if (key === "t" && /^\d+$/.test(value || "")) timestamp = Number(value);
    if (key === "v1" && value) signatures.push(value);
  }
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSeconds) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return signatures.some(
    (signature) => signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)),
  );
}
```

With Express, take the body raw for this route:

```js
const express = require("express");
const app = express();

app.post("/crewtavo", express.raw({ type: "application/json" }), (req, res) => {
  if (!verifyCrewtavoSignature(req.body, req.get("Crewtavo-Signature"), process.env.CREWTAVO_WEBHOOK_SECRET)) {
    return res.status(400).send("Bad signature");
  }
  const event = JSON.parse(req.body);
  // Answer first, then do the work: Crewtavo waits 10 seconds at most.
  res.sendStatus(200);
  handle(event);
});
```

In Zapier, Make or n8n, checking the signature is optional: the address itself is hard to guess,
so keep it to yourself. n8n can check it in a Crypto node (HMAC, SHA256, hex) before the rest of the
workflow.

## Answering, and when Crewtavo tries again

Answer with any **2xx** within **10 seconds**. Anything else (another status, no answer, a
connection that fails) counts as a failure, and Crewtavo tries that event again later: after 1
minute, then 4, 16 and 64 minutes, about 4 hours, then 12 hours; **8 tries** in all, about 30 hours.
So an endpoint that's down for a while gets what it missed once it's back, though not always in
order: use each record's `updated_at` if order matters.

A redirect counts as a failure too: Crewtavo doesn't follow one, so put the address it points to in
Settings instead.

An endpoint is **turned off** when:

- every try has failed for a day (at least five in a row), or
- it answers **410 Gone**, as a Zapier hook does once its Zap is turned off or deleted.

Its waiting events are dropped, and the business's owners and admins get a notification (on the
bell, and by email or phone as each has chosen). Turn it back on under Settings → API and webhooks,
after fixing what was wrong: it starts again with new events.

Crewtavo may send an event more than once (a timeout after your server took it, say). Use
`Crewtavo-Event-Id` to skip one you've already handled.

## The delivery log, Send test event and Resend

Settings → API and webhooks shows each endpoint's last 30 days of deliveries: the event, when,
the status code your endpoint answered with, the start of its answer (1,000 characters), how long
it took, and when the next try is.

- **Send test event** sends a `webhook.test` event now, even to an endpoint that's off, and shows
  what came back. Use it to set up a Zap or a Make scenario, which needs a sample to start from.
- **Resend** sends one event from the log again, now.

Both are sent once and never tried again, and a failure doesn't count toward turning the endpoint
off.

## Where webhooks can go

Crewtavo sends webhooks only to **https** addresses on the **internet**: never to its own server,
the network it runs on, or a cloud's metadata service. It checks the address it actually connects
to, so a name that leads to a private address is turned down too. This keeps anyone who can add an
endpoint from using Crewtavo to look around the network it runs on.

Self-hosting with a receiver on your own network, such as n8n beside Crewtavo? Whoever runs
Crewtavo can list its name or address in `CREWTAVO_WEBHOOK_PRIVATE_HOSTS` ([Running Crewtavo](deploy.md#optional-settings)),
e.g. `n8n,192.168.1.20`; those may use http too. Only a development build (`npm run dev:api`) sends anywhere, so a receiver
on your own computer can be tried.

---

**Coming later:** a Crewtavo app in Zapier's directory, with these events as triggers, so nobody has
to paste addresses. Until then, a **Webhooks by Zapier → Catch Hook** trigger works with any event.
