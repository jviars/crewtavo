/**
 * The database's own error messages (`raise exception '…' using errcode = '22023' | 'P0002'`), the two
 * codes the API passes through to a person (apps/api/src/lib/http.ts dbError). The English is exactly what
 * the migrations write, so the lines here are matched by the same text: packages/core/test/databaseErrors.test.ts
 * reads each function's newest definition and fails for a message with no line here.
 *
 * The plain lines are exact messages (the team is spoken to with tú). Where a client can be shown one (the
 * Client Hub, public pages and the booking form call these functions) it has a "client::" line beside it, with
 * usted. Messages that fill in values (`%` in the SQL) are in DATABASE_ERRORS, which has no second voice, so
 * those are worded to read right to both. A few stay English on purpose: see the test's allow-list.
 *
 * Words like draft or skipped that the database's own checks name as values (an API caller writes them) stay
 * as written.
 */
import type { Catalog } from "../index";
import type { PatternTable } from "../patterns";

export default {
  // private.campaign_guard
  "Automated campaigns are set up in Marketing → Campaigns": "Las campañas automáticas se configuran en Marketing → Campañas",
  "A campaign can't be deleted while it's sending": "No se puede eliminar una campaña mientras se está enviando",
  "Only draft campaigns can be edited": "Solo se pueden editar las campañas en borrador",
  "Use Send or Schedule to send a campaign": "Usa Enviar o Programar para enviar una campaña",
  // private.ensure_automated_campaign, finish_campaign_send, finish_campaign_recipients
  "Not an automated campaign": "No es una campaña automática",
  "A send is sent or failed": "Un envío es sent o failed",
  "A recipient is sent, failed or skipped": "Un destinatario es sent, failed o skipped",

  // public.rate_limit_hit, rate_limit_spend (also reached through the public pages' upload limits)
  "A rate limit key is 1 to 200 characters.": "La clave de un límite de frecuencia tiene de 1 a 200 caracteres.",
  "client::A rate limit key is 1 to 200 characters.": "La clave de un límite de frecuencia tiene de 1 a 200 caracteres.",
  "A rate limit allows at least one attempt.": "Un límite de frecuencia permite al menos un intento.",
  "A rate limit window is 1 second to 1 day.": "El plazo de un límite de frecuencia es de 1 segundo a 1 día.",
  "client::A rate limit window is 1 second to 1 day.": "El plazo de un límite de frecuencia es de 1 segundo a 1 día.",
  "A rate limit allows 1 to 2,000,000,000.": "Un límite de frecuencia permite de 1 a 2,000,000,000.",
  "client::A rate limit allows 1 to 2,000,000,000.": "Un límite de frecuencia permite de 1 a 2,000,000,000.",
  "An amount is 0 or more.": "Un monto es de 0 o más.",
  "client::An amount is 0 or more.": "Un monto es de 0 o más.",

  // private.stripe_import_invoice, stripe_payment_guard
  "That Stripe invoice belongs to another company": "Esa factura de Stripe es de otra empresa",
  "This invoice was made in Stripe, so record its payments there. If the client paid all of it, mark it paid in Stripe. If they paid part, issue a credit note in Stripe for what they paid, so Stripe asks for only the rest. Either way it shows up here once the invoice is paid there":
    "Esta factura se hizo en Stripe, así que registra sus pagos allá. Si el cliente la pagó completa, márcala como pagada en Stripe. Si pagó una parte, emite una nota de crédito en Stripe por lo que pagó, para que Stripe cobre solo el resto. De cualquier forma, aparece aquí cuando la factura se paga allá",

  // private.membership_grant_guard, company_role_grant_guard
  "That would give someone areas your own role doesn't have. Ask an owner to do it.": "Eso le daría a alguien áreas que tu rol no tiene. Pídele a un dueño que lo haga.",
  "A role can only get areas your own role has. Ask an owner to add the others.": "Un rol solo puede recibir las áreas que tiene tu propio rol. Pídele a un dueño que agregue las demás.",

  // private.finish_automation_run, spare_keys_replace, finish_review_reminder, note_review_access, end_social_network,
  // note_meta_access, note_notification_channel, note_sending, finish_postcard_recipient, settle_postcard_recipient,
  // finish_autopay_charge, import_jobber: values an API caller writes, left as written
  "A run finishes as done, skipped or failed": "Una ejecución termina como done, skipped o failed",
  "A set of spare keys is 1 to 20 codes for one account.": "Un juego de claves de repuesto son de 1 a 20 códigos para una cuenta.",
  "A reminder is sent, failed, stop or later": "Un recordatorio es sent, failed, stop o later",
  "Access is in, signin, location, pick or ok": "El acceso es in, signin, location, pick u ok",
  "A network ends posted, retry, failed, unknown or skipped": "Una red termina como posted, retry, failed, unknown o skipped",
  "Access is signin, expiring or ok": "El acceso es signin, expiring u ok",
  "A channel is email, sms or push, and it is sent or failed": "Un canal es email, sms o push, y queda como sent o failed",
  "A send is by email or sms, and it went or it didn't": "Un envío es por email o sms, y salió o no salió",
  "A postcard is made, failed or skipped": "Una postal es made, failed o skipped",
  "Unknown outcome": "Resultado desconocido",
  "A quote comes in as draft, sent, changes_requested or approved": "Una cotización entra como draft, sent, changes_requested o approved",
  "Bring in quotes, invoices or jobs": "Importa cotizaciones, facturas o trabajos",
  "Bring in up to 200 at a time": "Importa hasta 200 a la vez",
  "Each row needs its source_id": "Cada fila necesita su source_id",

  // public.chat_create_channel, chat_save_roles, chat_set_notify, chat_transcript_guard, chat_tavo_words_guard
  "Unknown kind of channel": "Tipo de canal desconocido",
  "Choose one of your crews": "Elige una de tus cuadrillas",
  "Settings and rules must be lists": "La configuración y las reglas deben ser listas",
  "Choose all new messages, mentions and replies, or nothing": "Elige todos los mensajes nuevos, las menciones y las respuestas, o ninguno",
  "That voice note isn't on the message": "Esa nota de voz no está en el mensaje",
  "Those words aren't for a reply of Tavo's": "Esas palabras no son para una respuesta de Tavo",

  // public.assistant_project_file_change: the project files Tavo writes in a chat
  "Unknown project file action.": "Acción desconocida de archivo de proyecto.",
  "Unknown project file actor.": "Actor desconocido de archivo de proyecto.",
  "That file is not in this project.": "Ese archivo no está en este proyecto.",
  "A written file needs its text.": "Un archivo escrito necesita su texto.",
  "That project is not there to change.": "Ese proyecto ya no está ahí.",
  "An edited file needs its text.": "Un archivo editado necesita su texto.",
  "That file is deleted. Write it again instead.": "Ese archivo está eliminado. Escríbelo de nuevo en su lugar.",
  "A move needs a new path.": "Un movimiento necesita una ruta nueva.",

  // private.assistant_scheduled_prompts_cap and _who_changes: Tavo's scheduled prompts (Settings → Tavo)
  "You can keep up to 20 scheduled prompts. Remove one you no longer need first.": "Puedes tener hasta 20 prompts programados. Quita primero uno que ya no necesites.",
  "A scheduled prompt stays with the person who made it.": "Un prompt programado se queda con la persona que lo creó.",
  "Only the person who made this scheduled prompt can change it. You can turn it off or remove it.": "Solo la persona que creó este prompt programado puede cambiarlo. Puedes apagarlo o quitarlo.",

  // Drive and plans: plan_files_fill, plan_files_place, drive_folders_guard, drive_trash_*, drive_restore,
  // trash_delete_forever, drive_list, applicant_files_guard, stored_path_guard
  "That file is in the Trash. Restore it first.": "Ese archivo está en la Papelera. Restáuralo primero.",
  "That folder wasn't found. It may be in the Trash.": "No se encontró esa carpeta. Puede estar en la Papelera.",
  "Company files can't be renamed or moved.": "Los archivos de la empresa no se pueden renombrar ni mover.",
  "Company files can't go in the Trash.": "Los archivos de la empresa no pueden ir a la Papelera.",
  "A folder goes inside Company files or another folder.": "Una carpeta va dentro de Archivos de la empresa o de otra carpeta.",
  "A folder can't go inside itself or one of its own folders.": "Una carpeta no puede ir dentro de sí misma ni de una de sus propias carpetas.",
  "Folders go 20 deep at most. Put it somewhere higher up.": "Las carpetas llegan a 20 niveles como máximo. Ponla en un lugar más arriba.",
  "That file isn't stored with this applicant. Add it again.": "Ese archivo no está guardado con este solicitante. Agrégalo de nuevo.",
  "A file goes on a visit, a quote, a client, a property, a request, a job or an invoice.": "Un archivo va en una visita, una cotización, un cliente, una propiedad, una solicitud, un trabajo o una factura.",
  "That file wasn't found. It may already be in the Trash.": "No se encontró ese archivo. Puede que ya esté en la Papelera.",
  "Only the newest version can go in the Trash on its own.": "Solo la versión más reciente puede ir sola a la Papelera.",
  "This is the only version. Move the whole file to the Trash instead.": "Esta es la única versión. Mejor manda todo el archivo a la Papelera.",
  "That folder wasn't found. It may already be in the Trash.": "No se encontró esa carpeta. Puede que ya esté en la Papelera.",
  "That file isn't in the Trash.": "Ese archivo no está en la Papelera.",
  "That folder isn't in the Trash.": "Esa carpeta no está en la Papelera.",
  "This file can't go back where it was. Ask someone who sees job costs to download it from the Trash.": "Este archivo no puede volver a donde estaba. Pídele a alguien que vea los costos de los trabajos que lo descargue desde la Papelera.",
  "The applicant already has 5 files. Take one off and restore this again, or download it from the Trash.": "El solicitante ya tiene 5 archivos. Quita uno y vuelve a restaurar este, o descárgalo desde la Papelera.",
  "Its expense has another receipt now. Download this one from the Trash instead.": "Su gasto ya tiene otro recibo. Mejor descarga este desde la Papelera.",
  "Choose a file, a version, a folder or another file to restore.": "Elige un archivo, una versión, una carpeta u otro archivo para restaurar.",
  "Choose up to 200 things to delete at a time.": "Elige hasta 200 elementos para eliminar a la vez.",
  "A folder in the Trash still has a folder in use inside it. Restore it and move that folder out first.": "Una carpeta de la Papelera todavía tiene dentro una carpeta en uso. Restáurala y saca esa carpeta primero.",
  "Choose the folder, client, recent or search list.": "Elige la lista de carpeta, cliente, recientes o búsqueda.",

  // Storage limits: storage_set_limit, storage_set_default, storage_set_allowance, storage_set_rate
  "Choose the default limit, no limit, or a limit of your own.": "Elige el límite predeterminado, sin límite, o un límite propio.",
  "A limit of your own needs a size of more than 0 GB.": "Un límite propio necesita un tamaño de más de 0 GB.",
  "A limit can be 10,000,000 GB at most.": "Un límite puede ser de 10,000,000 GB como máximo.",
  "Enter what files may cost a month, more than $0.": "Escribe cuánto pueden costar los archivos al mes, más de $0.",
  "A monthly amount can be $100,000 at most.": "Un monto mensual puede ser de $100,000 como máximo.",
  "Crewtavo doesn't know yet what Railway charges where your files are. Open Settings → Hosting, then try again.": "Crewtavo todavía no sabe cuánto cobra Railway donde están tus archivos. Abre Configuración → Alojamiento y vuelve a intentar.",
  "A default limit is more than 0 bytes, or null when there isn't one.": "Un límite predeterminado es de más de 0 bytes, o null cuando no hay.",
  "Choose one person or one role.": "Elige una persona o un rol.",
  "A limit needs a size of more than 0 GB. To take one off, choose No limit.": "Un límite necesita un tamaño de más de 0 GB. Para quitarlo, elige Sin límite.",
  "Owners aren't limited.": "Los dueños no tienen límite.",
  "Subcontractors aren't limited: they only add visit photos and paperwork, which are never refused.": "Los subcontratistas no tienen límite: solo agregan fotos de visitas y documentos, que nunca se rechazan.",
  "That role wasn't found.": "No se encontró ese rol.",
  "A price is more than $0 a GB.": "Un precio es de más de $0 por GB.",
  "A cap is more than 0 bytes, or null when there isn't one.": "Un tope es de más de 0 bytes, o null cuando no hay.",

  // private.check_company_timezone, chat_quiet_check come with a value: DATABASE_ERRORS. Web stats and analytics:
  "Pick a range of up to three years": "Elige un rango de hasta tres años",
  "enabled is true or false": "enabled es true o false",
  "site and host are text": "site y host son texto",
  "Ask for fewer than 1,000 days at a time": "Pide menos de 1,000 días a la vez",
  "A limit is 1 to 1000.": "Un límite es de 1 a 1000.",
  "Settings are a set of names and values.": "La configuración es un conjunto de nombres y valores.",

  // public.apply_quote_options, put_quote_package, set_quote_reviews
  "The options must be a list.": "Las opciones deben ser una lista.",
  "The estimate's own option is {name, tier, sort}.": "La opción propia del estimado es {name, tier, sort}.",
  "The lines must be a list.": "Los conceptos deben ser una lista.",
  "This quote was approved, so its lines can't change. Make a change order or a new quote instead": "Esta cotización ya se aprobó, así que sus conceptos no pueden cambiar. Haz una orden de cambio o una cotización nueva",
  "Reopen this quote as a draft to change its lines.": "Vuelve a abrir esta cotización como borrador para cambiar sus conceptos.",
  "Pick up to three reviews.": "Elige hasta tres reseñas.",
  "That review isn't on Google anymore. Pick another.": "Esa reseña ya no está en Google. Elige otra.",
  "That review isn't here": "Esa reseña no está aquí",

  // Pay for subs and the crew: crew_staff_guard, pay_rate_defaults, job_pay_defaults, job_pay_guard, job_pay_delete_guard,
  // job_pay_record_guard, job_pay_part_guard, job_pay_visit_check, job_pay_cover, job_pay_for_office, pay_line_not_sub
  "A sub can't be on a crew. Put them on the visit itself.": "Un subcontratista no puede estar en una cuadrilla. Ponlo en la visita misma.",
  "A rate stays with whoever it's for. Add a new one instead.": "Una tarifa se queda con la persona a quien corresponde. Agrega una nueva.",
  "Pay rates are for subs and people on your team.": "Las tarifas de pago son para subcontratistas y personas de tu equipo.",
  "Roof squares without waste is only for a rate per square.": "Los cuadrados de techo sin desperdicio solo se usan con una tarifa por cuadrado.",
  "Piece pay is for people on your team. Pay a sub as a sub.": "El pago por pieza es para personas de tu equipo. A un subcontratista se le paga como subcontratista.",
  "Pay stays with its job and whoever it's for. Cancel it and start another.": "Un pago se queda con su trabajo y con la persona a quien corresponde. Cancélalo y empieza otro.",
  "This pay is in a pay period that's been marked paid. Take back the paid mark first (Timesheets → Pay).": "Este pago está en un período de pago que ya se marcó como pagado. Primero quita la marca de pagado (Hojas de horas → Pago).",
  "Offers go out from the job, with Offer to a sub.": "Las ofertas salen desde el trabajo, con Ofrecer a un subcontratista.",
  "A new price for agreed pay keeps the price they agreed.": "Un precio nuevo para un pago acordado conserva el precio que acordaron.",
  "A new price they haven't taken goes back to the price they agreed.": "Un precio nuevo que no han aceptado vuelve al precio que acordaron.",
  "Withdraw the offer to change it.": "Retira la oferta para cambiarla.",
  "That day is in a pay period that's been marked paid. Pick a later day, or take back the paid mark first (Timesheets → Pay).": "Ese día está en un período de pago que ya se marcó como pagado. Elige un día posterior, o primero quita la marca de pagado (Hojas de horas → Pago).",
  "Only a draft or cancelled pay can be deleted. Cancel this one instead.": "Solo se puede eliminar un pago en borrador o cancelado. Cancela este mejor.",
  "This job has pay on record for a sub or the crew. Archive the job instead, or cancel that pay first.": "Este trabajo tiene pagos registrados para un subcontratista o la cuadrilla. Archiva el trabajo, o cancela primero esos pagos.",
  "A line stays on its pay.": "Un concepto se queda en su pago.",
  "This pay's work is done, so its lines stay as they are.": "El trabajo de este pago ya está terminado, así que sus conceptos se quedan como están.",
  "This pay's work is done, so the visits it covers stay as they are. To take a visit off the schedule, cancel it instead of deleting it.": "El trabajo de este pago ya está terminado, así que las visitas que cubre se quedan como están. Para quitar una visita de la agenda, cancélala en vez de eliminarla.",
  "Change pay while it's a draft or agreed.": "Cambia el pago mientras esté en borrador o acordado.",
  "That visit isn't on this pay's job.": "Esa visita no es del trabajo de este pago.",
  "Choose visits on this job.": "Elige visitas de este trabajo.",
  "Pay not found": "No se encontró el pago",
  "Subs are paid by the job, under Subs, not with a pay period.": "A los subcontratistas se les paga por trabajo, en Subcontratistas, no con un período de pago.",

  // private.sub_wc_audit, sub_offer_checks, change_sub_offer, set_sub_sign_in_countries, sub_offer_rule_actions, sign_in_codes_save
  "Choose the dates the report covers, the end on or after the start.": "Elige las fechas que cubre el informe, con el final en la misma fecha del inicio o después.",
  "Choose two years at most.": "Elige dos años como máximo.",
  "Give them at most 90 days to answer.": "Dales como máximo 90 días para responder.",
  "Offers are for subs. Change pay for your team yourself.": "Las ofertas son para subcontratistas. El pago de tu equipo lo cambias tú.",
  "Each line is per unit, per job or per day.": "Cada concepto es por unidad, por trabajo o por día.",
  "Keep each unit short (20 characters at most).": "Mantén cada unidad corta (20 caracteres como máximo).",
  "Check the quantities and rates: numbers from 0 to 1,000,000.": "Revisa las cantidades y las tarifas: números de 0 a 1,000,000.",
  "A country's calling code is 1 to 3 digits, like 44 for the UK.": "El código de llamada de un país tiene de 1 a 3 dígitos, como 44 para el Reino Unido.",
  "Add up to 20 countries.": "Agrega hasta 20 países.",
  "A rule about a sub's offer can only notify the office or make a task.": "Una regla sobre la oferta de un subcontratista solo puede avisar a la oficina o crear una tarea.",
  "Only the office hears about subs' offers, never the crew.": "Solo la oficina se entera de las ofertas a subcontratistas, nunca la cuadrilla.",
  "A code needs the way it goes, the address, and a code for each account (or one for nobody).": "Un código necesita el medio por el que se envía, la dirección y un código para cada cuenta (o uno para nadie).",

  // Referral credits: referral_credit_guard, office_referral, referral_set_given, referral_no_reward, referral_give_credit
  "A referral credit stays on its invoice. Take it off and apply it again": "Un crédito por referidos se queda en su factura. Quítalo y aplícalo de nuevo",
  "This referral has no credit to put on an invoice": "Este referido no tiene crédito para poner en una factura",
  "That's more than is left of this referral credit": "Eso es más de lo que queda de este crédito por referidos",
  "This invoice can't take that much credit": "Esta factura no admite tanto crédito",
  "Referral not found": "No se encontró el referido",
  "This credit is worked out when their friend pays their first invoice": "Este crédito se calcula cuando su amigo paga su primera factura",
  "All of this credit is on invoices already": "Todo este crédito ya está en facturas",
  "There's no credit to give for this referral": "No hay crédito que dar por este referido",
  "This referral's credit can't be taken away now": "El crédito de este referido ya no se puede quitar",
  "Part of this credit is on an invoice. Take it off the invoice first": "Una parte de este crédito está en una factura. Quítalo primero de la factura",
  "Part of this credit was given outside Crewtavo already": "Una parte de este crédito ya se dio fuera de Crewtavo",
  "This referral can't be given a credit": "A este referido no se le puede dar un crédito",
  "This referral was made when no credit was set": "Este referido se hizo cuando no había un crédito definido",
  "A client can't earn a credit for referring themselves": "Un cliente no puede ganar un crédito por referirse a sí mismo",

  // Social posts: social_set_auto
  "Pick where automatic posts go.": "Elige adónde van las publicaciones automáticas.",

  // Autopay: autopay_set_settings, autopay_job_guard, autopay_authorization_guard, autopay_rule_actions,
  // autopay_save_payment_method, autopay_record_authorization, autopay_revoke, autopay_vouch, request_manual_charges,
  // approve_autopay_charge, call_off_autopay_charge
  "Say whether autopay is on": "Indica si el pago automático está activado",
  "Write the terms clients agree to": "Escribe los términos a los que se comprometen los clientes",
  "Choose when to charge": "Elige cuándo cobrar",
  "Choose 1 to 14 days": "Elige de 1 a 14 días",
  "The most to charge without asking has to be more than $0": "El máximo que se cobra sin preguntar tiene que ser más de $0",
  "Say whether to email receipts": "Indica si se envían los recibos por correo",
  "Say whether new recurring jobs start on autopay": "Indica si los trabajos recurrentes nuevos empiezan con pago automático",
  "Say whether every client needs a card on file": "Indica si todos los clientes necesitan una tarjeta guardada",
  "Update your Stripe key on the Apps page to turn on autopay": "Actualiza tu clave de Stripe en la página de Aplicaciones para activar el pago automático",
  "Autopay works with recurring jobs billed per visit or at a fixed price monthly, or one-off jobs billed when the work is done": "El pago automático funciona con trabajos recurrentes que se facturan por visita o a precio fijo mensual, o con trabajos únicos que se facturan cuando el trabajo termina",
  "An agreement that was turned off stays off": "Un acuerdo que se desactivó se queda desactivado",
  "Tavo can only work as you in a rule you write.": "Tavo solo puede trabajar en tu nombre en una regla que tú escribas.",
  "A rule about autopay can't add a client note (crews can read them)": "Una regla sobre el pago automático no puede agregar una nota de cliente (las cuadrillas pueden leerlas)",
  "Only the office hears about autopay, never the crew": "Solo la oficina se entera del pago automático, nunca la cuadrilla",
  "A task can't carry card or autopay details": "Una tarea no puede llevar datos de la tarjeta ni del pago automático",
  "Say which card to save": "Indica qué tarjeta guardar",
  "client::Say which card to save": "Indique qué tarjeta guardar",
  "A card is saved as pending or active": "Una tarjeta se guarda como pending o active",
  "client::A card is saved as pending or active": "Una tarjeta se guarda como pending o active",
  "Say where the card came from": "Indica de dónde viene la tarjeta",
  "client::Say where the card came from": "Indique de dónde viene la tarjeta",
  "Say which link the card was saved through": "Indica por cuál enlace se guardó la tarjeta",
  "client::Say which link the card was saved through": "Indique por cuál enlace se guardó la tarjeta",
  "That card is saved for another client": "Esa tarjeta está guardada para otro cliente",
  "client::That card is saved for another client": "Esa tarjeta está guardada para otro cliente",
  "Say how the client agreed": "Indica cómo aceptó el cliente",
  "client::Say how the client agreed": "Indique cómo aceptó el cliente",
  "Autopay is turned off": "El pago automático está desactivado",
  "client::Autopay is turned off": "El pago automático está desactivado",
  "The terms changed. Read them again and agree": "Los términos cambiaron. Léelos de nuevo y acepta",
  "client::The terms changed. Read them again and agree": "Los términos cambiaron. Léalos de nuevo y acepte",
  "That card isn't saved anymore": "Esa tarjeta ya no está guardada",
  "client::That card isn't saved anymore": "Esa tarjeta ya no está guardada",
  "Add your card again to turn autopay back on": "Agrega tu tarjeta de nuevo para volver a activar el pago automático",
  "client::Add your card again to turn autopay back on": "Agregue su tarjeta de nuevo para volver a activar el pago automático",
  "Say who turned autopay off": "Indica quién desactivó el pago automático",
  "This charge isn't waiting for your OK": "Este cobro no está esperando tu visto bueno",
  "This charge can't be called off now": "Este cobro ya no se puede cancelar",
  "Choose up to 500 clients at a time": "Elige hasta 500 clientes a la vez",
  "Choose up to 50 invoices at a time": "Elige hasta 50 facturas a la vez",
  "Send the amount you saw for each invoice": "Envía el monto que viste en cada factura",

  // Not found, for the office and (autopay_save_payment_method, enroll_membership) for a client's own link
  "Client not found": "No se encontró el cliente",
  "client::Client not found": "No se encontró el cliente",

  // private.trade_app_set_enabled and the company's own fields, checklists and price changes
  "A field keeps its key and what it's on. Add a new field instead.": "Un campo conserva su clave y a qué pertenece. Agrega un campo nuevo.",
  "Logged hours and materials go on an invoice for their job": "Las horas registradas y los materiales van en una factura de su trabajo",
  "Only this job's finished hours and logged materials go on its invoice": "Solo las horas terminadas y los materiales registrados de este trabajo van en su factura",
  "A weather rule is for an item that isn't on your price list.": "Una regla de clima es para un artículo que no está en tu lista de precios.",
  "A weather rule needs at least one limit: rain, temperature, wind or dry hours.": "Una regla de clima necesita al menos un límite: lluvia, temperatura, viento u horas sin lluvia.",
  "A weather rule's lowest temperature has to be below its highest.": "La temperatura más baja de una regla de clima tiene que ser menor que la más alta.",
  "Choose a percentage or an amount": "Elige un porcentaje o un monto",
  "Enter how much to change prices by": "Escribe cuánto cambiar los precios",
  "Enter a percentage up to 500, or down by less than 100": "Escribe un porcentaje de hasta 500, o una baja de menos de 100",
  "That amount is too large": "Ese monto es demasiado grande",
  "Choose how to round the new prices": "Elige cómo redondear los precios nuevos",

  // Their pay, as the office reads it
  "That person isn't on this team": "Esa persona no está en este equipo",
  "The mileage paid back has to be the distance at the rate.": "El millaje reembolsado tiene que ser la distancia por la tarifa.",
  "There's no mileage to pay back for them in this period.": "No hay millaje por reembolsar para esa persona en este período.",

  // private.set_next_number
  "Numbers are set for requests, quotes, jobs and invoices": "Los números se definen para solicitudes, cotizaciones, trabajos y facturas",
  "Enter a whole number from 1 to 999,999,999": "Escribe un número entero de 1 a 999,999,999",

  // Texts, visit notices and extra work
  "Attach the number as the client's phone or as a contact.": "Adjunta el número como teléfono del cliente o como contacto.",
  "There are no texts from that number to attach.": "No hay textos de ese número para adjuntar.",
  "Say whether to turn the messages on.": "Indica si se activan los mensajes.",
  "Extra work stays with its job": "El trabajo extra se queda con su trabajo",
  "Extra work goes on an invoice when its visit is invoiced": "El trabajo extra va en una factura cuando se factura su visita",
  "Extra work stays on a visit. Remove it, or put it on another visit": "El trabajo extra se queda en una visita. Quítalo, o ponlo en otra visita",
  "Extra work goes on a visit for a job": "El trabajo extra va en una visita de un trabajo",
  "Extra work stays with its job. Put it on one of that job's visits": "El trabajo extra se queda con su trabajo. Ponlo en una de las visitas de ese trabajo",
  "This job doesn't repeat, so its work goes in the job's line items": "Este trabajo no se repite, así que su trabajo va en los conceptos del trabajo",

  // private.make_installment, job_billing_keeps_schedule: how the job is billed, written by the database in English
  "This job is invoiced after each visit, so its payment schedule no longer applies": "Este trabajo se factura después de cada visita, así que su calendario de pagos ya no aplica",
  "This job is invoiced as repeating work, so its payment schedule no longer applies": "Este trabajo se factura como trabajo recurrente, así que su calendario de pagos ya no aplica",

  // Postcards: postcard_campaign_guard, start_postcard_campaign
  "A postcard campaign can't be deleted while it's being mailed": "Una campaña de postales no se puede eliminar mientras se está enviando por correo",
  "Only draft postcard campaigns can be changed": "Solo se pueden cambiar las campañas de postales en borrador",
  "That photo isn't one of yours": "Esa foto no es tuya",
  "A postcard campaign is mailed with a test or a live key": "Una campaña de postales se envía con una clave de prueba o una clave real",
  "No one in this audience has a complete mailing address": "Nadie de esta audiencia tiene una dirección postal completa",

  // Showcases: showcase_guard, showcase_photo_guard
  "Unpublish this showcase to change it": "Despublica esta muestra de trabajos para cambiarla",
  "That visit isn't on this job": "Esa visita no es de este trabajo",
  "This photo is on a published showcase, a page anyone with its link can see. Ask the office to take the showcase down first (Marketing, Showcases), then delete the photo.": "Esta foto está en una muestra de trabajos publicada, una página que puede ver cualquiera que tenga su enlace. Pídele a la oficina que primero retire la muestra de trabajos (Marketing, Muestras de trabajos), y luego elimina la foto.",
  "Unpublish this showcase to change its photos": "Despublica esta muestra de trabajos para cambiar sus fotos",
  "A showcase shows this job's own photos": "Una muestra de trabajos muestra las fotos propias de este trabajo",

  // Reviews, forms, guides, places
  "Compare with up to five competitors. Remove one first.": "Compara con hasta cinco competidores. Quita uno primero.",
  "A shop's spot has lat, lng and where it came from": "El punto de un taller tiene lat, lng y de dónde vino",
  "A property's spot has lat, lng and the geocoder that found it": "El punto de una propiedad tiene lat, lng y el geocodificador que lo encontró",
  "Add your Turnstile keys first": "Primero agrega tus claves de Turnstile",
  "A guide can be shared with up to 50 people. To reach more, let anyone with the link open it.": "Una guía se puede compartir con hasta 50 personas. Para llegar a más, deja que cualquiera con el enlace la abra.",

  // Inventory and orders: inventory_history_guard, purchase_order_guard, change_stock, receive_purchase_order, restock_order
  "Parts are received with Receive, so they go into stock.": "Las partes se reciben con Recibir, para que entren al inventario.",
  "Say whether the parts came in or went out.": "Indica si las partes entraron o salieron.",
  "Order not found": "No se encontró el pedido",
  "Say how many of each part came.": "Indica cuántas llegaron de cada parte.",
  "Each part needs its line on the order and how many came.": "Cada parte necesita su concepto en el pedido y cuántas llegaron.",
  "Supplier not found": "No se encontró el proveedor",

  // Memberships: enroll_membership, set_membership_renews, end_membership
  "Plan not found": "No se encontró el plan",
  "That plan is archived. Bring it back in Settings → Memberships first": "Ese plan está archivado. Primero recupéralo en Configuración → Membresías",
  "That property isn't this client's": "Esa propiedad no es de este cliente",
  "That quote isn't this client's": "Esa cotización no es de este cliente",
  "Crew not found": "No se encontró la cuadrilla",
  "Choose when the plan starts": "Elige cuándo empieza el plan",
  "A plan can start up to a month back": "Un plan puede empezar hasta un mes atrás",
  "A plan billed monthly starts on the 1st to the 28th, so each month has its billing day": "Un plan que se factura cada mes empieza del 1 al 28, para que cada mes tenga su día de facturación",
  "The plan's visits end with its term, not after a number of visits or on a date": "Las visitas del plan terminan con su vigencia, no después de cierto número de visitas ni en una fecha",
  "Membership not found": "No se encontró la membresía",
  "This membership has ended": "Esta membresía ya terminó",
  "This membership has ended already": "Esta membresía ya terminó",

  // The API's own clients, requests, quotes, jobs, visits, invoices and payments (public.api_*): ids stay as written
  "No client with that client_id.": "No hay ningún cliente con ese client_id.",
  "No property with that property_id for this client.": "No hay ninguna propiedad con ese property_id para este cliente.",
  "Give a client_id, or a client to add.": "Da un client_id, o un cliente para agregar.",
  "No request with that request_id for this client.": "No hay ninguna solicitud con ese request_id para este cliente.",
  "No job with that job_id.": "No hay ningún trabajo con ese job_id.",
  "That job is closed. Reopen it in Crewtavo before adding visits.": "Ese trabajo está cerrado. Vuelve a abrirlo en Crewtavo antes de agregar visitas.",
  "No crew with that crew_id.": "No hay ninguna cuadrilla con ese crew_id.",
  "No job with that job_id for this client.": "No hay ningún trabajo con ese job_id para este cliente.",
  "No invoice with that invoice_id.": "No hay ninguna factura con ese invoice_id.",
  "The amount has to be more than zero.": "El monto tiene que ser mayor que cero.",
  "A tip can't be less than zero.": "Una propina no puede ser menor que cero.",
  "Nothing is left to pay on that invoice.": "No queda nada por pagar en esa factura.",
} satisfies Catalog;

