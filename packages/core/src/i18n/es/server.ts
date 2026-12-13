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
  "You get these because of your notification settings. Change them in Crewtavo under Settings → Profile: {link}": "Te llegan por tu configuración de notificaciones. Cámbiala en Crewtavo en Configuración → Perfil: {link}",
  "You get these because of your notification settings. Change them in Crewtavo under Settings → Profile.": "Te llegan por tu configuración de notificaciones. Cámbiala en Crewtavo en Configuración → Perfil.",
  " (+{count} more)": " (+{count} más)",

  // The request's language and its fixed answers (app.ts, lib/http.ts, lib/auth.ts)
  "Sign in to continue.": "Inicia sesión para continuar.",
  "Unauthorized": "No autorizado",
  "That's too large to send.": "Eso es demasiado grande para enviarlo.",
  "Not found.": "No se encontró.",
  "Something this refers to no longer exists. Refresh the page and try again.": "Eso tiene que ver con algo que ya no existe. Vuelve a cargar la página e intenta de nuevo.",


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

  // Validation (lib/http.ts friendlyIssue): the wording avoids gendered adjectives for the field's name.
  "Something in the form isn't right. Check it and try again.": "Algo en el formulario no está bien. Revísalo e intenta de nuevo.",
  "Enter a valid email address.": "Escribe un correo electrónico válido.",
  "{field} is required.": "Falta el campo “{field}”.",
  "{field} is too short.": "El texto de “{field}” es demasiado corto.",
  "{field} is too long.": "El texto de “{field}” es demasiado largo.",
  "{field} is too low.": "El valor de “{field}” es demasiado bajo.",
  "{field} is too high.": "El valor de “{field}” es demasiado alto.",
  "{field} doesn't look right.": "Revisa “{field}” e intenta de nuevo.",
  "Check the {field} and try again.": "Revisa “{field}” e intenta de nuevo.",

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
} satisfies Catalog;
