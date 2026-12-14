/**
 * The PDF a quote or invoice prints as on the server (apps/api/src/pdf), its print-error pages, and
 * the words Stripe's checkout shows for a payment's lines. Read by clients, so with usted.
 *
 * The PDF's own words (its headings, totals, signatures and dates) are the web document's, in
 * documents.ts and hub.ts, so a printed copy and the page say the same; only what the server alone says is here.
 */
import type { Catalog } from "../index";

export default {
  // routes/documentPdf.ts: the page the tab shows when there's no PDF to show.
  "Couldn't make the PDF": "No se pudo crear el PDF",
  "Close this tab and try Print again.": "Cierre esta pestaña e intente imprimir de nuevo.",
  "Print the page itself instead, from your browser's Share or File menu.": "En su lugar, imprima la página misma desde el menú Compartir o Archivo de su navegador.",
  "Or print the page itself, from your browser's Share or File menu.": "O imprima la página misma desde el menú Compartir o Archivo de su navegador.",
  "This isn't a document to print.": "Esto no es un documento para imprimir.",
  "That's a lot of PDFs at once. Wait a few minutes, then try Print again.": "Hay demasiados PDF a la vez. Espere unos minutos e intente imprimir de nuevo.",
  "This print has run out.": "Esta impresión ya caducó.",
  "This document is too big to make into a PDF.": "Este documento es demasiado grande para crear un PDF.",
  "This isn't the document this page prints.": "Este no es el documento que imprime esta página.",
  "Lots of PDFs are being made right now. Wait a minute, then try Print again.": "Se están creando muchos PDF en este momento. Espere un minuto e intente imprimir de nuevo.",
  "This document took too long to make into a PDF.": "Este documento tardó demasiado en convertirse en PDF.",
  "Something went wrong making it.": "Algo salió mal al crearlo.",
  // services/stripe.ts: the lines on the invoice Stripe shows, under what the business typed for each.
  "Discount ({code})": "Descuento ({code})",
  "Retainage held ({pct}%), billed later": "Retención del {pct}%, se factura después",
  "Already paid": "Ya pagado",
  "Tip for the crew": "Propina para la cuadrilla",
  "Rounding": "Redondeo",
  "{count} items": { one: "{count} partida", other: "{count} partidas" },
  // integrations/stripe.ts: the invoice's number as its heading field has it, a tip's line, and a booking's deposit.
  "#{number}": "n.º {number}",
  "Tip for the crew, invoice #{number}": "Propina para la cuadrilla, factura n.º {number}",
  "Deposit: {title}": "Anticipo: {title}",
} satisfies Catalog;
