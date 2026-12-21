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
  // speaks with its team). Metrics and Saved are the app's own screens, so they're named as the menu
  // and the tab show them in Spanish: Métricas → Guardado.
  "Report emails": "Correos de informes",
  "You won't get this report anymore": "Ya no recibirás este informe",
  "{report} won't be emailed to you. You can still open it in Crewtavo, in Metrics → Saved.": "{report} ya no se te enviará por correo. Todavía puedes abrirlo en Crewtavo, en Métricas → Guardado.",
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

  // CalendarInvitePage.tsx: a business another one shared its schedule with (usted, as a client is). The calendar
  // apps' own menus (Integrate calendar, Publish a calendar, Public Calendar) stay as the apps show them.
  "Shared calendar": "Calendario compartido",
  "Their schedule": "Su agenda",
  "{company} shares their schedule with you": "{company} comparte su agenda con usted",
  "{company} shares when they're busy with you": "{company} comparte con usted cuándo está ocupada",
  "When they're busy, with each job's title and its town.": "Cuándo está ocupada, con el título y la ciudad de cada trabajo.",
  "Only when they're busy, never what the work is.": "Solo cuándo está ocupada, nunca qué trabajo es.",
  "Add it to your calendar and it keeps up to date on its own.": "Agréguelo a su calendario y se mantendrá al día solo.",
  "Calendar from {company}": "Calendario de {company}",
  "Use Crewtavo? Open Settings, then Calendars, choose Any calendar link and paste it. Calendar apps check for changes on their own schedule, from about an hour to a day.": "¿Usa Crewtavo? Abra Configuración, luego Calendarios, elija Cualquier enlace de calendario y péguelo. Las aplicaciones de calendario buscan cambios a su propio ritmo, de una hora a un día.",
  "{company} would like to see when you're busy": "A {company} le gustaría ver cuándo está ocupado",
  "So you can plan around each other.": "Para que puedan organizarse entre ustedes.",
  "Your calendar is on {company}'s schedule": "Su calendario está en la agenda de {company}",
  "They see only when you're busy, and it updates on its own every 15 minutes. To stop sharing, make a new secret link in your calendar app, or ask {company} to remove it.": "Solo ven cuándo está ocupado, y se actualiza solo cada 15 minutos. Para dejar de compartir, cree un nuevo enlace secreto en su aplicación de calendario, o pida a {company} que lo quite.",
  "Show {company} when you're busy": "Muestre a {company} cuándo está ocupado",
  "Paste your calendar's private link. They'll see only when you're busy, never what's on your calendar. Any calendar app works.": "Pegue el enlace privado de su calendario. Verán solo cuándo está ocupado, nunca lo que hay en su calendario. Sirve cualquier aplicación de calendario.",
  "Your calendar's link": "El enlace de su calendario",
  "Paste your calendar's link.": "Pegue el enlace de su calendario.",
  "https://… or webcal://…": "https://… o webcal://…",
  "Where to find your calendar's link": "Dónde encontrar el enlace de su calendario",
  "On a computer, open Settings, click the calendar, and under Integrate calendar copy the Secret address in iCal format.": "En una computadora, abra Settings, haga clic en el calendario y, en Integrate calendar, copie la Secret address in iCal format.",
  "In Outlook on the web, open Settings, Calendar, Shared calendars. Under Publish a calendar, pick the calendar and Can view when I'm busy, publish it and copy the ICS link.": "En Outlook en la web, abra Settings, Calendar, Shared calendars. En Publish a calendar, elija el calendario y Can view when I'm busy, publíquelo y copie el enlace ICS.",
  "On iPhone, open Calendar, tap Calendars, tap ⓘ next to the calendar, turn on Public Calendar and copy its link.": "En el iPhone, abra Calendario, toque Calendarios, toque ⓘ junto al calendario, active Calendario público y copie su enlace.",
  "Open Settings, Calendars, choose Share with a business, then copy its calendar link.": "Abra Configuración, Calendarios, elija Compartir con una empresa y luego copie su enlace del calendario.",
  "Share my calendar": "Compartir mi calendario",
  "You can share it until {date}.": "Puede compartirlo hasta el {date}.",
  "This invite has run out": "Esta invitación venció",
  "Ask {company} for a new one to share your calendar.": "Pida a {company} una nueva para compartir su calendario.",
  "This invite isn't here any more. Ask the business that sent it for a new one.": "Esta invitación ya no existe. Pida una nueva a la empresa que la envió.",
  "Your calendar is already on {company}'s schedule. To send a different one, ask them for a new invite.": "Su calendario ya está en la agenda de {company}. Para enviar otro, pídales una nueva invitación.",
  "This invite doesn't ask for your calendar.": "Esta invitación no pide su calendario.",
  "This invite has run out. Ask {company} for a new one.": "Esta invitación venció. Pida una nueva a {company}.",
  "That's {company}'s own calendar link. Paste the link to your calendar instead.": "Ese es el enlace del calendario de {company}. Pegue en su lugar el enlace de su propio calendario.",

  // services/calendarShares.ts: the invite's email to that business (usted).
  "{company} shared their schedule with you": "{company} compartió su agenda con usted",
  "{company} shares when they're busy with you, so you can plan around each other. It shows only when they're busy, never what the work is.": "{company} comparte con usted cuándo está ocupada, para que puedan organizarse entre ustedes. Muestra solo cuándo está ocupada, nunca qué trabajo es.",
  "{company} shares their schedule with you, so you can plan around each other: when they're busy, with each job's title and its town.": "{company} comparte su agenda con usted, para que puedan organizarse entre ustedes: cuándo está ocupada, con el título y la ciudad de cada trabajo.",
  "{company} would like to see when you're busy, so you can plan around each other.": "A {company} le gustaría ver cuándo está ocupado, para que puedan organizarse entre ustedes.",
  "They'd like to see when you're busy too. You can share your calendar from the same page.": "También les gustaría ver cuándo está ocupado. Puede compartir su calendario desde la misma página.",
  "You can share your calendar until {date}. They'll see only when you're busy, never what's on your calendar.": "Puede compartir su calendario hasta el {date}. Verán solo cuándo está ocupado, nunca lo que hay en su calendario.",
  "Open the invite": "Abrir la invitación",
  // MeetPages.tsx and routes/meetings.ts: someone's booking link and the page of a time booked from it (usted).
  "Book a time with {name}": "Reserve un horario con {name}",
  "{title} with {name}": "{title} con {name}",
  "client::Your details": "Sus datos",
  "client::Enter your name.": "Escriba su nombre.",
  "Enter your email.": "Escriba su correo electrónico.",
  "Anything {name} should know?": "¿Algo que {name} deba saber?",
  "Book {when}": "Reservar {when}",
  "Times are in {timezone}.": "Los horarios están en {timezone}.",
  "We couldn't show the open times just now. Try again in a moment.": "No pudimos mostrar los horarios disponibles en este momento. Inténtelo de nuevo en un momento.",
  "There's no time open right now. Try again another day.": "No hay horarios disponibles por ahora. Inténtelo otro día.",
  "Pick a time first.": "Primero elija un horario.",
  "We've emailed you the details, with a link to cancel if you need to.": "Le enviamos los detalles por correo, con un enlace para cancelar si lo necesita.",
  "{name} will see you then.": "{name} tiene ese horario apartado para usted.",
  "With": "Con",
  "Open your booking": "Abrir su reserva",
  "You cancelled this time.": "Usted canceló esta cita.",
  "{company} cancelled this time.": "{company} canceló esta cita.",
  "Cancel this time": "Cancelar esta cita",
  "Cancel your time with {name}? They'll be told.": "¿Cancelar su cita con {name}? Se le avisará.",
  "Yes, cancel it": "Sí, cancelarla",
  "This booking link isn't taking bookings.": "Este enlace no está aceptando reservas.",
  "This booking isn't here any more.": "Esta reserva ya no existe.",
  "That time was just taken. Pick another.": "Alguien acaba de reservar ese horario. Elija otro.",
  "You already have times booked from this link. To book another, cancel one from its email first.": "Ya tiene citas reservadas con este enlace. Para reservar otra, primero cancele una desde su correo.",
  "This time has passed, so it can't be cancelled here.": "Esta cita ya pasó, así que no se puede cancelar aquí.",
  // services/meetings.ts: the emails and calendar file whoever booked gets (usted).
  "Booked: {title} with {name}, {when}": "Reservado: {title} con {name}, {when}",
  "Cancelled: {title} with {name}": "Cancelado: {title} con {name}",
  "New time: {title} with {name}, {when}": "Nuevo horario: {title} con {name}, {when}",
  "Your time with {name} at {company} is booked for {when}": "Su cita con {name} de {company} quedó reservada para {when}",
  "{company} cancelled your time with {name} on {when}": "{company} canceló su cita con {name} del {when}",
  "{company} moved your time with {name} to {when}": "{company} cambió su cita con {name} a {when}",
  "Where: {place}": "Dónde: {place}",
  "To cancel, open your booking:": "Para cancelar, abra su reserva:",
  "To cancel: {link}": "Para cancelar: {link}",

  // apps/api/src/services/assistantWebsiteRender.ts: what Tavo's websites say to their visitors in
  // the slots Crewtavo fills from the business's records (reviews) and in the careers form the
  // business can offer. Visitors and applicants, so usted. The empty slots the team reads in the
  // preview are tavo.ts.
  "{count} Google reviews": "{count} reseñas de Google",
  "Read the reviews on Google": "Lea las reseñas en Google",
  "City and state": "Ciudad y estado",
  "When can you start?": "¿Cuándo puede empezar?",
  "Full-time": "Tiempo completo",
  "Part-time": "Medio tiempo",
  "Seasonal": "Por temporada",
  "Years of experience": "Años de experiencia",
  "Valid driver's license?": "¿Licencia de manejar vigente?",
  "Tell us about yourself": "Cuéntenos sobre usted",
  "How did you hear about the job?": "¿Cómo supo del trabajo?",
};
