/**
 * What the server writes to a team member in their language (apps/api, with translator(locale)):
 * the emails, texts and pushes that carry their notifications, and the fixed errors and validation
 * answers a request can get back. The notifications themselves are in notices.ts. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // services/delivery.ts
  "{count} updates from {company}:": "{count} novedades de {company}:",
  "{count} updates from {company}": "{count} novedades de {company}",
  "You get these because of your notification settings. Change them in Crewtavo under Settings → Notifications: {link}": "Te llegan por tu configuración de notificaciones. Cámbiala en Crewtavo en Configuración → Notificaciones: {link}",
  "You get these because of your notification settings. Change them in Crewtavo under Settings → Notifications.": "Te llegan por tu configuración de notificaciones. Cámbiala en Crewtavo en Configuración → Notificaciones.",
  " (+{count} more)": " (+{count} más)",

  // The request's language and its fixed answers (app.ts, lib/http.ts, lib/auth.ts)
  "Sign in to continue.": "Inicia sesión para continuar.",
  "Unauthorized": "No autorizado",
  "That's too large to send.": "Eso es demasiado grande para enviarlo.",
  "Not found.": "No se encontró.",
  "Something this refers to no longer exists. Refresh the page and try again.": "Eso se refiere a algo que ya no existe. Volver a cargar la página puede ayudar.",


  // routes/calendar.ts: the private feed a person's own calendar subscribes to.
  "{company} schedule": "Agenda de {company}",
  "{company}: my visits": "{company}: mis visitas",
  "Crew: {crew}": "Cuadrilla: {crew}",
  "Open in Crewtavo: {link}": "Abrir en Crewtavo: {link}",
  "{company} visits": "Visitas de {company}",
  "Visits from Crewtavo, kept up to date as the schedule changes. Changes made here aren't copied back.": "Visitas de Crewtavo, mantenidas al día cuando cambia la agenda. Los cambios hechos aquí no se copian a Crewtavo.",

  // The fixed words in an email's own frame (lib/email.ts): its buttons and unsubscribe link.
  "Add a tip": "Agregar una propina",
  "Manage autopay": "Administrar el pago automático",
  "View online": "Ver en línea",
  "Request a quote": "Solicitar una cotización",
  "Leave a review": "Dejar una reseña",
  "Open the request": "Abrir la solicitud",
  "Open the application": "Abrir la solicitud de empleo",
  "Unsubscribe": "Cancelar la suscripción",
  "Open the guide": "Abrir la guía",
  "Request work": "Solicitar un servicio",
  "Your referral link": "Su enlace de referido",
  "Confirm autopay": "Confirmar el pago automático",
  "Save your card": "Guardar su tarjeta",

  // Validation (lib/http.ts friendlyIssue): the wording avoids gendered adjectives for the field's name, and
  // both tú and usted, since the booking form and the Client Hub get these as well as the team.
  "Something in the form isn't right. Check it and try again.": "Algo en el formulario no está bien.",
  "Enter a valid email address.": "El correo electrónico no es válido.",
  "{field} is required.": "Falta el campo “{field}”.",
  "{field} is too short.": "El texto de “{field}” es demasiado corto.",
  "{field} is too long.": "El texto de “{field}” es demasiado largo.",
  "{field} is too low.": "El valor de “{field}” es demasiado bajo.",
  "{field} is too high.": "El valor de “{field}” es demasiado alto.",
  "{field} doesn't look right.": "El valor de “{field}” no parece correcto.",
  "Check the {field} and try again.": "El valor de “{field}” no es válido.",

  // The zod fields friendlyIssue knows (lib/http.ts FIELD_NAMES)
  "validation::client": "cliente",
  "validation::property": "propiedad",
  "validation::job": "trabajo",
  "validation::quote": "cotización",
  "validation::request": "solicitud",
  "validation::visit": "visita",
  "validation::recipient": "destinatario",
  "validation::message": "mensaje",
  "validation::due date": "fecha de vencimiento",
  "validation::start time": "hora de inicio",
  "validation::end time": "hora de fin",
  "validation::date": "fecha",
  "validation::name": "nombre",
  "validation::street address": "dirección",
  "validation::ZIP or postal code": "código postal",
  "validation::key": "clave",
  "validation::amount": "monto",
  "validation::Configuration ID": "ID de configuración",
  // What clients' forms send (the booking form, a referral, the Client Hub's requests, tips and promo codes)
  "validation::phone": "teléfono",
  "validation::title": "título",
  "validation::details": "detalles",
  "validation::reason": "motivo",
  "validation::tip": "propina",
  "validation::code": "código",
  "validation::city": "ciudad",
  "validation::email": "correo electrónico",
  "validation::promo code": "código promocional",
  "validation::services": "servicios",
  "validation::address": "dirección",
  "validation::language": "idioma",
  "validation::payment method": "método de pago",
} satisfies Catalog;
