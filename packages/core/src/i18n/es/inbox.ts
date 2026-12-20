/**
 * The office's Messages screen (apps/web/src/features/messages): the conversations with clients,
 * the thread and its composer, the unknown numbers and attaching one to a client, and marking a
 * conversation done. Written to the office, so with tú. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // The list (MessagesPage.tsx)
  "From clients": "De clientes",
  "Texts": "Textos",
  "Email and texting aren't turned on yet. You can still add notes.{hint}": "Todavía no están activados el correo ni los textos. Aun así puedes agregar notas.{hint}",
  "Conversations": "Conversaciones",
  "Search conversations": "Buscar conversaciones",
  "Filter messages": "Filtrar mensajes",
  "No conversations match": "Ninguna conversación coincide",
  "No messages yet": "Todavía no hay mensajes",
  "Waiting on a reply: the latest message is the client's": "Esperando respuesta: el último mensaje es del cliente",
  "Mark {name}'s conversation done": "Marcar la conversación de {name} como terminada",
  "Done: no reply needed": "Listo: no hace falta responder",
  "Note: ": "Nota: ",
  "You: ": "Tú: ",

  // The thread (MessagesPage.tsx, Thread and Composer)
  "Conversation": "Conversación",
  "Pick a conversation": "Elige una conversación",
  "{kind} from {from} to {to}": "{kind} de {from} a {to}",
  "{kind} from {from}": "{kind} de {from}",
  "{kind} to {to}": "{kind} a {to}",
  "Loading conversation": "Cargando la conversación",
  "This client no longer exists. They may have been deleted.": "Este cliente ya no existe. Puede que lo hayan eliminado.",
  "Back to conversations": "Volver a las conversaciones",
  "No phone or email on file": "No hay teléfono ni correo registrados",
  "The client's last message needs no reply": "El último mensaje del cliente no necesita respuesta",
  "Call {name}": "Llamar a {name}",
  "Internal note": "Nota interna",
  "Not delivered": "No se entregó",
  "Didn't reach {who}": "No llegó a {who}",
  "Email sent": "Correo enviado",
  "Text sent": "Texto enviado",
  "No email address on file for this client.": "Este cliente no tiene correo registrado.",
  "Email isn't turned on yet.": "El correo todavía no está activado.",
  "No phone number on file for this client.": "Este cliente no tiene teléfono registrado.",
  "Texting isn't turned on yet.": "Los textos todavía no están activados.",
  "Send as": "Enviar como",
  "Internal note (the client won't see it)": "Nota interna (el cliente no la verá)",
  "Message {name}…": "Escribe a {name}…",
  "Send (⌘/Ctrl + Enter)": "Enviar (⌘/Ctrl + Enter)",
  "{chars} characters · sends as {texts}": "{chars} caracteres · se envía como {texts}",

  // Unknown numbers (UnknownNumbers.tsx, unknownTexts.ts)
  "Unknown numbers": "Números desconocidos",
  "Not attached to a client yet": "Todavía no está asociado a un cliente",
  "Texts deleted": "Mensajes eliminados",
  "Loading texts": "Cargando los mensajes",
  "No texts from this number": "No hay mensajes de este número",
  "They may have been added to a client or deleted.": "Puede que se hayan agregado a un cliente o eliminado.",
  "Delete these texts": "Eliminar estos mensajes",
  "Delete the texts from {number}?": "¿Eliminar los mensajes de {number}?",
  "They're removed for good. If the number texts again, it shows up here again.": "Se eliminan para siempre. Si el número vuelve a escribir, volverá a aparecer aquí.",
  "Not one of your clients' numbers": "No es el número de ninguno de tus clientes",
  "Add to a client": "Agregar a un cliente",
  "Add this number to a client to reply and keep the conversation with their other messages.": "Agrega este número a un cliente para responder y seguir la conversación con sus otros mensajes.",
  "Added to {name}": "Agregado a {name}",
  "Add {number} to a client": "Agregar {number} a un cliente",
  "Its {count} texts move onto the client's timeline, and new ones go there from now on.": {
    one: "Su mensaje pasa al historial del cliente, y los nuevos mensajes van ahí desde ahora.",
    other: "Sus {count} mensajes pasan al historial del cliente, y los nuevos mensajes van ahí desde ahora.",
  },
  "It's {name}'s own phone": "Es el teléfono propio de {name}",
  "Replaces the number on file, {number}.": "Reemplaza el número registrado, {number}.",
  "It's someone else on their account": "Es otra persona de la cuenta del cliente",
  "Added as a contact. Tick them for reminders on the client's page if they should get them.": "Se agrega como contacto. Márcalo para que reciba recordatorios en la página del cliente, si debe recibirlos.",
  "Contact's name": "Nombre del contacto",
  "Add the contact's name.": "Agrega el nombre del contacto.",
  "Spouse, property manager…": "Cónyuge, administrador de la propiedad…",
  "Add to client": "Agregar al cliente",

  // Marking a conversation done (done.ts)
  "{name}'s conversation is done": "La conversación de {name} está terminada",
  "Couldn't mark it done. Try again.": "No se pudo marcar como terminada. Intenta de nuevo.",
} satisfies Catalog;
