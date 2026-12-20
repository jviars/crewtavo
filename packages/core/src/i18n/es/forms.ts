/**
 * The machinery of the forms a business puts on its website (core/forms.ts, core/websiteForms.ts,
 * core/website.ts) and the office's Website page: the validation the office meets editing a form
 * (tú), the lines it pastes into its site, and the emails the office is sent for each message.
 * The errors a visitor meets on the public form itself are in errors.ts, with usted; where one is
 * also built with t() here, this line matches it.
 */
import type { Catalog } from "../index";

export default {
  // core/forms.ts: what a form or checklist is told when it can't be saved.
  "Name the form.": "Ponle un nombre al formulario.",
  "Another form already uses that link.": "Otro formulario ya usa ese enlace.",
  "Not a ZIP or postal code: {codes}": "No es un código postal: {codes}",
  "A form can have at most 30 questions.": "Un formulario puede tener máximo 30 preguntas.",
  "Question types are: {types}.": "Los tipos de pregunta son: {types}.",
  "Every question needs a label.": "Cada pregunta necesita un texto.",
  "Choice questions need options.": "Las preguntas de opciones necesitan opciones.",
  "Name the checklist.": "Ponle un nombre a la lista de verificación.",
  "Add at least one item.": "Agrega al menos un elemento.",
  "A checklist can have at most {count} items.": "Una lista de verificación puede tener máximo {count} elementos.",
  "Item types are: {types}.": "Los tipos de elemento son: {types}.",
  "Every item needs a label.": "Cada elemento necesita un texto.",
  "Choice items need at least one option.": "Los elementos de opciones necesitan al menos una opción.",

  // core/websiteForms.ts: the size errors, as errors.ts says them to the visitor.
  "Part of the message is too long. Shorten it and try again.": "Una parte del mensaje es demasiado larga. Acórtela e intente de nuevo.",
  "That's too much to send in one message.": "Es demasiado para enviar en un solo mensaje.",
  "That email address doesn't look right. Check it and try again.": "Ese correo no parece correcto. Revíselo e intente de nuevo.",

  // The office email for each message (tú; Requests is the screen's own name).
  "Promo code {code}, ready to apply on the quote.": "Código promocional {code}, listo para aplicar en la cotización.",
  "Promo code {code} wasn't applied: {problem}": "El código promocional {code} no se aplicó: {problem}",
  "New message from {who}": "Nuevo mensaje de {who}",
  "New message from your website's {formName}.": "Nuevo mensaje del formulario {formName} de tu sitio web.",
  "It's in Requests in Crewtavo.": "Está en Crewtavo, en Solicitudes.",

  // What the office pastes into its website, and where each line goes.
  "Anywhere on each page that has the form": "En cualquier parte de cada página que tenga el formulario",
  "Inside the form, above its Send button": "Dentro del formulario, arriba de su botón de envío",
  "<!-- Checks that a person is sending it. Leave it on the page. -->": "<!-- Comprueba que lo envía una persona. Deja esta línea en la página. -->",
  "  <!-- Cloudflare's check that a person is sending it. -->": "  <!-- Verificación de Cloudflare de que lo envía una persona. -->",

  // core/website.ts: the editors' own names, as they call themselves.
  "Sveltia CMS": "Sveltia CMS",
  "Decap CMS": "Decap CMS",

  // WebsitePage: the editor inside Crewtavo (tú).
  "Edit your website here": "Edita tu sitio web aquí",
  "Install Sveltia CMS": "Instalar Sveltia CMS",
  "If your website has Sveltia CMS, install it from Apps and add your website's address. Its editor then opens right here.": "Si tu sitio web tiene Sveltia CMS, instálalo desde Aplicaciones y agrega la dirección de tu sitio. Su editor entonces se abre aquí mismo.",
  "Ask an owner or admin to install Sveltia CMS from Apps. Your website's editor then opens right here.": "Pídele a un dueño o administrador que instale Sveltia CMS desde Aplicaciones. El editor de tu sitio web entonces se abre aquí mismo.",
  "Website editor": "Editor del sitio web",
  "Reload the editor": "Recargar el editor",
  "Loading {name}": "Cargando {name}",
  "{name} editor": "Editor de {name}",
  "{name} opens in its own tab": "{name} se abre en su propia pestaña",
  "Open {cms}": "Abrir {cms}",
  "Open the editor": "Abrir el editor",
  "Your website doesn't let other sites show it, so its editor can't open inside Crewtavo. <link>See how to change that</link>.": "Tu sitio web no deja que otros sitios lo muestren, así que su editor no puede abrirse dentro de Crewtavo. <link>Mira cómo cambiar eso</link>.",
  "Your website doesn't let other sites show it, so its editor can't open inside Crewtavo.": "Tu sitio web no deja que otros sitios lo muestren, así que su editor no puede abrirse dentro de Crewtavo.",
} satisfies Catalog;
