/**
 * What the office's activity feed (public.activity: the bell's Activity tab) says, by its verb, and
 * the English a search result carries from the database (public.global_search). The database writes
 * both as finished English; they're read by their shape (patterns.ts activityText, translateSearch)
 * and left exactly as written when no shape fits, so older rows and rows an older server still
 * writes stay readable. Written to the team, with tú where it speaks to anyone (it mostly reports).
 *
 * `from` names the database functions that write each verb: core's i18n test reads their newest text,
 * so a change of wording in a migration fails there until this file follows it. Names, titles and
 * amounts come through as they are; {long} is "December 14, 2026" and {date} "Dec 14, 2026", each
 * rewritten in Spanish; {ordinal} is "3rd". Where a possessive ("Ana's Gold plan renews on…") holds
 * two typed names, the Spanish keeps them in the order they came, so even a name with its own "'s"
 * is still all there.
 *
 * Capture names that begin with when, was, date, time, word, line, month, long, ordinal, count, number,
 * days, hours or solo are read as patterns.ts says, so a name or an amount never starts with one.
 */
import type { ActivityGroup, SearchGroup } from "../patterns";

export const ACTIVITY: readonly ActivityGroup[] = [
  // Clients
  {
    verbs: ["client.created"],
    from: ["private.activity_clients"],
    shapes: [["New client: {name}", "Cliente nuevo: {name}"]],
  },
  {
    verbs: ["client.merged"],
    from: ["public.merge_clients"],
    shapes: [["{name} merged into {other}", "{name} se combinó con {other}"]],
  },
  {
    verbs: ["request.created"],
    from: ["private.activity_requests"],
    shapes: [["New request #{number} from {client}: {title}", "Solicitud nueva #{number} de {client}: {title}"]],
  },

  // Quotes
  {
    verbs: ["quote.sent"],
    from: ["private.activity_quotes", "public.quote_exact_sent"],
    shapes: [
      ["Exact price for quote #{number} sent to {client} ({amount})", "Precio exacto de la cotización #{number} enviado a {client} ({amount})"],
      ["Quote #{number} sent to {client} ({amount})", "Cotización #{number} enviada a {client} ({amount})"],
    ],
  },
  {
    verbs: ["quote.approved"],
    from: ["private.activity_quotes"],
    shapes: [
      ["Quote #{number} approved ({amount})", "Cotización #{number} aprobada ({amount})"],
      ["Quote #{number} approved by {name} ({amount})", "Cotización #{number} aprobada por {name} ({amount})"],
    ],
  },
  {
    verbs: ["quote.changes_requested"],
    from: ["private.activity_quotes"],
    shapes: [["{client} asked for changes to quote #{number}", "{client} pidió cambios a la cotización #{number}"]],
  },
  {
    verbs: ["quote.lost"],
    from: ["private.activity_quotes"],
    shapes: [["Quote #{number} for {client} marked lost", "Cotización #{number} de {client} marcada como perdida"]],
  },
  {
    verbs: ["quote.converted"],
    from: ["private.activity_quotes"],
    shapes: [["Quote #{number} converted to a job", "Cotización #{number} convertida en trabajo"]],
  },
  {
    verbs: ["quote.viewed"],
    from: ["public.hub_opened"],
    shapes: [["{client} opened quote #{number}", "{client} abrió la cotización #{number}"]],
  },
  {
    verbs: ["quote.range_accepted"],
    from: ["public.accept_hub_range"],
    shapes: [
      ["{client} said yes to {price} to {high} for quote #{number}, leaning toward {option}", "{client} aceptó de {price} a {high} en la cotización #{number}, con preferencia por {option}"],
      ["{client} said yes to {price} to {high} for quote #{number}", "{client} aceptó de {price} a {high} en la cotización #{number}"],
    ],
  },

  // Invoices and payments
  {
    verbs: ["invoice.sent"],
    from: ["private.activity_invoices"],
    shapes: [["Invoice #{number} sent to {client} ({amount})", "Factura #{number} enviada a {client} ({amount})"]],
  },
  {
    verbs: ["invoice.paid"],
    from: ["private.activity_invoices"],
    shapes: [
      ["Invoice #{number} for {client} covered by a referral credit", "La factura #{number} de {client} se cubrió con un crédito por referidos"],
      ["Invoice #{number} for {client} had nothing to pay", "La factura #{number} de {client} no tenía nada que pagar"],
      ["Invoice #{number} paid by {client} ({amount})", "Factura #{number} pagada por {client} ({amount})"],
    ],
  },
  {
    verbs: ["invoice.overdue"],
    from: ["private.activity_invoices", "public.raise_past_due_notices"],
    shapes: [["Invoice #{number} for {client} is past due ({amount} owing)", "La factura #{number} de {client} está vencida (saldo pendiente: {amount})"]],
  },
  {
    verbs: ["invoice.written_off"],
    from: ["private.activity_invoices"],
    shapes: [["Invoice #{number} for {client} written off ({amount})", "Factura #{number} de {client} dada de baja como incobrable ({amount})"]],
  },
  {
    verbs: ["invoice.edited"],
    from: ["public.edit_invoice"],
    shapes: [
      ["Invoice #{number} for {client} edited (total still {amount})", "Se editó la factura #{number} de {client} (el total sigue en {amount})"],
      ["Invoice #{number} for {client} edited: total {amount}, was {old}", "Se editó la factura #{number} de {client}: total {amount}, antes {old}"],
    ],
  },
  {
    verbs: ["invoice.late_fee_removed"],
    from: ["public.remove_late_fee"],
    shapes: [["{amount} late fee taken off invoice #{number} for {client}", "Se quitó el recargo por pago tardío de {amount} de la factura #{number} de {client}"]],
  },
  {
    verbs: ["invoice.viewed"],
    from: ["public.hub_opened"],
    shapes: [["{client} opened invoice #{number}", "{client} abrió la factura #{number}"]],
  },
  {
    verbs: ["payment.received"],
    from: ["private.activity_payments"],
    shapes: [["{amount} payment received from {client}", "Pago de {amount} recibido de {client}"]],
  },
  {
    verbs: ["autopay.enabled"],
    from: ["private.autopay_agreed"],
    shapes: [["{client} set up autopay", "{client} configuró el pago automático"]],
  },
  {
    verbs: ["autopay.failed"],
    from: ["private.autopay_charge_status"],
    shapes: [["Autopay failed for invoice #{number} ({client})", "Falló el pago automático de la factura #{number} ({client})"]],
  },
  {
    verbs: ["autopay.charge_requested"],
    from: ["public.request_manual_charges"],
    shapes: [["Charging {amount} to {client}'s {card} for invoice #{number}", "Cobrando {amount} a {client} ({card}) por la factura #{number}"]],
  },
  {
    verbs: ["payment_method.expiring"],
    from: ["public.emit_card_expiry_alerts"],
    shapes: [["{client}'s {card} expires next month", "{client}: {card} vence el próximo mes"]],
  },
  {
    verbs: ["referral.earned"],
    from: ["private.earn_referral"],
    shapes: [
      [
        "{client} earned a {amount} referral credit: {friend} paid their first invoice. It went on invoice {invoices}.",
        "{client} ganó un crédito por referidos de {amount}: {friend} pagó su primera factura. Se aplicó a la factura {invoices}.",
      ],
      [
        "{client} earned a {amount} referral credit: {friend} paid their first invoice. It went on invoices {invoices}.",
        "{client} ganó un crédito por referidos de {amount}: {friend} pagó su primera factura. Se aplicó a las facturas {invoices}.",
      ],
      [
        "{client} earned a {amount} referral credit: {friend} paid their first invoice. {applied} went on invoice {invoices}, and {rest} goes on their next one.",
        "{client} ganó un crédito por referidos de {amount}: {friend} pagó su primera factura. {applied} se aplicó a la factura {invoices}, y {rest} se aplicará a la siguiente.",
      ],
      [
        "{client} earned a {amount} referral credit: {friend} paid their first invoice. {applied} went on invoices {invoices}, and {rest} goes on their next one.",
        "{client} ganó un crédito por referidos de {amount}: {friend} pagó su primera factura. {applied} se aplicó a las facturas {invoices}, y {rest} se aplicará a la siguiente.",
      ],
      [
        "{client} earned a {amount} referral credit: {friend} paid their first invoice. It goes on their next invoice.",
        "{client} ganó un crédito por referidos de {amount}: {friend} pagó su primera factura. Se aplicará a su siguiente factura.",
      ],
      [
        "{client} earned a {amount} referral credit: {friend} paid their first invoice. It's kept off invoices until someone applies it.",
        "{client} ganó un crédito por referidos de {amount}: {friend} pagó su primera factura. Queda aparte de las facturas hasta que alguien lo aplique.",
      ],
    ],
  },
  {
    verbs: ["referral.unpaid"],
    from: ["private.unearn_referral"],
    shapes: [
      [
        "{friend}'s invoice #{number} isn't paid anymore, so {client}'s {amount} referral credit waits for them to pay again.",
        "La factura #{number} de {friend} ya no está pagada, así que el crédito por referidos de {amount} de {client} espera a que vuelva a pagar.",
      ],
      [
        "{friend}'s invoice #{number} isn't paid anymore, but {used} of {client}'s {amount} referral credit is used already (on invoice #{used_on}). Anything left is kept off invoices until you decide.",
        "La factura #{number} de {friend} ya no está pagada, pero {used} del crédito por referidos de {amount} de {client} ya se usó (en la factura #{used_on}). Lo que quede se mantiene aparte de las facturas hasta que decidas.",
      ],
      [
        "{friend}'s invoice #{number} isn't paid anymore, but {used} of {client}'s {amount} referral credit is used already (given outside Crewtavo). Anything left is kept off invoices until you decide.",
        "La factura #{number} de {friend} ya no está pagada, pero {used} del crédito por referidos de {amount} de {client} ya se usó (se dio fuera de Crewtavo). Lo que quede se mantiene aparte de las facturas hasta que decidas.",
      ],
    ],
  },

  // Jobs
  {
    verbs: ["job.created"],
    from: ["private.activity_jobs"],
    shapes: [["Job #{number} created for {client}: {title}", "Trabajo #{number} creado para {client}: {title}"]],
  },
  {
    verbs: ["job.completed"],
    from: ["private.activity_jobs"],
    shapes: [["Job #{number} for {client} is complete", "El trabajo #{number} de {client} está terminado"]],
  },
  {
    verbs: ["job.recurring_third_visit"],
    from: ["private.activity_visits"],
    shapes: [["Job #{number} for {client} reached its {ordinal} visit", "El trabajo #{number} de {client} llegó a su visita {ordinal}"]],
  },
  {
    verbs: ["job.prices_changed"],
    from: ["public.apply_price_change", "public.undo_price_change"],
    shapes: [
      ["Price change undone on job #{number} for {client}: back to {amount} a month", "Se deshizo el cambio de precio del trabajo #{number} de {client}: otra vez {amount} al mes"],
      ["Price change undone on job #{number} for {client}: back to {amount} a visit", "Se deshizo el cambio de precio del trabajo #{number} de {client}: otra vez {amount} por visita"],
      ["Prices changed on job #{number} for {client}: {old} to {amount} a month ({changes})", "Cambió el precio del trabajo #{number} de {client}: de {old} a {amount} al mes ({changes})"],
      ["Prices changed on job #{number} for {client}: {old} to {amount} a visit ({changes})", "Cambió el precio del trabajo #{number} de {client}: de {old} a {amount} por visita ({changes})"],
    ],
  },

  // Visits
  {
    verbs: ["visit.completed", "visit.started", "visit.en_route"],
    from: ["private.activity_visits"],
    shapes: [
      ["Visit completed: {generated} ({client})", "Visita terminada: {generated} ({client})"],
      ["Visit completed: {generated}", "Visita terminada: {generated}"],
      ["Visit started: {generated} ({client})", "Visita iniciada: {generated} ({client})"],
      ["Visit started: {generated}", "Visita iniciada: {generated}"],
      ["On the way: {generated} ({client})", "En camino: {generated} ({client})"],
      ["On the way: {generated}", "En camino: {generated}"],
    ],
  },
  {
    verbs: ["visit.missed"],
    from: ["public.report_visit_miss"],
    shapes: [
      ["Couldn't be done: {generated} ({client})", "No se pudo hacer: {generated} ({client})"],
      ["Couldn't be done: {generated}", "No se pudo hacer: {generated}"],
    ],
  },
  {
    verbs: ["visit.scheduled", "visit.rescheduled", "visit.cancelled"],
    from: ["private.visit_notice"],
    shapes: [
      ["Visit booked: {generated} ({client})", "Visita programada: {generated} ({client})"],
      ["Visit moved: {generated} ({client})", "Visita movida: {generated} ({client})"],
      ["Visit cancelled: {generated} ({client})", "Visita cancelada: {generated} ({client})"],
    ],
  },
  {
    verbs: ["visit.cancel_requested", "visit.move_requested"],
    from: ["private.visit_change_requested"],
    shapes: [
      ["{client} asked to cancel {generated}", "{client} pidió cancelar {generated}"],
      ["{client} asked to move {generated}", "{client} pidió mover {generated}"],
    ],
  },
  {
    verbs: ["visit.reminder"],
    from: ["public.emit_visit_reminders"],
    shapes: [["Reminder due: {generated}", "Recordatorio pendiente: {generated}"]],
  },
  {
    verbs: ["snow.scheduled", "snow.completed"],
    from: ["private.snow_schedule_visits", "private.snow_visit_done"],
    shapes: [
      ["Snow service scheduled: {generated}", "Servicio de nieve programado: {generated}"],
      ["Snow service done: {generated}", "Servicio de nieve terminado: {generated}"],
    ],
  },

  // Memberships (the dates are "December 14, 2026")
  {
    verbs: ["membership.started"],
    from: ["public.enroll_membership"],
    shapes: [["{client} joined {plan}", "{client} se unió a {plan}"]],
  },
  {
    verbs: ["membership.renewing"],
    from: ["public.membership_upkeep"],
    shapes: [["{client}'s {plan} renews on {long}", "{client}: la membresía {plan} se renueva el {long}"]],
  },
  {
    verbs: ["membership.ending"],
    from: ["public.membership_upkeep"],
    shapes: [["{client}'s {plan} ends on {long}", "{client}: la membresía {plan} termina el {long}"]],
  },
  {
    verbs: ["membership.renewed"],
    from: ["public.membership_upkeep"],
    shapes: [["{client}'s {plan} renewed to {long}", "{client}: la membresía {plan} se renovó hasta el {long}"]],
  },
  {
    verbs: ["membership.ended"],
    from: ["public.membership_upkeep", "public.end_membership"],
    shapes: [
      ["{client}'s {plan} was ended", "{client}: se terminó la membresía {plan}"],
      ["{client}'s {plan} ended", "{client}: la membresía {plan} terminó"],
    ],
  },
  {
    verbs: ["membership.cancelled"],
    from: ["public.hub_cancel_membership"],
    shapes: [["{client} cancelled {plan} from the Client Hub", "{client} canceló {plan} desde el Portal del cliente"]],
  },

  // Subcontractors' offers
  {
    verbs: ["sub_offer.sent"],
    from: ["private.sub_offer_told"],
    shapes: [
      ["New price for {job} sent to {sub} ({price}, was {old})", "Precio nuevo de {job} enviado a {sub} ({price}, antes {old})"],
      ["{job} offered to {sub} ({price})", "{job} ofrecido a {sub} ({price})"],
    ],
  },
  {
    verbs: ["sub_offer.accepted"],
    from: ["private.sub_offer_told"],
    shapes: [
      ["{sub} accepted the new price for {job} ({price}, was {old})", "{sub} aceptó el precio nuevo de {job} ({price}, antes {old})"],
      ["{sub} accepted {job} ({price})", "{sub} aceptó {job} ({price})"],
    ],
  },
  {
    verbs: ["sub_offer.declined"],
    from: ["private.sub_offer_told"],
    shapes: [
      ["{sub} declined the new price for {job} ({price}): {reason}", "{sub} rechazó el precio nuevo de {job} ({price}): {reason}"],
      ["{sub} declined the new price for {job} ({price})", "{sub} rechazó el precio nuevo de {job} ({price})"],
      ["{sub} declined {job} ({price}): {reason}", "{sub} rechazó {job} ({price}): {reason}"],
      ["{sub} declined {job} ({price})", "{sub} rechazó {job} ({price})"],
    ],
  },
  {
    verbs: ["sub_offer.expired"],
    from: ["private.sub_offer_told"],
    shapes: [
      ["The new price for {job} ({price}) ran out before {sub} answered", "El precio nuevo de {job} ({price}) venció antes de que {sub} respondiera"],
      ["{sub} didn't answer the offer for {job} in time", "{sub} no respondió a tiempo la oferta de {job}"],
    ],
  },

  // Equipment
  {
    verbs: ["equipment.added"],
    from: ["private.equipment_activity"],
    shapes: [["New equipment: {name}", "Maquinaria nueva: {name}"]],
  },
  {
    verbs: ["equipment.serviced"],
    from: ["private.equipment_log_sync"],
    shapes: [["Maintenance on {name}", "Mantenimiento de {name}"]],
  },
  {
    verbs: ["equipment.repaired"],
    from: ["private.equipment_log_sync"],
    shapes: [["Repair on {name}", "Reparación de {name}"]],
  },

  // What an AI assistant did on someone's behalf. A row that did several things at once ("added Ana as Office, removed Bo") stays English.
  {
    verbs: ["assistant.time"],
    from: ["private.assistant_time_notice"],
    shapes: [
      ["{name}'s AI assistant added time for {person}", "El asistente de IA de {name} agregó tiempo para {person}"],
      ["{name}'s AI assistant deleted time for {person}", "El asistente de IA de {name} eliminó tiempo de {person}"],
      ["{name}'s AI assistant approved {person}'s time", "El asistente de IA de {name} aprobó el tiempo de {person}"],
      ["{name}'s AI assistant took back approval of {person}'s time", "El asistente de IA de {name} quitó la aprobación del tiempo de {person}"],
      ["{name}'s AI assistant changed {person}'s time", "El asistente de IA de {name} cambió el tiempo de {person}"],
    ],
  },
  {
    verbs: ["assistant.team"],
    from: ["private.assistant_team_notice"],
    shapes: [
      ["{name}'s AI assistant added {person} as {wordLevel}", "El asistente de IA de {name} agregó a {person} como {wordLevel}"],
      ["{name}'s AI assistant removed {solo}", "El asistente de IA de {name} quitó a {solo}"],
      ["{name}'s AI assistant changed {person}'s role to {wordLevel}", "El asistente de IA de {name} cambió el rol de {person} a {wordLevel}"],
      ["{name}'s AI assistant gave {person} access back", "El asistente de IA de {name} le devolvió el acceso a {person}"],
      ["{name}'s AI assistant took away {person}'s access", "El asistente de IA de {name} le quitó el acceso a {person}"],
      ["{name}'s AI assistant changed {person}'s pay rate", "El asistente de IA de {name} cambió la tarifa de pago de {person}"],
      ["{name}'s AI assistant deleted the {role} role", "El asistente de IA de {name} eliminó el rol {role}"],
      ["{name}'s AI assistant saved the {role} role", "El asistente de IA de {name} guardó el rol {role}"],
    ],
  },
  {
    // Admin-level access given by a person (routes/account.ts noteAdminGrant): an invite, someone's new
    // role or access back, or a role made admin-level. A custom role's name passes through as written.
    verbs: ["team.admin_access"],
    from: [],
    shapes: [
      ["{name} invited {email} as {wordLevel}", "{name} invitó a {email} como {wordLevel}"],
      ["{name} made {person} Owner", "{name} hizo a {person} Dueño"],
      ["{name} made {person} Admin", "{name} hizo a {person} Administrador"],
      ["{name} made {person} Office", "{name} hizo a {person} Oficina"],
      ["{name} made {person} Estimator", "{name} hizo a {person} Estimador"],
      ["{name} made {person} Crew lead", "{name} hizo a {person} Jefe de cuadrilla"],
      ["{name} made {person} Field crew", "{name} hizo a {person} Cuadrilla de campo"],
      ["{name} gave {person} their access back, as {wordLevel}", "{name} le devolvió el acceso a {person}, como {wordLevel}"],
      ["{name} made the {role} role, with admin access", "{name} creó el rol {role}, con acceso de administrador"],
      ["{name} gave the {role} role admin access", "{name} le dio acceso de administrador al rol {role}"],
      ["{name} made {person} {wordLevel}", "{name} hizo a {person} {wordLevel}"],
    ],
  },
];

