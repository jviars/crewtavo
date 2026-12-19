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
          `Apps → Lob dice que hay ${savedEs} guardada, pero la clave guardada es ${modeEs}, así que no se envió nada. Un dueño o administrador debe volver a conectar Lob en Apps.`,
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
  ["Railway's plan for this project doesn't allow another custom domain ({said}). Remove one in Railway, or upgrade the plan, then try again.", "El plan de Railway de este proyecto no permite otro dominio personalizado ({said}). Quita uno en Railway o mejora el plan, y vuelve a intentar."],
  ["Railway can't use {domain}: {said}", "Railway no puede usar {domain}: {said}"],
];
