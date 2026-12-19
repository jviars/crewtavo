/**
 * A Spanish-speaking client in the Client Hub, against the Spanish test servers (the `spanish` project in
 * playwright.config.ts): their quote reads in Spanish (usted) and they approve it, then their invoice shows
 * what's owed, and what's paid once the office records it. Like sales.spec.ts and billing.spec.ts, with no
 * real Stripe. The client is made for this run with the language es.
 */
import { expect, expectAccessible, makeClient, must, test } from "./support/fixtures";
import { clientLinkToken } from "./support/spanish";

test("a Spanish-speaking client approves a quote in the Client Hub, then sees their invoice and its payment", async ({ browser, data }) => {
  const client = await makeClient(data, "Cliente");
  must(await data.db.from("clients").update({ locale: "es" }).eq("id", client.id).select("id"), "client language");

  // A quote with one priced line, sent as a link. Its amounts are ones no English test looks for: this
  // runs beside them on the demo company, and the owner's bell gets the approval with its amount.
  const quote = must(
    await data.db.from("quotes").insert({ company_id: data.id, client_id: client.id, property_id: client.propertyId, title: "Sellado de entrada", tax_rate: 0 }).select("id").single(),
    "quote",
  );
  must(await data.db.from("quote_line_items").insert({ company_id: data.id, quote_id: quote.id, name: "Sellado y relleno de grietas", quantity: 1, unit: "job", unit_price: 1375, taxable: false, sort: 0 }).select("id"), "quote line");
  const quoteToken = await clientLinkToken(data, "quote", quote.id);

  // The client opens it on a Spanish-language computer, with no account.
  const context = await browser.newContext({ locale: "es-US", timezoneId: "America/New_York" });
  const portal = await context.newPage();
  await portal.goto(`/hub/${quoteToken}`);
  const hub = portal.locator("#root");
  await expect(hub.getByText("Sellado y relleno de grietas").first()).toBeVisible();
  await expect(hub.getByRole("heading", { name: "Revisar el acuerdo" })).toBeVisible();
  await expect(portal.locator("html")).toHaveAttribute("lang", "es");
  await expect(hub.getByText("$1,375.00").first()).toBeVisible();
  await expectAccessible(portal, "la cotización en el portal del cliente");
  await hub.getByRole("button", { name: "Continuar para firmar" }).click();
  await hub.getByLabel("Su nombre completo").fill("Pat Cliente");
  // Sign on the pad: a short stroke with the mouse.
  const signaturePad = hub.getByRole("img", { name: /Firme con el dedo o el mouse/ });
  await signaturePad.scrollIntoViewIfNeeded();
  const pad = await signaturePad.boundingBox();
  await portal.mouse.move(pad!.x + 30, pad!.y + 80);
  await portal.mouse.down();
  await portal.mouse.move(pad!.x + 90, pad!.y + 50, { steps: 5 });
  await portal.mouse.move(pad!.x + 160, pad!.y + 90, { steps: 5 });
  await portal.mouse.up();
  await hub.getByRole("checkbox", { name: /Apruebo esta cotización/ }).check();
  await expectAccessible(portal, "la cotización lista para firmar");
  await hub.getByRole("button", { name: "Aprobar cotización" }).click();
  await expect(hub.getByText(/^Firmad[ao] el/)).toBeVisible();
  expect(must(await data.db.from("quotes").select("status").eq("id", quote.id).single(), "approved quote").status).toBe("approved");
  await expectAccessible(portal, "la cotización firmada");

  // An invoice for the same client, sent as a link: what's owed shows in Spanish, with no way to pay in the test stack.
  const job = must(
    await data.db.from("jobs").insert({ company_id: data.id, client_id: client.id, property_id: client.propertyId, title: "Sellado de entrada", status: "active" }).select("id").single(),
    "job",
  );
  must(await data.db.from("job_line_items").insert({ company_id: data.id, job_id: job.id, name: "Sellado de entrada", quantity: 1, unit: "job", unit_price: 2140, taxable: false }).select("id"), "job line");
  const made = must(await data.db.rpc("create_invoice_for_job", { p_job: job.id, p_kind: "standard" }), "invoice");
  const invoiceId = made as unknown as string;
  const invoiceToken = await clientLinkToken(data, "invoice", invoiceId);
  await portal.goto(`/hub/${invoiceToken}`);
  await expect(hub.getByText("Sellado de entrada").first()).toBeVisible();
  await expect(hub.getByText("Saldo pendiente").first()).toBeVisible();
  await expect(portal.locator("html")).toHaveAttribute("lang", "es");
  await expectAccessible(portal, "una factura pendiente en el portal del cliente");

  // The office records the client's check; the client's page shows it paid.
  must(
    await data.db.from("payments").insert({ company_id: data.id, invoice_id: invoiceId, client_id: client.id, amount: 2140, method: "check", received_at: new Date().toISOString(), notes: "Cheque 4417" }).select("id"),
    "payment",
  );
  await portal.reload();
  await expect(hub.getByText(/Pagada/).first()).toBeVisible();
  await expect(hub.getByRole("button", { name: /^Pagar / })).toHaveCount(0);
  await expectAccessible(portal, "una factura pagada en el portal del cliente");
  await context.close();
});
