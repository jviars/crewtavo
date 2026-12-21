/**
 * Every bell notification the API writes in TypeScript (not the database, which core's notices-coverage test holds) is read in
 * Spanish by its shape (packages/core/src/i18n/es/notices.ts, SERVER_NOTICES): each title and body as the source writes it, with
 * sample values; each source's own words are held to the file (a reworded line fails here, not for a reader); and every place that
 * inserts a notification is named below, so a new one without Spanish fails until it is added here and to the catalog.
 *
 * Left in English on purpose: an automation's notify action whose title or body the business wrote (only the starter rules' exact words,
 * and the time a client picked online, read in Spanish), and what a chat message or the assistant's own words say.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { setLanguageChoice, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError, translateNotice } from "@crewtavo/core/i18n/patterns";
import { askedTimeLine } from "@crewtavo/core/slots";
import type { HostingOverview } from "@crewtavo/core";
import { bucketTip, hostingWarnings, sentWarnings } from "../src/services/hosting";
import { resendProblem } from "../src/lib/notify";
import { privateServer } from "../src/lib/smtp";
import { storageWarning } from "../src/services/storageUsage";

installSpanish();
afterEach(() => setLanguageChoice(false));

/** As the app and the delivery read a notice: in the language the reader's choice allows (English while nobody may choose Spanish). */
const read = (notice: { kind: string; title: string; body: string | null }) => translateNotice(translator("es").locale, notice);

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const source = (file: string) => fs.readFileSync(`${SRC}${file}`, "utf8");

interface Case {
  /** Where the source writes it, and the fixed words of it that must still be there. */
  file: string;
  fragments: string[];
  kind: string;
  title: string;
  body: string | null;
  spanishTitle: string;
  spanishBody: string | null;
}

const STRIPE_IF = "If this wasn't you, sign in, disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard.";
const STRIPE_IF_ES = "Si no fuiste tú, inicia sesión, desconecta Stripe en la página de Aplicaciones, cambia tu contraseña y elimina la clave de Crewtavo en tu panel de Stripe.";
const MAIL_IF = "If this wasn't you, sign in, check Settings → Email, and change your password.";
const MAIL_IF_ES = "Si no fuiste tú, inicia sesión, revisa Configuración → Correo y cambia tu contraseña.";

