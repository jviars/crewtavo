/**
 * Someone's own booking link (Settings → Booking link): their section, spoken to with tú, the
 * entry a booking puts on their schedule, and the answers the office gets. What whoever books reads
 * (the page, its emails and the answers it gets back) is in publicPages.ts, with usted. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // BookingLinkSettings.tsx and SettingsPage.tsx (tú).
  "Your own link for anyone to pick a time with you.": "Tu propio enlace para que cualquiera elija un horario contigo.",
  "Booking links are off on the demo.": "Los enlaces de reserva están desactivados en la demo.",
  "Your link": "Tu enlace",
  "Your booking link": "Tu enlace de reserva",
  "Send it to anyone: a client, a supplier, someone new. They pick a time you're free, and it goes on the schedule with you on it.": "Envíalo a quien quieras: un cliente, un proveedor, alguien nuevo. Eligen un horario en que estés libre y queda en la agenda, contigo asignado.",
  "A link anyone can open to pick a time with you: a client, a supplier, someone new. Times you're busy are never offered, and what they book goes on the schedule with you on it.": "Un enlace que cualquiera puede abrir para elegir un horario contigo: un cliente, un proveedor, alguien nuevo. Nunca se ofrecen horarios en que estés ocupado, y lo que reserven queda en la agenda, contigo asignado.",
  "What they book": "Lo que reservan",
  "Meeting": "Reunión",
  "What they see, like “Estimate visit” or “Call with Dana”.": "Lo que ven, como “Visita de estimado” o “Llamada con Dana”.",
  "How long": "Duración",
  "A phone number, a video call link or an address. Shown on the page and in their email.": "Un teléfono, un enlace de videollamada o una dirección. Se muestra en la página y en su correo.",
  "A note for them": "Una nota para ellos",
  "Shown above the times, like what to have ready.": "Se muestra arriba de los horarios, como qué tener listo.",
  "Until": "Hasta",
  "Soonest they can book": "Lo antes que pueden reservar",
  "Any time before": "Sin aviso previo",
  "{count} hours before": { one: "{count} hora antes", other: "{count} horas antes" },
  "{count} days before": { one: "{count} día antes", other: "{count} días antes" },
  "How far ahead": "Hasta cuándo",
  "Free time around each": "Tiempo libre entre citas",
  "Most in a day": "Máximo por día",
  "Pick at least one day.": "Elige al menos un día.",
  "End the day after it starts.": "La hora de fin tiene que ser después de la de inicio.",
  "Times are where your business is ({timezone}). A time you're already busy is never offered: visits you're on, your crew's visits with nobody picked, and calendars that block time.": "Los horarios son los de tu negocio ({timezone}). Nunca se ofrece un horario en que ya estés ocupado: visitas en las que estás, visitas de tu cuadrilla sin nadie elegido y calendarios que bloquean tiempo.",
  "Its address": "Dirección del enlace",
  "Link name": "Nombre",
  "Letters, numbers and dashes. Changing it stops the old link working.": "Letras, números y guiones. Si lo cambias, el enlace anterior deja de funcionar.",
  "Taking bookings": "Acepta reservas",
  "Off: the link says it isn't taking bookings. What's booked stays.": "Apagado: el enlace dice que no acepta reservas. Lo ya reservado se queda.",
  "Save booking link": "Guardar enlace de reserva",
  "Make my booking link": "Crear mi enlace de reserva",
  "Take it down": "Quitarlo",
  "The link stops working. What's already booked stays on your schedule.": "El enlace deja de funcionar. Lo ya reservado sigue en tu agenda.",
  "Take down your booking link?": "¿Quitar tu enlace de reserva?",
  "Anyone who opens it is told it isn't taking bookings. What's already booked stays on your schedule.": "A quien lo abra se le dice que no acepta reservas. Lo ya reservado sigue en tu agenda.",
  "Take down my booking link": "Quitar mi enlace de reserva",
  "Your booking link is taken down": "Quitaste tu enlace de reserva",
  "Nothing booked yet.": "Aún no hay nada reservado.",
  "Email {name}": "Escribir a {name}",
  "Cancel your time with {name}?": "¿Cancelar tu cita con {name}?",
  "It comes off your schedule, and they get an email saying so.": "Sale de tu agenda y les llega un correo avisándoles.",
  "Cancel it": "Cancelarla",
  "Cancelled. They've been told.": "Cancelada. Ya se les avisó.",

  // routes/meetings.ts: the answers the person setting up their link gets (tú).
  "Another link here already has that name. Try another.": "Otro enlace de esta empresa ya tiene ese nombre. Prueba con otro.",
  "Use a time like 09:00.": "Usa una hora como 09:00.",
  "Use 3 to 40 letters, numbers and dashes, starting and ending with a letter or number.": "Usa de 3 a 40 letras, números y guiones, empezando y terminando con una letra o un número.",

  // services/meetings.ts: the entry a booking puts on their schedule, in the business's language.
  "Booked from your booking link by {name}.": "Reservado desde tu enlace de reserva por {name}.",
  "Their note:": "Su nota:",
} satisfies Catalog;