/** The same sentences, as the database puts them in an owner's notification when an assistant changed the team. */
export const ASSISTANT_TEAM_BODIES = ACTIVITY.find((g) => g.verbs.includes("assistant.team"))!.shapes;

/** Roles the database writes by name (private.assistant_team_notice), and the paperwork words for equipment. */
export const ACTIVITY_WORDS: Record<string, string> = {
  Owner: "Dueño",
  Admin: "Administrador",
  Office: "Oficina",
  Estimator: "Estimador",
  "Crew lead": "Jefe de cuadrilla",
  "Field crew": "Cuadrilla de campo",
};

/** What a search result carries from the database (public.global_search). */
export const SEARCH: readonly SearchGroup[] = [
  { kind: "invoice", from: ["public.global_search"], titles: [["Invoice #{number}", "Factura #{number}"]] },
  {
    // A file's subtitle starts with what it's on: "Job #12 · Ana Ortiz", "Quote #4", "Company files".
    kind: "file",
    from: ["public.global_search"],
    pieces: "first",
    subtitles: [
      ["Job #{number}", "Trabajo #{number}"],
      ["Quote #{number}", "Cotización #{number}"],
      ["Company files", "Archivos de la empresa"],
    ],
  },
  // A guide's subtitle ends in "Draft" when it isn't published: "Safety · Draft".
  { kind: "kb", from: ["public.global_search"], pieces: "last", subtitles: [["Draft", "Borrador"]] },
  { kind: "rule", from: ["public.global_search"], pieces: "whole", subtitles: [["On", "Activada"], ["Off", "Apagada"]] },
  { kind: "chat", from: ["public.global_search"], titles: [["Linked job", "Trabajo vinculado"]] },
];
