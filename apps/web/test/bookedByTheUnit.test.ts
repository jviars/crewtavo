/**
 * A price list item priced by a measure ("Tar and chip surface", $2.75 per sq ft) marked Book
 * online: a booking form asks for no quantity, so a client books 1 sq ft for $2.75. The business is
 * told so where it turns Book online on (Settings → Price list) and where it offers the item on a
 * form (Bookings → the form's setup), and the client's booking page shows the unit with the price.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/publicApi", () => ({ publicFetch: async () => ({}), useTurnstile: () => ({ token: null, widget: null, reset: () => undefined }) }));
const { bookOnlineNote, bookedOnlineFlag } = await import("../src/features/settings/PriceList");
const { offeredWords } = await import("../src/features/booking/BookingAdminPage");
const { ServicePicker, PriceSummary, menuPrice } = await import("../src/features/booking/PricedBooking");

const tarAndChip = { formula: null, unit: "sq ft", unit_price: 2.75, book_online: true, book_every_weeks: null };
const mowing = { formula: null, unit: "visit", unit_price: 45, book_online: true, book_every_weeks: 1 };
const cleanup = { formula: null, unit: "ea", unit_price: 120, book_online: true, book_every_weeks: null };

describe("where the business turns on Book online", () => {
  it("says a client books one unit of an item priced by a measure, and what that comes to", () => {
    expect(bookOnlineNote(tarAndChip)).toBe("The booking form asks for no quantity: clients book 1 sq ft, for $2.75 in all.");
    expect(bookOnlineNote({ ...tarAndChip, unit: "hr", unit_price: "85.00" })).toBe("The booking form asks for no quantity: clients book 1 hr, for $85.00 in all.");
  });

  it("says nothing new about a flat price, or a price from a formula", () => {
    expect(bookOnlineNote(cleanup)).toBe("Clients can book it at this price on a booking form.");
    expect(bookOnlineNote(mowing)).toBe("Clients can book it at this price on a booking form.");
    expect(bookOnlineNote({ ...tarAndChip, formula: "area_sqft" })).toBe("Its price comes from a formula, so it can't be booked online.");
  });

  it("keeps saying so on the item's row once it's on", () => {
    expect(bookedOnlineFlag(tarAndChip)).toBe("Booked online as 1 sq ft");
    expect(bookedOnlineFlag({ ...tarAndChip, book_every_weeks: 2 })).toBe("Booked online as 1 sq ft, every 2 weeks");
    expect(bookedOnlineFlag(cleanup)).toBe("Booked online");
    expect(bookedOnlineFlag(mowing)).toBe("Booked online, every week");
    expect(bookedOnlineFlag({ ...tarAndChip, book_online: false })).toBeNull();
    expect(bookedOnlineFlag({ ...tarAndChip, formula: "area_sqft" })).toBeNull();
  });
});

describe("where the business offers it on a booking form", () => {
  it("lists an item priced by a measure as booked by one unit", () => {
    expect(offeredWords(tarAndChip)).toBe("$2.75 / sq ft, booked as 1 sq ft");
    expect(offeredWords(mowing)).toBe("$45.00 / visit, every week");
    expect(offeredWords(cleanup)).toBe("$120.00");
  });
});

describe("the client's booking page", () => {
  const menu = {
    services: [
      { id: "s-tar", name: "Tar and chip surface", description: null, unit: "sq ft", price: 2.75, taxable: false },
      { id: "s-clean", name: "Spring cleanup", description: null, unit: "ea", price: 120, taxable: false },
    ],
    every_job: [],
    tax: { name: "Tax", rate: 0 },
    minimum_charge: null,
    currency: "USD",
    deposit: null,
    max: 12,
  };

  it("shows the unit beside the price of each service to pick", () => {
    const html = renderToStaticMarkup(createElement(ServicePicker, { menu, picked: [], onChange: () => undefined, invalid: false, disabled: false }));
    expect(html).toMatch(/\$2\.75<small>\/ sq ft<\/small>/);
    // One of a thing has no unit to show.
    expect(html).toMatch(/\$120<\/span>/);
  });

  it("says in what the booking comes to that it's one unit", () => {
    const html = renderToStaticMarkup(createElement(PriceSummary, { menu, total: menuPrice(menu, ["s-tar", "s-clean"])! }));
    expect(html).toContain("<dt>Tar and chip surface (1 sq ft)</dt><dd>$2.75</dd>");
    expect(html).toContain("<dt>Spring cleanup</dt><dd>$120.00</dd>");
  });
});
