/**
 * Notifications to the team, by their kind and English shape (patterns.ts): the bell, push, email
 * and texts show them in the reader's language. Each group is one kind of notification
 * (notifications.kind) and names the database functions that write it; the English is exactly
 * what those write, and packages/core/test/i18n.test.ts holds every line against the functions'
 * own text in supabase/migrations, so a change of wording there fails the test until this follows.
 *
 * The more particular shape of two goes first. What someone typed (a client's message, the words of
 * an automation's alert) stays as written; a new kind needs its group here, which
 * apps/api/test/serverNoticesSpanish.test.ts checks for the ones the server writes.
 */
import type { NoticeGroup, PatternTable } from "../patterns";
import { ACTIVITY_WORDS, ASSISTANT_TEAM_BODIES } from "./activity";
import { HOSTING_WARNING_BODIES, HOSTING_WARNING_TITLES } from "./errors";

/**
 * The line a new request gets when its client picked a time online (core slots.ts askedTimeLine), alone or after the rule's own
 * words ("Spring cleanup\nBooked online for Tue, Nov 3, 10:00 to 11:00 AM."). The words before it are the client's or the rule's.
 */
const BOOKED_LINES: PatternTable = [
  ...[
    ["Asked for {span}. It waits for your OK.", "Pidió para el {span}. Espera tu visto bueno."],
    // A time ending "a.m." (Canada) takes no second full stop.
    ["Asked for {span} It waits for your OK.", "Pidió para el {span} Espera tu visto bueno."],
    ["Booked online for {span}.", "Reservada en línea para el {span}."],
    ["Booked online for {span}", "Reservada en línea para el {span}"],
  ].flatMap(([en, es]) => [[en!, es!] as const, [`{title}\n${en}`, `{title}\n${es}`] as const]),
];

/** One change to someone's schedule: a notification's title when it's the only one, and a line of its body. */
const SCHEDULE_LINES: PatternTable = [
  ["You're on {generated}: {when}", "Te asignaron a {generated}: {when}"],
  ["You're on {generated}: no date yet", "Te asignaron a {generated}: todavía sin fecha"],
  ["You're off {generated} ({when})", "Te quitaron de {generated} ({when})"],
  ["You're off {generated} (no date yet)", "Te quitaron de {generated} (todavía sin fecha)"],
  ["{generated} on {when} was cancelled", "Se canceló {generated} del {when}"],
  ["{generated} is off the schedule for now (was {was})", "{generated} salió de la agenda por ahora (era el {was})"],
  ["{generated} moved to {when} (was {was})", "{generated} se movió al {when} (era el {was})"],
  ["{generated} now starts {when}", "{generated} ahora empieza el {when}"],
  ["The upcoming visits for job #{number} ({title}) changed", "Cambiaron las próximas visitas del trabajo #{number} ({title})"],
  // Plans added to a job the crew works on
  ["New version of {file} for job #{number} ({title}): {revision}", "Nueva versión de {file} para el trabajo #{number} ({title}): {revision}"],
  ["New version of {file} for job #{number} ({title})", "Nueva versión de {file} para el trabajo #{number} ({title})"],
  ["{file} added to job #{number} ({title})", "Se agregó {file} al trabajo #{number} ({title})"],
];

