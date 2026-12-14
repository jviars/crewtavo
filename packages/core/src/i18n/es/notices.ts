/**
 * Notifications to the team, by their kind and English shape (patterns.ts): the bell, push, email
 * and texts show them in the reader's language. Each group is one kind of notification
 * (notifications.kind) and names the database functions that write it; the English is exactly
 * what those write, and packages/core/test/i18n.test.ts holds every line against the functions'
 * own text in supabase/migrations, so a change of wording there fails the test until this follows.
 *
 * The more particular shape of two goes first. A kind with no group here (a client's message, an
 * automation's alert, anything for the office) stays in English.
 */
import type { NoticeGroup, PatternTable } from "../patterns";

/** One change to someone's schedule: a notification's title when it's the only one, and a line of its body. */
const SCHEDULE_LINES: PatternTable = [
  ["You're on {title}: {when}", "Te pusieron en {title}: {when}"],
  ["You're on {title}: no date yet", "Te pusieron en {title}: todavía sin fecha"],
  ["You're off {title} ({when})", "Te quitaron de {title} ({when})"],
  ["You're off {title} (no date yet)", "Te quitaron de {title} (todavía sin fecha)"],
  ["{title} on {when} was cancelled", "Se canceló {title} del {when}"],
  ["{title} is off the schedule for now (was {was})", "{title} salió de la agenda por ahora (era el {was})"],
  ["{title} moved to {when} (was {was})", "{title} se movió al {when} (era el {was})"],
  ["{title} now starts {when}", "{title} ahora empieza el {when}"],
  ["The upcoming visits for job #{number} ({title}) changed", "Cambiaron las próximas visitas del trabajo #{number} ({title})"],
  // Plans added to a job the crew works on
  ["New version of {file} for job #{number} ({title}): {revision}", "Nueva versión de {file} para el trabajo #{number} ({title}): {revision}"],
  ["New version of {file} for job #{number} ({title})", "Nueva versión de {file} para el trabajo #{number} ({title})"],
  ["{file} added to job #{number} ({title})", "Se agregó {file} al trabajo #{number} ({title})"],
];