const CASES: Case[] = [
  // routes/apps.ts noteStripeChange
  {
    file: "routes/apps.ts",
    fragments: ["Stripe was disconnected", "Stripe was connected", "The Stripe key was replaced", "Stripe was switched to another account", "disconnect Stripe on the Apps page, change your password, and delete the Crewtavo key in your Stripe dashboard."],
    kind: "security",
    title: "Stripe was disconnected",
    body: `Ana Ortiz disconnected Stripe (Ortiz Roofing (acct_1AbC)). ${STRIPE_IF}`,
    spanishTitle: "Se desconectó Stripe",
    spanishBody: `Ana Ortiz desconectó Stripe (Ortiz Roofing (acct_1AbC)). ${STRIPE_IF_ES}`,
  },
  {
    file: "routes/apps.ts",
    fragments: ["connected Stripe ("],
    kind: "security",
    title: "Stripe was connected",
    body: `ana@example.com connected Stripe (Ortiz Roofing (acct_1AbC)). ${STRIPE_IF}`,
    spanishTitle: "Se conectó Stripe",
    spanishBody: `ana@example.com conectó Stripe (Ortiz Roofing (acct_1AbC)). ${STRIPE_IF_ES}`,
  },
  {
    file: "routes/apps.ts",
    fragments: ["replaced the Stripe key ("],
    kind: "security",
    title: "The Stripe key was replaced",
    body: `Ana Ortiz replaced the Stripe key (Ortiz Roofing (acct_1AbC)). ${STRIPE_IF}`,
    spanishTitle: "Se reemplazó la clave de Stripe",
    spanishBody: `Ana Ortiz reemplazó la clave de Stripe (Ortiz Roofing (acct_1AbC)). ${STRIPE_IF_ES}`,
  },
  {
    file: "routes/apps.ts",
    fragments: ["switched Stripe from "],
    kind: "security",
    title: "Stripe was switched to another account",
    body: `Ana Ortiz switched Stripe from Old Co (acct_1) to New Co (acct_2). ${STRIPE_IF}`,
    spanishTitle: "Stripe se cambió a otra cuenta",
    spanishBody: `Ana Ortiz cambió Stripe de Old Co (acct_1) a New Co (acct_2). ${STRIPE_IF_ES}`,
  },
  {
    file: "routes/apps.ts",
    fragments: ["replaced the Stripe key with one that may be for a different Stripe account", "The Stripe key was replaced, maybe with a different account"],
    kind: "security",
    title: "The Stripe key was replaced, maybe with a different account",
    body: `Ana Ortiz replaced the Stripe key with one that may be for a different Stripe account (New Co (acct_2), was Old Co (acct_1)). ${STRIPE_IF}`,
    spanishTitle: "Se reemplazó la clave de Stripe, quizás por la de otra cuenta",
    spanishBody: `Ana Ortiz reemplazó la clave de Stripe por una que quizás es de otra cuenta de Stripe (New Co (acct_2), antes Old Co (acct_1)). ${STRIPE_IF_ES}`,
  },
  // routes/email.ts noteMailboxChange
  {
    file: "routes/email.ts",
    fragments: ["The company's email was connected", "connected the company's email (", MAIL_IF],
    kind: "security",
    title: "The company's email was connected",
    body: `Ana Ortiz connected the company's email (office@ortiz.com). ${MAIL_IF}`,
    spanishTitle: "Se conectó el correo de la empresa",
    spanishBody: `Ana Ortiz conectó el correo de la empresa (office@ortiz.com). ${MAIL_IF_ES}`,
  },
  {
    file: "routes/email.ts",
    fragments: ["The company's email was changed", "changed the company's email (", ", was "],
    kind: "security",
    title: "The company's email was changed",
    body: `Ana Ortiz changed the company's email (office@ortiz.com, was ana@ortiz.com). ${MAIL_IF}`,
    spanishTitle: "Se cambió el correo de la empresa",
    spanishBody: `Ana Ortiz cambió el correo de la empresa (office@ortiz.com, antes ana@ortiz.com). ${MAIL_IF_ES}`,
  },
  {
    file: "routes/email.ts",
    fragments: ["changed the company's email ("],
    kind: "security",
    title: "The company's email was changed",
    body: `Ana Ortiz changed the company's email (office@ortiz.com). ${MAIL_IF}`,
    spanishTitle: "Se cambió el correo de la empresa",
    spanishBody: `Ana Ortiz cambió el correo de la empresa (office@ortiz.com). ${MAIL_IF_ES}`,
  },
  {
    file: "routes/email.ts",
    fragments: ["The company's email was disconnected", "disconnected the company's email (", "a mailbox"],
    kind: "security",
    title: "The company's email was disconnected",
    body: `Ana Ortiz disconnected the company's email (office@ortiz.com). ${MAIL_IF}`,
    spanishTitle: "Se desconectó el correo de la empresa",
    spanishBody: `Ana Ortiz desconectó el correo de la empresa (office@ortiz.com). ${MAIL_IF_ES}`,
  },
  {
    file: "routes/email.ts",
    fragments: ["a mailbox"],
    kind: "security",
    title: "The company's email was disconnected",
    body: `Ana Ortiz disconnected the company's email (a mailbox). ${MAIL_IF}`,
    spanishTitle: "Se desconectó el correo de la empresa",
    spanishBody: `Ana Ortiz desconectó el correo de la empresa (un buzón). ${MAIL_IF_ES}`,
  },
  // routes/backups.ts
  {
    file: "routes/backups.ts",
    fragments: ["A database backup was downloaded", "downloaded a backup of the whole database (", "If this wasn't you, sign in and change your password."],
    kind: "security",
    title: "A database backup was downloaded",
    body: "Ana Ortiz downloaded a backup of the whole database (crewtavo-2026-12-19.dump). If this wasn't you, sign in and change your password.",
    spanishTitle: "Se descargó un respaldo de la base de datos",
    spanishBody: "Ana Ortiz descargó un respaldo de toda la base de datos (crewtavo-2026-12-19.dump). Si no fuiste tú, inicia sesión y cambia tu contraseña.",
  },
  // routes/recovery.ts
  {
    file: "routes/recovery.ts",
    fragments: ["A password reset link was made for your account", "made it. If you didn't ask for one, tell "],
    kind: "security",
    title: "A password reset link was made for your account",
    body: "Ana Ortiz made it. If you didn't ask for one, tell Ortiz Roofing's owner.",
    spanishTitle: "Se creó un enlace para restablecer la contraseña de tu cuenta",
    spanishBody: "Ana Ortiz lo creó. Si no pediste uno, avisa al dueño de Ortiz Roofing.",
  },
  {
    file: "routes/recovery.ts",
    fragments: ["your company"],
    kind: "security",
    title: "A password reset link was made for your account",
    body: "Ana Ortiz made it. If you didn't ask for one, tell your company's owner.",
    spanishTitle: "Se creó un enlace para restablecer la contraseña de tu cuenta",
    spanishBody: "Ana Ortiz lo creó. Si no pediste uno, avisa al dueño de tu empresa.",
  },
  // services/usageReports.ts
  {
    file: "services/usageReports.ts",
    fragments: [
      "Crewtavo now sends anonymous usage and error reports",
      "Once a day, which parts of Crewtavo you use and where people hit problems, as counts; and errors as they happen, with emails, phone numbers and your web address taken out. Never your clients' details, amounts or messages. It starts in a week; you can see it or turn it off in Settings → Your data.",
    ],
    kind: "usage_reports",
    title: "Crewtavo now sends anonymous usage and error reports",
    body: "Once a day, which parts of Crewtavo you use and where people hit problems, as counts; and errors as they happen, with emails, phone numbers and your web address taken out. Never your clients' details, amounts or messages. It starts in a week; you can see it or turn it off in Settings → Your data.",
    spanishTitle: "Crewtavo ahora envía informes anónimos de uso y de errores",
    spanishBody: "Una vez al día, qué partes de Crewtavo usas y dónde la gente tiene problemas, en conteos; y los errores en cuanto ocurren, sin correos, números de teléfono ni tu dirección web. Nunca los datos, montos ni mensajes de tus clientes. Empieza en una semana; puedes verlo o apagarlo en Configuración → Tus datos.",
  },
  // integrations/stripe.ts keyRefused
  {
    file: "integrations/stripe.ts",
    fragments: ["Your Stripe key can't charge saved cards anymore", "Update it on the Apps page. Until then, invoices go out with the Pay link."],
    kind: "autopay",
    title: "Your Stripe key can't charge saved cards anymore",
    body: "Update it on the Apps page. Until then, invoices go out with the Pay link.",
    spanishTitle: "Tu clave de Stripe ya no puede cobrar las tarjetas guardadas",
    spanishBody: "Actualízala en la página de Aplicaciones. Mientras tanto, las facturas salen con el enlace de pago.",
  },
  // services/calendarShares.ts addTheirCalendar
  {
    file: "services/calendarShares.ts",
    fragments: ["} shared their calendar with you`", "Their busy times are on your schedule now. Only when they're busy shows, never what's on their calendar."],
    kind: "calendar",
    title: "Birch Lawn Care shared their calendar with you",
    body: "Their busy times are on your schedule now. Only when they're busy shows, never what's on their calendar.",
    spanishTitle: "Birch Lawn Care compartió su calendario contigo",
    spanishBody: "Sus horas ocupadas ya están en tu agenda. Solo se ve cuándo están ocupados, nunca lo que hay en su calendario.",
  },
  // services/quoteDrafts.ts
  {
    file: "services/quoteDrafts.ts",
    fragments: ["A draft quote is ready for request #", "AI drafted it from the request and your price list", "Check the quantity on ", "It was drafted from your price list. Look it over before you send it."],
    kind: "quote",
    title: "A draft quote is ready for request #41 from Ana Ortiz",
    body: "AI drafted it from the request and your price list. Check the quantity on 1 line. Look it over before you send it.",
    spanishTitle: "Hay una cotización en borrador lista para la solicitud #41 de Ana Ortiz",
    spanishBody: "La IA la redactó a partir de la solicitud y tu lista de precios. Revisa la cantidad en 1 línea. Revísala antes de enviarla.",
  },
  {
    file: "services/quoteDrafts.ts",
    fragments: ["lines`"],
    kind: "quote",
    title: "A draft quote is ready for request #41 from a client",
    body: "AI drafted it from the request and your price list. Check the quantity on 3 lines. Look it over before you send it.",
    spanishTitle: "Hay una cotización en borrador lista para la solicitud #41 de un cliente",
    spanishBody: "La IA la redactó a partir de la solicitud y tu lista de precios. Revisa la cantidad en 3 líneas. Revísala antes de enviarla.",
  },
  {
    file: "services/quoteDrafts.ts",
    fragments: ["a client"],
    kind: "quote",
    title: "A draft quote is ready for request # from Ana Ortiz",
    body: "AI drafted it from the request and your price list. Look it over before you send it.",
    spanishTitle: "Hay una cotización en borrador lista para la solicitud de Ana Ortiz",
    spanishBody: "La IA la redactó a partir de la solicitud y tu lista de precios. Revísala antes de enviarla.",
  },
  {
    file: "services/quoteDrafts.ts",
    fragments: ["It was drafted from your price list."],
    kind: "quote",
    title: "A draft quote is ready for request #41 from Ana Ortiz",
    body: "It was drafted from your price list. Look it over before you send it.",
    spanishTitle: "Hay una cotización en borrador lista para la solicitud #41 de Ana Ortiz",
    spanishBody: "Se redactó con tu lista de precios. Revísala antes de enviarla.",
  },
  // services/inboundTexts.ts
  {
    file: "services/inboundTexts.ts",
    fragments: ["asked to stop texts", "so Crewtavo won't text them. If that isn't what they meant, you can turn texts back on from their page, only if they ask."],
    kind: "client",
    title: "Ana Ortiz asked to stop texts",
    body: "They texted “please stop, wrong number”, so Crewtavo won't text them. If that isn't what they meant, you can turn texts back on from their page, only if they ask.",
    spanishTitle: "Ana Ortiz pidió dejar de recibir textos",
    spanishBody: "Enviaron “please stop, wrong number”, así que Crewtavo no les enviará textos. Si no era eso lo que querían decir, puedes volver a activar los textos desde su página, solo si lo piden.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["turned off texts", "They texted STOP. Crewtavo won't text them until they text START."],
    kind: "client",
    title: "Ana Ortiz turned off texts",
    body: "They texted STOP. Crewtavo won't text them until they text START.",
    spanishTitle: "Ana Ortiz desactivó los textos",
    spanishBody: "Enviaron STOP. Crewtavo no les enviará textos hasta que envíen START.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["turned texts back on", "so Crewtavo can text them again."],
    kind: "client",
    title: "Ana Ortiz turned texts back on",
    body: "They texted START, so Crewtavo can text them again.",
    spanishTitle: "Ana Ortiz volvió a activar los textos",
    spanishBody: "Enviaron START, así que Crewtavo ya puede enviarles textos otra vez.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["from ${text.from}, so Crewtavo won't text that number. If that isn't what they meant, you can turn its texts back on from the client's page, only if they ask."],
    kind: "client",
    title: "Bo Lee asked to stop texts",
    body: "They texted “no more” from +15405550101, so Crewtavo won't text that number. If that isn't what they meant, you can turn its texts back on from the client's page, only if they ask.",
    spanishTitle: "Bo Lee pidió dejar de recibir textos",
    spanishBody: "Enviaron “no more” desde +15405550101, así que Crewtavo no enviará textos a ese número. Si no era eso lo que querían decir, puedes volver a activar sus textos desde la página del cliente, solo si lo piden.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["They texted STOP from ${text.from}. Crewtavo won't text that number until they text START."],
    kind: "client",
    title: "Bo Lee turned off texts",
    body: "They texted STOP from +15405550101. Crewtavo won't text that number until they text START.",
    spanishTitle: "Bo Lee desactivó los textos",
    spanishBody: "Enviaron STOP desde +15405550101. Crewtavo no enviará textos a ese número hasta que envíen START.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["from ${text.from}, so Crewtavo can text that number again."],
    kind: "client",
    title: "Bo Lee turned texts back on",
    body: "They texted YES from +15405550101, so Crewtavo can text that number again.",
    spanishTitle: "Bo Lee volvió a activar los textos",
    spanishBody: "Enviaron YES desde +15405550101, así que Crewtavo ya puede enviar textos a ese número otra vez.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["An unknown number asked to stop texts", "texted ${theirWords}, so Crewtavo won't text it."],
    kind: "client",
    title: "An unknown number asked to stop texts",
    body: "+15405550102 texted “stop texting me”, so Crewtavo won't text it.",
    spanishTitle: "Un número desconocido pidió dejar de recibir textos",
    spanishBody: "+15405550102 envió “stop texting me”, así que Crewtavo no le enviará textos.",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["New text from a client", "New text from ${contact.name}", "New text from an unknown number"],
    kind: "client",
    title: "New text from a client",
    body: "Can you come Tuesday instead?",
    spanishTitle: "Nuevo texto de un cliente",
    spanishBody: "Can you come Tuesday instead?",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["New text from ${contact.name}"],
    kind: "client",
    title: "New text from Bo Lee",
    body: "Gate code is 4411",
    spanishTitle: "Nuevo texto de Bo Lee",
    spanishBody: "Gate code is 4411",
  },
  {
    file: "services/inboundTexts.ts",
    fragments: ["New text from an unknown number"],
    kind: "client",
    title: "New text from an unknown number",
    body: "+15405550102: hello?",
    spanishTitle: "Nuevo texto de un número desconocido",
    spanishBody: "+15405550102: hello?",
  },
  // services/quo.ts (told through tellOffice)
  {
    file: "services/quo.ts",
    fragments: ["Voicemail from ${who}", "They left a voicemail. Its words show on their timeline once Quo has them."],
    kind: "client",
    title: "Voicemail from Ana Ortiz",
    body: "They left a voicemail. Its words show on their timeline once Quo has them.",
    spanishTitle: "Mensaje de voz de Ana Ortiz",
    spanishBody: "Dejaron un mensaje de voz. Sus palabras aparecen en su línea de tiempo cuando Quo las tenga.",
  },
  {
    file: "services/quo.ts",
    fragments: ["Quo's AI agent took a call from ${who}", "Nobody at the business spoke with them. Quo's summary shows on their timeline once it's ready."],
    kind: "client",
    title: "Quo's AI agent took a call from Ana Ortiz",
    body: "Nobody at the business spoke with them. Quo's summary shows on their timeline once it's ready.",
    spanishTitle: "El agente de IA de Quo atendió una llamada de Ana Ortiz",
    spanishBody: "Nadie del negocio habló con ellos. El resumen de Quo aparece en su línea de tiempo cuando esté listo.",
  },
  {
    file: "services/quo.ts",
    fragments: ["Missed call from ${who}", "They called your Quo number and nobody answered."],
    kind: "client",
    title: "Missed call from Ana Ortiz",
    body: "They called your Quo number and nobody answered.",
    spanishTitle: "Llamada perdida de Ana Ortiz",
    spanishBody: "Llamaron a tu número de Quo y nadie contestó.",
  },
  {
    file: "services/quo.ts",
    fragments: ["Voicemail from an unknown number", "Quo's AI agent took a call from an unknown number", "Missed call from an unknown number", "called your Quo number."],
    kind: "client",
    title: "Voicemail from an unknown number",
    body: "(540) 555-0102 called your Quo number.",
    spanishTitle: "Mensaje de voz de un número desconocido",
    spanishBody: "(540) 555-0102 llamó a tu número de Quo.",
  },
  {
    file: "services/quo.ts",
    fragments: ["Quo's AI agent took a call from an unknown number"],
    kind: "client",
    title: "Quo's AI agent took a call from an unknown number",
    body: "(540) 555-0102 called your Quo number.",
    spanishTitle: "El agente de IA de Quo atendió una llamada de un número desconocido",
    spanishBody: "(540) 555-0102 llamó a tu número de Quo.",
  },
  {
    file: "services/quo.ts",
    fragments: ["Missed call from an unknown number"],
    kind: "client",
    title: "Missed call from an unknown number",
    body: "(540) 555-0102 called your Quo number.",
    spanishTitle: "Llamada perdida de un número desconocido",
    spanishBody: "(540) 555-0102 llamó a tu número de Quo.",
  },
  // The links and uploads that were paused (lib/linkBudget.ts, lib/publicUploads.ts)
  {
    file: "routes/showcases.ts",
    fragments: ["A showcase's photos are paused for the day", "has sent a lot of photos in the last day, far more than visitors need, so its photos are paused until tomorrow; its words still show. If that's more than you expected, unpublishing it takes the page down."],
    kind: "hosting",
    title: "A showcase's photos are paused for the day",
    body: "The link to the showcase “Spring roofs” has sent a lot of photos in the last day, far more than visitors need, so its photos are paused until tomorrow; its words still show. If that's more than you expected, unpublishing it takes the page down.",
    spanishTitle: "Las fotos de una muestra de trabajos están en pausa por hoy",
    spanishBody: "El enlace a la muestra de trabajos “Spring roofs” ha enviado muchas fotos en el último día, muchas más de las que necesitan los visitantes, así que sus fotos están en pausa hasta mañana; el texto sí se muestra. Si es más de lo que esperabas, despublicarla baja la página.",
  },
  {
    file: "lib/publicUploads.ts",
    fragments: [
      "Files sent to you are paused for today",
      "Booking forms, subs' paperwork links and job applications brought in far more files today than they usually do, so more are turned away until tomorrow and people are asked to email them. If you didn't expect that many, someone may be sending them to fill your storage.",
    ],
    kind: "hosting",
    title: "Files sent to you are paused for today",
    body: "Booking forms, subs' paperwork links and job applications brought in far more files today than they usually do, so more are turned away until tomorrow and people are asked to email them. If you didn't expect that many, someone may be sending them to fill your storage.",
    spanishTitle: "Los archivos que te envían están en pausa por hoy",
    spanishBody: "Los formularios de reservas, los enlaces de documentación de subcontratistas y las solicitudes de empleo trajeron hoy muchos más archivos de lo normal, así que se rechazan más hasta mañana y se les pide a las personas que los envíen por correo. Si no esperabas tantos, alguien podría estar enviándolos para llenar tu almacenamiento.",
  },
  {
    file: "routes/guideShares.ts",
    fragments: ["A shared guide's pictures are paused for the day", "view.title || \"a guide\""],
    kind: "hosting",
    title: "A shared guide's pictures are paused for the day",
    body: "The link to “a guide” has sent a lot of pictures in the last day, far more than people reading it need, so its pictures are paused until tomorrow; its words still show. If the link went somewhere it shouldn't, make a new one from the guide's Share.",
    spanishTitle: "Las imágenes de una guía compartida están en pausa por hoy",
    spanishBody: "El enlace a “una guía” ha enviado muchas imágenes en el último día, muchas más de las que necesita quien lo lee, así que sus imágenes están en pausa hasta mañana; el texto sí se muestra. Si el enlace fue a donde no debía, crea uno nuevo desde Compartir en la guía.",
  },
  {
    file: "routes/guideShares.ts",
    fragments: ["has sent a lot of pictures in the last day"],
    kind: "hosting",
    title: "A shared guide's pictures are paused for the day",
    body: "The link to “Gate codes” has sent a lot of pictures in the last day, far more than people reading it need, so its pictures are paused until tomorrow; its words still show. If the link went somewhere it shouldn't, make a new one from the guide's Share.",
    spanishTitle: "Las imágenes de una guía compartida están en pausa por hoy",
    spanishBody: "El enlace a “Gate codes” ha enviado muchas imágenes en el último día, muchas más de las que necesita quien lo lee, así que sus imágenes están en pausa hasta mañana; el texto sí se muestra. Si el enlace fue a donde no debía, crea uno nuevo desde Compartir en la guía.",
  },
  {
    file: "routes/public.ts",
    fragments: ["A${l.t === \"quote\" ? \" quote's\" : \"n invoice's\"} map drawings are paused for the day", "A client's visit photos are paused for the day"],
    kind: "hosting",
    title: "An invoice's map drawings are paused for the day",
    body: "The Client Hub link to this invoice has sent its map drawings far more times in the last day than a client looks at them, so they're paused until tomorrow; the invoice itself still opens. If the link went somewhere it shouldn't, reset the client's links from their page.",
    spanishTitle: "Los dibujos del mapa de una factura están en pausa por hoy",
    spanishBody: "El enlace del portal del cliente a esta factura ha enviado sus dibujos del mapa muchas más veces en el último día de las que un cliente los mira, así que están en pausa hasta mañana; la factura sí abre. Si el enlace fue a donde no debía, restablece los enlaces del cliente desde su página.",
  },
  // services/address.ts, services/senderAddress.ts
  {
    file: "services/address.ts",
    fragments: ["Crewtavo is now at ${row.domain}", "Links in emails, quotes and invoices use ${url} from now on."],
    kind: "info",
    title: "Crewtavo is now at crew.ortiz.com",
    body: "Links in emails, quotes and invoices use https://crew.ortiz.com from now on.",
    spanishTitle: "Crewtavo ahora está en crew.ortiz.com",
    spanishBody: "Los enlaces en correos, cotizaciones y facturas usan https://crew.ortiz.com de ahora en adelante.",
  },
  {
    file: "services/senderAddress.ts",
    fragments: ["Marketing emails are waiting for your company's address", "Add it in Settings → Company (a PO box is fine) and they'll go again by themselves."],
    kind: "info",
    title: "Marketing emails are waiting for your company's address",
    body: "Campaigns, review asks and referral asks by email have to show your postal address, and yours isn't filled in, so they aren't going out. Add it in Settings → Company (a PO box is fine) and they'll go again by themselves.",
    spanishTitle: "Los correos de marketing esperan la dirección de tu empresa",
    spanishBody: "Las campañas y las peticiones de reseñas y referidos por correo tienen que mostrar tu dirección postal, y aún no la has puesto, así que no están saliendo. Agrégala en Configuración → Empresa (un apartado postal sirve) y volverán a salir solas.",
  },
  // services/backups.ts warnOwners
  {
    file: "services/backups.ts",
    fragments: ["Last night's database backup didn't work", "Crewtavo tries again tomorrow night.", "Settings → Your data has Back up now."],
    kind: "hosting",
    title: "Last night's database backup didn't work",
    body: "The database refused the connection. Crewtavo tries again tomorrow night. Your last good backup is from December 17. Settings → Your data has Back up now.",
    spanishTitle: "El respaldo de la base de datos de anoche no funcionó",
    spanishBody: "The database refused the connection. Crewtavo lo intenta de nuevo mañana en la noche. Tu último respaldo bueno es del 17 de diciembre. Configuración → Tus datos tiene Respaldar ahora.",
  },
  {
    file: "services/backups.ts",
    fragments: ["Crewtavo hasn't backed up its database for over two days", "Open Settings → Your data to see why, and press Back up now."],
    kind: "hosting",
    title: "Crewtavo hasn't backed up its database for over two days",
    body: "No backup has worked yet. Open Settings → Your data to see why, and press Back up now.",
    spanishTitle: "Crewtavo no ha respaldado su base de datos en más de dos días",
    spanishBody: "Ningún respaldo ha funcionado todavía. Abre Configuración → Tus datos para ver por qué, y presiona Respaldar ahora.",
  },
  // routes/chatTavo.ts: Tavo's reply, told as a chat reply (the database's own shape; the words are the person's or the assistant's)
  {
    file: "routes/chatTavo.ts",
    fragments: ["${TAVO_NAME} messaged you", "${TAVO_NAME} replied to you in ${place.where}"],
    kind: "chat",
    title: "Tavo replied to you in #north-crew",
    body: "Bo Lee's visit is moved to Thursday.",
    spanishTitle: "Tavo te respondió en #north-crew",
    spanishBody: "Bo Lee's visit is moved to Thursday.",
  },
  {
    file: "routes/chatTavo.ts",
    fragments: ["${TAVO_NAME} messaged you"],
    kind: "chat",
    title: "Tavo messaged you",
    body: null,
    spanishTitle: "Tavo te escribió",
    spanishBody: null,
  },
  // services/assistantWebsites.ts: a publish someone pressed ending, and an automatic refresh that didn't go out
  {
    file: "services/assistantWebsites.ts",
    fragments: ["The website is live", "The website can be seen at ", "Crewtavo keeps its prices, reviews and service areas current from here."],
    kind: "hosting",
    title: "The website is live",
    body: "The website can be seen at ortiz-roofing.up.railway.app. Crewtavo keeps its prices, reviews and service areas current from here.",
    spanishTitle: "El sitio web está en línea",
    spanishBody: "El sitio web se puede ver en ortiz-roofing.up.railway.app. Crewtavo mantiene sus precios, reseñas y áreas de servicio al día desde aquí.",
  },
  {
    file: "services/assistantWebsites.ts",
    fragments: ["The website didn't go out", "Open the website project and use Publish to try again."],
    kind: "hosting",
    title: "The website didn't go out",
    body: "Railway isn't connected. Connect it in Settings → Web address, or download the website as a zip instead. Open the website project and use Publish to try again.",
    spanishTitle: "El sitio web no salió",
    spanishBody: "Railway no está conectado. Conéctalo en Configuración → Dirección web, o descarga el sitio web como zip. Abre el proyecto del sitio web y usa Publicar para intentarlo de nuevo.",
  },
  {
    file: "services/assistantWebsites.ts",
    fragments: ["The website couldn't update itself", "Crewtavo tried to publish the same website files with the new prices, reviews or service areas, but it didn't go out: "],
    kind: "hosting",
    title: "The website couldn't update itself",
    body: "Crewtavo tried to publish the same website files with the new prices, reviews or service areas, but it didn't go out: Railway didn't give the website an address. Open the website project and use Publish to try again.",
    spanishTitle: "El sitio web no pudo actualizarse solo",
    spanishBody: "Crewtavo intentó publicar los mismos archivos del sitio web con los precios, reseñas o áreas de servicio nuevos, pero no salió: Railway no le dio una dirección al sitio web. Abre el proyecto del sitio web y usa Publicar para intentarlo de nuevo.",
  },
];

