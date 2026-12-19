/**
 * The words that come from core's shared code (packages/core/src): the labels and hints of its
 * lists, the sentences its helpers build, and the checks they make. A helper that builds a
 * sentence takes the reader's translator and answers in English without one. The office and the
 * crew are spoken to with tú; what a client or an outside reader gets is usted. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // starterWords.ts: a new business's starter roles and team chat's starter topics, shown in the
  // reader's language while still as the database wrote them. "Capataz" for the Foreman role, since
  // the Crew lead level ("Jefe de cuadrilla") sits beside it in the same role picker.
  "General manager": "Gerente general",
  "Office manager": "Gerente de oficina",
  "Operations manager": "Gerente de operaciones",
  "Foreman": "Capataz",
  "Employee": "Empleado",
  "News from the office for the whole team.": "Noticias de la oficina para todo el equipo.",
  "Anything for the whole team.": "Lo que sea para todo el equipo.",
  "Scheduling, quotes and billing.": "Agenda, cotizaciones y facturación.",
  "Everything for {name}.": "Todo lo de {name}.",
  // The chat channel list's spoken label (ChatPage.tsx): "#general, 2 mentions", "#office, unread".
  "channel::unread": "sin leer",
  // chat.ts: name colors and who a new channel is for
  "Amber": "Ámbar",
  "Orange": "Naranja",
  "Ruby": "Rubí",
  "No color": "Sin color",
  "The whole team": "Todo el equipo",
  "Everyone can read and post.": "Todos pueden leer y publicar.",
  "Announcements": "Anuncios",
  "Everyone reads. Owners, admins and the office post.": "Todos leen. Publican los dueños, los administradores y la oficina.",
  "Owners, admins, office and estimators.": "Dueños, administradores, oficina y estimadores.",
  "A crew": "Una cuadrilla",
  "The crew's people, its lead and the office.": "La gente de la cuadrilla, su jefe y la oficina.",

  // contracts.ts: what each fill-in is
  "Who the estimate is for": "Para quién es el estimado",
  "The customer's address, on one line": "La dirección del cliente, en una línea",
  "Your business's name": "El nombre de tu negocio",
  "Your business's phone number": "El teléfono de tu negocio",
  "The license on your estimate template": "La licencia de tu plantilla de estimado",
  "Like 1042": "Por ejemplo, 1042",
  "The estimate's date, like October 25, 2026": "La fecha del estimado, con el día, el mes y el año",
  "The price of the option they pick, with tax": "El precio de la opción que elijan, con impuestos",
  "The deposit on the estimate": "El anticipo del estimado",
  "The name of the option they pick": "El nombre de la opción que elijan",
  "The warranty of the option they pick": "La garantía de la opción que elijan",

  // guideShares.ts: what the people a guide is shared with read (usted)
  "Restricted": "Restringido",
  "Anyone with the link": "Cualquiera que tenga el enlace",
  "{by} at {company}": "{by}, de {company}",
  "{company} shared a guide with you: {title}": "{company} compartió una guía contigo: {title}",
  "client::{company} shared a guide with you: {title}": "{company} compartió una guía con usted: {title}",
  "{who} shared a guide with you: {title}.": "{who} compartió una guía contigo: {title}.",
  "client::{who} shared a guide with you: {title}.": "{who} compartió una guía con usted: {title}.",
  "When you open it, you'll be asked for this email address and sent a code, so only the people it was shared with can read it.": "Al abrirla, se te pedirá esta dirección de correo y se te enviará un código, para que solo las personas con quienes se compartió puedan leerla.",
  "client::When you open it, you'll be asked for this email address and sent a code, so only the people it was shared with can read it.": "Al abrirla, se le pedirá esta dirección de correo y se le enviará un código, para que solo las personas con quienes se compartió puedan leerla.",
  "Your code to open {title}": "Tu código para abrir {title}",
  "client::Your code to open {title}": "Su código para abrir {title}",
  "Here's your code to open \"{title}\" from {company}:": "Este es tu código para abrir «{title}» de {company}:",
  "client::Here's your code to open \"{title}\" from {company}:": "Este es su código para abrir «{title}» de {company}:",
  "It runs out in {minutes} minutes. If you didn't ask for it, ignore this email.": "El código vence en {minutes} minutos. Si no lo pediste, ignora este correo.",
  "client::It runs out in {minutes} minutes. If you didn't ask for it, ignore this email.": "El código vence en {minutes} minutos. Si usted no lo pidió, ignore este correo.",

  // jobBilling.ts and jobPay.ts: how a job is priced and invoiced, and how a rate counts
  "Per visit": "Por visita",
  "Each visit is billed at the job's price.": "Cada visita se cobra al precio del trabajo.",
  "Fixed price": "Precio fijo",
  "The job's price covers each invoice, however many visits.": "El precio del trabajo cubre cada factura, sin importar cuántas visitas haya.",
  "On the invoice day, the month shows as needing its invoice.": "El día de facturación, el mes aparece como pendiente de factura.",
  "As needed": "Según se necesite",
  "No reminders. Invoice whenever you like.": "Sin recordatorios. Factura cuando quieras.",
  "One invoice once the work is marked complete.": "Una factura cuando el trabajo se marca como terminado.",
  "Bill parts of the contract as the work goes.": "Cobra partes del contrato conforme avanza el trabajo.",
  "Per unit": "Por unidad",
  "The job's squares": "Los cuadrados del trabajo",
  "The job line's quantity: what the client pays for, waste included.": "La cantidad del concepto del trabajo: lo que paga el cliente, con el desperdicio incluido.",
  "The roof measurement's waste taken back out.": "La medición del techo, sin el desperdicio.",

  // priceChange.ts
  "Enter how much to change prices by.": "Escribe cuánto cambiar los precios.",
  "Enter a percentage up to 500, or down by less than 100.": "Escribe un porcentaje de hasta 500, o una reducción de menos de 100.",
  "That amount is too large.": "Esa cantidad es demasiado grande.",

  // recurrence.ts: what a custom repeat rule can't be
  "Recurrence rule needs a FREQ": "La regla de repetición necesita un FREQ",
  "Leave DTSTART out; the job's start date is used": "Quita DTSTART: se usa la fecha de inicio del trabajo",
  "Recurrence rule has \"{part}\", which isn't a rule part": "La regla de repetición tiene \"{part}\", que no es una parte de una regla",
  "{name} isn't supported in a job's schedule": "{name} no se admite en la agenda de un trabajo",
  "Jobs repeat daily, weekly, monthly or yearly": "Los trabajos se repiten a diario, cada semana, cada mes o cada año",
  "INTERVAL must be a whole number from 1 to 52": "INTERVAL debe ser un número entero de 1 a 52",

  // reports.ts
  "Not yet due": "Aún no vence",

  // storage.ts: where the company's default storage limit comes from (Settings → Storage)
  "Railway trial bucket": "Bucket de prueba de Railway",
  "Railway Free bucket": "Bucket del plan Free de Railway",
  "Railway Hobby bucket": "Bucket del plan Hobby de Railway",
  "Railway Pro bucket": "Bucket del plan Pro de Railway",
  "{percent}% of your {size} volume": "{percent}% de tu volumen de {size}",

  // stillStarting.ts
  "This part of Crewtavo is still starting. Try again in a moment.": "Esta parte de Crewtavo todavía se está iniciando. Inténtalo de nuevo en un momento.",
  "This part of Crewtavo isn't answering. Try again in a moment.": "Esta parte de Crewtavo no está respondiendo. Inténtalo de nuevo en un momento.",

  // visitExtras.ts
  "Billed once, added to the month's invoice after the visit is done.": "Se cobra una sola vez y se agrega a la factura del mes cuando termina la visita.",
  "Billed once, added to the next invoice after the visit is done.": "Se cobra una sola vez y se agrega a la próxima factura cuando termina la visita.",
  "Billed once, on the month's invoice with this visit.": "Se cobra una sola vez, en la factura del mes con esta visita.",
  "Billed once, on this visit's invoice.": "Se cobra una sola vez, en la factura de esta visita.",
} satisfies Catalog;
