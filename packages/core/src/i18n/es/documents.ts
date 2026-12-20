/**
 * The printed estimate and invoice documents (apps/web/src/features/documents), written to the
 * client with usted. Their fixed words only: what the business typed (line items, terms, notes,
 * the signer's own label) always stays as typed. Many of their lines are the Client Hub's, shared
 * in hub.ts; these are the document's own.
 */
import type { Catalog } from "../index";

export default {
  // EstimateDocument.tsx: the lines table, the parties, the running header and footer.
  "Qty": "Cantidad",
  "document::Amount": "Monto",
  "Nothing on it yet.": "Aún no hay nada.",
  "Bill to": "Facturar a",
  "invoice::Due {date}": "Vence el {date}",
  "No. {number}": "N.º {number}",
  "{company} · {kind} No. {number}": "{company} · {kind} n.º {number}",
  "{company} · {kind}": "{company} · {kind}",
  "continued": "continuación",
  "Page {page} of {pages}": "Página {page} de {pages}",
  // The signatures and the sentence above them.
  "By signing, you agree to this estimate and the terms on the pages that follow.": "Al firmar, acepta este estimado y los términos de las páginas que siguen.",
  "Terms and conditions": "Términos y condiciones",
  "Customer": "Cliente",
  "{company} representative": "Representante de {company}",
  "Signature of {name}": "Firma de {name}",
  "Initials": "Iniciales",
  "Initials · {date}": "Iniciales · {date}",
  // The totals and the reviews.
  "Deposit to get on the schedule": "Anticipo para apartar su lugar en la agenda",
  "{rating} on Google · {count} reviews": { one: "{rating} en Google · {count} reseña", other: "{rating} en Google · {count} reseñas" },
  "{name} · {date} · Google review": "{name} · {date} · Reseña de Google",
  // build.ts: the choice on a copy being signed, and the promo's label in the totals.
  "Your choice: {choice}": "Su elección: {choice}",
  "Promo code {code}": "Código promocional {code}",
  "Promo code {code} · off every visit": "Código promocional {code} · descuento en cada visita",
  "Promo code {code} · one-time discount": "Código promocional {code} · descuento único",
  // words.ts: the tax number under the letterhead.
  "Tax number": "Número de identificación fiscal",
  "{tax} number": "Número de {tax}",
  // letterhead.ts: the template builder's errors, to the office with tú.
  "Couldn't make a picture of the letterhead.": "No se pudo crear la imagen del membrete.",
  "That letterhead is too detailed to use. Try a simpler PDF or picture of it.": "Ese membrete tiene demasiado detalle para usarlo. Intenta con un PDF o una foto más sencilla.",
  "Move the lines to take in your letterhead's top, its bottom, or both.": "Mueve las líneas para incluir la parte superior de tu membrete, la inferior o ambas.",
} satisfies Catalog;
