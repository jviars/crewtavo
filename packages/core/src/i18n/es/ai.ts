/**
 * The AI in the person's language (milestone 9): translating a message to Spanish from the Español
 * tab, Translate on someone's words, and what the server answers when it can't. The prompts the model reads stay English.
 * GLOSSARY.md first.
 */
import type { Catalog } from "../index";

export default {
  // routes/apps.ts: Ask from guides, and /ai/translate
  "I couldn't find a guide that covers that. Try different words, or ask the office.": "No encontré ninguna guía que cubra eso. Prueba con otras palabras o pregunta en la oficina.",
  "The AI's translation came back in an unexpected shape. Try again.": "La traducción de la IA llegó en un formato inesperado. Inténtalo de nuevo.",
  "The translation changed the message's placeholders, so it wasn't used. Try again.": "La traducción cambió los campos combinados del mensaje, así que no se usó. Inténtalo de nuevo.",

  // Translate on someone's words (lib/translateMessage.tsx, /ai/translate/read): team chat and a client's texts, in the reader's language
  "Translate": "Traducir",
  "See translation": "Ver traducción",
  "Translating…": "Traduciendo…",
  "Couldn't translate it. {reason}": "No se pudo traducir. {reason}",
  "Translating isn't working right now. Try again later, or ask the office.": "La traducción no funciona en este momento. Inténtalo más tarde o pregunta a la oficina.",
  "That's all the translations for today. Try again tomorrow, or ask the office.": "Ya usaste todas las traducciones de hoy. Inténtalo mañana o pregunta a la oficina.",
  "It's already in your language.": "Ya está en tu idioma.",
  "Translated by AI": "Traducido con IA",
  "Show original": "Ver original",
  "The translation changed who the message mentions, so it wasn't used. Try again.": "La traducción cambió a quién menciona el mensaje, así que no se usó. Inténtalo de nuevo.",

  // services/ai.ts: what any AI feature answers when the AI can't (the key, the plan, a busy or cut-off answer)
  "AI isn't turned on yet. An admin can add a Claude or OpenAI key on the Apps page.": "La IA todavía no está activada. Un administrador puede agregar una clave de Claude o de OpenAI en la página de Aplicaciones.",
  "Anthropic is busy right now. Try again in a minute.": "Anthropic está ocupado en este momento. Inténtalo de nuevo en un minuto.",
  "Anthropic turned the Claude key down. Check that it was copied correctly on the Apps page, or make a new one in the Claude Console.": "Anthropic rechazó la clave de Claude. Revisa que se haya copiado bien en la página de Aplicaciones o crea una nueva en la Claude Console.",
  "ChatGPT couldn't be reached. Try again in a minute.": "No se pudo conectar con ChatGPT. Inténtalo de nuevo en un minuto.",
  "Crewtavo couldn't reach Anthropic to check the Claude key. Try again in a minute.": "Crewtavo no pudo conectarse con Anthropic para revisar la clave de Claude. Inténtalo de nuevo en un minuto.",
  "Pick a model for your OpenAI key under Apps → ChatGPT.": "Elige un modelo para tu clave de OpenAI en Aplicaciones → ChatGPT.",
  "Reading it took too long.": "Leerlo tardó demasiado.",
  "The AI declined that request. Try rephrasing it.": "La IA rechazó esa solicitud. Intenta decirlo de otra forma.",
  "The AI declined to read that file.": "La IA se negó a leer ese archivo.",
  "The AI is busy right now. Try again in a minute.": "La IA está ocupada en este momento. Inténtalo de nuevo en un minuto.",
  "The AI returned an empty answer. Try again.": "La IA devolvió una respuesta vacía. Inténtalo de nuevo.",
  "The AI service had a problem. Try again.": "El servicio de IA tuvo un problema. Inténtalo de nuevo.",
  "The AI took too long to answer. Try again.": "La IA tardó demasiado en responder. Inténtalo de nuevo.",
  "The AI's answer was cut off before it finished.": "La respuesta de la IA se cortó antes de terminar.",
  "The AI's answer was cut off before it finished. Try again, or ask for something shorter.": "La respuesta de la IA se cortó antes de terminar. Inténtalo de nuevo o pide algo más corto.",
  "The Claude key on the Apps page didn't work. Check that it was copied correctly.": "La clave de Claude de la página de Aplicaciones no funcionó. Revisa que se haya copiado bien.",
  "The OpenAI key on the Apps page didn't work. Check that it was copied correctly.": "La clave de OpenAI de la página de Aplicaciones no funcionó. Revisa que se haya copiado bien.",
  "The OpenAI key on the Apps page is out of credit or at its spending limit. Add credit at platform.openai.com, then try again.": "La clave de OpenAI de la página de Aplicaciones se quedó sin crédito o llegó a su límite de gasto. Agrega crédito en platform.openai.com y vuelve a intentarlo.",
  "Your ChatGPT plan can't do that here. An admin can add a Claude or OpenAI key on the Apps page for it.": "Tu plan de ChatGPT no puede hacer eso aquí. Para eso, un administrador puede agregar una clave de Claude o de OpenAI en la página de Aplicaciones.",
  "Your ChatGPT sign-in has ended. Sign in again under Settings → AI assistants.": "Tu sesión de ChatGPT terminó. Vuelve a iniciar sesión en Configuración → Asistentes de IA.",

  // features/automations/LanguageTabs.tsx
  "Translate from English": "Traducir del inglés",
  "Replace the Spanish version?": "¿Reemplazar la versión en español?",
  "What's written in the Español tab will be replaced by a new translation of the English.": "Lo que está escrito en la pestaña Español se reemplazará por una traducción nueva del inglés.",
  "Translated": "Traducido",
  "Read it over before you save.": "Léelo antes de guardar.",
  "Couldn't translate that. Try again.": "No se pudo traducir. Inténtalo de nuevo.",
} satisfies Catalog;
