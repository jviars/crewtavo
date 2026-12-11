---
title: Scanning parts and printing labels
description: Find, add and count parts with the phone's camera, and print QR labels for parts, trucks and shelves.
---

<!-- Draft for crewtavo.com/docs (website repo: src/content/docs/docs/jobs/inventory-scanning.md, next to equipment.md). -->

With Inventory on, the phone's camera can read a part's barcode or QR code. Scan to see where a part
is, to add it to a list of parts you're moving, or to count a truck or the shop. Print QR labels for
parts that have no code of their own, and for each truck and shelf.

## What it reads

The barcode a part comes with (UPC and EAN on most boxes, and Code 128, Code 39, Code 93, Codabar,
ITF), QR codes and Data Matrix. A UPC and the same number as an EAN (with a 0 in front) are the same
code.

The camera picture stays on the phone: Crewtavo reads the code there and sends only the code. Most
phones read codes themselves. On a phone or browser that can't, Crewtavo uses its own reader, which
comes from your Crewtavo server like the rest of the app.

No camera, or it's blocked? **Use a photo** reads a picture of the code, or type the code in.

## Find a part

**Inventory → Scan** on a computer, or the **scan** button on **My truck**. Point the camera at a
part's code to see where it is and how many: *Cold patch, 50 lb bag: Shop 20 bag · Dump truck 1 5
bag*. Scan a truck's or shelf's label to open it.

## A code no part has yet

The first time someone scans a part's own barcode, Crewtavo asks **Which part is it?** Pick it and
choose **Put the code on it**: from then on that code finds it. Everyone on the team can put a code
on a part that has none. Only the office (owners, admins, office and estimators) can move a code to
a part that already has another one; they see those parts in the list too.

A code can only be on one part. If it's on another part already, Crewtavo says which.

## Count with the camera

On a truck or the shop, **Count → Scan to count**. Each scan counts one, and the part turns green.
Type a number to change it. A part that isn't on the list yet is added. **Save count** as usual.

Holding the camera on the same code counts it once; move it away and back to count the next one.

## Add or move parts with the camera

In **Add parts**, **Move parts** or **Get parts**, choose **Scan parts**. Each scan adds one of that
part to the list, or one more to its line.

## Print labels

**Inventory → Labels** (the office and crew leads).

- **Parts**: those kept in stock anywhere, those on one truck or in the shop, or every item on your
  price list. Each label has the part's QR code, its name, its own barcode number if it has one and
  its category.
- **Trucks and shelves**: one label for each, with its crew or notes and *Scan to see what's here*.

Labels come as a PDF for sheets of 30 address labels on Letter paper (Avery 5160 and the same size
from other makers) or 21 on A4 (Avery L7160). Crewtavo picks the paper your country uses; change it
if your labels are the other kind. On a sheet you've already used some of, set **Start at label** to
the first one left (counting across, then down).

A label's QR code is a link to the part or place in your Crewtavo. Scanned in Crewtavo it opens
straight away. Scanned with the phone's own camera app, it opens Crewtavo in the browser; someone who
isn't signed in to your business can't see anything.

Print at actual size (100%), not "fit to page", so the labels line up with the sheet.
