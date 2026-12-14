/**
 * The pages a link opens with no account: the referral form, unsubscribe and report-stop landings,
 * a shared guide, a showcase of the business's work, and the Crewtavo terms page. Readers are
 * clients, their friends, or whoever a guide was sent to, so the pages speak with usted. The
 * report-stop reader is a team member, so that page speaks with tú as Crewtavo does with its team.
 */
export default {
  // ReferralPage: a friend the business's client sent, filling in how to reach them.
  "{referrer} recommends {company}": "{referrer} recomienda {company}",
  "Thanks, we'll be in touch": "Gracias, nos pondremos en contacto",
  "{company} will contact you soon about your request (reference #{number}).": "{company} se comunicará con usted pronto sobre su solicitud (referencia n.º {number}).",
  "Questions? Call <link>{phone}</link>": "¿Preguntas? Llame al <link>{phone}</link>",
  "Referred by {referrer}": "Referido por {referrer}",
  "{referrer} thinks you'll like working with {company}": "{referrer} cree que a usted le gustará trabajar con {company}",
  "Add an email or phone number so we can reach you.": "Agregue un correo o un número de teléfono para que podamos comunicarnos con usted.",
  "Address where you need the work": "Dirección donde necesita el trabajo",

  // ReportStopPage: a team member stopping the Metric reports Crewtavo emails them (tú, as Crewtavo
  // speaks with its team). Metrics and Saved are the app's own screens, so their names stay as the
  // office shows them.
  "Report emails": "Correos de informes",
  "You won't get this report anymore": "Ya no recibirás este informe",
  "{report} won't be emailed to you. You can still open it in Crewtavo, in Metrics → Saved.": "{report} ya no se te enviará por correo. Todavía puedes abrirlo en Crewtavo, en Metrics → Saved.",
  "Email it to me again": "Enviármelo de nuevo",
  "You get this report": "Recibes este informe",
  "{report} is emailed to you.": "{report} se te envía por correo.",
  "Stop these emails": "Dejar de recibir estos correos",

  // SharedGuidePage: the guide itself, and the door of a guide for certain people.
  "This guide isn't available": "Esta guía no está disponible",
  "The link may have changed, or the guide was taken down. Ask whoever sent it for a new link.": "El enlace pudo haber cambiado, o la guía fue retirada. Pida un enlace nuevo a quien se lo envió.",
  "Updated {date}": "Actualizada el {date}",
  "Shared with {email}.": "Compartida con {email}.",
  "Not you?": "¿No es usted?",
  "{company} shared a guide with you": "{company} compartió una guía con usted",
  "If <strong>{email}</strong> is an address this guide was shared with, a 6-digit code is on its way there. It can take a minute, and may land in spam.": "Si <strong>{email}</strong> es una dirección con la que se compartió esta guía, un código de 6 dígitos va en camino. Puede tardar un minuto y caer en el correo no deseado.",
  "It's for certain people. Enter the email address it was sent to, and we'll send a code there to check it's you.": "Esta guía es solo para ciertas personas. Escriba el correo al que se envió y le mandaremos allí un código para comprobar que es usted.",
  "The 6-digit code from the email": "El código de 6 dígitos del correo",
  "Send another code": "Enviar otro código",
  "Use a different address": "Usar otro correo",
  "Your email address": "Su correo",
  "Send me a code": "Enviarme un código",
  // The crew's sign-in says "Revisa tu correo"; someone reading a guide is spoken to with usted.
  "client::Check your email": "Revise su correo",

  // ShowcasePage: photos of the business's work it sends out as proof.
  "Showcase": "Muestra de trabajos",
  "photo::Before": "Antes",
  "Before photo": "Foto de antes",
  "photo::After": "Después",
  "After photo": "Foto de después",
  "More photos": "Más fotos",
  "Another photo of the work": "Otra foto del trabajo",
  "Photo of the work": "Foto del trabajo",
  "This showcase isn't available": "Esta muestra de trabajos no está disponible",
  "It may have been taken down by the business.": "Es posible que la empresa la haya retirado.",
  "Get a quote": "Pedir una cotización",
  "Want work like this at your place?": "¿Quiere un trabajo como este en su propiedad?",

  // UnsubscribePage: a client leaving (or rejoining) the business's marketing email.
  "Email preferences": "Preferencias de correo",
  "This is a test email": "Este es un correo de prueba",
  "In a real campaign, this link unsubscribes the client from marketing email.": "En una campaña real, este enlace cancela la suscripción del cliente a los correos de marketing.",
  "You're unsubscribed": "Suscripción cancelada",
  "You won't get marketing emails or review requests from {company} anymore. You'll still get your quotes, invoices and visit reminders.": "Ya no recibirá correos de marketing ni solicitudes de reseña de {company}. Seguirá recibiendo sus cotizaciones, facturas y recordatorios de visitas.",
  "Subscribe again": "Suscribirse de nuevo",
  "You're subscribed": "Suscripción activada",
  "You'll get occasional email from {company}.": "Recibirá correos ocasionales de {company}.",

  // The disclosure a referral page or email carries, so the friend knows the referrer is rewarded.
  "{referrer} gets a credit from {company} if you become a client.": "{referrer} recibe un crédito de {company} si usted se hace cliente.",
  "The person who sent you this gets a credit from {company} if you become a client.": "La persona que le envió esto recibe un crédito de {company} si usted se hace cliente.",

  // LicensePage: the terms and license of the server itself, for whoever runs or evaluates it. The
  // legal text stays in English; the note only shows when the page is already in Spanish.
  "Crewtavo Terms and License": "Términos y licencia de Crewtavo",
  "The Crewtavo Terms": "Los términos de Crewtavo",
  "The terms the business that runs this server agreed to when it set up Crewtavo.": "Los términos que la empresa que opera este servidor aceptó cuando configuró Crewtavo.",
  "The English text of the terms and the license is the legally binding one.": "El texto en inglés de los términos y de la licencia es el que tiene validez legal.",
};
