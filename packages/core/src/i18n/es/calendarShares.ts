/**
 * Sharing calendars with another business (Settings → Calendars → Shared with other businesses):
 * the office's own section, spoken to with tú. What the other business reads (the invite page, its
 * email and the answers it gets back) is in publicPages.ts, with usted. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // CalendarShares.tsx: the office's section and its dialogs (tú).
  "Shared with other businesses": "Compartido con otras empresas",
  "Share with a business": "Compartir con una empresa",
  "Show a business you work with when you're busy, and see when they are. They don't need Crewtavo: Google, Outlook and Apple calendars all work.": "Muestra a una empresa con la que trabajas cuándo estás ocupado, y ve cuándo lo están ellos. No necesitan Crewtavo: sirven los calendarios de Google, Outlook y Apple.",
  "Sharing calendars with other businesses is off on the demo.": "Compartir calendarios con otras empresas está desactivado en la demo.",
  "When you're busy": "Cuándo estás ocupado",
  "When you're busy, and the work": "Cuándo estás ocupado, y el trabajo",
  "Nothing of yours": "Nada tuyo",
  "Only the times. Never what the work is or who it's for.": "Solo las horas. Nunca qué trabajo es ni para quién.",
  "Each visit's title, as you wrote it, and its town. Never the address, notes or prices.": "El título de cada visita, tal como lo escribiste, y su ciudad. Nunca la dirección, las notas ni los precios.",
  "Only ask to see when they're busy.": "Solo pedir ver cuándo están ocupados.",
  "Sees when you're busy": "Ve cuándo estás ocupado",
  "Sees when you're busy, and the work": "Ve cuándo estás ocupado, y el trabajo",
  "Sees nothing of yours": "No ve nada tuyo",
  "not added yet": "aún no lo agregaron",
  "Their calendar is on your schedule": "Su calendario está en tu agenda",
  "Waiting for theirs, until {date}": "Esperando el suyo, hasta el {date}",
  "Their invite ran out": "Su invitación venció",
  "Copy calendar link": "Copiar enlace del calendario",
  "Email the invite": "Enviar por correo",
  "Email the invite again": "Volver a enviar la invitación",
  "Show: {what}": "Mostrar: {what}",
  "Stop sharing": "Dejar de compartir",
  "Stop sharing with {name}?": "¿Dejar de compartir con {name}?",
  "Stopped sharing with {name}": "Ya no compartes con {name}",
  "Your calendar link stops working for them, and their calendar comes off your schedule.": "Tu enlace del calendario deja de funcionarles, y su calendario sale de tu agenda.",
  "Your calendar link and their invite stop working.": "Tu enlace del calendario y su invitación dejan de funcionar.",
  "Enter who it's for.": "Escribe para quién es.",
  "What they see of yours": "Qué ven de lo tuyo",
  "Whose schedule": "De quién es la agenda",
  "The whole schedule": "Toda la agenda",
  "Ask to see when they're busy": "Pedir ver cuándo están ocupados",
  "Their invite has a place for their calendar's link. Only when they're busy shows on your schedule.": "Su invitación tiene un lugar para el enlace de su calendario. En tu agenda solo se ve cuándo están ocupados.",
  "Their email": "Su correo",
  "The invite goes from your company's email. Leave it empty to copy the link and send it yourself.": "La invitación sale del correo de tu empresa. Déjalo vacío para copiar el enlace y enviarlo tú.",
  "Share and email": "Compartir y enviar",
  "Shared with {name}": "Compartido con {name}",
  "The invite is on its way to {email}. You can copy its link too.": "La invitación va en camino a {email}. También puedes copiar su enlace.",
  "Send them this invite link. It shows them your calendar to add, and where to send theirs.": "Envíales este enlace de invitación. Les muestra tu calendario para agregarlo, y dónde enviar el suyo.",
  "The email didn't go. Copy the invite link and send it yourself.": "El correo no salió. Copia el enlace de invitación y envíalo tú.",
  "Invite link": "Enlace de invitación",
  "Invite sent to {email}": "Invitación enviada a {email}",
  "Enter their email address.": "Escribe su correo electrónico.",
  "Sending it again opens the invite for another 30 days.": "Enviarla de nuevo abre la invitación por otros 30 días.",
  "Share your schedule, ask for theirs, or both.": "Comparte tu agenda, pide la suya, o ambas cosas.",
  "That crew isn't here any more.": "Esa cuadrilla ya no está.",
  "That share isn't here any more.": "Ya no se comparte con esa empresa.",

  // CalendarPanels.tsx: a calendar a business sent from your invite.
  "This business shared only when they're busy, so their calendar's details stay off.": "Esta empresa compartió solo cuándo está ocupada, así que los detalles de su calendario siguen ocultos.",
} satisfies Catalog;