describe("what the server writes to the bell reads in Spanish", () => {
  it.each(CASES.map((c, i) => [`${c.file} ${c.kind} #${i}: ${c.title}`, c] as const))("%s", (_name, c) => {
    setLanguageChoice(true);
    const written = { kind: c.kind, title: c.title, body: c.body };
    expect(read(written)).toEqual({ kind: c.kind, title: c.spanishTitle, body: c.spanishBody });
  });

  it("stays exactly as written while Spanish is off, and for English readers", () => {
    for (const c of CASES) {
      const written = { kind: c.kind, title: c.title, body: c.body };
      expect(read(written), c.title).toEqual(written);
      setLanguageChoice(true);
      expect(translateNotice("en", written), c.title).toEqual(written);
      setLanguageChoice(false);
    }
  });

  it("still says what each source writes (a reworded line fails here, not for a reader)", () => {
    for (const c of CASES) {
      const text = source(c.file);
      for (const fragment of c.fragments) expect(text, `${c.file} no longer has: ${fragment}`).toContain(fragment);
    }
  });
});

describe("a time a client picked online, added to a new request's notice", () => {
  const request = { kind: "request" };
  const NY = "America/New_York";
  const asked = (status: string, zone = NY, country: string | null = "US") => askedTimeLine({ status, asked_starts_at: "2026-11-03T15:00:00Z", asked_ends_at: "2026-11-03T16:00:00Z" }, zone, country)!;

  it("is read in Spanish after the rule's own words, in each way a country writes the time", () => {
    setLanguageChoice(true);
    // The starter rule: its title, and the request's own title as the body.
    const booked = asked("assessment_scheduled");
    expect(booked).toMatch(/^Booked online for Tue, Nov 3, 10:00\sto 11:00\s?AM\.$|^Booked online for Tue, Nov 3, 10:00 to 11:00\sAM\.$/);
    expect(translateNotice("es", { ...request, title: "New request from Ana Ortiz", body: `Spring cleanup\n${booked}` })).toEqual({
      ...request,
      title: "Nueva solicitud de Ana Ortiz",
      body: "Spring cleanup\nReservada en línea para el mar, 3 de nov, 10:00 a 11:00 a.m.",
    });
    expect(translateNotice("es", { ...request, title: "New request from Ana Ortiz", body: `Spring cleanup\n${asked("new")}` }).body).toBe("Spring cleanup\nPidió para el mar, 3 de nov, 10:00 a 11:00 a.m. Espera tu visto bueno.");
    // A rule whose words the business changed: its title and words as written, and the time's line in Spanish.
    expect(translateNotice("es", { ...request, title: "Look at this one!", body: `Call them today.\n${booked}` })).toEqual({
      ...request,
      title: "Look at this one!",
      body: "Call them today.\nReservada en línea para el mar, 3 de nov, 10:00 a 11:00 a.m.",
    });
    // A rule with no words of its own: the line alone. And an afternoon time, and the UK's way (24-hour, day first), and a time with no end.
    expect(translateNotice("es", { ...request, title: "New request from Ana Ortiz", body: booked }).body).toBe("Reservada en línea para el mar, 3 de nov, 10:00 a 11:00 a.m.");
    const afternoon = askedTimeLine({ status: "assessment_scheduled", asked_starts_at: "2026-11-03T18:00:00Z", asked_ends_at: "2026-11-03T19:00:00Z" }, NY, "US")!;
    expect(translateNotice("es", { ...request, title: "New request from Ana Ortiz", body: afternoon }).body).toBe("Reservada en línea para el mar, 3 de nov, 1:00 a 2:00 p.m.");
    const uk = askedTimeLine({ status: "assessment_scheduled", asked_starts_at: "2026-11-03T15:00:00Z", asked_ends_at: "2026-11-03T16:00:00Z" }, "Europe/London", "GB")!;
    expect(uk).toBe("Booked online for Tue 3 Nov, 15:00 to 16:00.");
    expect(translateNotice("es", { ...request, title: "New request from Ana Ortiz", body: uk }).body).toBe("Reservada en línea para el mar, 3 de nov, 3:00 p.m. a 4:00 p.m.");
    const open = askedTimeLine({ status: "new", asked_starts_at: "2026-11-03T15:00:00Z", asked_ends_at: null }, NY, "US")!;
    expect(translateNotice("es", { ...request, title: "New request from Ana Ortiz", body: open }).body).toBe("Pidió para el mar, 3 de nov, 10:00 a.m. Espera tu visto bueno.");
  });

  it("is left alone for a body that only looks like it, and with Spanish off", () => {
    setLanguageChoice(true);
    const odd = { ...request, title: "New request from Ana Ortiz", body: "Booked online for sometime soon." };
    expect(translateNotice("es", odd)).toEqual({ ...odd, title: "Nueva solicitud de Ana Ortiz" });
    setLanguageChoice(false);
    const written = { ...request, title: "New request from Ana Ortiz", body: `Spring cleanup\n${asked("assessment_scheduled")}` };
    expect(read(written)).toEqual(written);
  });
});

