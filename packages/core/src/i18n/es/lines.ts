/**
 * What the database writes on a client's quote or invoice, by its shape: an invoice's title, and a
 * line's name and description, when a function wrote them ("Deposit for Smith driveway", "Visit on
 * Dec 14, 2026", "Less deposit (invoice #12)"). They stay English in the database, as the office's
 * own screens show them; a Spanish client's document, Client Hub and Stripe invoice show them in
 * Spanish (patterns.ts translateLine). A line the business typed or changed matches no shape, and
 * stays exactly as typed. A typed line that happens to be one of these words ("Discount") is
 * translated with them.
 *
 * `from` names the functions that write each shape: core's i18n test reads their newest text, so
 * a change of wording in a migration fails there until this file follows it. The first line that
 * matches wins, so a line with fixed words comes before a looser one ("Less deposit (…)" before
 * "Less {payment} (…)").
 *
 * Captures, as in patterns.ts: {date} is "Dec 14, 2026", {month} "December 2026", {long}
 * "December 14, 2026", each rewritten in Spanish; {number} is digits; anything else (a job's title,
 * an amount, a payment's name, a promo code) is left as it is.
 */
import { PAVING_CALCULATOR_ES } from "../../paving";
import type { PatternTable } from "../patterns";

export interface LineGroup {
  from: readonly string[];
  lines: PatternTable;
}

export const LINE_GROUPS: readonly LineGroup[] = [
  {
    // private.snow_price writes the depth note create_invoice_for_job puts after a visit's date.
    from: ["public.create_invoice_for_job", "private.snow_price"],
    lines: [
      // An invoice's title.
      ["{title} ({month})", "{title} ({month})"],
      ["{title} (completed visits)", "{title} (visitas completadas)"],
      ["Retainage: {title}", "Retención: {title}"],
      // Its lines.
      ["Retainage release: {title}", "Liberación de la retención: {title}"],
      ["Amount held back on earlier invoices for this job", "Monto retenido en facturas anteriores de este trabajo"],
      ["Part of the {amount} total, tax included", "Parte del total de {amount}, impuestos incluidos"],
      ["Part of the {amount} total", "Parte del total de {amount}"],
      ["Progress billing: {title}", "Facturación por avance: {title}"],
      ["Taxed part of {pct}% of the {amount} contract", "Parte con impuestos del {pct}% del contrato de {amount}"],
      ["Untaxed part of {pct}% of the {amount} contract", "Parte sin impuestos del {pct}% del contrato de {amount}"],
      ["{pct}% of the {amount} contract", "{pct}% del contrato de {amount}"],
      ["Taxed part", "Parte con impuestos"],
      ["Untaxed part", "Parte sin impuestos"],
      ["Visit on {date}: {depth} of snow", "Visita del {date}: {depth} de nieve"],
      ["Visit on {date}: Included in the storm's price", "Visita del {date}: incluida en el precio de la tormenta"],
      ["Visit on {date}: {note}", "Visita del {date}: {note}"],
      ["Visit on {date}", "Visita del {date}"],
      ["Extra work, visit on {date}\n{note}", "Trabajo adicional, visita del {date}\n{note}"],
      ["Extra work, visit on {date}", "Trabajo adicional, visita del {date}"],
      ["Less deposit (invoice #{number})", "Menos el anticipo (factura n.º {number})"],
      ["Less progress billing (invoice #{number})", "Menos la facturación por avance (factura n.º {number})"],
      ["Less {payment} (invoice #{number})", "Menos {payment} (factura n.º {number})"],
    ],
  },
  {
    // A deposit's invoice and its line, from the job, a booking form, or a quote approved on the Hub.
    from: ["public.create_invoice_for_job", "public.confirm_form_booking", "public.hub_deposit_invoice"],
    lines: [
      ["Deposit: {title}", "Anticipo: {title}"],
      ["Deposit for {title}", "Anticipo de {title}"],
    ],
  },
  {
    from: ["private.form_booking_credit"],
    lines: [["Less deposit (invoice #{number})", "Menos el anticipo (factura n.º {number})"]],
  },
  {
    from: ["public.add_late_fees"],
    lines: [
      ["Late fee", "Recargo por pago tardío"],
      ["The invoice was due {long}", "La factura vencía el {long}"],
    ],
  },
  {
    from: ["private.fit_minimum_charge"],
    lines: [
      ["Minimum charge", "Cargo mínimo"],
      ["Brings the invoice up to our minimum", "Lleva la factura a nuestro cargo mínimo"],
    ],
  },
  {
    from: ["public.enroll_membership"],
    lines: [
      ["Membership, billed monthly", "Membresía, cobro mensual"],
      ["Membership, {number} months", "Membresía, {number} meses"],
    ],
  },
  {
    // A quote's discount, carried onto its job (and so onto the job's invoices).
    from: ["public.convert_quote_to_job"],
    lines: [
      ["Promo code {code}", "Código promocional {code}"],
      ["Discount", "Descuento"],
    ],
  },
  {
    from: ["private.apply_change_order"],
    lines: [["Change order discount", "Descuento de la orden de cambio"]],
  },
  {
    // A price set on site, on the quote.
    from: ["private.quote_option_added"],
    lines: [["Price adjustment", "Ajuste de precio"]],
  },
  {
    // A snow visit's generated title around the job's own name, and its generated clear-by note.
    from: ["private.snow_schedule_visits"],
    lines: [
      ["Salt: {title} (push {number} of {total})", "Pasada de sal: {title} (pasada {number} de {total})"],
      ["Salt: {title}", "Pasada de sal: {title}"],
      ["{title} (push {number} of {total})", "{title} (pasada {number} de {total})"],
      ["Clear by {clock}", "Despejar antes de las {clock}"],
      ["First priority", "Primera prioridad"],
      ["After the others", "Después de los demás"],
    ],
  },
  {
    // Home's "Needs attention": each item's title and the line under it (the database writes them in English).
    from: ["public.dashboard"],
    lines: [
      ["Autopay failed: {client}", "Falló el pago automático: {client}"],
      ["Charge needs your OK: Invoice #{number}", "El cobro necesita tu visto bueno: factura #{number}"],
      ["Quote #{number}: changes requested", "Cotización #{number}: se pidieron cambios"],
      ["Quote #{number} approved: convert to a job", "Cotización #{number} aprobada: conviértela en un trabajo"],
      ["Weather hold: {title}", "En pausa por clima: {title}"],
      ["Invoice #{number} is past due", "La factura #{number} está vencida"],
      ["Request #{number} waiting {days} days", "Solicitud #{number} en espera desde hace {days} días"],
      ["Estimate #{number}: book the site visit", "Estimado #{number}: agenda la visita al sitio"],
      ["Estimate #{number}: not signed yet", "Estimado #{number}: todavía sin firmar"],
      ["Invoice #{number} · {reason}", "Factura #{number} · {reason}"],
      ["Invoice #{number}", "Factura #{number}"],
      ["{amount} is over your autopay limit", "{amount} supera tu límite de pago automático"],
      ["{amount} owing", "Saldo pendiente: {amount}"],
      ["{title} · Nobody has it yet", "{title} · Nadie la tiene todavía"],
      ["Nobody has it yet", "Nadie la tiene todavía"],
      ["{client} said yes to the range · {person}", "{client} dijo que sí al rango · {person}"],
      ["{client} said yes to the range", "{client} dijo que sí al rango"],
      ["{client} · exact price out {days} days · {person}", "{client} · precio exacto enviado hace {days} días · {person}"],
      ["{client} · exact price out {days} days", "{client} · precio exacto enviado hace {days} días"],
      ["exact price out {days} days", "precio exacto enviado hace {days} días"],
    ],
  },
];


