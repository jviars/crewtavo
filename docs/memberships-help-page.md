<!--
Draft of the crewtavo.com/docs page for memberships. It goes in the website repo
(jviars/crewtavo-website) as src/content/docs/docs/billing/memberships.md once memberships ship.
The design note for the code is docs/memberships.md.
-->
---
title: Sell plans and memberships
description: Sell work by the month or the year, like a 6-step lawn program or a yearly tune-up. Set up plans in Settings → Memberships, add clients to them, give members their own prices, and see each plan's visits, renewals and the Client Hub's plan card.
sidebar:
  label: Memberships
  order: 1.6
lastUpdated: 2026-12-11
support: true
---

A plan (also called a membership or a service agreement) is work a client buys by the month or the year: a 6-step fertilizer program, a yearly furnace tune-up, a pool club. You set up each plan once. When a client joins, Crewtavo makes the plan's job: it bills the plan (each month with autopay, or one invoice a term) and puts its visits on the schedule. Members get their own prices on other work, the crew sees **Member** on the visit, and the client sees their plan on their [Client Hub](/docs/clients/client-hub/).

## Who can do it

| Who | What |
| --- | --- |
| Owners, admins and office staff whose role has **Settings** | Add and change plans in **Settings → Memberships**, and archive them. |
| Owners, admins and office staff whose role has **Invoices and payments** | Add a client to a plan, stop or restart its renewal, end it now, and see what each plan costs on the client's page. |
| Estimators | See which plan a client is on, and member prices on quotes. |
| Crews | A member's visits show **Member** and the plan's name. They never see the plan's price. Subcontractors don't see it. |

See [What each role can see and do](/docs/team/roles-and-permissions/).

## Set up a plan

1. Open **Settings → Memberships** and choose **Add a plan**.
2. Give it a **Name** and, if you like, **What the client reads** on their Client Hub.
3. Set the **Price**, **a month** or **each term**, and the **Term** in months (12 for a yearly plan).
   - **A month**: the plan's job bills the price each month of the term, charged with [autopay](/docs/billing/autopay/) when the client has it.
   - **Each term**: one invoice for the whole term is made when the client joins, and again when it renews, ready to send or charge.
4. Choose what happens **At the end of a term**: **It renews for another term**, or **It ends**.
5. Set **Remind the office before it ends**, in days (30 to start).
6. Under **What's included**, add items from your [price list](/docs/sales/price-list/) with **Times a term** (6 for a 6-step program) and, if members pay less for one, a **Member's price**.
7. Set **Members' discount on other work** as a percent, if you give one. It comes off price-list items that don't have a member's price of their own.
8. Choose whether **Clients can cancel it from their Client Hub**, and whether to **Charge sales tax on the plan**.
9. Choose **Add plan**.

Changing a plan changes it for clients who join after. Clients already on it keep the price they joined at. A plan you no longer sell can be archived from its **⋯** menu: its members keep it until it ends.

### Example: a 6-step lawn program

A yearly plan, billed monthly, with 10% off extra work for members:

- **Price** $45 **a month**, **Term** 12 months, **It renews for another term**.
- **What's included**: Fertilizer application, **Times a term** 6.
- **Members' discount on other work**: 10%.

## Add a client to a plan

On the client's page, the **Membership** card has **Add to a plan**. From an approved quote, choose **⋯ → Add the client to a plan**: the quote becomes the plan's job, so you don't convert it to a job as well.

1. Pick the **Plan** and the **Property**.
2. Leave **Put its visits on the schedule** on to schedule the included work, and set how it repeats (every 6 weeks, or monthly on a date) and the season months. The visits run to the end of the term. Pick a **Time** and **Crew** if you like.
3. Pick the day it **Starts**. A plan billed monthly starts on the 1st to the 28th, so each month has its billing day.
4. Choose **Add to plan**.

Crewtavo makes the plan's job, linked from the **Membership** card. A plan billed monthly keeps billing every month of the term, out of season too. A plan billed each term has its invoice ready on the job.

## Member prices

When you add an item from your price list to a member's quote, job or invoice, it goes on at their member price: the plan's own price for that item, or the plan's percent off. The regular price shows struck through beside it, and the line says **Member price**. A member's price carries over when the quote becomes a job and the job is invoiced, and it's never taken off twice. A price you type yourself stays as you typed it.

Clients who aren't members, or whose plan has ended, pay your regular prices.

## What the Membership card shows

For each plan: when it renews or ends, what it costs, the visits done and left this term (as steps, for a few), and the next visit. Its **⋯** menu has:

- **Don't renew** (or **Renew at the end of the term**): it runs to the end of the term, then ends.
- **End it now**: it ends today. Its visits after today come off the schedule and it isn't billed again. Invoices already made stay as they are.

Plans a client was on before are listed under it, with how they ended.

## Renewals and reminders

Before a term ends (by **Remind the office before it ends**), owners, admins and office staff with **Invoices and payments** get a notification on the bell: "Ana's 6-Step Lawn Program renews on March 1" or "... ends on ...". On the day after the term ends, a plan that renews starts its next term (a plan billed each term gets its new invoice, ready to send or charge), and one that doesn't renew ends. Each is also told on the bell.

Each of these is a trigger in [Automations](/docs/clients/automations/) under **Memberships**: **A client joins a plan**, **A plan renews soon**, **A plan that won't renew ends soon**, **A plan renews**, **A client cancels their plan online** and **A plan ends**, with the plan's name and date to put in your message. Use them to email the client a reminder before their plan renews.

## On the Client Hub

A member's Client Hub home has a **Your plan** card: the plan, when it renews or ends and what it costs, the visits done this term as steps, the next visit, and what's included (the items, the member's prices and the discount). When the plan allows it, **Cancel my plan** stops the renewal: the plan stays on to the end of the term, monthly payments stop when it ends, and you're told on the bell.

## Not in this version

- Changing a member to another plan, pausing a plan, or prorating a plan that ends early.
- Joining a plan from the Client Hub or when approving a quote online.
- Charging a plan billed each term automatically: its invoice is made for you to send or charge.
- Counting each included item on its own: the card counts the plan's visits done, whatever work they were.
