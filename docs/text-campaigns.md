# Text campaigns

_Draft for crewtavo.com/docs (Marketing → Campaigns). Move it to the website repo when this ships._

A one-off campaign can go by email, by text, or both. A text campaign (a "text blast") is a short
message to the clients in an audience who agreed in writing to get marketing texts from you.

## Before you start

- **Texting set up.** Connect Twilio or Quo in **Apps**. Campaign texts go from your own number on
  that account, and that account bills you for them.
- **Written agreement.** Texts that advertise need the person's written agreement first (in the US,
  the TCPA). Asking you for a quote, booking online or texting you about a visit isn't agreement to
  marketing texts. When a client has agreed in writing (a signed form, an email, a text, a sign-up
  form), open their page and turn on **Marketing texts → Agreed in writing to marketing texts**, saying
  how they agreed. Keep what they signed or sent. Crewtavo records when and who recorded it.
  Only owners, admins and the office can record it. It's taken off when the client's number changes.

## Who gets the text

Everyone in the campaign's audience (the same filters as email: status, tags, last visit, city,
service, recurring) who:

- agreed in writing to marketing texts,
- has a phone number, and
- hasn't texted STOP, had texts turned off, or unsubscribed from marketing.

Each number gets the text once, even when two clients share it. Crewtavo checks each person again
right before their text goes, so someone who texts STOP while the campaign is going isn't texted.

Crewtavo can't tell a mobile number from a landline before sending. A text to a landline shows as
**Not delivered** in the results.

## Writing the text

- Your business name is added to the start (unless the text already says it), and
  "Reply STOP to opt out." to the end, unless your own words already say how ("Reply STOP", "Text
  STOP to end"). The counter under the text includes both.
- Merge fields: **First name**, **Full name**, **Your phone** and **Client Hub link** (`{{link}}`). The
  link is a short link to the client's own Client Hub, where they can ask for work; taps on it are
  counted.
- **Segments.** A text is billed in segments: 160 characters for one, 153 for each part of a longer
  text. An emoji or a curly quote (’ “ ”) makes it 70 and 67 instead. The counter shows the
  characters and segments for a sample client; the Send window shows about how many segments the
  whole campaign comes to.
- **Write with AI** writes a short plain text from what it's for.
- **Text at most** is a guard on each campaign: Send is refused if the audience would get more texts
  than that (500 unless you change it, up to 5,000).

## Testing and sending

- **Text a test** sends the text to your own mobile number from your profile (or one you type), with
  [Test] in front. It's billed like any text, a number that asked not to be texted isn't sent one,
  and a business sends at most 20 tests an hour.
- **Send** shows how many clients get the email and the text, and about how many segments, before
  anything goes. If the audience changes before you press it, Crewtavo says so and counts again.
- **Quiet hours.** No campaign text goes between 9pm and 8am in your business's time zone. Texts
  that would land then wait until 8am; the email goes at once. Scheduling works as for email.
- Texts go about one a second. Stop sending stops the rest.

## Results

On the campaign's page: **Texted**, **Delivered** (as the phone company reports it), **Replies**
(clients who texted back within 30 days), **Tapped the link**, **Opted out** (texted STOP), and the
**Bookings** and **Revenue** that followed a tap or a reply within 30 days. Each recipient shows
whether their text arrived, and why not when it didn't.

Replies land in **Messages** like any text, and STOP works as it always does: texts to that number
stop for every kind of text. STOP also ends their agreement to marketing texts: if they text START
later, texts about their visits come back, and campaigns text them again only once they've agreed
in writing again and you've turned **Marketing texts** back on for them.