describe("the warnings about hosting and storage the server writes", () => {
  const NOW = new Date("2026-10-19T12:00:00Z");
  const calm = (over: Partial<HostingOverview> = {}): Omit<HostingOverview, "warnings"> => ({
    projectName: "Crewtavo",
    plan: "hobby",
    period: { start: "2026-10-01T00:00:00.000Z", end: "2026-11-01T00:00:00.000Z" },
    project: { cost: 2, perDay: 0.15, forecast: 4, services: [] },
    trial: null,
    disks: [],
    week: [],
    missing: [],
    links: { usage: "u", billing: "b", upgrade: "up", plans: "p", project: "pr" },
    checkedAt: NOW.toISOString(),
    ...over,
  });
  const readHosting = (w: { title: string; body: string }) => read({ kind: "hosting", title: w.title, body: w.body });

  it("reads each one in Spanish, whole", () => {
    setLanguageChoice(true);
    const volume = (service: string, usedGb: number) => ({ service, kind: "volume" as const, usedGb, sizeGb: 5 });
    const warnings = [
      ...hostingWarnings(calm({ plan: "trial", trial: { daysLeft: 6, creditLeft: 4 } })),
      ...hostingWarnings(calm({ plan: "trial", trial: { daysLeft: 1, creditLeft: 4 } })),
      ...hostingWarnings(calm({ plan: "trial", trial: { daysLeft: 0, creditLeft: 4 } })),
      ...hostingWarnings(calm({ plan: "trial", trial: { daysLeft: 20, creditLeft: 0.9 } , project: { cost: 3, perDay: 0.15, forecast: null, services: [] } })),
      ...hostingWarnings(calm({ plan: "free" })),
      ...hostingWarnings(calm({ project: { cost: 4, perDay: 0.4, forecast: 8.4, services: [] } })),
      ...hostingWarnings(calm({ disks: [volume("db", 4.3), volume("storage", 4.9), volume("crewtavo", 4.4), volume("auth", 4.4), volume("rest", 4.4)] })),
      ...sentWarnings({ period: calm().period, sent: { soFar: 2, perDay: 0.1, usualPerDay: 0.1, forecast: 140 } }),
      ...sentWarnings({ period: calm().period, sent: { soFar: 2, perDay: 6, usualPerDay: 0.7, forecast: 3 } }),
      ...sentWarnings({ period: calm().period, sent: { soFar: 2, perDay: 6, usualPerDay: 0, forecast: 3 } }),
      bucketTip(calm({ disks: [volume("storage", 4)] }), "volume")!,
      storageWarning(0.8, 33 * 1024 ** 3, 40 * 1024 ** 3),
      storageWarning(0.95, 39 * 1024 ** 3, 40 * 1024 ** 3),
      storageWarning(0.95, 40 * 1024 ** 3, 40 * 1024 ** 3),
    ];
    // The connection Railway refused (services/hosting.ts LAPSED) is told the same way.
    warnings.push({ title: "Crewtavo lost its Railway connection", body: "Log in with Railway again in Settings → Hosting, so Crewtavo can warn you before your Railway trial runs out or the bill goes over your plan." } as never);
    expect(warnings.length).toBeGreaterThan(14);
    for (const w of warnings) {
      const out = readHosting(w);
      expect(out.title, w.title).not.toBe(w.title);
      expect(out.body, w.body).not.toBe(w.body);
      // Spanish all through: none of the English sentence's opening words are left.
      expect(out.body, w.body).not.toMatch(/\b(?:the|is used|Crewtavo stops|Railway adds)\b/);
    }
    expect(readHosting(storageWarning(0.95, 39 * 1024 ** 3, 40 * 1024 ** 3)).title).toBe("El almacenamiento de Crewtavo está casi lleno (97%)");
  });
});

