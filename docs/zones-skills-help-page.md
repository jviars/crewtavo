# Zones, skills and a crew's day

Draft for crewtavo.com/docs (Scheduling → Zones, skills and capacity).

Tell Crewtavo where each crew works, what your people can do and how much a crew's day holds. The
schedule then warns you when a visit doesn't fit its crew, and suggests the crews that do. Nothing is
ever blocked or moved by itself: the warnings are there so you can decide.

## Zones

**Settings → Zones and skills → Add zone.**

- **Name and color.** The color is only for telling zones apart on the map.
- **Crews that work it.** A crew can work several zones, and a zone can have several crews. A crew
  with no zone works anywhere and is never warned about where a visit is.
- **Zip codes** (postal codes outside the US). A visit is in the zone when its property's code is
  listed. You can list the start of a code too: `462` covers every code that starts with 462, as
  Sales areas do.
- **On the map.** Click around the area and click the first point again to close it. Draw more than
  one shape if the zone is in pieces. **Move or reshape** drags a shape or its corners; **Clear**
  starts again. The other zones show faintly behind, so you can draw next to them.

A zone can have zip codes, a drawn area or both. A visit is in it when either matches. A property
needs its address found on the map (it has a pin) for the drawn area to count; one without a pin is
matched by its zip code alone.

### Send a zone's requests to a salesperson

In a zone's **⋯** menu, **Send its requests to a salesperson** adds its zip codes to that person's
sales area, so new requests from there go to them. A code another salesperson already covers stays
theirs; change it in **Settings → Sales areas**.

## Skills

**Settings → Zones and skills → Skills.** Add what the work can need, like *Irrigation*, *Tree
climbing* or a *Pesticide license*, then open a skill to say:

- **People who have it.**
- **Crews that have it as a whole**, for what comes with the crew rather than a person (a bucket
  truck, say).

Then say what the work needs:

- **A service:** Price list → the service's **⋯** → **Skills it needs**. Every job with that service
  needs it.
- **A job:** on the job, under Details, **Skills needed → Change**. The job also needs whatever its
  services need, shown there.

A visit has a skill when its crew has it, or anyone on the visit does (the people picked, or, with
nobody picked, everyone on its crew).

## A crew's day

**Settings → Crews.** Under each crew, **A full day** holds a number of hours, a number of visits, or
both. Leave them empty for no limit.

Hours count each visit's length. An anytime visit counts its job's usual visit length (60 minutes
unless the job says otherwise). Cancelled visits don't count.

## What the schedule shows

- **Booking or editing a visit:** under its crew, Crewtavo says when the visit is outside the crew's
  zones, when nobody on it has a skill it needs, and when it puts the crew over its day. Underneath,
  **Fits** (or **Fits better**) lists up to three crews with nothing wrong, the least busy first,
  with the hours each has left; click one to pick it. When none does, it says so.
- **The schedule's Day view:** when a crew's visits add up to more than its day holds, the hours at
  the top of its column turn amber with a warning sign, as in **6 of 5 h**. Point at them for the
  hours or visits.

Who can set this up: owners, admins and the office set up zones, skills and a crew's day. Estimators
can also say what a service or a job needs. Everyone on the team can see them.