export const NOTICES: readonly NoticeGroup[] = [
  // A crew member's schedule
  {
    kind: "schedule",
    from: ["private.notify_schedule", "private.schedule_line_taken_back", "private.notify_on_visit", "private.visit_change_notify", "private.visit_delete_notify", "private.recurring_change_notify", "private.plan_files_notify", "private.visit_when"],
    titles: [["{count} changes to your schedule", "{count} cambios en tu agenda"], ...SCHEDULE_LINES],
    bodies: SCHEDULE_LINES,
  },

  // The clock
  {
    kind: "time",
    from: ["public.clock_upkeep", "private.time_entry_changed"],
    titles: [
      // Someone else changed or deleted their time (the record of it is on Timesheets, under History).
      ["{name} changed your time on {date}", "{name} cambió tu tiempo del {date}"],
      ["{name} deleted your time on {date}", "{name} eliminó tu tiempo del {date}"],
      ["Your clock was stopped for you", "Tu reloj se paró solo"],
      ["Your clock is still running", "Tu reloj sigue corriendo"],
      ["{name}'s clock is still running", "El reloj de {name} sigue corriendo"],
    ],
    bodies: [
      ["It was running since {time}.", "Estaba corriendo desde las {time}."],
      ["It was {time} to {time2}.", "Era de las {time} a las {time2}."],
      ["It's now running since {time}.", "Ahora corre desde las {time}."],
      ["It's now {time} to {time2}.", "Ahora es de las {time} a las {time2}."],
      ["It's now marked as {wordType}.", "Ahora está marcado como {wordType}."],
      // Their reason, in their own words.
      ["Why: {reason}", "Motivo: {reason}"],
      ["It had been running since {time}, so it was stopped at {time2}. Fix the end time on Timesheets if that's wrong.", "Estaba corriendo desde las {time}, así que se paró a las {time2}. Corrige la hora de salida en Hojas de horas si no está bien."],
      ["It started at {time} and was still running, so it was stopped at {time2}. Fix the end time on Timesheets if that's wrong.", "Empezó a las {time} y seguía corriendo, así que se paró a las {time2}. Corrige la hora de salida en Hojas de horas si no está bien."],
      // The database writes "1 hours".
      ["On the clock since {time}, 1 hours ago. Stop it if the day is done.", "En el reloj desde las {time}, hace 1 hora. Páralo si ya terminó el día."],
      ["On the clock since {time}, {hours} hours ago. Stop it if the day is done.", "En el reloj desde las {time}, hace {hours} horas. Páralo si ya terminó el día."],
      ["Started at {time}, 1 hours ago. Stop it if the day is done.", "Empezó a las {time}, hace 1 hora. Páralo si ya terminó el día."],
      ["Started at {time}, {hours} hours ago. Stop it if the day is done.", "Empezó a las {time}, hace {hours} horas. Páralo si ya terminó el día."],
    ],
  },

  // Team chat. The body is the message itself, in its writer's words: never translated.
  {
    kind: "chat",
    from: ["private.chat_notify_mentions", "private.chat_files_line"],
    titles: [
      // A direct message, to one person or a group.
      ["{name} messaged you and 1 other", "{name} les escribió a ti y a 1 persona más"],
      ["{name} messaged you and {count} others", "{name} les escribió a ti y a {count} personas más"],
      ["{name} messaged you", "{name} te escribió"],
      ["{name} replied to you in {where}", "{name} te respondió en {where}"],
      ["{name} mentioned you in {where}", "{name} te mencionó en {where}"],
      ["{name} replied in a thread in {where}", "{name} respondió en un hilo de {where}"],
      ["{name} posted in {where}", "{name} publicó en {where}"],
    ],
    bodies: [
      ["Sent a photo", "Envió una foto"],
      ["Sent a voice note", "Envió una nota de voz"],
      ["Sent a file", "Envió un archivo"],
    ],
    freeBody: true,
  },
  // Team chat: a reminder someone set about a message (its body is the message's own words), and a
  // message they scheduled that couldn't be sent, with why.
  {
    kind: "chat_reminder",
    from: ["public.chat_send_due_reminders"],
    titles: [
      ["Reminder: your message in {where}", "Recordatorio: tu mensaje en {where}"],
      ["Reminder: a message in {where}", "Recordatorio: un mensaje en {where}"],
      ["Reminder: {name}'s message in {where}", "Recordatorio: el mensaje de {name} en {where}"],
    ],
    bodies: [
      ["A photo or a file", "Una foto o un archivo"],
      ["A linked job", "Un trabajo vinculado"],
    ],
    freeBody: true,
  },
  {
    kind: "chat_scheduled",
    from: ["public.chat_send_due"],
    titles: [["Your scheduled message to {where} wasn't sent", "Tu mensaje programado para {where} no se envió"]],
    bodies: [
      ["You can't post in {where} any more.", "Ya no puedes publicar en {where}."],
      ["It couldn't be sent: {reason}", "No se pudo enviar: {reason}"],
    ],
  },

  // A sub's job offers and pay
  {
    kind: "jobs",
    from: ["private.tell_sub", "private.sub_offer_told", "private.job_pay_sub_notices"],
    titles: [
      ["New price for {job}: {price} (was {old}). Answer by {when}. Open Crewtavo to accept or decline.", "Precio nuevo para {job}: {price} (antes {old}). Responde antes del {when}. Abre Crewtavo para aceptar o rechazar."],
      ["New price for {job}: {price} (was {old}). Open Crewtavo to accept or decline.", "Precio nuevo para {job}: {price} (antes {old}). Abre Crewtavo para aceptar o rechazar."],
      ["{line}. Answer by {when}. Open Crewtavo to accept or decline.", "{line}. Responde antes del {when}. Abre Crewtavo para aceptar o rechazar."],
      ["{line}. Open Crewtavo to accept or decline.", "{line}. Abre Crewtavo para aceptar o rechazar."],
      ["The new price for {job} was withdrawn", "Se retiró el precio nuevo para {job}"],
      ["The offer for {job} was withdrawn", "Se retiró la oferta para {job}"],
      ["Your price for {job} is now {price} (was {old})", "Tu precio para {job} ahora es {price} (antes {old})"],
      ["{job} is yours at {price}", "{job} es tuyo por {price}"],
      ["Owed: {amount} for {job}", "Pendiente: {amount} por {job}"],
      ["Paid {amount} on {date}", "Pagado {amount} el {date}"],
    ],
    bodies: [
      ["New job offer.", "Nueva oferta de trabajo."],
      ["If you don't accept it, the price you agreed stands.", "Si no lo aceptas, se queda el precio que acordaste."],
      ["The price you agreed ({price}) stands.", "Se queda el precio que acordaste ({price})."],
      ["You don't need to do anything.", "No tienes que hacer nada."],
      ["The office agreed the new price with you.", "La oficina acordó contigo el precio nuevo."],
      ["The office agreed it with you. It's on My day.", "La oficina lo acordó contigo. Ya está en Mi día."],
      ["The work's done. We'll let you know when it's paid.", "El trabajo está terminado. Te avisamos cuando se pague."],
      ["{job}, by check.", "{job}, con cheque."],
      ["{job}, by bank transfer.", "{job}, por transferencia bancaria."],
      ["{job}, in cash.", "{job}, en efectivo."],
      ["{job}, by card or payment app.", "{job}, con tarjeta o aplicación de pago."],
      ["{job}, through payroll.", "{job}, por nómina."],
      // Paid some other way: the job's title and a period.
      ["{job}.", "{job}."],
    ],
  },

  // A sub's paperwork running out, told to the sub ("the new one" is the document, whatever it's called)
  {
    kind: "subs",
    from: ["public.emit_sub_document_alerts"],
    titles: [
      ["Your {wordDoc} has run out", "Tu {wordDoc} venció"],
      ["Your {wordDoc} ends today", "Tu {wordDoc} vence hoy"],
      ["Your {wordDoc} ends tomorrow", "Tu {wordDoc} vence mañana"],
      ["Your {wordDoc} ends in {days} days", "Tu {wordDoc} vence en {days} días"],
    ],
    bodies: [
      ["It ended {date}. Send us the new one under My paperwork.", "Venció el {date}. Envíanos el documento nuevo en Mis documentos."],
      ["It ends {date}. Send us the new one under My paperwork.", "Vence el {date}. Envíanos el documento nuevo en Mis documentos."],
    ],
  },

  // A crew lead's crew's machines
  {
    kind: "equipment",
    from: ["public.emit_equipment_alerts"],
    titles: [
      ["{plan} is overdue on {machine}", "{plan} está atrasado en {machine}"],
      ["{plan} is coming due on {machine}", "{plan} ya casi toca en {machine}"],
    ],
    bodies: [
      ["Due {date} or at {reading} {wordMeter} (now {now})", "Toca el {date} o al llegar a {reading} {wordMeter} (ahora {now})"],
      ["Due {date} or at {reading} {wordMeter}", "Toca el {date} o al llegar a {reading} {wordMeter}"],
      ["Due at {reading} {wordMeter} (now {now})", "Toca al llegar a {reading} {wordMeter} (ahora {now})"],
      ["Due at {reading} {wordMeter}", "Toca al llegar a {reading} {wordMeter}"],
      ["Due {date}", "Toca el {date}"],
    ],
  },

  // A client asking to move or cancel, told to the crew lead. Their reason and message are theirs: as written.
  {
    kind: "client",
    from: ["private.visit_change_requested"],
    titles: [
      ["{client} asked to cancel {title}", "{client} pidió cancelar {title}"],
      ["{client} asked to move {title}", "{client} pidió mover {title}"],
    ],
    bodies: [
      ["Booked {when}. No reason given.", "Programada el {when}. No dio motivo."],
      ["Booked {when}. Reason: {reason}", "Programada el {when}. Motivo: {reason}"],
      ["Booked {when}. Asked for {when2}.", "Programada el {when}. Pidió el {when2}."],
      ["Booked {when}. {message}", "Programada el {when}. {message}"],
    ],
  },

  // Chunk 2a: home, requests, clients, pipeline
  // A request handed to someone: the client and where, as the database writes them, are the body
  {
    kind: "request",
    from: ["private.request_handed"],
    titles: [["Request #{number} is yours: {title}", "La solicitud #{number} es tuya: {title}"]],
    bodies: [],
    freeBody: true,
  },

  // Chunk 2c: jobs, schedule. What a job tells the office as its visits finish and its payments are made, with tú
  {
    kind: "job",
    from: ["private.job_notify", "private.job_visits_finished", "private.visit_unstarts_work", "public.make_due_installments", "private.make_installment", "private.installment_name"],
    titles: [
      ["{name} is finished. Mark work complete to charge their card", "{name} está terminado. Marca el trabajo terminado para cobrar su tarjeta"],
      ["{name} has had its last visit finished", "Se terminó la última visita de {name}"],
      ["{name} is finished and ready to invoice", "{name} está terminado y listo para facturar"],
      ["Payment {number} of {count} for job #{number2} wasn't sent", "No se envió el pago {number} de {count} del trabajo #{number2}"],
      ["Payment {number} of {count} for job #{number2} couldn't be invoiced", "No se pudo facturar el pago {number} de {count} del trabajo #{number2}"],
    ],
    bodies: [
      ["It's on autopay, so it wasn't marked complete for you. Pressing Mark work complete on the job charges {method}.", "Tiene pago automático, así que no se marcó terminado por ti. Si marcas el trabajo terminado, se cobra a {method}."],
      ["Press Mark work complete on the job when it's ready to invoice.", "Marca el trabajo terminado cuando esté listo para facturar."],
      ["Its last visit was finished, so the work was marked complete.", "Se terminó su última visita, así que el trabajo se marcó terminado."],
      ["The visit that started the work was put back, and its invoice had been changed, so it's in Drafts for you to send or delete.", "Se regresó la visita con la que empezó el trabajo y su factura ya tenía cambios, así que está en Borradores para que la envíes o la elimines."],
      ["{reason}. It was tried three times and won't be tried again by itself. Invoice it from the job when it's sorted out.", "{reason}. Se intentó tres veces y no se volverá a intentar solo. Factúralo desde el trabajo cuando se arregle."],
      ["{reason}. Invoice it from the job when it's sorted out.", "{reason}. Factúralo desde el trabajo cuando se arregle."],
    ],
  },

  // Chunk 2b: quotes, invoices
  // A quote sent, approved or sent back for changes, over the amount the business asked to hear about
  {
    kind: "quote",
    from: ["private.quote_alert"],
    titles: [
      ["Quote #{number} for {amount} was sent to {client}", "La cotización #{number} por {amount} se envió a {client}"],
      ["{client} approved quote #{number} for {amount}", "{client} aprobó la cotización #{number} por {amount}"],
      ["{client} asked for changes to quote #{number} for {amount}", "{client} pidió cambios en la cotización #{number} por {amount}"],
    ],
    bodies: [["{title}. It's at or above the {amount} you asked to hear about.", "{title}. Llega a {amount} o más, el monto desde el cual pediste que te avisemos."]],
  },
  // A client approved a quote online and the deposit isn't paid
  {
    kind: "invoice",
    from: ["private.deposit_unpaid_notify", "public.tell_unpaid_deposits", "public.hub_deposit_invoice"],
    titles: [
      ["{client} hasn't paid the {amount} deposit on quote #{number}", "{client} no ha pagado el anticipo de {amount} de la cotización #{number}"],
      ["{client} owes a {amount} deposit on quote #{number}", "{client} debe un anticipo de {amount} en la cotización #{number}"],
    ],
    bodies: [
      ["They approved it online but the deposit isn't paid yet. Invoice #{number} is for it.", "El cliente la aprobó en línea, pero el anticipo todavía no está pagado. La factura #{number} es la del anticipo."],
      ["They approved it online. Invoice #{number} is for the deposit: record the payment on it when it comes in.", "El cliente la aprobó en línea. La factura #{number} es la del anticipo: registra el pago ahí cuando llegue."],
    ],
  },
  // A job's payment (installment) turned into an invoice that waits in Drafts
  {
    kind: "invoice",
    from: ["private.make_installment", "private.installment_name"],
    titles: [["Payment {number} of {count} for job #{number2} is ready to send", "El pago {number} de {count} del trabajo #{number2} está listo para enviar"]],
    bodies: [["Invoice #{number} for {amount} to {client} is in Drafts.", "La factura #{number} por {amount} para {client} está en Borradores."]],
  },
  // A job's payment that went out by itself and couldn't be sent
  {
    kind: "invoice",
    from: ["public.installment_sent", "private.installment_name", "public.make_due_installments"],
    titles: [["Payment {number} of {count} for job #{number2} wasn't sent", "El pago {number} de {count} del trabajo #{number2} no se envió"]],
    bodies: [["{wordReason}. It's in Drafts: send it from the invoice.", "{wordReason}. Está en Borradores: envíala desde la factura."]],
  },
  // A job's payment that couldn't be turned into an invoice
  {
    kind: "job",
    from: ["private.make_installment", "public.make_due_installments", "private.job_notify", "private.installment_name"],
    titles: [["Payment {number} of {count} for job #{number2} couldn't be invoiced", "El pago {number} de {count} del trabajo #{number2} no se pudo facturar"]],
    bodies: [
      ["{wordReason}. It was tried three times and won't be tried again by itself. Invoice it from the job when it's sorted out.", "{wordReason}. Se intentó tres veces y no se volverá a intentar solo. Factúralo desde el trabajo cuando se resuelva."],
      ["{wordReason}. Invoice it from the job when it's sorted out.", "{wordReason}. Factúralo desde el trabajo cuando se resuelva."],
    ],
  },
  // Monthly jobs waiting for their invoice (nothing goes out by itself)
  {
    kind: "invoice",
    from: ["public.emit_invoice_reminders"],
    titles: [
      ["{job} needs its {wordMonth} invoice", "{job} necesita su factura de {wordMonth}"],
      ["{count} monthly jobs need their {wordMonth} invoice", "{count} trabajos mensuales necesitan su factura de {wordMonth}"],
    ],
    bodies: [["Review and send from Invoices. Nothing goes out by itself.", "Revisa y envía desde Facturas. No sale nada por sí solo."]],
  },

  // Autopay: a client turned it off, a card went away, the Stripe account changed. (These come before
  // "Autopay needs {client}" below, which would also read "Autopay needs setting up again for 3 clients".)
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_agreement_changed", "private.autopay_method_changed", "public.autopay_account_left"],
    titles: [
      ["{client} turned off autopay", "{client} desactivó el pago automático"],
      ["{client}'s card was removed", "Se eliminó la tarjeta de {client}"],
      ["Autopay needs setting up again for 1 client", "Hay que volver a configurar el pago automático de 1 cliente"],
      ["Autopay needs setting up again for {count} clients", "Hay que volver a configurar el pago automático de {count} clientes"],
    ],
    bodies: [
      ["Their invoices go out with the Pay link again.", "Sus facturas vuelven a salir con el enlace de pago."],
      ["It was taken off in Stripe, so autopay is paused until they add another.", "Se quitó en Stripe, así que el pago automático queda en pausa hasta que agreguen otra."],
      ["Their saved cards were in the Stripe account you switched from: {names}", "Sus tarjetas guardadas estaban en la cuenta de Stripe de la que cambiaste: {names}"],
    ],
  },
  // A charge that failed, and when it will be tried again
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_charge_status"],
    titles: [["Autopay failed: {client}", "Falló el pago automático: {client}"]],
    bodies: [["Invoice #{number} · {wordReason}. We'll try again on {date}.", "Factura #{number} · {wordReason}. Lo intentaremos de nuevo el {date}."]],
  },
  // A charge that needs the client to do something
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_charge_status"],
    titles: [["Autopay needs {client}", "Pago automático: {client} tiene que actuar"]],
    bodies: [
      ["Their bank payment didn't go through, so autopay is paused until they update it.", "Su pago bancario no se completó, así que el pago automático queda en pausa hasta que lo actualicen."],
      ["The card was declined, so they were sent the Pay link and a way to update their card.", "Se rechazó la tarjeta, así que se les envió el enlace de pago y una forma de actualizar su tarjeta."],
      ["The card was declined twice, so autopay is paused until they update it.", "Se rechazó la tarjeta dos veces, así que el pago automático queda en pausa hasta que la actualicen."],
      ["Their bank wants them to confirm the payment.", "Su banco les pide que confirmen el pago."],
      // The reason the payment processor gave, as it gave it.
      ["{wordReason}", "{wordReason}"],
    ],
  },
  // A charge over the business's autopay limit, waiting for approval
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_charge_status"],
    titles: [["Approve a {amount} charge for {client}", "Aprueba un cobro de {amount} para {client}"]],
    bodies: [
      ["It's over your autopay limit, so it waits for your OK.", "Pasa de tu límite de pago automático, así que espera tu visto bueno."],
      ["{wordReason}", "{wordReason}"],
    ],
  },
  // An invoice autopay gave up on: send it the usual way
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_charge_status"],
    titles: [["Send invoice #{number} to {client} the usual way", "Envía la factura #{number} a {client} de la forma de siempre"]],
    bodies: [["{wordReason}", "{wordReason}"]],
  },
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_charge_status"],
    titles: [["Invoice #{number} for {client} wasn't charged", "No se cobró la factura #{number} de {client}"]],
    bodies: [["{wordReason}. It's owed as usual; send a reminder if they need the Pay link.", "{wordReason}. Sigue pendiente como siempre; manda un recordatorio si necesitan el enlace de pago."]],
  },
  // An invoice over the bank-account limit: the client pays it themselves
  {
    kind: "autopay",
    from: ["private.autopay_notify", "private.autopay_to_client", "public.autopay_sent"],
    titles: [
      ["Invoice #{number} went to {client} to pay", "La factura #{number} se envió a {client} para que la pague"],
      ["Send invoice #{number} to {client}", "Envía la factura #{number} a {client}"],
    ],
    bodies: [
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. They were sent the invoice to pay themselves.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. Se les envió la factura para que la paguen ellos mismos."],
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. It couldn't be sent to them ({reason}), so send it from the invoice.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. No se les pudo enviar ({reason}), así que envíala desde la factura."],
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. Look it over before you send it: {wordLook}.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. Revísala antes de enviarla: {wordLook}."],
    ],
  },
];

