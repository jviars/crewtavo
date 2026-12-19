# Draft for crewtavo.com/docs: your booking link

A new page for the docs (next to "Online booking", `src/content/docs/docs/...`), or a section of the schedule's page. Not published yet.

---

## Your booking link

Your booking link is a page anyone can open to pick a time with you: a client, a supplier, someone who saw your truck. They don't need an account. What they book goes on the schedule with you on it, and a time you're already busy is never offered.

Owners, admins, office staff, estimators and crew leads each have their own, under **Settings → Booking link**. Field crew and subcontractors don't have one.

It's different from **Online booking** (**Settings → Online booking**): a booking form takes requests for work and makes a client, while your booking link only books time with you. No client, job or address is made.

### Make your link

1. Open **Settings → Booking link**.
2. Under **What they book**, give it a **Name** (what they see, like "Estimate visit" or "Call with Dana") and pick **How long**. **Where** (a phone number, a video call link or an address) and **A note for them** are optional; both show on the page, and **Where** is also in their email.
3. Under **When**, pick the **Days**, the hours (**From** and **Until**), **Soonest they can book**, **How far ahead**, **Free time around each** and **Most in a day**. Times are where your business is (its time zone in **Settings → Company**).
4. Under **Its address**, keep the **Link name** or change it. Your link is your Crewtavo's address, then `/meet/`, your company's short name and this name.
5. Choose **Make my booking link**.

Then **Your link** at the top has **Copy** and **Open**. Send it however you like: by text, in your email signature, on your website.

### Which times it offers

Your link offers the days and hours you picked: from your **From** time, a start every half hour (every 15 or 20 minutes for meetings that short), each ending by your **Until** time. It leaves out a time when you're busy:

- a visit you're on, or a visit for your crew with nobody picked;
- an event on a calendar that blocks time (**Settings → Calendars**) for the whole team, your crew or you.

**Free time around each** keeps that much clear before and after everything you're busy with. **Most in a day** stops offering a day once it has that many bookings from your link.

### When someone books

They pick a day and a time, then type their name and email, and their phone and a note if they like. Crewtavo checks the time is still free as they book, so two people can't take the same time.

- **On your schedule**: an entry with you on it (on your row when the schedule shows **People**; under **No crew** when it shows **Crews**), called "{name of your link} with {their name}", with their email, phone and note. You get the usual notification that you're on it.
- **For them**: a page that says they're booked, and an email from your company's email with the time, where, a calendar file and a link to their booking's page, where they can **Cancel this time**. The email has only your link's own words and the time, never what they typed.

Each email address can have two upcoming times from one link at most. To book another, they cancel one first.

### Cancel or move a time

- **From Settings**: **Coming up** lists what's booked from your link next. Its **⋯** menu has **Email {name}** and **Cancel this time**, which takes it off your schedule and emails them.
- **On the schedule**: cancel, delete or move the entry like any other. Within about five minutes they get an email saying it was cancelled, or its new time with a new calendar file.
- **They cancel**: from their booking's page. It comes off your schedule, and you get the usual notification.

### Turn it off

- **Taking bookings** (under **Its address**) off: the link says it isn't taking bookings. What's booked stays.
- **Take down my booking link**: the link stops working. What's booked stays on your schedule.

Someone who leaves the team takes their link with them. Booking links are off on the public demo.

### If you share your calendar with another business

A business you share your schedule with (**Settings → Calendars → Shared with other businesses**) sees a time booked from your link only as **Busy**, even when it sees the work.
