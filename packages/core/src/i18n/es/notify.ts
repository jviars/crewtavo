/**
 * The words email and texts sending gives back (apps/api/src/lib/notify.ts), in the language of whoever reads them:
 * the reason an email or text didn't go, which shows in the person's own screen and, inside a warning that email or
 * texts stopped going out (notices.ts), in each owner's and admin's. A reason is written in English where it
 * happens and read in Spanish where it's shown. The warning's own words are notices.ts. GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // The company's email, and a person with no address
  "The company's email was connected by someone who isn't an owner, so links into owners' and admins' accounts don't go through it. An owner can connect it again in Settings → Email.":
    "El correo de la empresa lo conectó alguien que no es dueño, así que los enlaces para entrar a las cuentas de dueños y administradores no salen por él. Un dueño puede volver a conectarlo en Configuración → Correo.",
  "They have no email address. Text them instead.": "No tienen dirección de correo. Mándales un texto.",

  // Resend
  "Couldn't reach Resend. Try again.": "No se pudo conectar con Resend. Intenta de nuevo.",
  "This Resend account has no verified domain yet, so it only sends tests to its owner. Add your domain under Domains in Resend, wait until it shows Verified, and send from an address on it.":
    "Esta cuenta de Resend aún no tiene un dominio verificado, así que solo envía pruebas a su dueño. Agrega tu dominio en Domains en Resend, espera a que diga Verified y envía desde una dirección de ese dominio.",
  "Resend has suspended this API key. Check the Resend account, or ask Resend's support why.": "Resend suspendió esta clave de API. Revisa la cuenta de Resend, o pregunta por qué al soporte de Resend.",
  "Resend didn't accept this API key. It may have been deleted, or only part of it was copied. Create a new one under API keys in Resend and paste the whole key (it starts with re_).":
    "Resend no aceptó esta clave de API. Puede que la hayan eliminado, o que solo se haya copiado una parte. Crea una nueva en API keys en Resend y pega la clave completa (empieza con re_).",
  "This Resend account has reached its daily sending limit (100 emails on the free plan). Sending starts again after midnight UTC, or upgrade the Resend plan to send more.":
    "Esta cuenta de Resend llegó a su límite diario de envíos (100 correos en el plan gratis). Los envíos se reanudan después de la medianoche UTC, o mejora el plan de Resend para enviar más.",
  "This Resend account has reached its monthly sending limit (3,000 emails on the free plan). Upgrade the Resend plan to keep sending this month.":
    "Esta cuenta de Resend llegó a su límite mensual de envíos (3,000 correos en el plan gratis). Mejora el plan de Resend para seguir enviando este mes.",
  "That email address isn't valid, so Resend didn't send it.": "Esa dirección de correo no es válida, así que Resend no lo envió.",
  "Resend got too many emails at once. Try again in a minute.": "Resend recibió demasiados correos a la vez. Intenta de nuevo en un minuto.",
  "Resend is having trouble right now. Try again in a few minutes.": "Resend tiene problemas en este momento. Intenta de nuevo en unos minutos.",

  // Texts: Quo and the other providers
  "Couldn't read how this business sends texts. Try again in a minute.": "No se pudo leer cómo envía textos este negocio. Intenta de nuevo en un minuto.",
  "They opted out of texts from your Quo number.": "Dejaron de recibir textos de tu número de Quo.",
  "Your Quo workspace is out of prepaid credits for texts sent through its API. Add credits in Quo's billing settings.":
    "Tu espacio de trabajo de Quo se quedó sin créditos prepagados para textos enviados por su API. Agrega créditos en la configuración de facturación de Quo.",
  "Your Quo subscription has expired.": "Tu suscripción a Quo venció.",
  "The Quo number's owner isn't a member of it anymore, so Quo won't send from it. Check the number's members in Quo.":
    "El dueño del número de Quo ya no es miembro de él, así que Quo no enviará desde ese número. Revisa los miembros del número en Quo.",
  "Quo hasn't approved your business for texting yet (A2P 10DLC registration). Check its status in Quo.":
    "Quo aún no aprueba tu negocio para enviar textos (registro A2P 10DLC). Revisa su estado en Quo.",
  "Your Quo number reached its daily texting limit. Quo's support can raise it.": "Tu número de Quo llegó a su límite diario de textos. El soporte de Quo puede subirlo.",
  "International texting isn't turned on for your Quo number.": "Los textos internacionales no están activados para tu número de Quo.",
  "Your Quo toll-free number isn't registered for texting yet.": "Tu número gratuito de Quo aún no está registrado para enviar textos.",
  "There's nothing to text.": "No hay nada que enviar por texto.",
  "Quo didn't answer, so this text may or may not have gone out. Check the conversation in Quo before sending it again.":
    "Quo no respondió, así que este texto pudo salir o no. Revisa la conversación en Quo antes de enviarlo otra vez.",
  "Texting isn't set up yet. An admin can connect Quo or Twilio in Apps.": "Los textos aún no están configurados. Un administrador puede conectar Quo o Twilio en Aplicaciones.",
  "Couldn't reach the text provider. Try again.": "No se pudo conectar con el proveedor de textos. Intenta de nuevo.",

  // The warning that email or texts stopped going out (its Spanish as a notification is notices.ts)
  "The last few emails didn't go.": "Los últimos correos no salieron.",
  "Quotes, invoices and reminders won't reach anyone by email until it's fixed, in Settings → Email.":
    "Las cotizaciones, facturas y recordatorios no le llegarán a nadie por correo hasta que se arregle, en Configuración → Correo.",
  "Texts aren't going out": "Los textos no están saliendo",
  "The last few texts didn't go.": "Los últimos textos no salieron.",
  "Reminders and other texts won't reach anyone until it's fixed. Check the Twilio account, and the Twilio keys this Crewtavo was set up with.":
    "Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa la cuenta de Twilio y las claves de Twilio con las que se configuró este Crewtavo.",
  "Reminders and other texts won't reach anyone until it's fixed. Check your Twilio account, then connect it again in Apps → Twilio.":
    "Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa tu cuenta de Twilio y luego vuélvela a conectar en Aplicaciones → Twilio.",
  "Reminders and other texts won't reach anyone until it's fixed. Check your Quo workspace, then connect it again in Apps → Quo if its key changed.":
    "Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa tu espacio de trabajo de Quo y luego vuélvelo a conectar en Aplicaciones → Quo si cambió su clave.",

  // What a send says when its provider gave no reason of its own (services/autopay.ts, delivery.ts, subs.ts, subAccess.ts, sales.ts, installments.ts, bankLimit.ts, routes/messages.ts, email.ts)
  "It wasn't sent": "No se envió",
  "It wasn't sent.": "No se envió.",
  "It couldn't be sent": "No se pudo enviar",
  "The notice wasn't sent.": "No se envió el aviso.",
  "The copy of the agreement wasn't sent.": "No se envió la copia del acuerdo.",
  "The copy couldn't be sent.": "No se pudo enviar la copia.",
  "The email didn't go out.": "El correo no salió.",
  "The text didn't go out.": "El texto no salió.",
  "The email didn't go.": "El correo no salió.",
  "The text didn't go.": "El texto no salió.",
  "Couldn't sign in to the mail server.": "No se pudo iniciar sesión en el servidor de correo.",
} satisfies Catalog;