/** Why a visit couldn't be done, as private.visit_miss_words says it; for "Something else" there are only the crew's own words. */
const MISS_WORDS: PatternTable = [
  ["Couldn't get in.", "No se pudo entrar."],
  ["A dog or other animal was in the way.", "Había un perro u otro animal."],
  ["Nobody was there.", "No había nadie."],
  ["The weather stopped them.", "El mal tiempo lo impidió."],
  ["An equipment problem.", "Hubo un problema con el equipo."],
  ["The client said not today.", "El cliente dijo que hoy no."],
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
      // When the crew member has no name on file the database says "A crew member".
      ["A crew member's clock is still running", "El reloj de un miembro de la cuadrilla sigue corriendo"],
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
    titles: [
      // A channel with no name the database can read is "Team chat".
      ["Your scheduled message to Team chat wasn't sent", "Tu mensaje programado para Chat del equipo no se envió"],
      ["Your scheduled message to {where} wasn't sent", "Tu mensaje programado para {where} no se envió"],
    ],
    bodies: [
      ["You can't post in Team chat any more.", "Ya no puedes publicar en Chat del equipo."],
      ["You can't post in {where} any more.", "Ya no puedes publicar en {where}."],
      ["It couldn't be sent: another message has its id.", "No se pudo enviar: otro mensaje tiene el mismo identificador."],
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
      ["{client} asked to cancel {generated}", "{client} pidió cancelar {generated}"],
      ["{client} asked to move {generated}", "{client} pidió mover {generated}"],
    ],
    bodies: [
      ["Booked {when}. No reason given.", "Programada el {when}. No dio motivo."],
      ["Booked {when}. Reason: {reason}", "Programada el {when}. Motivo: {reason}"],
      ["Booked {when}. Asked for {when2}.", "Programada el {when}. Pidió el {when2}."],
      ["Booked {when}. {message}", "Programada el {when}. {message}"],
    ],
  },

  // A visit the crew couldn't do, told to whoever schedules it. What they wrote about it stays as written.
  {
    kind: "visit_miss",
    from: ["public.report_visit_miss", "private.visit_miss_words", "private.visit_when"],
    titles: [
      ["A crew member couldn't do {generated} ({client})", "Alguien de la cuadrilla no pudo hacer {generated} ({client})"],
      ["A crew member couldn't do {generated}", "Alguien de la cuadrilla no pudo hacer {generated}"],
      ["{name} couldn't do {generated} ({client})", "{name} no pudo hacer {generated} ({client})"],
      ["{name} couldn't do {generated}", "{name} no pudo hacer {generated}"],
    ],
    bodies: [
      ...MISS_WORDS.flatMap(([en, es]) => [
        [`Booked {when}. ${en} {note}`, `Programada el {when}. ${es} {note}`] as const,
        [`Booked {when}. ${en}`, `Programada el {when}. ${es}`] as const,
        [`${en} {note}`, `${es} {note}`] as const,
        [en, es] as const,
      ]),
      ["Booked {when}. {note}", "Programada el {when}. {note}"],
    ],
    // Something else, on a visit with no day: only the crew's words.
    freeBody: true,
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
    from: ["private.job_notify", "private.job_visits_finished", "private.visit_unstarts_work", "public.make_due_installments", "private.make_installment", "private.installment_name", "private.method_label"],
    titles: [
      ["{name} is finished. Mark work complete to charge their card", "{name} está terminado. Marca el trabajo terminado para cobrar su tarjeta"],
      ["{name} has had its last visit finished", "Se terminó la última visita de {name}"],
      ["{name} is finished and ready to invoice", "{name} está terminado y listo para facturar"],
      ["Payment {number} of {count} for job #{number2} wasn't sent", "No se envió el pago {number} de {count} del trabajo #{number2}"],
      ["Payment {number} of {count} for job #{number2} couldn't be invoiced", "No se pudo facturar el pago {number} de {count} del trabajo #{number2}"],
    ],
    bodies: [
      // The method is private.method_label's words: "Visa ending 4242", "Bank account ending 1234", "Link", or "their saved card" when it can't be read.
      ["It's on autopay, so it wasn't marked complete for you. Pressing Mark work complete on the job charges {wordMethod} ending {last4}.", "Tiene pago automático, así que no se marcó terminado por ti. Si marcas el trabajo terminado, se cobra a {wordMethod} terminada en {last4}."],
      ["It's on autopay, so it wasn't marked complete for you. Pressing Mark work complete on the job charges {wordMethod}.", "Tiene pago automático, así que no se marcó terminado por ti. Si marcas el trabajo terminado, se cobra a {wordMethod}."],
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
    from: ["private.quote_alert", "private.install_default_automations"],
    titles: [
      ["Quote #{number} for {amount} was sent to {client}", "La cotización #{number} por {amount} se envió a {client}"],
      ["{client} approved quote #{number} for {amount}", "{client} aprobó la cotización #{number} por {amount}"],
      ["{client} asked for changes to quote #{number} for {amount}", "{client} pidió cambios en la cotización #{number} por {amount}"],
      // Roofing's starter rule when a range is accepted (private.install_default_automations). A rule the office rewrote keeps its own words.
      ["{client} wants a visit", "{client} quiere una visita"],
    ],
    bodies: [
      ["{title}. It's at or above the {amount} you asked to hear about.", "{title}. Llega a {amount} o más, el monto desde el cual pediste que te avisemos."],
      ["They said yes to the price range for “{title}”. Book the site visit.", "Se aceptó el rango de precios de “{title}”. Agenda la visita en sitio."],
    ],
  },
  // A quote handed to a salesperson, and roofing's measure-on-site flag. Its first body line is the
  // client and address as the database copies them; a wholly typed "something else" reason is the
  // office's own words. Those data lines pass through, while the fixed reason's app wording translates.
  {
    kind: "quote",
    from: ["private.quote_handed"],
    titles: [
      ["Estimate #{number} is yours: {title}", "El estimado #{number} es tuyo: {title}"],
      ["Measure the roof on site: {title}", "Mide el techo en sitio: {title}"],
    ],
    bodies: [
      ["Trees cover the roof. {note}", "Los árboles cubren el techo. {note}"],
      ["Trees cover the roof", "Los árboles cubren el techo"],
      ["The aerial is old or blurry. {note}", "La imagen aérea es vieja o está borrosa. {note}"],
      ["The aerial is old or blurry", "La imagen aérea es vieja o está borrosa"],
      ["Too cut up to trace. {note}", "Demasiado irregular para trazarlo. {note}"],
      ["Too cut up to trace", "Demasiado irregular para trazarlo"],
      ["{data}", "{data}"],
    ],
  },
  // A client approved a quote online and the deposit isn't paid
  {
    kind: "invoice",
    from: ["private.deposit_unpaid_notify", "public.tell_unpaid_deposits", "public.hub_deposit_invoice"],
    titles: [
      // A client with no name on file is "The client".
      ["The client hasn't paid the {amount} deposit on quote #{number}", "El cliente no ha pagado el anticipo de {amount} de la cotización #{number}"],
      ["The client owes a {amount} deposit on quote #{number}", "El cliente debe un anticipo de {amount} en la cotización #{number}"],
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
    from: ["private.autopay_notify", "private.autopay_to_client", "public.autopay_sent", "public.claim_autopay_sends"],
    titles: [
      ["Invoice #{number} went to {client} to pay", "La factura #{number} se envió a {client} para que la pague"],
      ["Send invoice #{number} to {client}", "Envía la factura #{number} a {client}"],
    ],
    bodies: [
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. They were sent the invoice to pay themselves.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. Se les envió la factura para que la paguen ellos mismos."],
      // The one reason the database itself gives for an invoice that couldn't go out (public.claim_autopay_sends).
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. It couldn't be sent to them (The server stopped while it was sending it, so check whether it went), so send it from the invoice.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. No se les pudo enviar (el servidor se detuvo mientras lo enviaba, así que revisa si salió), así que envíala desde la factura."],
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. It couldn't be sent to them ({nested}), so send it from the invoice.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. No se les pudo enviar ({nested}), así que envíala desde la factura."],
      ["{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. Look it over before you send it: {wordLook}.", "{amount} pasa del límite de {amount2} de su cuenta bancaria, así que no se cobró de ahí. Revísala antes de enviarla: {wordLook}."],
    ],
  },

  // Chunk 2d: what the database tells the office about clients' memberships, subs, paperwork, profit, snow, applicants, guides and an assistant's changes.
  // Not here (quotes, invoices, payments and autopay are written by their own functions, and marketing, settings and the server's tasks are other chunks).
  // A client's membership: its dates are "December 14" (no year) or "December 14, 2026"
  {
    kind: "membership",
    from: ["private.membership_notify", "public.hub_cancel_membership", "public.membership_upkeep"],
    titles: [
      ["{name} won't renew {plan}", "{name} no va a renovar {plan}"],
      ["{name}'s {plan} renews on {long}", "{name}: la membresía {plan} se renueva el {long}"],
      ["{name}'s {plan} ends on {long}", "{name}: la membresía {plan} termina el {long}"],
      ["{name}'s {plan} renewed", "{name}: la membresía {plan} se renovó"],
      ["{name}'s {plan} ended", "{name}: la membresía {plan} terminó"],
    ],
    bodies: [
      ["Its next term starts then. To stop it, open the client and choose Don't renew.", "Su siguiente periodo empieza entonces. Para detenerla, abre el cliente y elige No renovar."],
      ["It won't renew. To keep it going, open the client and choose Renew.", "No se va a renovar. Para que siga, abre el cliente y elige Renovar."],
      ["Invoice #{number} for the new term is ready to send or charge.", "La factura #{number} del periodo nuevo está lista para enviar o cobrar."],
      ["Its new term runs to {long}.", "Su periodo nuevo va hasta el {long}."],
      ["Its term ended on {long} and it didn't renew.", "Su periodo terminó el {long} y no se renovó."],
      ["They cancelled from the Client Hub. It ends on {long}.", "Cancelaron desde el Portal del cliente. Termina el {long}."],
    ],
  },

  // A subcontractor's paperwork, and their answers to offers, told to the office (the sub's own are above)
  {
    kind: "subs",
    from: ["private.sub_document_received", "public.emit_sub_document_alerts", "private.tell_subs_office", "private.sub_offer_told"],
    titles: [
      ["{name} sent a W-9", "{name} envió un W-9"],
      ["{name} sent a license", "{name} envió una licencia"],
      ["{name} sent a document", "{name} envió un documento"],
      ["{name} sent their {wordDoc}", "{name} envió su {wordDoc}"],
      ["{name}'s {wordDoc} has run out", "{name}: su {wordDoc} venció"],
      ["{name}'s {wordDoc} ends today", "{name}: su {wordDoc} vence hoy"],
      ["{name}'s {wordDoc} ends tomorrow", "{name}: su {wordDoc} vence mañana"],
      ["{name}'s {wordDoc} ends in {days} days", "{name}: su {wordDoc} vence en {days} días"],
      ["{sub} accepted the new price for {job}", "{sub} aceptó el precio nuevo de {job}"],
      ["{sub} accepted {job}", "{sub} aceptó {job}"],
      ["{sub} declined the new price for {job}", "{sub} rechazó el precio nuevo de {job}"],
      ["{sub} declined {job}", "{sub} rechazó {job}"],
      ["The new price for {job} ran out", "El precio nuevo de {job} venció"],
      ["{sub} didn't answer in time: {job}", "{sub} no respondió a tiempo: {job}"],
    ],
    bodies: [
      ["Have a look and verify it.", "Échale un vistazo y verifícalo."],
      ["It ended {date}.", "Venció el {date}."],
      ["It ended {date}. They've sent a new one. Have a look and verify it.", "Venció el {date}. Ya enviaron uno nuevo. Échale un vistazo y verifícalo."],
      ["It ended {date}. We're sending them a link to send in a new one.", "Venció el {date}. Les estamos enviando un enlace para que envíen uno nuevo."],
      ["It ends {date}.", "Vence el {date}."],
      ["It ends {date}. They've sent a new one. Have a look and verify it.", "Vence el {date}. Ya enviaron uno nuevo. Échale un vistazo y verifícalo."],
      ["It ends {date}. We're sending them a link to send in a new one.", "Vence el {date}. Les estamos enviando un enlace para que envíen uno nuevo."],
      ["Now {price}.", "Ahora es {price}."],
      ["{price}. They're on its visits now.", "{price}. Ya están en sus visitas."],
      // Their reason, in their own words, then what happens next.
      ["“{reason}” The price they agreed ({price}) stands.", "“{reason}” Se queda el precio que acordaron ({price})."],
      ["“{reason}” You can offer it to another sub from the job.", "“{reason}” Puedes ofrecérselo a otro subcontratista desde el trabajo."],
      ["The price they agreed ({price}) stands.", "Se queda el precio que acordaron ({price})."],
      ["You can offer it to another sub from the job.", "Puedes ofrecérselo a otro subcontratista desde el trabajo."],
      ["{sub} didn't answer. The price they agreed ({price}) stands.", "{sub} no respondió. Se queda el precio que acordaron ({price})."],
      ["The offer ran out. You can offer it again, or to another sub, from the job.", "La oferta venció. Puedes ofrecerla de nuevo, o a otro subcontratista, desde el trabajo."],
    ],
  },

  // A machine's paperwork running out (registration, inspection, insurance), told to whoever looks after it
  {
    kind: "equipment",
    from: ["public.emit_equipment_document_alerts"],
    titles: [
      ["{machine}'s {wordPaper} ran out", "{machine}: su {wordPaper} venció"],
      ["{machine}'s {wordPaper} runs out today", "{machine}: su {wordPaper} vence hoy"],
      ["{machine}'s {wordPaper} runs out tomorrow", "{machine}: su {wordPaper} vence mañana"],
      ["{machine}'s {wordPaper} runs out in {days} days", "{machine}: su {wordPaper} vence en {days} días"],
    ],
    bodies: [
      ["It was good through {date}.", "Era válido hasta el {date}."],
      ["It's good through {date}.", "Es válido hasta el {date}."],
    ],
  },

  // Jobs below the profit line the owner set (the one-job title is written by packages/core/src/reports.ts profitAlertText)
  {
    kind: "job_profit",
    from: ["public.finish_profit_sweep", "public.record_profit_checks"],
    titles: [
      ["1 job is below your {percent}% profit line", "1 trabajo está por debajo de tu línea de ganancia de {percent}%"],
      ["{count} jobs are below your {percent}% profit line", "{count} trabajos están por debajo de tu línea de ganancia de {percent}%"],
      ["Job #{number} for {client} is at {margin}% profit, below your {percent}%", "El trabajo #{number} de {client} tiene {margin}% de ganancia, por debajo de tu {percent}%"],
      ["Job #{number} is at {margin}% profit, below your {percent}%", "El trabajo #{number} tiene {margin}% de ganancia, por debajo de tu {percent}%"],
      ["A job is below your profit line", "Un trabajo está por debajo de tu línea de ganancia"],
    ],
    bodies: [
      ["They're listed under Below your margin on the Jobs page. From now on you're told as each job goes below.", "Están en Bajo tu margen, en la página de Trabajos. De ahora en adelante te avisamos cuando cada trabajo baje de tu línea."],
      ["Open the job to see what it cost.", "Abre el trabajo para ver cuánto costó."],
    ],
  },

  // A crew member who can't go out for snow, told to the office (My day's question)
  {
    kind: "snow",
    from: ["public.snow_answer"],
    titles: [
      // With no name on file the database says "Someone".
      ["Someone can't go out for snow on {when}", "Alguien no puede salir por la nieve el {when}"],
      ["{name} can't go out for snow on {when}", "{name} no puede salir por la nieve el {when}"],
    ],
    bodies: [["They answered no on My day. Their snow customers are on the Snow page.", "Respondieron que no en Mi día. Sus clientes de nieve están en la página de Nieve."]],
  },

  // The careers form
  {
    kind: "applicant",
    from: ["public.job_application"],
    titles: [["New job application", "Nueva solicitud de empleo"]],
    bodies: [
      ["{name} applied for {position}", "{name} solicitó el puesto de {position}"],
      ["{name} applied", "{name} envió una solicitud"],
    ],
  },

  // Guides: one to review, and a change someone suggested (the suggestion is theirs, as written)
  {
    kind: "guide_review",
    from: ["public.emit_guide_reviews"],
    titles: [["Time to review “{title}”", "Toca revisar la guía “{title}”"]],
    bodies: [["Check it's still right, then choose Mark reviewed.", "Revisa que siga siendo correcta y luego elige Marcar como revisada."]],
  },
  {
    kind: "guide_feedback",
    from: ["public.guide_feedback"],
    titles: [["{name} suggested a change to “{title}”", "{name} sugirió un cambio en “{title}”"]],
    bodies: [],
    freeBody: true,
  },

  // What an AI assistant did to the team, told to the owners (its body is the activity feed's line)
  {
    kind: "security",
    from: ["private.assistant_team_notice"],
    titles: [["An AI assistant changed your team", "Un asistente de IA cambió tu equipo"]],
    bodies: ASSISTANT_TEAM_BODIES,
  },

  // A Google review, told to the office: the reviewer's own words are the body (their stand-in when
  // they wrote none is "No comment, just stars."); low ratings are their own kind (they also go by email).
  ...(["review", "review_low"] as const).map(
    (kind): NoticeGroup => ({
      kind,
      from: ["public.claim_review_notices", "private.review_notice_title", "private.review_notice_body"],
      titles: [
        // A reviewer with no name, or an anonymous one, is "Someone".
        ["Someone changed their review to 1 star", "Alguien cambió su reseña a 1 estrella"],
        ["Someone changed their review to {count} stars", "Alguien cambió su reseña a {count} estrellas"],
        ["Someone left a 1-star review", "Alguien dejó una reseña de 1 estrella"],
        ["Someone left a {count}-star review", "Alguien dejó una reseña de {count} estrellas"],
        ["Someone left a review", "Alguien dejó una reseña"],
        ["{name} changed their review to 1 star", "{name} cambió su reseña a 1 estrella"],
        ["{name} changed their review to {count} stars", "{name} cambió su reseña a {count} estrellas"],
        ["{name} left a 1-star review", "{name} dejó una reseña de 1 estrella"],
        ["{name} left a {count}-star review", "{name} dejó una reseña de {count} estrellas"],
        ["{name} left a review", "{name} dejó una reseña"],
      ],
      bodies: [["No comment, just stars.", "Sin comentario, solo estrellas."]],
      freeBody: true,
    }),
  ),

  // An automatic post of a 5-star review, scheduled (private.auto_post_when says "today", "tomorrow" or the day,
  // and the time as "9 AM" or "9:30 AM"); the networks are Facebook, Instagram and Google, in that order.
  {
    kind: "social_scheduled",
    from: ["private.auto_review_post", "private.auto_post_when", "private.network_words"],
    titles: [
      ["A 5-star review posts today at {clock}", "Se publicará una reseña de 5 estrellas hoy a las {clock}"],
      ["A 5-star review posts tomorrow at {clock}", "Se publicará una reseña de 5 estrellas mañana a las {clock}"],
      ["A 5-star review posts {when} at {clock}", "Se publicará una reseña de 5 estrellas el {when} a las {clock}"],
    ],
    bodies: [
      ["It goes to Facebook, Instagram and Google. Change or cancel it before then.", "Se publica en Facebook, Instagram y Google. Cámbiala o cancélala antes de esa hora."],
      ["It goes to {wordNetworks}. Change or cancel it before then.", "Se publica en {wordNetworks}. Cámbiala o cancélala antes de esa hora."],
    ],
  },

  // A post that didn't all go, or may have gone (the body is the post's caption, as written). The longer shapes come
  // first, since a list of networks reads to the end. A list of three is the only one with commas.
  {
    kind: "social_failed",
    from: ["private.finish_social_post", "private.network_words", "private.social_check_words"],
    titles: [
      ["A post went to {wordPosted} but not {wordNot} and may have gone to {wordUnknown}. {wordCheck}", "Una publicación se publicó en {wordPosted}, pero no en {wordNot}, y puede que haya salido en {wordUnknown}. {wordCheck}"],
      ["A post went to {wordPosted} and may have gone to {wordUnknown}. {wordCheck}", "Una publicación se publicó en {wordPosted} y puede que haya salido en {wordUnknown}. {wordCheck}"],
      ["A post went to {wordPosted} but not {wordNot}", "Una publicación se publicó en {wordPosted}, pero no en {wordNot}"],
      ["A post went to {wordPosted}", "Una publicación se publicó en {wordPosted}"],
      ["A post didn't go to {wordNot} and may have gone to {wordUnknown}. {wordCheck}", "Una publicación no se publicó en {wordNot}, y puede que haya salido en {wordUnknown}. {wordCheck}"],
      ["A post may have gone to Facebook, Instagram and Google. Check them.", "Puede que una publicación haya salido en Facebook, Instagram y Google. Revísalas."],
      ["A post may have gone to {wordUnknown}. {wordCheck}", "Puede que una publicación haya salido en {wordUnknown}. {wordCheck}"],
      ["A post didn't go to Facebook, Instagram and Google", "Una publicación no se publicó en Facebook, Instagram y Google"],
      ["A post didn't go to {wordNot}", "Una publicación no se publicó en {wordNot}"],
    ],
    bodies: [],
    freeBody: true,
  },

  // A showcase that came down by itself: the reason it gives is one of two
  {
    kind: "showcase",
    from: ["private.take_down_showcases", "private.showcases_follow_client_choice", "private.showcases_follow_job_client", "private.showcases_follow_photo_share"],
    titles: [["A showcase was taken down: {title}", "Se quitó una muestra de trabajos: {title}"]],
    bodies: [
      ["It came down by itself because the client asked that photos of their property not be posted. Its link now says it isn't available.", "Se quitó sola porque el cliente pidió que no se publiquen fotos de su propiedad. Su enlace ahora dice que no está disponible."],
      ["It came down by itself because one of its photos is no longer marked OK to share. Its link now says it isn't available.", "Se quitó sola porque una de sus fotos ya no está marcada para compartir. Su enlace ahora dice que no está disponible."],
    ],
  },

  // A webhook Crewtavo stopped sending to, told to owners and admins (the address's host passes through)
  {
    kind: "webhook",
    from: ["public.webhook_delivery_result"],
    titles: [["A webhook was turned off", "Se desactivó un webhook"]],
    bodies: [
      ["{host} said it no longer wants these events (410 Gone), so Crewtavo stopped sending to it. You can turn it back on in Settings → API and webhooks.", "{host} dijo que ya no quiere estos eventos (410 Gone), así que Crewtavo dejó de enviarle. Puedes volver a activarlo en Configuración → API y webhooks."],
      ["Crewtavo couldn't deliver to {host} for a day, so it stopped sending to it. Check the address and what it answers, then turn it back on in Settings → API and webhooks.", "Crewtavo no pudo entregar a {host} durante un día, así que dejó de enviarle. Revisa la dirección y lo que responde, y luego vuelve a activarlo en Configuración → API y webhooks."],
    ],
  },

  // Extra work on a visit that was cancelled or removed, so it wasn't billed (what it was, where, and the day)
  {
    kind: "invoice",
    from: ["private.visit_extras_lose_visit"],
    titles: [
      ["Extra work wasn't billed: its visit was removed", "No se facturó un trabajo extra: se eliminó su visita"],
      ["Extra work wasn't billed: its visit was cancelled", "No se facturó un trabajo extra: se canceló su visita"],
    ],
    bodies: [
      ["{extras}, on {place}, {when}. Put it on another visit from the job, or remove it.", "{extras}, en {place}, {when}. Pásalo a otra visita desde el trabajo, o quítalo."],
      ["{extras}, on {place}. Put it on another visit from the job, or remove it.", "{extras}, en {place}. Pásalo a otra visita desde el trabajo, o quítalo."],
    ],
  },
];

/**
 * The warning that email or texts stopped going out, in every shape lib/notify.ts writes (its SENDING_WARNING,
 * OWN_TWILIO_FIX and OWN_QUO_FIX): with or without the first sentence, and with or without the reason.
 */
const SENDING_WARNINGS_ES: readonly NoticeGroup[] = [
  {
    kind: "email_failing",
    title: ["Emails aren't going out", "Los correos no están saliendo"],
    lead: ["The last few emails didn't go.", "Los últimos correos no salieron."],
    fixes: [
      [
        "Quotes, invoices and reminders won't reach anyone by email until it's fixed, in Settings → Email.",
        "Las cotizaciones, facturas y recordatorios no le llegarán a nadie por correo hasta que se arregle, en Configuración → Correo.",
      ],
    ],
  },
  {
    kind: "texts_failing",
    title: ["Texts aren't going out", "Los textos no están saliendo"],
    lead: ["The last few texts didn't go.", "Los últimos textos no salieron."],
    fixes: [
      [
        "Reminders and other texts won't reach anyone until it's fixed. Check the Twilio account, and the Twilio keys this Crewtavo was set up with.",
        "Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa la cuenta de Twilio y las claves de Twilio con las que se configuró este Crewtavo.",
      ],
      [
        "Reminders and other texts won't reach anyone until it's fixed. Check your Twilio account, then connect it again in Apps → Twilio.",
        "Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa tu cuenta de Twilio y luego vuélvela a conectar en Aplicaciones → Twilio.",
      ],
      [
        "Reminders and other texts won't reach anyone until it's fixed. Check your Quo workspace, then connect it again in Apps → Quo if its key changed.",
        "Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa tu espacio de trabajo de Quo y luego vuélvelo a conectar en Aplicaciones → Quo si cambió su clave.",
      ],
    ],
  },
].map(({ kind, title, lead, fixes }): NoticeGroup => ({
  kind,
  from: [],
  titles: [title as [string, string]],
  bodies: fixes.flatMap(([fix, fixEs]) => [
    [`${lead[0]} {nested} ${fix}`, `${lead[1]} {nested} ${fixEs}`] as const,
    [`${lead[0]} ${fix}`, `${lead[1]} ${fixEs}`] as const,
    // Their sign-in was refused: the first sentence is left out.
    [`{nested} ${fix}`, `{nested} ${fixEs}`] as const,
    [fix, fixEs] as const,
  ]),
}));

/**
 * Notifications the server itself writes in English (unlike the database-written shapes above):
 * the snow task's storm and ice warnings. They are kept out of NOTICES, whose test reads every
 * shape against the database function named in `from`.
 */
export const SERVER_NOTICES: readonly NoticeGroup[] = [
  // Tavo's work in someone's own chat stopped while they weren't looking (services/assistantNotices.ts): the chat's name passes through,
  // and what Tavo said stays as it wrote it (it answers in the person's language already).
  {
    kind: "tavo",
    from: [],
    titles: [
      ["Tavo finished: {chat}", "Tavo terminó: {chat}"],
      ["Tavo needs your OK: {chat}", "Tavo necesita tu visto bueno: {chat}"],
      ["Tavo has a question: {chat}", "Tavo tiene una pregunta: {chat}"],
      ["Tavo couldn't finish: {chat}", "Tavo no pudo terminar: {chat}"],
      ["Tavo is waiting for you: {chat}", "Tavo te está esperando: {chat}"],
      // From one of their bots (Tavo Bot), by its name.
      ["Message from {bot}", "Mensaje de {bot}"],
      ["Question from {bot}", "Pregunta de {bot}"],
      ["Needs your OK: {bot}", "Necesita tu visto bueno: {bot}"],
      ["Couldn't finish: {bot}", "No pudo terminar: {bot}"],
      ["Waiting for you: {bot}", "Te está esperando: {bot}"],
    ],
    bodies: [
      ["Open the chat to see how far it got.", "Abre el chat para ver hasta dónde llegó."],
      ["Open the chat and it carries on.", "Abre el chat y sigue."],
    ],
    freeBody: true,
  },

  // Admin-level access given by a person (routes/account.ts noteAdminGrant, the bell side): the same
  // sentences as the activity feed's team.admin_access lines, with what to do if it wasn't you.
  {
    kind: "security",
    from: [],
    titles: [
      ["Someone was given admin access", "Alguien recibió acceso de administrador"],
      // Stripe connected, switched or disconnected (routes/apps.ts noteStripeChange)
      ["Stripe was disconnected", "Se desconectó Stripe"],
      ["Stripe was connected", "Se conectó Stripe"],
      ["The Stripe key was replaced, maybe with a different account", "Se reemplazó la clave de Stripe, quizás por la de otra cuenta"],
      ["The Stripe key was replaced", "Se reemplazó la clave de Stripe"],
      ["Stripe was switched to another account", "Stripe se cambió a otra cuenta"],
      // The company's email connected, changed or disconnected (routes/email.ts noteMailboxChange)
      ["The company's email was connected", "Se conectó el correo de la empresa"],
      ["The company's email was changed", "Se cambió el correo de la empresa"],
      ["The company's email was disconnected", "Se desconectó el correo de la empresa"],
      // A backup of the whole database taken out (routes/backups.ts), and a reset link made for someone (routes/recovery.ts)
      ["A database backup was downloaded", "Se descargó un respaldo de la base de datos"],
      ["A password reset link was made for your account", "Se creó un enlace para restablecer la contraseña de tu cuenta"],
    ],
    bodies: [
      ["{name} invited {email} as {wordLevel}. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} invitó a {email} como {wordLevel}. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} Owner. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} Dueño. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} Admin. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} Administrador. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} Office. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} Oficina. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} Estimator. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} Estimador. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} Crew lead. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} Jefe de cuadrilla. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} Field crew. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} Cuadrilla de campo. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} gave {person} their access back, as {wordLevel}. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} le devolvió el acceso a {person}, como {wordLevel}. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made the {role} role, with admin access. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} creó el rol {role}, con acceso de administrador. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} gave the {role} role admin access. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} le dio acceso de administrador al rol {role}. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      ["{name} made {person} {wordLevel}. If this wasn't you, sign in, check Settings → People, and change your password.", "{name} hizo a {person} {wordLevel}. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña."],
      // Stripe: who did it, and the account or accounts as Stripe names them, "Name (acct_…)"
      ["{name} disconnected Stripe ({account}). If this wasn't you, sign in, disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard.", "{name} desconectó Stripe ({account}). Si no fuiste tú, inicia sesión, desconecta Stripe en la página de Aplicaciones, cambia tu contraseña y elimina la clave de Crewtavo en tu panel de Stripe."],
      ["{name} connected Stripe ({account}). If this wasn't you, sign in, disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard.", "{name} conectó Stripe ({account}). Si no fuiste tú, inicia sesión, desconecta Stripe en la página de Aplicaciones, cambia tu contraseña y elimina la clave de Crewtavo en tu panel de Stripe."],
      ["{name} replaced the Stripe key ({account}). If this wasn't you, sign in, disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard.", "{name} reemplazó la clave de Stripe ({account}). Si no fuiste tú, inicia sesión, desconecta Stripe en la página de Aplicaciones, cambia tu contraseña y elimina la clave de Crewtavo en tu panel de Stripe."],
      ["{name} switched Stripe from {before} to {after}. If this wasn't you, sign in, disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard.", "{name} cambió Stripe de {before} a {after}. Si no fuiste tú, inicia sesión, desconecta Stripe en la página de Aplicaciones, cambia tu contraseña y elimina la clave de Crewtavo en tu panel de Stripe."],
      ["{name} replaced the Stripe key with one that may be for a different Stripe account ({account}, was {before}). If this wasn't you, sign in, disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard.", "{name} reemplazó la clave de Stripe por una que quizás es de otra cuenta de Stripe ({account}, antes {before}). Si no fuiste tú, inicia sesión, desconecta Stripe en la página de Aplicaciones, cambia tu contraseña y elimina la clave de Crewtavo en tu panel de Stripe."],
      // The company's email: the address, and the one it was before
      ["{name} connected the company's email ({email}). If this wasn't you, sign in, check Settings → Email, and change your password.", "{name} conectó el correo de la empresa ({email}). Si no fuiste tú, inicia sesión, revisa Configuración → Correo y cambia tu contraseña."],
      ["{name} changed the company's email ({email}, was {before}). If this wasn't you, sign in, check Settings → Email, and change your password.", "{name} cambió el correo de la empresa ({email}, antes {before}). Si no fuiste tú, inicia sesión, revisa Configuración → Correo y cambia tu contraseña."],
      ["{name} changed the company's email ({email}). If this wasn't you, sign in, check Settings → Email, and change your password.", "{name} cambió el correo de la empresa ({email}). Si no fuiste tú, inicia sesión, revisa Configuración → Correo y cambia tu contraseña."],
      ["{name} disconnected the company's email (a mailbox). If this wasn't you, sign in, check Settings → Email, and change your password.", "{name} desconectó el correo de la empresa (un buzón). Si no fuiste tú, inicia sesión, revisa Configuración → Correo y cambia tu contraseña."],
      ["{name} disconnected the company's email ({email}). If this wasn't you, sign in, check Settings → Email, and change your password.", "{name} desconectó el correo de la empresa ({email}). Si no fuiste tú, inicia sesión, revisa Configuración → Correo y cambia tu contraseña."],
      ["{name} downloaded a backup of the whole database ({file}). If this wasn't you, sign in and change your password.", "{name} descargó un respaldo de toda la base de datos ({file}). Si no fuiste tú, inicia sesión y cambia tu contraseña."],
      // The person a reset link was made for (the company's name, or "your company" when it has none)
      ["{name} made it. If you didn't ask for one, tell your company's owner.", "{name} lo creó. Si no pediste uno, avisa al dueño de tu empresa."],
      ["{name} made it. If you didn't ask for one, tell {company}'s owner.", "{name} lo creó. Si no pediste uno, avisa al dueño de {company}."],
    ],
  },

  // A storm or ice the snow task tells the crew and the office about (core snow.ts snowNotices and iceNotices).
  // The place's own name passes through as written; its depths and clock times are rewritten by their captures.
  {
    kind: "snow",
    from: [],
    titles: [
      ["Snow by tomorrow: {count} properties to service", "Nieve para mañana: {count} propiedades por atender"],
      ["Snow today: {count} properties to service", "Nieve hoy: {count} propiedades por atender"],
      ["Snow by tomorrow at {name}: {depth} forecast", "Nieve para mañana en {name}: pronóstico de {depth}"],
      ["Snow today at {name}: {depth}", "Nieve hoy en {name}: {depth}"],
      ["Salt run by tomorrow at {name}: {depth} forecast", "Pasada de sal para mañana en {name}: pronóstico de {depth}"],
      ["Salt run today at {name}: {depth}", "Pasada de sal hoy en {name}: {depth}"],
      ["Ice by tomorrow: {count} properties to salt", "Hielo para mañana: {count} propiedades por salar"],
      ["Freezing rain by tomorrow at {name}", "Lluvia helada para mañana en {name}"],
      ["Refreeze by tomorrow at {name}", "Riesgo de recongelación para mañana en {name}"],
    ],
    bodies: [
      ["{name}: {depth} from 6pm tonight through tomorrow, trigger {depth2}, {count} pushes, clear by {clock}", "{name}: {depth} desde las 6 p.m. de hoy hasta mañana, límite de {depth2}, {count} pasadas, despejar antes de las {clock}"],
      ["{name}: {depth} from 6pm tonight through tomorrow, trigger {depth2}, clear by {clock}", "{name}: {depth} desde las 6 p.m. de hoy hasta mañana, límite de {depth2}, despejar antes de las {clock}"],
      ["{name}: {depth} from 6pm tonight through tomorrow, trigger {depth2}, {count} pushes", "{name}: {depth} desde las 6 p.m. de hoy hasta mañana, límite de {depth2}, {count} pasadas"],
      ["{name}: {depth} from 6pm tonight through tomorrow, trigger {depth2}", "{name}: {depth} desde las 6 p.m. de hoy hasta mañana, límite de {depth2}"],
      ["{name}: {depth} today, counted from 6pm last night, trigger {depth2}, {count} pushes, clear by {clock}", "{name}: {depth} hoy, contando desde las 6 p.m. de anoche, límite de {depth2}, {count} pasadas, despejar antes de las {clock}"],
      ["{name}: {depth} today, counted from 6pm last night, trigger {depth2}, clear by {clock}", "{name}: {depth} hoy, contando desde las 6 p.m. de anoche, límite de {depth2}, despejar antes de las {clock}"],
      ["{name}: {depth} today, counted from 6pm last night, trigger {depth2}, {count} pushes", "{name}: {depth} hoy, contando desde las 6 p.m. de anoche, límite de {depth2}, {count} pasadas"],
      ["{name}: {depth} today, counted from 6pm last night, trigger {depth2}", "{name}: {depth} hoy, contando desde las 6 p.m. de anoche, límite de {depth2}"],
      ["{name}: {depth} from 6pm tonight through tomorrow, salt only (it plows at {depth2}), clear by {clock}", "{name}: {depth} desde las 6 p.m. de hoy hasta mañana, solo salar (se quita nieve desde {depth2}), despejar antes de las {clock}"],
      ["{name}: {depth} from 6pm tonight through tomorrow, salt only (it plows at {depth2})", "{name}: {depth} desde las 6 p.m. de hoy hasta mañana, solo salar (se quita nieve desde {depth2})"],
      ["{name}: {depth} today, counted from 6pm last night, salt only (it plows at {depth2}), clear by {clock}", "{name}: {depth} hoy, contando desde las 6 p.m. de anoche, solo salar (se quita nieve desde {depth2}), despejar antes de las {clock}"],
      ["{name}: {depth} today, counted from 6pm last night, salt only (it plows at {depth2})", "{name}: {depth} hoy, contando desde las 6 p.m. de anoche, solo salar (se quita nieve desde {depth2})"],
      ["and {count} more", "y {count} más"],
      ["Can you go out? Say yes or no on My day.", "¿Puedes salir? Responde sí o no en Mi día."],
      ["Its visit is on tomorrow's schedule already.", "La visita ya está en la agenda de mañana."],
      ["{count} visits are on tomorrow's schedule already.", "{count} visitas ya están en la agenda de mañana."],
      ["Its visit is on today's schedule already.", "La visita ya está en la agenda de hoy."],
      ["{count} visits are on today's schedule already.", "{count} visitas ya están en la agenda de hoy."],
      ["{name}: freezing rain around {clock} tonight", "{name}: lluvia helada alrededor de las {clock} esta noche"],
      ["{name}: freezing rain around {clock} tomorrow", "{name}: lluvia helada alrededor de las {clock} de mañana"],
      ["{name}: wet, then {temp}° by {clock} tonight: it will refreeze", "{name}: mojado y luego {temp}° hacia las {clock} esta noche: se volverá a congelar"],
      ["{name}: wet, then {temp}° by {clock} tomorrow: it will refreeze", "{name}: mojado y luego {temp}° hacia las {clock} de mañana: se volverá a congelar"],
    ],
  },

  // Railway's warnings about the trial, the plan, usage and storage filling up (services/hosting.ts,
  // services/storageUsage.ts), the backup warnings owners hear (services/backups.ts warnOwners), and
  // the links paused for sending too much (lib/linkBudget.ts). The warnings' own shapes are shared
  // with the errors table, since the settings screens show the same sentences inline.
  {
    kind: "hosting",
    from: [],
    titles: [
      ...HOSTING_WARNING_TITLES,
      ["Last night's database backup didn't work", "El respaldo de la base de datos de anoche no funcionó"],
      ["Crewtavo hasn't backed up its database for over two days", "Crewtavo no ha respaldado su base de datos en más de dos días"],
      ["A shared guide's pictures are paused for the day", "Las imágenes de una guía compartida están en pausa por hoy"],
      ["A quote's map drawings are paused for the day", "Los dibujos del mapa de una cotización están en pausa por hoy"],
      ["An invoice's map drawings are paused for the day", "Los dibujos del mapa de una factura están en pausa por hoy"],
      ["A client's visit photos are paused for the day", "Las fotos de visitas de un cliente están en pausa por hoy"],
      ["A showcase's photos are paused for the day", "Las fotos de una muestra de trabajos están en pausa por hoy"],
      // The files strangers sent in a day (lib/publicUploads.ts)
      ["Files sent to you are paused for today", "Los archivos que te envían están en pausa por hoy"],
      // A website publish ending, and a data refresh that didn't go out (services/assistantWebsites.ts)
      ["The website is live", "El sitio web está en línea"],
      ["The website didn't go out", "El sitio web no salió"],
      ["The website couldn't update itself", "El sitio web no pudo actualizarse solo"],
    ],
    bodies: [
      ...HOSTING_WARNING_BODIES,
      // The reason itself is technical and stays as it was written; the date is rewritten by its capture.
      ["{error} Crewtavo tries again tomorrow night. Your last good backup is from {longdate}. Settings → Your data has Back up now.", "{error} Crewtavo lo intenta de nuevo mañana en la noche. Tu último respaldo bueno es del {longdate}. Configuración → Tus datos tiene Respaldar ahora."],
      ["{error} Crewtavo tries again tomorrow night. There's no good backup yet. Settings → Your data has Back up now.", "{error} Crewtavo lo intenta de nuevo mañana en la noche. Todavía no hay ningún respaldo bueno. Configuración → Tus datos tiene Respaldar ahora."],
      ["The last good backup is from {longdate}. Open Settings → Your data to see why, and press Back up now.", "El último respaldo bueno es del {longdate}. Abre Configuración → Tus datos para ver por qué, y presiona Respaldar ahora."],
      ["No backup has worked yet. Open Settings → Your data to see why, and press Back up now.", "Ningún respaldo ha funcionado todavía. Abre Configuración → Tus datos para ver por qué, y presiona Respaldar ahora."],
      // A paused link: its own title passes through as written inside the quotes.
      // A guide with no title is "a guide" in the sentence.
      ["The link to “a guide” has sent a lot of pictures in the last day, far more than people reading it need, so its pictures are paused until tomorrow; its words still show. If the link went somewhere it shouldn't, make a new one from the guide's Share.", "El enlace a “una guía” ha enviado muchas imágenes en el último día, muchas más de las que necesita quien lo lee, así que sus imágenes están en pausa hasta mañana; el texto sí se muestra. Si el enlace fue a donde no debía, crea uno nuevo desde Compartir en la guía."],
      ["The link to the showcase “{title}” has sent a lot of photos in the last day, far more than visitors need, so its photos are paused until tomorrow; its words still show. If that's more than you expected, unpublishing it takes the page down.", "El enlace a la muestra de trabajos “{title}” ha enviado muchas fotos en el último día, muchas más de las que necesitan los visitantes, así que sus fotos están en pausa hasta mañana; el texto sí se muestra. Si es más de lo que esperabas, despublicarla baja la página."],
      ["Booking forms, subs' paperwork links and job applications brought in far more files today than they usually do, so more are turned away until tomorrow and people are asked to email them. If you didn't expect that many, someone may be sending them to fill your storage.", "Los formularios de reservas, los enlaces de documentación de subcontratistas y las solicitudes de empleo trajeron hoy muchos más archivos de lo normal, así que se rechazan más hasta mañana y se les pide a las personas que los envíen por correo. Si no esperabas tantos, alguien podría estar enviándolos para llenar tu almacenamiento."],
      ["The link to “{title}” has sent a lot of pictures in the last day, far more than people reading it need, so its pictures are paused until tomorrow; its words still show. If the link went somewhere it shouldn't, make a new one from the guide's Share.", "El enlace a “{title}” ha enviado muchas imágenes en el último día, muchas más de las que necesita quien lo lee, así que sus imágenes están en pausa hasta mañana; el texto sí se muestra. Si el enlace fue a donde no debía, crea uno nuevo desde Compartir en la guía."],
      ["The Client Hub link to this quote has sent its map drawings far more times in the last day than a client looks at them, so they're paused until tomorrow; the quote itself still opens. If the link went somewhere it shouldn't, reset the client's links from their page.", "El enlace del portal del cliente a esta cotización ha enviado sus dibujos del mapa muchas más veces en el último día de las que un cliente los mira, así que están en pausa hasta mañana; la cotización sí abre. Si el enlace fue a donde no debía, restablece los enlaces del cliente desde su página."],
      ["The Client Hub link to this invoice has sent its map drawings far more times in the last day than a client looks at them, so they're paused until tomorrow; the invoice itself still opens. If the link went somewhere it shouldn't, reset the client's links from their page.", "El enlace del portal del cliente a esta factura ha enviado sus dibujos del mapa muchas más veces en el último día de las que un cliente los mira, así que están en pausa hasta mañana; la factura sí abre. Si el enlace fue a donde no debía, restablece los enlaces del cliente desde su página."],
      ["The Client Hub link to this client's account has sent their visit photos far more times in the last day than a client looks at them, so they're paused until tomorrow; the account itself still opens. If the link went somewhere it shouldn't, reset the client's links from their page.", "El enlace del portal del cliente a la cuenta de este cliente ha enviado sus fotos de visitas muchas más veces en el último día de las que un cliente las mira, así que están en pausa hasta mañana; la cuenta sí abre. Si el enlace fue a donde no debía, restablece los enlaces del cliente desde su página."],
      // The website publishes (services/assistantWebsites.ts): the domain passes through, and the
      // reason a publish or refresh didn't go out is read by the error table.
      ["The website can be seen at {domain}. Crewtavo keeps its prices, reviews and service areas current from here.", "El sitio web se puede ver en {domain}. Crewtavo mantiene sus precios, reseñas y áreas de servicio al día desde aquí."],
      ["Crewtavo tried to publish the same website files with the new prices, reviews or service areas, but it didn't go out: {nested} Open the website project and use Publish to try again.", "Crewtavo intentó publicar los mismos archivos del sitio web con los precios, reseñas o áreas de servicio nuevos, pero no salió: {nested} Abre el proyecto del sitio web y usa Publicar para intentarlo de nuevo."],
      ["{nested} Open the website project and use Publish to try again.", "{nested} Abre el proyecto del sitio web y usa Publicar para intentarlo de nuevo."],
    ],
  },

  // The warning that email or texts have stopped going out (lib/notify.ts noteSending, which writes it in English
  // for every owner and admin to read in their own language). The body is up to three sentences, joined by a space:
  // what happened ("The last few emails didn't go.", left out when the sign-in was refused), the reason the provider
  // gave (it passes through the error table, and stays as it was when no line has it) and how to fix it.
  // The changes a business's own outside accounts or reports ask for from the owners: the daily report notice (services/usageReports.ts)
  {
    kind: "usage_reports",
    from: [],
    titles: [["Crewtavo now sends anonymous usage and error reports", "Crewtavo ahora envía informes anónimos de uso y de errores"]],
    bodies: [
      [
        "Once a day, which parts of Crewtavo you use and where people hit problems, as counts; and errors as they happen, with emails, phone numbers and your web address taken out. Never your clients' details, amounts or messages. It starts in a week; you can see it or turn it off in Settings → Your data.",
        "Una vez al día, qué partes de Crewtavo usas y dónde la gente tiene problemas, en conteos; y los errores en cuanto ocurren, sin correos, números de teléfono ni tu dirección web. Nunca los datos, montos ni mensajes de tus clientes. Empieza en una semana; puedes verlo o apagarlo en Configuración → Tus datos.",
      ],
    ],
  },

  // Stripe turning the company's key down (integrations/stripe.ts keyRefused), told to the people who look after money
  {
    kind: "autopay",
    from: [],
    titles: [["Your Stripe key can't charge saved cards anymore", "Tu clave de Stripe ya no puede cobrar las tarjetas guardadas"]],
    bodies: [["Update it on the Apps page. Until then, invoices go out with the Pay link.", "Actualízala en la página de Aplicaciones. Mientras tanto, las facturas salen con el enlace de pago."]],
  },

  // A quote drafted for a request that came in (services/quoteDrafts.ts draftArrivedRequest): the client's name is theirs
  {
    kind: "quote",
    from: [],
    titles: [
      ["A draft quote is ready for request #{number} from a client", "Hay una cotización en borrador lista para la solicitud #{number} de un cliente"],
      ["A draft quote is ready for request #{number} from {name}", "Hay una cotización en borrador lista para la solicitud #{number} de {name}"],
      ["A draft quote is ready for request # from a client", "Hay una cotización en borrador lista para la solicitud de un cliente"],
      ["A draft quote is ready for request # from {name}", "Hay una cotización en borrador lista para la solicitud de {name}"],
    ],
    bodies: [
      ["AI drafted it from the request and your price list. Check the quantity on 1 line. Look it over before you send it.", "La IA la redactó a partir de la solicitud y tu lista de precios. Revisa la cantidad en 1 línea. Revísala antes de enviarla."],
      ["AI drafted it from the request and your price list. Check the quantity on {count} lines. Look it over before you send it.", "La IA la redactó a partir de la solicitud y tu lista de precios. Revisa la cantidad en {count} líneas. Revísala antes de enviarla."],
      ["AI drafted it from the request and your price list. Look it over before you send it.", "La IA la redactó a partir de la solicitud y tu lista de precios. Revísala antes de enviarla."],
      ["It was drafted from your price list. Look it over before you send it.", "Se redactó con tu lista de precios. Revísala antes de enviarla."],
    ],
  },

  // Texts and calls from clients and from numbers nobody knows, told to the office (services/inboundTexts.ts tellOffice, services/quo.ts).
  // What was texted is theirs, as they wrote it.
  {
    kind: "client",
    from: [],
    titles: [
      ["An unknown number asked to stop texts", "Un número desconocido pidió dejar de recibir textos"],
      ["{name} asked to stop texts", "{name} pidió dejar de recibir textos"],
      ["{name} turned off texts", "{name} desactivó los textos"],
      ["{name} turned texts back on", "{name} volvió a activar los textos"],
      ["Voicemail from an unknown number", "Mensaje de voz de un número desconocido"],
      ["Quo's AI agent took a call from an unknown number", "El agente de IA de Quo atendió una llamada de un número desconocido"],
      ["Missed call from an unknown number", "Llamada perdida de un número desconocido"],
      ["Voicemail from {name}", "Mensaje de voz de {name}"],
      ["Quo's AI agent took a call from {name}", "El agente de IA de Quo atendió una llamada de {name}"],
      ["Missed call from {name}", "Llamada perdida de {name}"],
    ],
    bodies: [
      ["They texted {said} from {phone}, so Crewtavo won't text that number. If that isn't what they meant, you can turn its texts back on from the client's page, only if they ask.", "Enviaron {said} desde {phone}, así que Crewtavo no enviará textos a ese número. Si no era eso lo que querían decir, puedes volver a activar sus textos desde la página del cliente, solo si lo piden."],
      ["They texted {said}, so Crewtavo won't text them. If that isn't what they meant, you can turn texts back on from their page, only if they ask.", "Enviaron {said}, así que Crewtavo no les enviará textos. Si no era eso lo que querían decir, puedes volver a activar los textos desde su página, solo si lo piden."],
      ["They texted STOP from {phone}. Crewtavo won't text that number until they text START.", "Enviaron STOP desde {phone}. Crewtavo no enviará textos a ese número hasta que envíen START."],
      ["They texted STOP. Crewtavo won't text them until they text START.", "Enviaron STOP. Crewtavo no les enviará textos hasta que envíen START."],
      ["They texted {said} from {phone}, so Crewtavo can text that number again.", "Enviaron {said} desde {phone}, así que Crewtavo ya puede enviar textos a ese número otra vez."],
      ["They texted {said}, so Crewtavo can text them again.", "Enviaron {said}, así que Crewtavo ya puede enviarles textos otra vez."],
      ["{phone} texted {said}, so Crewtavo won't text it.", "{phone} envió {said}, así que Crewtavo no le enviará textos."],
      ["They left a voicemail. Its words show on their timeline once Quo has them.", "Dejaron un mensaje de voz. Sus palabras aparecen en su línea de tiempo cuando Quo las tenga."],
      ["Nobody at the business spoke with them. Quo's summary shows on their timeline once it's ready.", "Nadie del negocio habló con ellos. El resumen de Quo aparece en su línea de tiempo cuando esté listo."],
      ["They called your Quo number and nobody answered.", "Llamaron a tu número de Quo y nadie contestó."],
      ["{phone} called your Quo number.", "{phone} llamó a tu número de Quo."],
    ],
  },
  // A text that's only a message: the title says whose, and the words are theirs
  {
    kind: "client",
    from: [],
    titles: [
      ["New text from an unknown number", "Nuevo texto de un número desconocido"],
      ["New text from a client", "Nuevo texto de un cliente"],
      ["New text from {name}", "Nuevo texto de {name}"],
    ],
    bodies: [],
    freeBody: true,
  },

  ...SENDING_WARNINGS_ES,

  // Google reviews needing a sign-in, a location or another account, and the first sync done (services/googleReviews.ts,
  // told to the office or to the admins of apps). What's in the way is one of problemMessage's sentences.
  {
    kind: "review_access",
    from: [],
    titles: [
      ["Google reviews need another Google account", "Las reseñas de Google necesitan otra cuenta de Google"],
      ["Pick the location for your Google reviews", "Elige la ubicación de tus reseñas de Google"],
      ["Google sign-in expired for your reviews", "Venció el inicio de sesión de Google para tus reseñas"],
      ["Google reviews can't reach your location", "Las reseñas de Google no pueden llegar a tu ubicación"],
      ["Your Google reviews are in: 1 review, {rating} average", "Tus reseñas de Google ya están: 1 reseña, {rating} de promedio"],
      ["Your Google reviews are in: {count} reviews, {rating} average", "Tus reseñas de Google ya están: {count} reseñas, {rating} de promedio"],
      ["Your Google reviews are in: 1 review", "Tus reseñas de Google ya están: 1 reseña"],
      ["Your Google reviews are in: {count} reviews", "Tus reseñas de Google ya están: {count} reseñas"],
      ["Your Google reviews are connected", "Tus reseñas de Google ya están conectadas"],
    ],
    bodies: [
      ["See them, and reply, in Marketing → Reviews.", "Míralas y respóndelas en Marketing → Reseñas."],
      ["No reviews on Google yet. New ones show in Marketing → Reviews.", "Todavía no hay reseñas en Google. Las nuevas aparecen en Marketing → Reseñas."],
      ["Google lets Crewtavo in now. Pick the location whose reviews come in, in Apps → Google Business Profile.", "Google ya deja entrar a Crewtavo. Elige la ubicación cuyas reseñas llegan, en Aplicaciones → Google Business Profile."],
      ["{nested} Sign in with the one that does in Apps → Google Business Profile.", "{nested} Inicia sesión con la que sí lo hace en Aplicaciones → Google Business Profile."],
      ["{nested}", "{nested}"],
    ],
  },

  // Facebook & Instagram needing a sign-in again, or its access running out (services/social.ts noteMetaAccess)
  {
    kind: "social_failed",
    from: [],
    titles: [
      ["Facebook & Instagram needs signing in again", "Facebook e Instagram necesitan que vuelvas a iniciar sesión"],
      ["Reconnect Facebook & Instagram by {when} so posts keep going", "Vuelve a conectar Facebook e Instagram antes del {when} para que las publicaciones sigan saliendo"],
    ],
    bodies: [
      ["Posts to your Page and Instagram stop until someone reconnects it in Apps.", "Las publicaciones en tu Página y en Instagram se detienen hasta que alguien lo vuelva a conectar en Aplicaciones."],
      ["Meta asks for a new sign-in every few months. Reconnect it in Apps.", "Meta pide un inicio de sesión nuevo cada pocos meses. Vuelve a conectarlo en Aplicaciones."],
    ],
  },

  // One-off things the team is told once (services/address.ts announce, services/senderAddress.ts):
  // the address a switch moved to passes through as written.
  {
    kind: "info",
    from: [],
    titles: [
      ["Crewtavo is now at {domain}", "Crewtavo ahora está en {domain}"],
      ["Marketing emails are waiting for your company's address", "Los correos de marketing esperan la dirección de tu empresa"],
    ],
    bodies: [
      ["Links in emails, quotes and invoices use {url} from now on.", "Los enlaces en correos, cotizaciones y facturas usan {url} de ahora en adelante."],
      ["Campaigns, review asks and referral asks by email have to show your postal address, and yours isn't filled in, so they aren't going out. Add it in Settings → Company (a PO box is fine) and they'll go again by themselves.", "Las campañas y las peticiones de reseñas y referidos por correo tienen que mostrar tu dirección postal, y aún no la has puesto, así que no están saliendo. Agrégala en Configuración → Empresa (un apartado postal sirve) y volverán a salir solas."],
    ],
  },

  // The office's notices from the starter automation rules (private.install_default_automations; written by
  // apps/api/src/services/automations.ts, the notify action, with the record's kind). A rule's words are the
  // business's own: only a rule still saying exactly what it started with reads in Spanish, and one whose words
  // were changed stays as written. A request's body is its title as the client typed it. ("{name} wants a visit" reads as the database's own, above.)
  {
    kind: "quote",
    from: [],
    titles: [
      ["Quote #{number} approved", "Cotización #{number} aprobada"],
      ["Changes requested on quote #{number}", "Cambios solicitados en la cotización #{number}"],
    ],
    bodies: [
      ["{name} approved “{title}” ({amount}).", "{name} aprobó “{title}” ({amount})."],
      ["{name} wants changes to “{title}”.", "{name} quiere cambios en “{title}”."],
    ],
  },
  {
    kind: "request",
    from: [],
    titles: [["New request from {name}", "Nueva solicitud de {name}"]],
    bodies: BOOKED_LINES,
    freeBody: true,
  },
  {
    kind: "invoice",
    from: [],
    titles: [["Invoice #{number} paid", "Factura #{number} pagada"]],
    bodies: [["{name} paid {amount}.", "{name} pagó {amount}."]],
  },

  // A request the office is told about, whatever its rule's own title says: the time its client picked online is added to the body
  // (services/automations.ts, core slots.ts askedTimeLine). The rest of the body, and the title, are the rule's own words.
  {
    kind: "request",
    from: [],
    titles: [["{title}", "{title}"]],
    bodies: BOOKED_LINES,
    freeBody: true,
  },

  // Another business sent its calendar from your invite (services/calendarShares.ts addTheirCalendar): {name} is the name the
  // office gave that business when it shared.
  {
    kind: "calendar",
    from: [],
    titles: [["{name} shared their calendar with you", "{name} compartió su calendario contigo"]],
    bodies: [["Their busy times are on your schedule now. Only when they're busy shows, never what's on their calendar.", "Sus horas ocupadas ya están en tu agenda. Solo se ve cuándo están ocupados, nunca lo que hay en su calendario."]],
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
  // A machine's paperwork (private.equipment_document_words); one a person named is left as it was named
  registration: "registro",
  "safety inspection": "inspección de seguridad",
  "emissions inspection": "inspección de emisiones",
  insurance: "seguro",
  "DOT inspection": "inspección del DOT",
  paperwork: "documento",
  // A role's name in an assistant's change to the team (private.assistant_team_notice)
  ...ACTIVITY_WORDS,
  // A Railway service in a volume-full warning (services/hosting.ts): a genitive phrase, since the
  // title reads "El almacenamiento … tiene el 92% ocupado".
  "The app": "de la aplicación",
  Database: "de la base de datos",
  "Photos and files": "de las fotos y los archivos",
  "Sign-in": "del inicio de sesión",
  "Data access": "del acceso a datos",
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
  // What an automatic post or a post that didn't go names (private.network_words, private.social_check_words)
  "Facebook and Instagram": "Facebook e Instagram",
  "Facebook and Google": "Facebook y Google",
  "Instagram and Google": "Instagram y Google",
  "Check your Page.": "Revisa tu Página.",
  "Check your Instagram account.": "Revisa tu cuenta de Instagram.",
  "Check your Business Profile.": "Revisa tu Perfil de Negocio de Google.",
  "Check them.": "Revísalas.",
  // Why autopay called a charge off, or an invoice for a job's payment wasn't made (public.autopay_bill, claim_autopay_charges,
  // public.autopay_account_left, private.make_installment)
  "The invoice was voided": "La factura se anuló",
  "The invoice was written off": "La factura se dio por incobrable",
  "Nothing is owed on it": "No se debe nada en ella",
  "The invoice is for another client now": "La factura ahora es de otro cliente",
  "The invoice changed after Charge card was pressed. Charge it again": "La factura cambió después de presionar Cobrar tarjeta. Cóbrala de nuevo",
  "Autopay is off for this job": "El pago automático está apagado para este trabajo",
  "Autopay is turned off in Settings": "El pago automático está apagado en Configuración",
  "Autopay is off for this client": "El pago automático está apagado para este cliente",
  "The job isn't waiting to be billed": "El trabajo no está esperando a facturarse",
  "The job isn't a monthly plan anymore": "El trabajo ya no es un plan mensual",
  "Stopped after 8 tries. Check the invoice and Stripe": "Se detuvo después de 8 intentos. Revisa la factura y Stripe",
  "The Stripe account it was in was switched away from. Check it there": "Se cambió la cuenta de Stripe en la que estaba. Revísala ahí",
  "Not made: this job is invoiced visit by visit now": "No se hizo: este trabajo ahora se factura visita por visita",
  // How a saved payment method is named (private.method_label): a brand or bank's own name passes through
  Card: "la tarjeta",
  "Bank account": "la cuenta bancaria",
  "Payment method": "el método de pago",
  "their saved card": "su tarjeta guardada",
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