/**
 * Words the database writes as values: a quote's, an invoice's or a pay's status. A quote's and invoice's
 * read for a feminine noun (cotización, factura); a pay's (pago) for a masculine one, so "paid" is only
 * the pay's. Only {word…} captures read these; anything else a capture holds passes through as written.
 */
export const DATABASE_WORDS: Record<string, string> = {
  // A quote (public.convert_quote_to_job, enroll_membership: "approved", "changes requested")
  sent: "enviada",
  approved: "aprobada",
  converted: "convertida en trabajo",
  lost: "perdida",
  archived: "archivada",
  "changes requested": "con cambios solicitados",
  // An invoice (public.api_create_payment)
  void: "anulada",
  "written off": "dada de baja",
  // A pay (private.job_pay_guard)
  draft: "en borrador",
  offered: "ofrecido",
  agreed: "aceptado",
  declined: "rechazado",
  withdrawn: "retirado",
  expired: "vencido",
  done: "terminado",
  paid: "pagado",
  cancelled: "cancelado",
};

/** The messages that fill in a value (the SQL's `%`), by their English shape; see patterns.ts. */
export const DATABASE_ERRORS: PatternTable = [
  // public.convert_quote_to_job, enroll_membership, api_create_payment: a status, in words
  ["This quote is already {word_status}", "Esta cotización ya está {word_status}"],
  ["Only an approved quote can be sold as a plan, and this one is {word_status}", "Solo una cotización aprobada se puede vender como plan, y esta está {word_status}"],
  ["That invoice is {word_status}, so it takes no payments.", "Esa factura está {word_status}, así que no admite pagos."],
  ["Pay that's {word_from} can't be {word_to}.", "Un pago {word_from} no puede quedar {word_to}."],
  // private.stripe_import_invoice, check_company_timezone, chat_quiet_check, apply_quote_options, trade_app_set_enabled, zone_defaults
  ["Unknown Stripe invoice status {status}", "Estado de factura de Stripe desconocido: {status}"],
  ["Unknown time zone \"{zone}\". Pick one from the list, like America/New_York", "Zona horaria desconocida \"{zone}\". Elige una de la lista, como America/New_York"],
  ["Options are added, replaced or filled in, not {mode}.", "Las opciones se agregan, se reemplazan o se completan, no {mode}."],
  ["There's no app called {app}", "No hay ninguna aplicación llamada {app}"],
  ["\"{zip}\" isn't a zip or postal code.", "\"{zip}\" no es un código postal."],
  // Pay that changed under the person marking it paid (private.pay_line_piece, pay_line_commission, pay_line_paid_once, pay_line_mileage)
  ["Their piece pay for this period has changed since you looked (it's now {amount}). Look again, then mark them paid.", "Su pago por pieza de este período cambió desde que lo viste (ahora es {amount}). Revisa de nuevo y luego marca el pago."],
  ["Their commission for this period has changed since you looked (it's now {amount}). Look again, then mark them paid.", "Su comisión de este período cambió desde que lo viste (ahora es {amount}). Revisa de nuevo y luego marca el pago."],
  ["Some of their hours in this period have already been paid with another period ({left} h are left to pay). Look again, then mark them paid.", "Una parte de sus horas de este período ya se pagó con otro período (quedan {left} h por pagar). Revisa de nuevo y luego marca el pago."],
  ["Their trips to pay back for this period have changed since you looked ({distance} now). Look again, then mark them paid.", "Sus viajes por reembolsar de este período cambiaron desde que lo viste (ahora {distance}). Revisa de nuevo y luego marca el pago."],
  ["{name} has pay on record. Turn them off instead.", "{name} tiene pagos registrados. Mejor desactiva a esa persona."],
  // The pay marked paid for days that overlap (private.pay_line_paid_once): the days are written as the business's country writes them, "Oct 15"
  ["{name} was also marked paid for {when} to {when2} after this, and that mark left out the days the two share as already paid. Take back that one first.", "A {name} también se le marcó el pago del {when} al {when2} después de esto, y esa marca dejó fuera los días que los dos períodos comparten como ya pagados. Primero quita esa marca."],
  // A postcard campaign's pictures are kept a week after its last card (private.postcard_campaign_guard)
  ["This campaign's cards were made less than 7 days ago, and Lob may still need its picture. It can be deleted from {longdate}.", "Las tarjetas de esta campaña se hicieron hace menos de 7 días, y puede que Lob todavía necesite su imagen. Se podrá eliminar a partir del {longdate}."],
  // private.referral_delete_guard
  ["This referral's credit is on invoice #{invoice}. Take it off first", "El crédito de este referido está en la factura #{invoice}. Quítalo primero"],
  // private.set_next_number (the kind is one of the four numbered things)
  ["Request #{highest} is already used, so the next number has to be {next} or higher. Two requests can't share a number.", "La solicitud #{highest} ya está en uso, así que el siguiente número tiene que ser {next} o mayor. Dos solicitudes no pueden compartir un número."],
  ["Quote #{highest} is already used, so the next number has to be {next} or higher. Two quotes can't share a number.", "La cotización #{highest} ya está en uso, así que el siguiente número tiene que ser {next} o mayor. Dos cotizaciones no pueden compartir un número."],
  ["Job #{highest} is already used, so the next number has to be {next} or higher. Two jobs can't share a number.", "El trabajo #{highest} ya está en uso, así que el siguiente número tiene que ser {next} o mayor. Dos trabajos no pueden compartir un número."],
  ["Invoice #{highest} is already used, so the next number has to be {next} or higher. Two invoices can't share a number.", "La factura #{highest} ya está en uso, así que el siguiente número tiene que ser {next} o mayor. Dos facturas no pueden compartir un número."],
  // private.job_billing_keeps_schedule: a job's payment schedule that still has payments to come
  ["This job's payment schedule still has payments to come: {unmade}. Billing it after each visit would bill them twice, so drop them from the job first", "El calendario de pagos de este trabajo todavía tiene pagos por venir: {unmade}. Facturarlo después de cada visita los cobraría dos veces, así que primero quítalos del trabajo"],
  ["This job's payment schedule still has payments to come: {unmade}. Billing it as repeating work would bill them twice, so drop them from the job first", "El calendario de pagos de este trabajo todavía tiene pagos por venir: {unmade}. Facturarlo como trabajo recurrente los cobraría dos veces, así que primero quítalos del trabajo"],
  // Inventory (private.inventory_history_guard, purchase_order_line_guard, purchase_order_guard, receive_purchase_order)
  ["{name} has stock or orders in Inventory, so it stays on the price list. Hide it from quotes instead.", "{name} tiene existencias o pedidos en Inventario, así que se queda en la lista de precios. Mejor ocúltalo de las cotizaciones."],
  ["{name} has stock history, so it stays. Turn it off instead.", "{name} tiene historial de existencias, así que se queda. Mejor desactívalo."],
  ["Parts on order #{number} were received already, so it stays. Cancel it instead.", "Las partes del pedido #{number} ya se recibieron, así que se queda. Mejor cancélalo."],
  ["Some of the {name} on this order were received already, so the line stays.", "Una parte de {name} de este pedido ya se recibió, así que el concepto se queda."],
  ["Some of the {name} on this order were received already. Add the other part as a line of its own.", "Una parte de {name} de este pedido ya se recibió. Agrega la otra parte como un concepto aparte."],
  ["Parts on order #{number} were received already.", "Las partes del pedido #{number} ya se recibieron."],
  ["Order #{number} was cancelled. Make it a draft again to receive it.", "El pedido #{number} se canceló. Vuelve a ponerlo en borrador para recibirlo."],
  ["That part isn't on order #{number}.", "Esa parte no está en el pedido #{number}."],
  ["Enter how many {name} came.", "Escribe cuántos llegaron de {name}."],
  ["Say where the {name} went: a truck or the shop.", "Indica adónde fue {name}: una camioneta o el taller."],
  // public.api_create_payment
  ["That's more than the {amount} still owed on that invoice.", "Eso es más de los {amount} que aún se deben en esa factura."],
];
