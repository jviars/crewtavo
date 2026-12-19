# Connected businesses

Two businesses that each run their own Crewtavo can connect them. Once connected, each side chooses
what the other may do:

- **Send you clients.** They pass a client on to you. It waits until someone here takes it on, which
  makes a request, or turns it down.
- **Message you.** Plain-text messages, read by the owners and office people here.
- **See when you're busy.** Your busy times show on their schedule as "Busy", with no client, job or
  address.
- **Offer you work.** You're their subcontractor. Their offers reach your Crewtavo, and you answer
  from there.

Nothing goes through crewtavo.com. The two servers talk to each other directly.

- [Connecting](#connecting)
- [Sending a client](#sending-a-client)
- [Seeing when they're busy](#seeing-when-theyre-busy)
- [Offering work to a sub on their own Crewtavo](#offering-work-to-a-sub-on-their-own-crewtavo)
- [Ending a connection](#ending-a-connection)
- [How it's kept safe](#how-its-kept-safe)

## Connecting

An owner or admin opens **Settings → Connected businesses** and chooses **Invite a business**. Say
who it's for, tick what they may do here, and **Make code**. Crewtavo shows a code starting `CTC1-`
once.
Send it to them however you like. It works once, for 7 days.

They choose **Enter a code** in their own Crewtavo. It shows your business's name and web address,
so they can check it's you, and they tick what you may do there. Then **Connect**.

Back in your Crewtavo, the connection waits under **Waiting for you to approve**, with the address it
came from and a six-digit **check code**. Their Crewtavo shows the same code while they wait. Call
them and ask them to read theirs: if it matches, it's really them, whatever name they gave. Then
**Approve** or **Turn down**.

Each side can change what the other may do at any time, from the connection's page.

## Sending a client

Open the client and choose **More → Send to a connected business**. Choose the business and say what
the work is. Tick what goes with it: the client's email, phone, and first property address. Their
name always goes. Nothing else from the client goes: no notes, history, invoices or other
properties. You must tick that the client agreed to be passed on.

The other business sees it on your connection's page and in their bell. **Take on as a request** makes a request
for them, for a new client. If they already have a client with the same email, the screen says so
first, and the request goes on that client. The address you sent stays in the request's words and
isn't added to their client. **Turn down** says so, with a reason if they give one. You see which
they chose.

## Seeing when they're busy

If they let you see when they're busy, their busy times show on your schedule as **Busy**: their
visits rounded out to the half hour, with visits that overlap or meet shown as one block, and a day
for each visit with no time. It covers up to a week back and six months ahead. Nothing else about
them comes over. Turn **Show when they're busy on your schedule** off on the connection's page to hide them.
It refreshes with your other calendars.

## Offering work to a sub on their own Crewtavo

When your sub runs their own Crewtavo, connect to it and let them **Offer you work** from their
side. Then open the sub under **Subcontractors** and choose the connection under **Their own
Crewtavo**. Crewtavo asks first, because the sub's open offers and agreed work go there as soon as
you link it.

From then on, offers you make that sub also reach their Crewtavo, each time they change. They
see what a signed-in sub sees. Before they take the offer, that's the job's town, its scope, the
pay and the visits' days. After they take it, they also see the job's address. The client's name,
phone and email never go. They accept or decline there, and their answer counts here as if they'd
signed in. When they mark the work done there, your subs office hears it. You still finish the
visits here.

## Ending a connection

Either side can end it from the connection's page (**⋯ → End connection**). The other side hears at
once. Nothing more is taken from it, its busy times leave the schedule, and subs linked to it go back
to offers by sign-in only. What was already sent stays where it is: clients taken on, messages, and
offers.

## How it's kept safe

- **Only who you approve.** A code works once and runs out after 7 days. The business that used it
  must prove it answers at its address, for that very code, before you're asked to approve. The
  check code shows it's really them. Until you approve, nothing but connecting is taken from it.
- **Names don't change.** The name you approved stays, so a connected business can't take on
  another's name later.
- **Signed messages.** Every message between the two servers is signed with a secret only those two
  hold, made at connecting and stored encrypted. The signature covers what's sent, where, and when.
  A message that's changed, replayed, older than five minutes or for another connection is refused.
- **Each side checks its own permissions.** What they may do is checked here on every message,
  never taken from what they say.
- **Only what you choose goes.** A client goes with only the details you tick. Busy times are only
  when, to the half hour. An offer goes with the town until it's taken. What a message carried isn't
  kept once it's sent.
- **Nothing from them runs here.** Names, messages and details from the other side are shown as plain
  text.
- **Addresses on the internet only.** A connection's address must be `https://` on the public
  internet. Crewtavo won't call a private or local address, and it doesn't follow redirects.
- **Limits.** How often a business can connect, send clients, offer work, message and call your
  server is capped, and so is how large a message can be. A slow or unreachable business only slows
  its own messages.
