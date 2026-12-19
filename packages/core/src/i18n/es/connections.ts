/**
 * Connected businesses (apps/web/src/features/connections, the Their own Crewtavo card on a sub's
 * page, and what each side may let the other do in packages/core/src/connections.ts): one Crewtavo
 * working with another's. Office screens, so tú; the other business is "ellos" ("Se les avisa").
 * Their name, their web address and what they send stay as they are. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // ---------------------------------------------------------------------------------------------
  // The list (ConnectionsPage.tsx): inviting a business, entering their code
  // ---------------------------------------------------------------------------------------------
  "Connected businesses": "Negocios conectados",
  "Work with businesses that run their own Crewtavo: pass clients on, message each other, see when they're busy and offer them work. Each business keeps its own records. <link>How it works</link>": "Trabaja con negocios que tienen su propio Crewtavo: pasarse clientes, enviarse mensajes, ver cuándo están ocupados y ofrecerles trabajo. Cada negocio lleva sus propios registros. <link>Cómo funciona</link>",
  "Enter a code": "Ingresar un código",
  "Invite a business": "Invitar a un negocio",
  "No connected businesses yet": "Aún no hay negocios conectados",
  "Invite a business you work with, or enter the code one sent you.": "Invita a un negocio con el que trabajas, o ingresa el código que uno te envió.",
  "An owner or admin can connect a business you work with.": "Un dueño o administrador puede conectar un negocio con el que trabajas.",
  "Waiting for you to approve": "Esperando tu aprobación",
  "Invite taken back": "Invitación retirada",
  "Invite code": "Código",
  "Not used yet. It works once, until {date}.": "Sin usar aún. Funciona una vez, hasta el {date}.",
  "Take back this invite?": "¿Retirar esta invitación?",
  "invite::Take back": "Retirar",
  "The code stops working at once.": "El código deja de funcionar de inmediato.",
  "Used your invite code. Approve it to connect.": "Usaron tu código de invitación. Apruébalo para quedar conectados.",
  "Waiting for them to approve your connection.": "Esperando a que aprueben tu conexión.",
  "They ended the connection.": "Terminaron la conexión.",
  "You ended the connection.": "Terminaste la conexión.",
  "{count} things waiting for you": { one: "{count} cosa espera tu respuesta", other: "{count} cosas esperan tu respuesta" },
  "They already let you do this with them.": "Ya te dejan hacer esto con ellos.",
  "Send them this code": "Envíales este código",
  "Send it however you like: an email, a text. Someone there who runs their Crewtavo enters it under Connected businesses. It works once, for 7 days, and you'll approve them before anything is shared.": "Envíalo como quieras: por correo, por texto. Alguien de allá que maneja su Crewtavo lo ingresa en Negocios conectados. Funciona una vez, por 7 días, y tú los apruebas antes de que se comparta nada.",
  "Anyone with the code can ask to connect, so send it only to them. You'll see their name and web address before you approve.": "Cualquiera que tenga el código puede pedir conectarse, así que envíalo solo a ellos. Verás su nombre y su dirección web antes de aprobar.",
  "They need their own Crewtavo. You choose what they can do here; they choose what you can do there.": "Necesitan su propio Crewtavo. Tú eliges lo que pueden hacer aquí; ellos eligen lo que puedes hacer allá.",
  "Only you see this, until they connect.": "Solo tú ves esto, hasta que se conecten.",
  "Birch Lawn Care": "Jardinería El Abedul",
  "Make code": "Crear código",
  "Asked to connect": "Pediste conectarte",
  "Connect to {name}?": "¿Conectarte con {name}?",
  "Paste the code a business sent you. You'll see who it's from before anything is shared.": "Pega el código que te envió un negocio. Verás de quién es antes de que se comparta nada.",
  "Their name is what they call themselves. Check the web address is theirs before you connect.": "Su nombre es el que ellos mismos se dan. Revisa que la dirección web sea suya antes de conectarte.",
  "They'd let you {list}.": "Te dejarían {list}.",

  // ---------------------------------------------------------------------------------------------
  // One connection (ConnectionPage.tsx): approving it, ending it, what each side may do
  // ---------------------------------------------------------------------------------------------
  "Waiting for you": "Esperando tu respuesta",
  "Waiting for them": "Esperando su respuesta",
  "Invited": "Invitado",
  "Connection ended": "Conexión terminada",
  "That connection isn't here.": "Esa conexión no está aquí.",
  "Turn down {name}?": "¿Rechazar a {name}?",
  "End your connection with {name}?": "¿Terminar tu conexión con {name}?",
  "They won't be connected, and their code can't be used again. They're told.": "No quedarán conectados, y su código no se podrá volver a usar. Se les avisa.",
  "Nothing more goes either way, at once: no messages, clients, busy times or work. What's here stays here, and what's there stays there. They're told.": "De inmediato ya no va ni viene nada: ni mensajes, ni clientes, ni horarios ocupados, ni trabajo. Lo que está aquí se queda aquí, y lo que está allá se queda allá. Se les avisa.",
  "Turn down": "Rechazar",
  "End connection": "Terminar conexión",
  "Connected {date}": "Conectados desde el {date}",
  "They used your invite code": "Usaron tu código de invitación",
  "{name} at {host} wants to connect. Approve it only if that's the business you sent the code to.": "{name} en {host} quiere conectarse. Apruébalo solo si es el negocio al que le enviaste el código.",
  "{name} approves the connection in their Crewtavo. You'll be told when they do.": "{name} aprueba la conexión en su Crewtavo. Te avisaremos cuando lo haga.",
  "This connection ended": "Esta conexión terminó",
  "{name} ended it {date}.": "{name} la terminó el {date}.",
  "You ended it {date}.": "La terminaste el {date}.",
  "To work together again, one of you sends the other a new invite code.": "Para volver a trabajar juntos, uno de los dos le envía al otro un código de invitación nuevo.",
  "What they can do here": "Lo que pueden hacer aquí",
  "What you can do there": "Lo que puedes hacer allá",
  "They choose this in their Crewtavo.": "Esto lo eligen en su Crewtavo.",
  "Show when they're busy on your schedule": "Mostrar cuándo están ocupados en tu agenda",
  "As Busy, with the work you've agreed to do for them. Refreshed every 15 minutes.": "Como horas ocupadas, junto con el trabajo que aceptaste hacer para ellos. Se actualiza cada 15 minutos.",
  "Their web address": "Su dirección web",
  "Last heard from": "Último contacto",
  "Problem": "Problema",

  // Messages
  "No messages yet. What you write here goes to the people at {name} who look after connected businesses.": "Aún no hay mensajes. Lo que escribas aquí les llega a las personas de {name} que se encargan de los negocios conectados.",
  "No messages yet.": "Aún no hay mensajes.",

  // Clients passed on, either way
  "Taken on: it's a request now": "Aceptada: ahora es una solicitud",
  "To send {name} a client, open the client and choose Send to a connected business.": "Para enviarle un cliente a {name}, abre el cliente y elige Enviar a un negocio conectado.",
  "No clients passed on yet.": "Aún no se han pasado clientes.",
  "Their note: {note}": "Su nota: {note}",
  "Take on as a request": "Aceptar como solicitud",
  "You sent this": "Lo enviaste tú",
  "They sent this": "Lo enviaron ellos",
  "They took it on": "Lo aceptaron",
  "Taken on": "Aceptada",
  "They turned it down": "Lo rechazaron",

  // Work they offer us as their sub
  "Work offered to you": "Trabajo que te ofrecen",
  "When {name} offers you a job as their sub, it comes here with your pay, to accept or decline.": "Cuando {name} te ofrece un trabajo como su subcontratista, llega aquí con tu pago, para que lo aceptes o lo rechaces.",
  "Accepting…": "Aceptando…",
  "Declining…": "Rechazando…",
  "You marked it done": "Lo marcaste como terminado",
  "Ran out": "Venció",
  "Accepted. It goes to them as soon as their Crewtavo answers.": "Aceptada. Les llega en cuanto su Crewtavo responda.",
  "They've been told it's done": "Se les avisó que el trabajo está terminado",
  "The work: {list}": "El trabajo: {list}",
  "Decline {job}?": "¿Rechazar {job}?",
  "Why, for {name} (optional)": "Motivo, para {name} (opcional)",

  // ---------------------------------------------------------------------------------------------
  // Sending a client to a connected business (SendClientDialog.tsx, and the client page's menu)
  // ---------------------------------------------------------------------------------------------
  "Send to a connected business": "Enviar a un negocio conectado",
  "Sent to {name}": "Enviado a {name}",
  "Send {name} to a connected business": "Enviar a {name} a un negocio conectado",
  "None of your connected businesses takes clients from you yet. They choose that in their own Crewtavo.": "Ninguno de tus negocios conectados acepta clientes tuyos todavía. Eso lo eligen en su propio Crewtavo.",
  "Choose a business": "Elige un negocio",
  "To {name} at {host}.": "A {name} en {host}.",
  "Tree removal in the back yard": "Retiro de un árbol en el patio trasero",
  "Details (optional)": "Detalles (opcional)",
  "Send with their name": "Enviar junto con su nombre",
  "Email: {email}": "Correo: {email}",
  "Email (none on file)": "Correo (no registrado)",
  "Phone: {phone}": "Teléfono: {phone}",
  "Phone (none on file)": "Teléfono (no registrado)",
  "Their first property's address": "La dirección de su primera propiedad",
  "Address (none on file)": "Dirección (no registrada)",
  "{name} agreed to be passed on to this business.": "{name} aceptó que se le refiera a este negocio.",

  // ---------------------------------------------------------------------------------------------
  // What either side may do (connectionsData.ts): pieces that finish "Pueden …", "Puedes …" and
  // "Te dejarían …", joined with "y"
  // ---------------------------------------------------------------------------------------------
  "A business you invited": "Un negocio que invitaste",
  "send you clients": "enviarte clientes",
  "message you": "escribirte",
  "see when you're busy": "ver cuándo estás ocupado",
  "offer you work": "ofrecerte trabajo",
  "send them clients": "enviarles clientes",
  "message them": "escribirles",
  "see when they're busy": "ver cuándo están ocupados",
  "offer them work": "ofrecerles trabajo",
  "They can {list}.": "Pueden {list}.",
  "They can't do anything here yet.": "Aún no pueden hacer nada aquí.",
  "You can {list}.": "Puedes {list}.",
  "You can't do anything there yet.": "Aún no puedes hacer nada allá.",

  // The choices themselves, with what each means (packages/core/src/connections.ts)
  "Send you clients": "Enviarte clientes",
  "They can pass a client on to you. It waits for someone here to take it on or turn it down.": "Pueden pasarte un cliente. Espera a que alguien de aquí lo acepte o lo rechace.",
  "You can send them clients": "Puedes enviarles clientes",
  "See when you're busy": "Ver cuándo estás ocupado",
  "Only the times you have visits: no clients, addresses, crews or what the work is.": "Solo los horarios en que tienes visitas: nada de clientes, direcciones, cuadrillas ni qué trabajo es.",
  "You can see when they're busy": "Puedes ver cuándo están ocupados",
  "Offer you work as their sub": "Ofrecerte trabajo como su subcontratista",
  "Their job offers to you come here to accept or decline, with your pay on each.": "Sus ofertas de trabajo llegan aquí para que las aceptes o rechaces, con tu pago en cada una.",
  "You can offer them work as your sub": "Puedes ofrecerles trabajo como tu subcontratista",
  "Message you": "Escribirte",
  "Plain text messages to the people here who look after connected businesses.": "Mensajes de solo texto para las personas de aquí que se encargan de los negocios conectados.",
  "You can message them": "Puedes escribirles",

  // ---------------------------------------------------------------------------------------------
  // On a sub's page (features/subs/SubConnectionCard.tsx): their own Crewtavo, linked
  // ---------------------------------------------------------------------------------------------
  "Their offers go to their Crewtavo too": "Las ofertas que les hagas también llegan a su Crewtavo",
  "Unlinked": "Desvinculado",
  "Their own Crewtavo": "Su propio Crewtavo",
  "Not linked": "Sin vincular",
  "doesn't take work offers": "no acepta ofertas de trabajo",
  "Offers to {name} also go to {business}'s Crewtavo, to answer there. Their address goes only once they've accepted.": "Las ofertas para {name} también llegan al Crewtavo de {business}, para que las respondan allá. La dirección solo se envía una vez que aceptan.",
  "If {name} runs their own Crewtavo and you're connected, link it here and your offers reach their office too.": "Si {name} tiene su propio Crewtavo y están conectados, vincúlalo aquí y tus ofertas también llegarán a su oficina.",
  "Send {name}'s offers to {business}?": "¿Enviar las ofertas de {name} a {business}?",
  "Their open offers and the work they've agreed go to {business} ({host}) now, with the job's address for work they've agreed. Link it only if that's {name}'s own business.": "Sus ofertas abiertas y el trabajo que ya aceptaron llegan ahora a {business} ({host}), con la dirección del trabajo que aceptaron. Vincúlalo solo si ese es el propio negocio de {name}.",
  "Link it": "Vincularlo",

  // ---------------------------------------------------------------------------------------------
  // Checking it's really them (features/connections/ConnectionPage.tsx)
  // ---------------------------------------------------------------------------------------------
  "Check code": "Código de verificación",
  "Ask {name} to read you the check code their Crewtavo shows. If it isn't this one, turn this down.": "Pídele a {name} que te lea el código de verificación que muestra su Crewtavo. Si no es este, recházalo.",
  "{name} may ask you for this check code before they approve. Theirs shows the same one.": "Puede que {name} te pida este código de verificación antes de aprobar. El suyo muestra el mismo.",
  "Same email as your client {client}. Taking it on adds the request to them, without adding the address they sent.": "Mismo correo que tu cliente {client}. Al aceptarlo, la solicitud se agrega a ese cliente, sin agregar la dirección que enviaron.",
  "Open {client}": "Abrir {client}",
} satisfies Catalog;