/** Every file that inserts a notification, and how many times: a new one needs its Spanish in es/notices.ts and a case above. */
describe("every place the API writes a notification is held here", () => {
  const files = (dir: string): string[] =>
    fs.readdirSync(`${SRC}${dir}`, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}${e.name}/`) : e.name.endsWith(".ts") ? [`${dir}${e.name}`] : []));
  const all = files("");
  const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

  it("inserts into the notifications table only in the files below", () => {
    const found = all.map((file) => [file, count(source(file), /from\("notifications"\)\s*\.insert\(/g)] as const).filter(([, n]) => n > 0);
    expect(Object.fromEntries(found)).toEqual({
      "integrations/stripe.ts": 1, // autopay: the Stripe key was turned down
      "lib/linkBudget.ts": 1, // hosting: a link's pictures paused (the callers' own words, below)
      "routes/apps.ts": 1, // security: tellOwners
      "routes/chatTavo.ts": 1, // chat: Tavo's reply
      "routes/recovery.ts": 1, // security: a reset link made
      "services/address.ts": 1, // info: the new address
      "services/assistantNotices.ts": 1, // tavo: its work in someone's chat stopped (assistantNotices.test.ts holds its Spanish)
      "services/assistantWebsites.ts": 2, // hosting: a publish ended, and a refresh that didn't go out
      "services/automations.ts": 1, // the notify action: a rule's own words
      "services/backups.ts": 1, // hosting: a failed backup
      "services/calendarShares.ts": 1, // calendar: a business sent its calendar from an invite
      "services/hosting.ts": 1, // hosting: Railway's warnings
      "services/inboundTexts.ts": 1, // client: tellOffice
      "services/quoteDrafts.ts": 1, // quote: a draft is ready
      "services/senderAddress.ts": 1, // info: marketing emails wait for an address
      "services/storageUsage.ts": 1, // hosting: storage filling up
      "services/usageReports.ts": 1, // usage_reports
      "tasks.ts": 2, // snow: storm and ice warnings
    });
  });

  it("calls the helpers that tell owners and the office only where the notices above come from", () => {
    const calls = (re: RegExp) => Object.fromEntries(all.map((file) => [file, count(source(file), re)] as const).filter(([, n]) => n > 0));
    // routes/apps.ts: the definition and noteStripeChange's call; the others are the callers of tellOwners.
    expect(calls(/\btellOwners\(c, \{/g)).toEqual({ "routes/account.ts": 1, "routes/apps.ts": 1, "routes/backups.ts": 1, "routes/email.ts": 1 });
    expect(calls(/\btellOffice\(admin, /g)).toEqual({ "services/inboundTexts.ts": 4, "services/quo.ts": 2 });
    // The pausing of a link: each caller's own title and words (guides, showcases, hub drawings and photos, and uploads).
    expect(calls(/paused for (?:the day|today)[`"]/g)).toEqual({ "lib/publicUploads.ts": 1, "routes/guideShares.ts": 1, "routes/public.ts": 2, "routes/showcases.ts": 1 });
    // The database writes these through functions that core's own test reads (note_sending, note_review_access, note_meta_access).
    expect(calls(/rpc\(\s*"note_(?:sending|review_access|meta_access)"/g)).toEqual({ "lib/notify.ts": 1, "services/googleReviews.ts": 4, "services/metaConnect.ts": 1, "services/social.ts": 3 });
  });
});

