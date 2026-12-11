/**
 * Error messages a team member can meet on their own screens, by their English shape
 * (patterns.ts): the database's `raise exception` text and the server's HttpError sentences, as
 * the web app shows them (lib/errors.ts), and a few sentences the server sends for the field app to
 * show (a sub's insurance warning, what doesn't add up on a receipt). A message with no line here
 * shows in English. Office-only messages aren't here (docs/spanish-support-plan.md, phase 3).
 */
import type { PatternTable } from "../patterns";

export const ERRORS: PatternTable = [
  // Visits, from the field (private.visit_crew_guard, private.visit_sub_guard, routes/schedule.ts)
  ["You can change a visit's status and notes. Ask the office about anything else.", "Puedes cambiar el estado y las notas de una visita. Pregúntale a la oficina por lo demás."],
  ["You can change your own crew's visits. Ask the office to change this one.", "Puedes cambiar las visitas de tu cuadrilla. Pídele a la oficina que cambie esta."],
  ["You can change your own crew's visits. Ask the office to move this one.", "Puedes cambiar las visitas de tu cuadrilla. Pídele a la oficina que mueva esta."],
  ["Ask the office to cancel, move or reopen this visit.", "Pídele a la oficina que cancele, mueva o vuelva a abrir esta visita."],
  ["Ask the office to cancel or move this visit.", "Pídele a la oficina que cancele o mueva esta visita."],
  ["Your role can't reschedule visits", "Tu rol no puede reprogramar visitas"],
  ["Your role can't move visits.", "Tu rol no puede mover visitas."],
  ["Your role can't reschedule or reassign visits.", "Tu rol no puede reprogramar ni reasignar visitas."],
  ["Your role can't schedule visits.", "Tu rol no puede programar visitas."],
  ["Your role can't schedule the whole team.", "Tu rol no puede programar a todo el equipo."],
  ["You can schedule your own crew's work. Pick your crew.", "Puedes programar el trabajo de tu cuadrilla. Elige tu cuadrilla."],
  ["Pick your crew to move its visits.", "Elige tu cuadrilla para mover sus visitas."],
  ["The visit has to end after it starts.", "La visita tiene que terminar después de empezar."],
  ["That visit wasn't found.", "No se encontró esa visita."],
  ["Visit not found.", "No se encontró la visita."],
  ["Job not found.", "No se encontró el trabajo."],
  ["This visit isn't for a job.", "Esta visita no es de un trabajo."],

  // Codes on parts (public.set_part_code)
  ["That part wasn't found.", "No se encontró esa parte."],
  ["Ask the office to put a code on a part.", "Pídele a la oficina que le ponga un código a una parte."],
  ["That code is too long to be a part's.", "Ese código es demasiado largo para ser de una parte."],
  ["{name} has a code already. Ask the office to change it.", "{name} ya tiene un código. Pídele a la oficina que lo cambie."],
  ["That code is on {name} already.", "Ese código ya lo tiene {name}."],

  // Getting paid on site (routes/fieldPay.ts)
  ["Taking payments on site is off for your role. The office can turn it on in Settings → Company.", "Cobrar en el sitio está desactivado para tu rol. La oficina lo puede activar en Configuración → Empresa."],
  ["This isn't one of your visits.", "Esta no es una de tus visitas."],
  ["This visit isn't on a job, so there's nothing to bill.", "Esta visita no es de un trabajo, así que no hay nada que cobrar."],
  ["This job is a fixed price the office bills by the month, so there's nothing to pay on site.", "Este trabajo tiene un precio fijo que la oficina cobra cada mes, así que no hay nada que pagar en el sitio."],
  ["This client is on autopay: their card is charged after the visit.", "Este cliente tiene pago automático: se cobra a su tarjeta después de la visita."],
  ["Complete the visit first.", "Primero termina la visita."],
  ["There's nothing on this visit to invoice yet. Ask the office.", "Todavía no hay nada que facturar en esta visita. Pregúntale a la oficina."],
  ["This job is paid on a payment schedule, and none of its payments is due to collect now. Ask the office.", "Este trabajo se paga con un plan de pagos, y ninguno de sus pagos toca cobrarse ahora. Pregúntale a la oficina."],
  ["The office wrote off this invoice, so there's nothing to collect.", "La oficina canceló el cobro de esta factura, así que no hay nada que cobrar."],
  // What the database says as cash or a check is saved (private.payment_balance_guard)
  ["That's more than the {amount} still owed on this invoice. Check its payments: one may have just been recorded", "Eso es más que los {amount} que faltan por pagar de esta factura. Revisa sus pagos: puede que se acabe de registrar uno"],
  ["Nothing is left to pay on this invoice. Check its payments: this one may already be recorded", "Ya no falta nada por pagar de esta factura. Revisa sus pagos: puede que este ya esté registrado"],
  ["Autopay isn't on. The office turns it on in Settings → Payments.", "El pago automático no está activado. La oficina lo activa en Configuración → Pagos."],
  ["This client is already on autopay.", "Este cliente ya tiene pago automático."],
  ["Card payments aren't set up. The office connects Stripe on the Apps page. You can still record cash or a check.", "Los pagos con tarjeta no están configurados. La oficina conecta Stripe en la página de Apps. Igual puedes registrar efectivo o un cheque."],
  ["Invoice #{number} is already paid.", "La factura #{number} ya está pagada."],
  ["This payment is already recorded with another amount. Close this and check the visit.", "Este pago ya está registrado con otra cantidad. Cierra esto y revisa la visita."],

  // The clock and logged work (private.time_entry_*, private.job_material_time_guard, private.equipment_log_date_guard)
  ["Only the office can move time to someone else", "Solo la oficina puede pasarle tiempo a otra persona"],
  ["Where someone clocked in or out is saved by the clock as it starts or stops", "El lugar donde alguien marcó entrada o salida lo guarda el reloj al iniciar o parar"],
  ["That time is in the future", "Esa hora todavía no llega"],
  ["That date is in the future", "Esa fecha todavía no llega"],
  ["The office or a crew lead changes when material was logged", "La oficina o un jefe de cuadrilla cambia cuándo se registró el material"],

  // Trips (private.trip_defaults, private.trip_guard, and as typed: core mileage.ts tripProblem)
  ["Enter the odometer at the start and at the end.", "Escribe el odómetro al salir y al llegar."],
  ["Odometer readings can't be below zero.", "Las lecturas del odómetro no pueden ser menores que cero."],
  ["That's more than 2,000 between the readings. Check the start and end.", "Hay más de 2,000 entre las lecturas. Revisa la de salida y la de llegada."],
  ["Enter how far it was.", "Escribe qué tan lejos fue."],
  ["A trip can be up to 2,000.", "Un viaje puede ser de hasta 2,000."],
  ["The end reading has to be more than the start.", "La lectura al llegar tiene que ser mayor que la de salida."],
  ["That's {distance} between the readings. Check the start and end.", "Hay {distance} entre las lecturas. Revisa la de salida y la de llegada."],
  ["Trips are for people on the team. Subs are paid by the job.", "Los viajes son para la gente del equipo. A los subcontratistas se les paga por trabajo."],
  ["This trip was paid back with {from} to {to}. Take back that paid mark first to change it.", "Este viaje se reembolsó con el pago del {from} al {to}. Primero hay que quitar esa marca de pagado para cambiarlo."],

  // Adding work on a visit (public.add_field_line)
  ["Enter how many.", "Escribe cuántos."],
  ["That item isn't on the price list anymore.", "Eso ya no está en la lista de precios."],
  ["This job is closed. Tell the office about the extra work in the notes.", "Este trabajo está cerrado. Dile a la oficina del trabajo extra en las notas."],
  ["This visit is already invoiced. Tell the office about the extra work in the notes.", "Esta visita ya está facturada. Dile a la oficina del trabajo extra en las notas."],
  ["Some of that work is already on invoice #{number}", "Parte de ese trabajo ya está en la factura #{number}"],

  // A sub's offers (public.answer_sub_offer, services/subOffers.ts, private.sub_offer_warning_words)
  ["Accept it or decline it.", "Acéptalo o recházalo."],
  ["Keep the reason short: 500 characters at most.", "Que el motivo sea corto: 500 caracteres como máximo."],
  ["We can't find that job offer.", "No encontramos esa oferta de trabajo."],
  ["This offer is from another company you work for. Switch to it to answer.", "Esta oferta es de otra empresa con la que trabajas. Cambia a esa empresa para responder."],
  ["We don't have your liability insurance on file. We'll check the new one you sent.", "No tenemos tu seguro de responsabilidad civil. Vamos a revisar el nuevo que enviaste."],
  ["We don't have your workers' comp certificate or exemption on file. We'll check the new one you sent.", "No tenemos tu certificado o exención de compensación laboral. Vamos a revisar el documento nuevo que enviaste."],
  ["We don't have your liability insurance on file.", "No tenemos tu seguro de responsabilidad civil."],
  ["We don't have your workers' comp certificate or exemption on file.", "No tenemos tu certificado o exención de compensación laboral."],
  ["Your {wordDoc} on file has run out. We'll check the new one you sent.", "Tu {wordDoc} que tenemos venció. Vamos a revisar el documento nuevo que enviaste."],
  ["Your {wordDoc} on file has run out.", "Tu {wordDoc} que tenemos venció."],
  ["Your {wordDoc} on file ends before this job. We'll check the new one you sent.", "Tu {wordDoc} que tenemos vence antes de este trabajo. Vamos a revisar el documento nuevo que enviaste."],
  ["Your {wordDoc} on file ends before this job.", "Tu {wordDoc} que tenemos vence antes de este trabajo."],
  ["We haven't checked the {wordDoc} you sent yet.", "Todavía no revisamos tu {wordDoc} que enviaste."],

  // Reading a receipt (routes/receipts.ts, core receipts.ts readingProblems)
  ["No total was found. Enter what it cost.", "No se encontró el total. Escribe cuánto costó."],
  ["The total read isn't more than zero. Check it.", "El total que se leyó no es mayor que cero. Revísalo."],
  ["The lines and tax come to {sum}, not the {total} total. Check them.", "Las líneas y el impuesto suman {sum}, no el total de {total}. Revísalos."],
  ["The lines come to {sum}, not the {total} total. Check them.", "Las líneas suman {sum}, no el total de {total}. Revísalas."],
  ["The subtotal and tax come to {sum}, not the {total} total. Check them.", "El subtotal y el impuesto suman {sum}, no el total de {total}. Revísalos."],
  ["The subtotal come to {sum}, not the {total} total. Check them.", "El subtotal suma {sum}, no el total de {total}. Revísalo."],
  ["Some lines have no price. Check them.", "Algunas líneas no tienen precio. Revísalas."],
  ["Only photos (JPEG, PNG, GIF, WebP) and PDFs can be read. Fill it in by hand.", "Solo se pueden leer fotos (JPEG, PNG, GIF, WebP) y PDF. Llénalo a mano."],
  ["That file is too large to read. Fill it in by hand.", "Ese archivo es demasiado grande para leerlo. Llénalo a mano."],
  ["The AI's answer couldn't be read. Fill it in by hand.", "No se pudo leer la respuesta de la IA. Llénalo a mano."],
  // A person's monthly AI budget (apps/api/src/services/aiSpend.ts)
  ["You've used your {amount} of AI for this month. An owner or admin can raise it under Settings → AI assistants.", "Ya usaste tus {amount} de IA de este mes. El dueño o un administrador puede subirlo en Configuración → Asistentes de IA."],
  ["There's no AI budget for you this month. An owner or admin can give you one under Settings → AI assistants.", "No tienes presupuesto de IA este mes. El dueño o un administrador te puede dar uno en Configuración → Asistentes de IA."],
  ["The file couldn't be opened. Fill it in by hand.", "No se pudo abrir el archivo. Llénalo a mano."],
  ["This draft is gone: someone may have saved or discarded it already.", "Este borrador ya no está: puede que alguien ya lo haya guardado o descartado."],

  // Uploads and notifications on this phone (routes/storage.ts, routes/push.ts)
  ["That upload has run out. Send the file again.", "Esa subida venció. Envía el archivo otra vez."],
  ["We couldn't get ready for your file. Try again in a minute.", "No pudimos preparar tu archivo. Intenta de nuevo en un minuto."],
  ["Turn on notifications on this phone first.", "Primero activa las notificaciones en este teléfono."],
  ["The phone's push service didn't take it. Turn notifications off and on again.", "El servicio de notificaciones del teléfono no lo aceptó. Desactiva y vuelve a activar las notificaciones."],

  // Team chat (private.chat_message_guard, routes/chat.ts)
  ["Write a message first", "Primero escribe un mensaje"],
  ["Keep it under 2,000 characters.", "Que tenga menos de 2,000 caracteres."],
  ["You can only edit your own messages", "Solo puedes editar tus propios mensajes"],
  ["You can only edit your own messages.", "Solo puedes editar tus propios mensajes."],
  ["You can only delete your own messages", "Solo puedes eliminar tus propios mensajes"],
  ["You can only delete your own messages.", "Solo puedes eliminar tus propios mensajes."],
  ["You can't post in this channel.", "No puedes publicar en este canal."],
  ["That message was deleted", "Ese mensaje se eliminó"],
  ["That message isn't in this channel.", "Ese mensaje no está en este canal."],
  ["Photos and links can't be changed after sending", "Las fotos y los enlaces no se pueden cambiar después de enviarlos"],
  ["Only people who manage this channel can pin messages", "Solo quienes administran este canal pueden fijar mensajes"],
  ["Only people who manage this channel can pin messages.", "Solo quienes administran este canal pueden fijar mensajes."],

  // Tavo, the AI assistant, asked in Team chat or its own chat (routes/assistant.ts, routes/chatTavo.ts, services/ai.ts)
  ["AI assistants are turned off for this company. An owner or admin can turn them on under Settings → AI assistants.", "Los asistentes de IA están apagados en esta empresa. El dueño o un administrador los puede encender en Configuración → Asistentes de IA."],
  ["Crewtavo's AI isn't turned on for your role. An owner or admin can turn it on under Settings → AI assistants.", "La IA de Crewtavo no está encendida para tu rol. El dueño o un administrador la puede encender en Configuración → Asistentes de IA."],
  ["There's no AI to answer yet. An owner or admin can add Claude, ChatGPT, OpenRouter or Ollama on the Apps page.", "Todavía no hay una IA que responda. El dueño o un administrador puede agregar Claude, ChatGPT, OpenRouter u Ollama en la página de Apps."],
  ["None of the models chosen for your team is available right now. An owner or admin can choose others under Settings → AI assistants.", "Ninguno de los modelos elegidos para tu equipo está disponible ahora. El dueño o un administrador puede elegir otros en Configuración → Asistentes de IA."],
  ["That model isn't available here anymore. Pick another.", "Ese modelo ya no está disponible aquí. Elige otro."],
  ["That's a lot to ask the AI in an hour. Wait a while and try again.", "Es mucho para pedirle a la IA en una hora. Espera un rato e intenta de nuevo."],
  ["Nothing here is waiting for your OK anymore.", "Aquí ya no hay nada esperando tu aprobación."],
  ["Tavo couldn't answer. Try again in a moment.", "Tavo no pudo responder. Intenta de nuevo en un momento."],
  ["That answer of Tavo's isn't here anymore.", "Esa respuesta de Tavo ya no está."],
  ["Only the person who asked Tavo can do that.", "Solo la persona que le preguntó a Tavo puede hacer eso."],
  ["Tavo answers a message as you send it. Ask it in a new message.", "Tavo responde a un mensaje cuando lo envías. Pregúntale en un mensaje nuevo."],
  ["The AI that asked for this isn't connected anymore. Ask Tavo again.", "La IA que pidió esto ya no está conectada. Pregúntale a Tavo otra vez."],

  // Guides (public.acknowledge_guide, public.guide_feedback)
  ["Answer the guide's questions first", "Primero responde las preguntas de la guía"],
  ["That guide wasn't found.", "No se encontró esa guía."],
  ["That revision is no longer current; reload the page", "Esa versión ya no es la actual; vuelve a cargar la página"],
  ["Send a vote or a suggestion.", "Envía un voto o una sugerencia."],

  // Sending (services/sales.ts reasons a send didn't go, as the field's Send dialog shows them)
  ["Link only", "Solo enlace"],
  // Why someone can't be ticked for a text in the Send dialog, and why a text wasn't sent (services/textsOff.ts).
  ["Texts off", "Mensajes de texto desactivados"],
  ["{name} asked not to be texted, so texts to them are off. Send it by email instead.", "{name} pidió no recibir mensajes de texto, así que están desactivados. Envíalo por correo."],
  ["{phone} asked not to be texted, so Crewtavo can't text it.", "{phone} pidió no recibir mensajes de texto, así que Crewtavo no puede enviarle."],

  // The public demo (apps/api/src/routes/demo.ts, services/demo.ts, lib/demoMode.ts): a visitor who picked Español.
  ["You've started a lot of demos. Wait a little and try again.", "Empezaste muchas demos. Espera un poco e intenta de nuevo."],
  ["You've started a lot of demos today. Try again tomorrow.", "Empezaste muchas demos hoy. Intenta de nuevo mañana."],
  ["The demo is very busy right now. Try again in a few minutes.", "La demo está muy ocupada ahora. Intenta de nuevo en unos minutos."],
  ["The demo is very busy today. Try again later.", "La demo está muy ocupada hoy. Intenta de nuevo más tarde."],
  ["Agree to the Crewtavo Terms to start the demo.", "Acepta los Términos de Crewtavo para empezar la demo."],
  ["The Crewtavo Terms changed since this page opened. Reload the page and try again.", "Los Términos de Crewtavo cambiaron desde que abriste esta página. Vuelve a cargarla e intenta de nuevo."],
  ["Please complete the check that you're not a robot, then try again.", "Completa la verificación de que no eres un robot e intenta de nuevo."],
  ["Couldn't set up the demo business. Try again in a moment.", "No se pudo preparar el negocio de la demo. Intenta de nuevo en un momento."],
  ["Pick a trade from the list.", "Elige un oficio de la lista."],
  ["That's turned off in the demo, because it would reach outside it. In your own Crewtavo it works here.", "Eso está desactivado en la demo, porque saldría de ella. En tu propio Crewtavo funciona aquí."],
  ["That's a lot of changes at once for the demo. Wait a few minutes and carry on.", "Son muchos cambios a la vez para la demo. Espera unos minutos y sigue."],
  ["This demo has ended. Start a new one.", "Esta demo terminó. Empieza una nueva."],
  ["That's only for the demo's own sign-ins.", "Eso es solo para las cuentas de la demo."],
  ["There's no crew lead in this business any more. Make Marcus one again in Settings → Team, then try again.", "Ya no hay un jefe de cuadrilla en este negocio. Vuelve a hacer jefe a Marcus en Configuración → Equipo e intenta de nuevo."],
  ["There's no owner in this business any more.", "Ya no hay un dueño en este negocio."],
  ["The demo comes with one business. Start a new demo for another trade.", "La demo trae un solo negocio. Empieza una demo nueva para otro oficio."],
  ["Files in the demo can be up to 10 MB.", "En la demo, los archivos pueden ser de hasta 10 MB."],
  ["That's more than the demo takes at once (2 MB).", "Es más de lo que la demo acepta de una vez (2 MB)."],
  ["That's a lot of files for the demo. Try again in an hour.", "Son muchos archivos para la demo. Intenta de nuevo en una hora."],
];