/** Words the database drops into those sentences (private.sub_document_words, equipment meters). */
export const NOTICE_WORDS: Record<string, string> = {
  "W-9": "W-9",
  "liability insurance": "seguro de responsabilidad civil",
  "workers' comp certificate": "certificado de compensación laboral",
  "workers' comp exemption": "exención de compensación laboral",
  license: "licencia",
  document: "documento",
  hours: "horas",
  miles: "millas",
  // What a time entry is marked as (private.time_entry_changed)
  "a visit": "visita",
  "an assessment": "evaluación",
  driving: "manejo",
  "shop time": "tiempo en el taller",
  "a break": "descanso",
  "other work": "otro trabajo",
  // Months: in a database error (create_invoice_for_job) and the invoice reminders
  January: "enero",
  February: "febrero",
  March: "marzo",
  April: "abril",
  May: "mayo",
  June: "junio",
  July: "julio",
  August: "agosto",
  September: "septiembre",
  October: "octubre",
  November: "noviembre",
  December: "diciembre",
  "The card was declined": "Se rechazó la tarjeta",
  "Autopay was called off": "Se canceló el pago automático",
  "Autopay was turned off": "Se desactivó el pago automático",
  "Autopay is paused": "El pago automático está en pausa",
  "The card was removed": "Se eliminó la tarjeta",
  "A visit on it was reopened": "Se reabrió una visita de la factura",
  "Merged into the next charge": "Se juntó con el próximo cobro",
  "It couldn't be sent": "No se pudo enviar",
  "It may not have gone out: the server stopped while sending it": "Puede que no haya salido: el servidor se detuvo al enviarla",
  "It comes to $0.00, so there's nothing to invoice": "Da $0.00, así que no hay nada que facturar",
  "Includes visits from before autopay started": "Incluye visitas de antes de que empezara el pago automático",
  "Includes visits autopay didn't queue (finished while it was off, or from a voided invoice)": "Incluye visitas que el pago automático no puso en cola (terminadas mientras estaba apagado, o de una factura anulada)",
  "Covers days from before autopay started": "Cubre días de antes de que empezara el pago automático",
  "Their autopay terms don't mention a monthly plan": "Sus términos de pago automático no mencionan un plan mensual",
  "Includes extra work added to a visit": "Incluye trabajo extra agregado a una visita",
};