describe("the reasons email and texts give for a refusal, built with the provider's own values", () => {
  it("read in Spanish, with what the provider said left as it said it", () => {
    setLanguageChoice(true);
    const es = (reason: string) => translateError("es", reason);
    expect(es(resendProblem(418, "I'm a teapot"))).toBe("Resend lo rechazó (418: I'm a teapot).");
    expect(es(resendProblem(404, ""))).toBe("Resend lo rechazó (404).");
    expect(es(resendProblem(403, "The mail.example.com domain is not verified."))).toMatch(/^mail\.example\.com aún no está verificado en Resend\. En Resend, abre Domains/);
    expect(es(resendProblem(403, "The gmail.com domain is not verified."))).toMatch(/^Resend no puede enviar desde una dirección de gmail\.com\. Envía desde una dirección de tu propio dominio/);
    expect(es(resendProblem(403, "This API key is not authorized to send emails from ortiz.com"))).toMatch(/^Esta clave de API de Resend solo puede enviar desde otro dominio, no desde ortiz\.com\. .*\(o para ortiz\.com\)/);
    // Quo's own words, when a known one, are Spanish too (QUO_WORDS); an unknown one stays as Quo said it.
    expect(es("Quo refused it (401: Your Quo subscription has expired.).")).toBe("Quo lo rechazó (401: Tu suscripción a Quo venció.).");
    expect(es("Quo refused it (400: Something Quo made up).")).toBe("Quo lo rechazó (400: Something Quo made up).");
    expect(es("Quo refused it (500).")).toBe("Quo lo rechazó (500).");
    expect(es("The text provider refused it (400: The 'To' number is not valid).")).toBe("El proveedor de textos lo rechazó (400: The 'To' number is not valid).");
    expect(es("The text provider refused it (500).")).toBe("El proveedor de textos lo rechazó (500).");
    expect(es("555-0101 isn't a whole phone number.")).toBe("555-0101 no es un número de teléfono completo.");
    expect(es("The mail server said: 550 5.1.1 No such user")).toBe("El servidor de correo dijo: 550 5.1.1 No such user");
    expect(es("The mail server wouldn't send to that address: 550 5.1.1 No such user")).toBe("El servidor de correo no quiso enviar a esa dirección: 550 5.1.1 No such user");
    expect(es("Couldn't connect to smtp.example.com on port 587. Check the server name and port (the connection timed out).")).toBe("No se pudo conectar a smtp.example.com en el puerto 587. Revisa el nombre del servidor y el puerto (se agotó el tiempo de conexión).");
    expect(es(privateServer("10.0.0.5"))).toMatch(/^10\.0\.0\.5 está en una red privada/);
  });

  it("stay as written while Spanish is off", () => {
    const reason = resendProblem(418, "I'm a teapot");
    expect(translateError(translator("es").locale, reason)).toBe(reason);
  });

  it("read inside the warning that email stopped going out", () => {
    setLanguageChoice(true);
    const body = `The last few emails didn't go. ${resendProblem(418, "I'm a teapot")} Quotes, invoices and reminders won't reach anyone by email until it's fixed, in Settings → Email.`;
    expect(read({ kind: "email_failing", title: "Emails aren't going out", body }).body).toBe(
      "Los últimos correos no salieron. Resend lo rechazó (418: I'm a teapot). Las cotizaciones, facturas y recordatorios no le llegarán a nadie por correo hasta que se arregle, en Configuración → Correo.",
    );
  });
});
