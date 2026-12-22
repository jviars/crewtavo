/**
 * What the server answers a person when the sentence has values in it that the throw site can't
 * pass along (a service throws it, with no request in hand), by its English shape (patterns.ts):
 * the Spanish of the sentences in apps/api's services that are built with ${}. The team is spoken
 * to with tú. A sentence only a client can meet (a booking's payment page, a careers form's
 * files, a visit changed from their link) is written with usted, since this table has no second
 * voice. A message with no line here shows in English. The plain sentences are in apiErrors.ts.
 */
import type { PatternTable } from "../patterns";

/** What a Lob key is called in a sentence about the one on file (services/postcards.ts keyKind, keyLabelProblem). */
const KEYS = [
  ["a live key", "una clave activa"],
  ["a test key", "una clave de prueba"],
  ["no key", "ninguna clave"],
] as const;

/** The sentence calendars.ts adds to what a Google link got wrong, and the line Stripe's key errors end with when the old key stays. */
const GOOGLE_SECRET = "Copy the Secret address in iCal format instead: it's under Integrate calendar in that calendar's settings, and has \"private\" in it.";
const GOOGLE_SECRET_ES = "Copia en su lugar la Secret address in iCal format: está en Integrate calendar, en la configuración de ese calendario, y lleva \"private\" en ella.";
const STRIPE_KEPT = " Stripe stays connected as it was.";
const STRIPE_KEPT_ES = " Stripe sigue conectado como estaba.";

