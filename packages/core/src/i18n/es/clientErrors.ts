/**
 * Errors the same English says to the team and to a client, with the client's own Spanish (usted) beside
 * the team's (tú): "client::" lines are used for a client's request (translateError's `client` flag, and the
 * API's answers on /api/hub and /api/public). The sentence is marked with msg() where it's thrown, which
 * is what lets both lines be exact catalog lines; sentences with values in them go in errors.ts, which
 * has no second voice, so they are worded for both.
 */
import type { Catalog } from "../index";

export default {
  // routes/public.ts NO_MONEY_INVOICE: written for the office, which made the copy. A client who opens it is told to ask for the full link.
  "This copy of the link leaves out invoices and payments. Open the invoice in Crewtavo instead.": "Esta copia del enlace no incluye facturas ni pagos. Abre la factura en Crewtavo.",
  "client::This copy of the link leaves out invoices and payments. Open the invoice in Crewtavo instead.": "Esta copia del enlace no incluye facturas ni pagos. Pídale a la empresa el enlace completo.",
} satisfies Catalog;