/**
 * The paving calculator's standard generated line names, item names and dropdown choices. These are
 * written by apps/web/src/features/paving/calculator.ts rather than the database, so they are not in
 * LINE_GROUPS (whose test reads the database functions). calculator.ts marks the same English with
 * msg() for the office's own catalog; this table is for canonical text already saved on a quote.
 */
export const PAVING_CALCULATOR_LINES: PatternTable = [
  ["Paving", PAVING_CALCULATOR_ES.words.paving],
  ...Object.entries(PAVING_CALCULATOR_ES.jobs),
  ...Object.entries(PAVING_CALCULATOR_ES.items),
  ...Object.entries(PAVING_CALCULATOR_ES.choices),
];

/**
 * Other canonical generated text read on a screen: a message's stored subject, whose visit title is
 * itself one of the generated shapes above. As everywhere here, names and typed titles pass through.
 */
const GENERATED_LINES: PatternTable = [
  ["Asked to change the visit on an unscheduled day: {generated}", "Se pidió cambiar la visita de un día sin programar: {generated}"],
  ["Asked to change the visit on {sentenceDate}: {generated}", "Se pidió cambiar la visita del {sentenceDate}: {generated}"],
];

/** Every shape, in order: the first that matches wins. */
export const LINES: PatternTable = [...GENERATED_LINES, ...LINE_GROUPS.flatMap((g) => g.lines), ...PAVING_CALCULATOR_LINES];