export const API_ERRORS: PatternTable = [
  // Campaigns and postcards (services/campaigns.ts, services/postcards.ts)
  ["The message is too long for the back of a {size} card for {name} and {count} other client: with their name filled in, the end would be cut off. Shorten it or pick a bigger card.", "El mensaje es demasiado largo para el reverso de una tarjeta {size} para {name} y {count} cliente más: con su nombre puesto, el final se cortaría. Acórtalo o elige una tarjeta más grande."],
  ["The message is too long for the back of a {size} card for {name} and {count} other clients: with their name filled in, the end would be cut off. Shorten it or pick a bigger card.", "El mensaje es demasiado largo para el reverso de una tarjeta {size} para {name} y {count} clientes más: con su nombre puesto, el final se cortaría. Acórtalo o elige una tarjeta más grande."],
  ["The message is too long for the back of a {size} card for {name}: with their name filled in, the end would be cut off. Shorten it or pick a bigger card.", "El mensaje es demasiado largo para el reverso de una tarjeta {size} para {name}: con su nombre puesto, el final se cortaría. Acórtalo o elige una tarjeta más grande."],
  ...KEYS.flatMap(([saved, savedEs]) =>
    KEYS.map(
      ([mode, modeEs]) =>
        [
          `Apps → Lob says ${saved} is saved, but the key on file is ${mode}, so nothing was sent. An owner or admin should connect Lob again in Apps.`,
          `Aplicaciones → Lob dice que hay ${savedEs} guardada, pero la clave guardada es ${modeEs}, así que no se envió nada. Un dueño o administrador debe volver a conectar Lob en Aplicaciones.`,
        ] as const,
    ),
  ),

  // Sending, signing and paying (services/sales.ts, services/purchaseOrders.ts, services/routes.ts, routes/messages.ts)
  ["An AI assistant only sends quotes and invoices to the client and their contacts on file, and {to} isn't one of them. Send it from Crewtavo instead.", "Un asistente de IA solo envía cotizaciones y facturas al cliente y a sus contactos registrados, y {to} no es uno de ellos. Envíalo desde Crewtavo."],
  ["{to} was put on file by an AI assistant, so an assistant doesn't send to it. Send this from Crewtavo instead.", "Un asistente de IA puso {to} en el expediente, así que un asistente no le envía nada. Envíalo desde Crewtavo."],
  ["This client's email and phone were put on file by an AI assistant, so an assistant doesn't send to them. Send this from Crewtavo instead.", "Un asistente de IA puso el correo y el teléfono de este cliente en el expediente, así que un asistente no les envía nada. Envíalo desde Crewtavo."],
  ["This order has more than {count} parts, too many to print. Split it into two.", "Este pedido tiene más de {count} partes, demasiadas para imprimir. Divídelo en dos."],
  ["Order #{number} was cancelled. Make it a draft again to send it.", "El pedido #{number} se canceló. Vuelve a hacerlo borrador para enviarlo."],
  ["Add {name}'s email address first, or say where to send it.", "Primero agrega el correo electrónico de {name}, o indica adónde enviarlo."],
  ["It wasn't sent. The message was saved as failed on the client's timeline.", "No se envió. El mensaje se guardó como fallido en la línea de tiempo del cliente."],
  ["{nested} The message was saved as failed on the client's timeline.", "{nested} El mensaje se guardó como fallido en la línea de tiempo del cliente."],

  // Saving a picture or a file (services/logo.ts, services/letterhead.ts, services/photos.ts); what storage said stays as it was
  ["Couldn't save the logo: {error}", "No se pudo guardar el logo: {error}"],
  ["Couldn't save the letterhead: {error}", "No se pudo guardar el membrete: {error}"],
  ["Couldn't save the photo: {error}", "No se pudo guardar la foto: {error}"],
  ["Google didn't take the reply: the Google Cloud project Crewtavo signs in with is suspended or was deleted. Its owner can see why in Google Cloud.", "Google no aceptó la respuesta: el proyecto de Google Cloud con el que Crewtavo inicia sesión está suspendido o se eliminó. Su dueño puede ver por qué en Google Cloud."],
  ["Reviews couldn't be brought in: the Google Cloud project Crewtavo signs in with is suspended or was deleted. Its owner can see why in Google Cloud.", "No se pudieron traer las reseñas: el proyecto de Google Cloud con el que Crewtavo inicia sesión está suspendido o se eliminó. Su dueño puede ver por qué en Google Cloud."],

  // What a client meets (a visit changed from their link, a booking's payment page, a careers form's files): usted
  ["Attach up to {count} files.", "Adjunte hasta {count} archivos."],
  ["That file can't be sent. Attach a PDF, a Word document or a photo of it.", "Ese archivo no se puede enviar. Adjunte un PDF, un documento de Word o una foto del archivo."],
  ["{file} can't be sent. Attach a PDF, a Word document or a photo of it.", "{file} no se puede enviar. Adjunte un PDF, un documento de Word o una foto del archivo."],
  ["That file is too large. Each file can be up to {size} MB.", "Ese archivo es demasiado grande. Cada archivo puede pesar hasta {size} MB."],
  ["{file} is too large. Each file can be up to {size} MB.", "{file} es demasiado grande. Cada archivo puede pesar hasta {size} MB."],
  // The default storage limit's basis as saved (services/storageUsage.ts, core storage.ts defaultStorageLimit), read on Settings → Storage
  ["{percent}% of your {size} volume", "{percent}% de tu volumen de {size}"],

  // Tavo, the AI chat: what a problem with the AI service says (services/assistantChat.ts problemWords), with the model's name
  ["The Claude key can't use {model}. Pick another model.", "La clave de Claude no puede usar {model}. Elige otro modelo."],
  ["Your ChatGPT plan can't use {model} anymore. Pick another model.", "Tu plan de ChatGPT ya no puede usar {model}. Elige otro modelo."],
  ["The OpenAI key can't use {model}. Pick another model.", "La clave de OpenAI no puede usar {model}. Elige otro modelo."],
  ["OpenRouter turned this ask down for {model}. Pick another model.", "OpenRouter rechazó esta pregunta para {model}. Elige otro modelo."],
  ["{model} couldn't take this ask through OpenRouter. Pick another model.", "{model} no pudo recibir esta pregunta por OpenRouter. Elige otro modelo."],
  ["{model} isn't answering through OpenRouter right now. Try again, or pick another model.", "{model} no está respondiendo por OpenRouter en este momento. Intenta de nuevo o elige otro modelo."],
  ["Vercel Token Pass doesn't cover {model}. Pick another model.", "Vercel Token Pass no cubre {model}. Elige otro modelo."],
  ["Vercel turned this ask down for {model}. Pick another model.", "Vercel rechazó esta pregunta para {model}. Elige otro modelo."],
  ["{model} needs AI Gateway credit you've bought, not Vercel's free credit. Add credit in your Vercel dashboard, or pick another model.", "{model} requiere crédito de AI Gateway que hayas comprado, no el crédito gratis de Vercel. Agrega crédito en tu panel de Vercel o elige otro modelo."],
  ["{model} couldn't take this ask through Vercel AI Gateway. Pick another model.", "{model} no pudo recibir esta pregunta por Vercel AI Gateway. Elige otro modelo."],
  ["{model} isn't answering through Vercel AI Gateway right now. Try again, or pick another model.", "{model} no está respondiendo por Vercel AI Gateway en este momento. Intenta de nuevo o elige otro modelo."],
  ["You've reached your ChatGPT plan's usage limit for now (see {url}). Try again later, or pick another model.", "Llegaste al límite de uso de tu plan de ChatGPT por ahora (consulta {url}). Intenta más tarde o elige otro modelo."],
  // The website editor's address and Railway's sign-in (integrations/website.ts, integrations/railway.ts): the app panels' own chunk
  ["Couldn't find {host}. Check the spelling of your website's address.", "No se encontró {host}. Revisa cómo está escrita la dirección de tu sitio web."],
  ["Nothing at {page}. If your editor isn't at /admin, type its whole address, like greenlawn.com/cms.", "No hay nada en {page}. Si tu editor no está en /admin, escribe su dirección completa, como greenlawn.com/cms."],
  ["{page} asks for a password before it opens, so it can't be shown inside Crewtavo. Turn off the host's password protection for it, then try again.", "{page} pide una contraseña antes de abrirse, así que no se puede mostrar dentro de Crewtavo. Desactiva la protección con contraseña de tu proveedor de alojamiento para esa página y vuelve a intentar."],
  ["Your website answered with an error ({status}). Try again in a few minutes.", "Tu sitio web respondió con un error ({status}). Intenta de nuevo en unos minutos."],
  ["Couldn't find Sveltia CMS at {page}. Check the address of the page you sign in to your website's editor on.", "No se encontró Sveltia CMS en {page}. Revisa la dirección de la página donde inicias sesión en el editor de tu sitio web."],
  ["Railway didn't let Crewtavo sign in for you ({detail}). Use a project token instead.", "Railway no dejó que Crewtavo iniciara sesión por ti ({detail}). Usa un token de proyecto en su lugar."],
  ["Railway didn't let Crewtavo sign in for you. Use a project token instead.", "Railway no dejó que Crewtavo iniciara sesión por ti. Usa un token de proyecto en su lugar."],
  ["Railway didn't accept the sign-in ({detail}). Try logging in with Railway again.", "Railway no aceptó el inicio de sesión ({detail}). Intenta iniciar sesión con Railway de nuevo."],
  ["Railway didn't accept the sign-in. Try logging in with Railway again.", "Railway no aceptó el inicio de sesión. Intenta iniciar sesión con Railway de nuevo."],
  ["That token is for a different Railway project or environment. Make one in the {name} project's Settings → Tokens.", "Ese token es de otro proyecto o entorno de Railway. Crea uno en Settings → Tokens del proyecto {name}."],
  ["That token is for a different Railway project or environment. Make one in this project's Settings → Tokens.", "Ese token es de otro proyecto o entorno de Railway. Crea uno en Settings → Tokens de este proyecto."],
  ["Crewtavo can't see the {name} project. Log in with Railway again and choose it on Railway's screen.", "Crewtavo no puede ver el proyecto {name}. Inicia sesión con Railway de nuevo y elígelo en la pantalla de Railway."],
  ["Crewtavo can't see this Railway project. Log in with Railway again and choose it on Railway's screen.", "Crewtavo no puede ver este proyecto de Railway. Inicia sesión con Railway de nuevo y elígelo en la pantalla de Railway."],
  ["Railway didn't let Crewtavo add {domain}. Add it in Railway yourself: open the crewtavo service, then Settings → Networking → Custom Domain. Crewtavo picks it up from there and does the rest.", "Railway no dejó que Crewtavo agregara {domain}. Agrégalo tú en Railway: abre el servicio crewtavo, luego Settings → Networking → Custom Domain. Crewtavo lo toma desde ahí y hace el resto."],
  ["Railway didn't let Crewtavo add {domain}. Add it in Railway yourself: open the website's service in Railway, then Settings → Networking → Custom Domain. Crewtavo picks it up from there and does the rest.", "Railway no dejó que Crewtavo agregara {domain}. Agrégalo tú en Railway: abre el servicio del sitio web en Railway, luego Settings → Networking → Custom Domain. Crewtavo lo toma desde ahí y hace el resto."],
  ["Railway's plan for this project doesn't allow another custom domain ({said}). Remove one in Railway, or upgrade the plan, then try again.", "El plan de Railway de este proyecto no permite otro dominio personalizado ({said}). Quita uno en Railway o mejora el plan, y vuelve a intentar."],
  ["Railway can't use {domain}: {said}", "Railway no puede usar {domain}: {said}"],
  // Connections to outside services (integrations/stripe.ts, calendars.ts, lob.ts, accounting.ts; lib/quo.ts, twilio.ts, smtp.ts; services/metaConnect.ts):
  // Stripe's own words, and the codes and names these sentences carry, stay as they came.
  ...(
    [
      [STRIPE_KEPT, STRIPE_KEPT_ES],
      ["", ""],
    ] as const
  ).flatMap(([kept, keptEs]) => [
    [`That key can't add a webhook. Make a new one with Get a key from Stripe, which gives it everything Crewtavo needs.${kept}`, `Esa clave no puede agregar un webhook. Crea una nueva con Obtener una clave de Stripe, que le da todo lo que Crewtavo necesita.${keptEs}`] as const,
    [`Stripe wouldn't add the webhook: {error}.${kept}`, `Stripe no quiso agregar el webhook: {error}.${keptEs}`] as const,
  ]),
  [`That's a calendar ID or email address, not a calendar link. ${GOOGLE_SECRET}`, `Eso es un ID de calendario o un correo electrónico, no un enlace de calendario. ${GOOGLE_SECRET_ES}`],
  [`That's a link for viewing the calendar in Google, not its calendar address. ${GOOGLE_SECRET}`, `Ese es un enlace para ver el calendario en Google, no su dirección de calendario. ${GOOGLE_SECRET_ES}`],
  [`That's the calendar's public address, which only works when the calendar is shared with everyone. ${GOOGLE_SECRET}`, `Esa es la dirección pública del calendario, que solo funciona cuando el calendario se comparte con todos. ${GOOGLE_SECRET_ES}`],
  ["Couldn't find {host}. Check the link and try again.", "No se encontró {host}. Revisa el enlace e intenta de nuevo."],
  ["The calendar's server had a problem ({status}). It will try again later.", "El servidor del calendario tuvo un problema ({status}). Se intentará de nuevo más tarde."],
  ["Enter your Twilio number in full, with its area code, like {example}.", "Escribe tu número de Twilio completo, con su código de área, como {example}."],
  ["Twilio couldn't check these right now (error {status}). Try again in a minute.", "Twilio no pudo revisar esto en este momento (error {status}). Intenta de nuevo en un minuto."],
  ["This Twilio account is suspended, so it can't send texts. Check it in Twilio, or ask Twilio's support why.", "Esta cuenta de Twilio está suspendida, así que no puede enviar textos. Revísala en Twilio o pregunta al soporte de Twilio por qué."],
  ["This Twilio account is closed, so it can't send texts. Check it in Twilio, or ask Twilio's support why.", "Esta cuenta de Twilio está cerrada, así que no puede enviar textos. Revísala en Twilio o pregunta al soporte de Twilio por qué."],
  ["{from} isn't a number in this Twilio account. Copy it from Phone Numbers → Active numbers in Twilio.", "{from} no es un número de esta cuenta de Twilio. Cópialo desde Phone Numbers → Active numbers en Twilio."],
  ["Twilio couldn't change the number's settings (error {status}). Set it yourself in Twilio, with the address above.", "Twilio no pudo cambiar la configuración del número (error {status}). Configúralo tú en Twilio, con la dirección de arriba."],
  ["Quo couldn't check the key right now (error {status}). Try again in a minute.", "Quo no pudo revisar la clave en este momento (error {status}). Intenta de nuevo en un minuto."],
  ["Quo said: {said}", "Quo dijo: {said}"],
  ["Quo answered {status}.", "Quo respondió {status}."],
  ["Meta said: {said}", "Meta dijo: {said}"],
  ["Lob refused this card: {said}", "Lob rechazó esta tarjeta: {said}"],
  ["Lob refused this card (error {status}).", "Lob rechazó esta tarjeta (error {status})."],
  ["Lob couldn't check the key right now (error {status}). Try again in a minute.", "Lob no pudo revisar la clave en este momento (error {status}). Intenta de nuevo en un minuto."],
  ["{nested} Lob says: {said}", "{nested} Lob dice: {said}"],
  ["Zoho Books left the tax off invoice #{number}. Crewtavo sends it as an adjustment: turn on Adjustments in Zoho Books (Settings, Preferences, General), then press Try again.", "Zoho Books dejó los impuestos fuera de la factura #{number}. Crewtavo los envía como un ajuste: activa Adjustments en Zoho Books (Settings, Preferences, General) y luego presiona Intenta de nuevo."],
  ["The mail server didn't accept the email address and password ({code}). Check them, and use an app password if your provider has them.", "El servidor de correo no aceptó el correo electrónico y la contraseña ({code}). Revísalos y usa una contraseña de aplicación si tu proveedor las tiene."],
  ["The mail server wouldn't send to that address: {said}", "El servidor de correo no quiso enviar a esa dirección: {said}"],
  ["The mail server wouldn't send from {username}: {said}. The \"from\" address usually has to be the mailbox you signed in with.", "El servidor de correo no quiso enviar desde {username}: {said}. La dirección \"from\" normalmente tiene que ser el buzón con el que iniciaste sesión."],
  ["The mail server said: {said}", "El servidor de correo dijo: {said}"],
  ["Couldn't connect to {host} on port {port}. Check the server name and port (the connection timed out).", "No se pudo conectar a {host} en el puerto {port}. Revisa el nombre del servidor y el puerto (se agotó el tiempo de conexión)."],
  ["Couldn't connect to {host} on port {port}. Check the server name and port.", "No se pudo conectar a {host} en el puerto {port}. Revisa el nombre del servidor y el puerto."],
  ["Sending through {host} failed: {said}", "Falló el envío por {host}: {said}"],
  // Rest of milestone 8: provider refusals built with values (lib/notify.ts, lib/smtp.ts). What the provider itself said stays as it was.
  ["This Resend API key can only send from a different domain, not {domain}. In Resend, create a new API key with Sending access for all domains (or for {domain2}) and use it instead, or send from an address on the domain the key is for.", "Esta clave de API de Resend solo puede enviar desde otro dominio, no desde {domain}. En Resend, crea una clave de API nueva con acceso Sending access para todos los dominios (o para {domain2}) y úsala en su lugar, o envía desde una dirección del dominio al que corresponde la clave."],
  ["Resend can't send from a {domain} address. Send from an address on your own domain (the one you added in Resend), like office@yourcompany.com.", "Resend no puede enviar desde una dirección de {domain}. Envía desde una dirección de tu propio dominio (el que agregaste en Resend), como office@yourcompany.com."],
  ["{domain} isn't verified in Resend yet. In Resend, open Domains, check every DNS record for it is added, and wait until it shows Verified (usually within 15 minutes). Or send from an address on a domain that's already verified.", "{domain} aún no está verificado en Resend. En Resend, abre Domains, revisa que se haya agregado cada registro DNS y espera a que diga Verified (por lo general en 15 minutos). O envía desde una dirección de un dominio que ya esté verificado."],
  ["Resend refused it ({number}: {detail}).", "Resend lo rechazó ({number}: {detail})."],
  ["Resend refused it ({number}).", "Resend lo rechazó ({number})."],
  ["Quo refused it ({number}: {nested}).", "Quo lo rechazó ({number}: {nested})."],
  ["Quo refused it ({number}).", "Quo lo rechazó ({number})."],
  ["The text provider refused it ({number}: {detail}).", "El proveedor de textos lo rechazó ({number}: {detail})."],
  ["The text provider refused it ({number}).", "El proveedor de textos lo rechazó ({number})."],
  ["{phone} isn't a whole phone number.", "{phone} no es un número de teléfono completo."],
  ["{host} didn't answer like a mail server on port {number}. Check the port and the security setting (port 465 uses SSL, port 587 uses STARTTLS). ({detail})", "{host} no respondió como un servidor de correo en el puerto {number}. Revisa el puerto y la configuración de seguridad (el puerto 465 usa SSL y el 587 usa STARTTLS). ({detail})"],
  ["{host} didn't answer like a mail server on port {number}. Check the port and the security setting (port 465 uses SSL, port 587 uses STARTTLS).", "{host} no respondió como un servidor de correo en el puerto {number}. Revisa el puerto y la configuración de seguridad (el puerto 465 usa SSL y el 587 usa STARTTLS)."],
  ["{host} doesn't offer a secure connection on port {number}. Try port 465 with SSL.", "{host} no ofrece una conexión segura en el puerto {number}. Prueba el puerto 465 con SSL."],
  ["{host} sent more than it should have before the secure connection started, so nothing was sent. Try again, or try port 465 with SSL.", "{host} envió más de lo que debía antes de que empezara la conexión segura, así que no se envió nada. Intenta de nuevo, o prueba el puerto 465 con SSL."],
  ["{host} is on a private network, and Crewtavo only sends through mail servers on the internet. Use your email provider's server name, like smtp.gmail.com. If it's your own mail server, whoever runs Crewtavo can allow it with the CREWTAVO_SMTP_PRIVATE_HOSTS setting.", "{host} está en una red privada, y Crewtavo solo envía por servidores de correo en internet. Usa el nombre del servidor de tu proveedor de correo, como smtp.gmail.com. Si es tu propio servidor de correo, quien administra Crewtavo puede permitirlo con el ajuste CREWTAVO_SMTP_PRIVATE_HOSTS."],
  // Several visits moved or put back at once, and some couldn't.
  ["No visits were moved. {nested}", "No se movió ninguna visita. {nested}"],
  ["{count} of {countAll} visits moved, then something went wrong on our end. The rest are still on their day: move them again in a moment.", "Se movieron {count} de {countAll} visitas y luego algo falló de nuestro lado. Las demás siguen en su día: muévelas de nuevo en un momento."],
  ["This visit moved, but these later days of the same work didn't: {list}. {nested}", "Esta visita se movió, pero estos días posteriores del mismo trabajo no: {list}. {nested}"],
  ["{count} of {countAll} visits went back as they were, and the rest didn't. {nested}", "{count} de {countAll} visitas volvieron a como estaban, y las demás no. {nested}"],
];
