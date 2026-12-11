# Draft for crewtavo.com/docs: book priced services and take a deposit

A new section for `src/content/docs/docs/sales/booking-form-on-your-website.md` (after "Let clients pick a time"), and a line for the price list page. Not published yet.

---

## Let clients book a priced service and pay a deposit

A **Book a service** form that lets clients pick a time can also show your prices. The client picks the services they want from your price list, sees what it comes to with your tax, picks a time, and books it at that price. You can ask for a deposit, paid by card on Stripe's own page before the time is booked. Card numbers are only ever typed on Stripe's page, never on your form.

### Mark what can be booked online

1. Open **Settings → Price list**.
2. Open an item's **⋯** menu and turn on **Book online**: "Clients can book it at this price on a booking form." Its row says **Booked online**.
3. For work that repeats, like weekly mowing, choose **Booked online, it repeats** and pick **Every week**, **Every 2 weeks**, **Every 3 weeks** or **Every 4 weeks**. Leave it on **Once** for a one-time job, like a spring cleanup.

A booking form asks for no quantity: each item is booked once, at its price. So an item priced by a measure, like $2.75 per sq ft or $85 per hr, is booked as one of its unit, and the switch says so in the item's own numbers: "The booking form asks for no quantity: clients book 1 sq ft, for $2.75 in all." Its row says **Booked online as 1 sq ft**. For work priced by its size, leave Book online off and send it through a quote, or add an item with a flat price for the size you book.

An item whose price comes from a formula can't be booked online: "Its price comes from a formula, so it can't be booked online." Its price needs a measurement first, so send those through a quote.

Items you set to **Add to every job**, like a trip charge, are added to every booking too, and the form says so: "Every visit includes Trip charge ($5.00)." Your **minimum charge** (Settings → Company) tops a small booking up, the same way it does an invoice.

### Turn it on for a form

1. In **Settings → Online booking**, edit a **Book a service** form with **Let clients pick a time** on.
2. Under **Priced services**, turn on **Clients pick services and see the price**.
3. Under **Services offered**, tick the items this form offers, or tick none to offer every item marked **Book online**.
4. Under **Deposit to book**, pick **No deposit**, **A set amount** (like $20) or **A percent of the first visit**.
5. Choose **Save form**.

A deposit needs Stripe. Until it's connected in **Settings → Payments**, the deposit box is off and times are booked with nothing to pay: "To take a deposit, connect Stripe in Settings → Payments."

The form's card in the list says **Priced services** (or **Priced services, deposit**).

### What the client sees

The form starts with **What you'd like done**: each service with its picture, description and price ("$45 / visit"), and **Every week** on one that repeats. They tap the ones they want. Two services that repeat on different schedules can't be booked together: picking one swaps out the other.

Under the time they picked, **Your first visit** (or **Your booking**) lists each line, the tax at your rate, the **Total**, and with a deposit, **Deposit due now** and **Due after the visit**. For work that repeats it adds "Then $45.00 a visit, every week, billed after each one." There's no promo code box on a priced form: the price list's prices are the price.

- **With no deposit**, **Book this time** books it at once.
- **With a deposit**, **Continue to payment** holds the time for 30 minutes and takes them to Stripe's page to pay it. Once it's paid, they come back to "You're booked", with the time, what they booked, the deposit paid and what's due after. If they leave Stripe's page without paying, they're back on the form as they filled it in, with "You left the payment page, so nothing was charged and your time was let go." A time nobody paid for goes back on offer once its 30 minutes are up.

A form on your website opens Stripe's page in the whole window, and after paying the client lands on the form's own Crewtavo page.

### What you get

A paid booking (or one with nothing to pay) makes the client and property, the request, and the **job with its first visit** at the time they picked, at the prices they saw. Work that repeats makes a recurring job billed after each visit, with its visits scheduled ahead as usual. One-time items booked with it go on the first visit.

The deposit is recorded as a payment on a paid **deposit invoice**, the same as a deposit paid on an approved quote, and comes off the job's first invoice as **Less deposit (invoice #…)**. Stripe's fee is recorded with it.

The request and the job show **Booked online** with the price, and **Deposit: $20.00 paid when booked**.

When the form **Needs our OK before it's booked**, the client still pays the deposit to hold the time, and is told "Your deposit is paid. … will confirm your time." The request waits for you with the time they asked for. **Book it** makes the job and its visit and tells the client. If you can't do that time, get in touch with them, and refund the deposit from the payment if they'd rather not rebook.

### Example: weekly mowing

Mark **Weekly mowing** at $45 a visit as **Book online**, repeating **Every week**, and set the form's deposit to **A set amount**, $20. With no sales tax on mowing, a client picks Weekly mowing and Tuesday at 9:00 AM, sees **Total $45.00**, **Deposit due now $20.00**, **Due after the visit $25.00** and "Then $45.00 a visit, every week", and pays $20 on Stripe's page. You get a recurring weekly job starting that Tuesday; its first invoice is $45.00 less the $20.00 deposit.
