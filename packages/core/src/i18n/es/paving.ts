/**
 * Paving takeoffs and the new-takeoff dialog shared with roofing. The office reads these with tú;
 * the generated project names themselves are kept in English as measurements and other business
 * records are, while these labels and examples translate.
 */
import type { Catalog } from "../index";

export default {
  // Starting a paving or roofing measurement (features/paving/NewTakeoffDialog.tsx)
  "New takeoff": "Nueva medición",
  "Who it's for and where. The map opens next, at the property.": "Para quién es y dónde. El mapa se abre después, en la propiedad.",
  "Lot sealcoat and restripe": "Sellado asfáltico y repintado de líneas del lote",
  "Paving at": "Pavimento en",
  "Paving takeoff": "Medición de pavimento",
  "Start the takeoff": "Empezar la medición",
  "New roof estimate": "Nuevo estimado de techo",
  "Full roof replacement": "Reemplazo completo del techo",
  "Roof at": "Techo en",
  "Start the estimate": "Empezar el estimado",
  "From a roof report": "Desde un reporte del techo",
  "Type in the lengths and pitch from an EagleView or Hover report": "Escribe los largos y la inclinación de un reporte de EagleView o Hover",
  "On the aerial": "En la imagen aérea",
  "Draw the roof over the photo and set each pitch": "Dibuja el techo sobre la foto y define cada inclinación",
  "Trees or a tight lot? Someone measures it there": "¿Árboles o un lote estrecho? Alguien lo mide en el sitio",
  "roof::Measure it": "Medirlo",
  "The draft made for this estimate was kept. Delete it from Quotes if you don't need it.": "Se conservó el borrador creado para este estimado. Elimínalo desde Cotizaciones si no lo necesitas.",
  "Pick who it's for, or type a name to add them.": "Elige para quién es o escribe un nombre para agregarlo.",
  "Add an address": "Agregar una dirección",
  "Pick the homeowner first": "Primero elige el cliente",
  "Packages to offer": "Paquetes para ofrecer",
  "one, or two or three as options": "uno, o dos o tres como opciones",
  "You can change them later. <link>Edit packages</link>": "Puedes cambiarlos después. <link>Editar paquetes</link>",
  "No roof packages yet, so you'll price this roof by hand. The office can set them up in Roofing → Packages.": "Aún no hay paquetes de techo, así que le pondrás precio a este techo a mano. La oficina puede configurarlos en Techos → Paquetes.",
  "Project name": "Nombre del proyecto",
  "For example: {name}.": "Por ejemplo: {name}.",
} satisfies Catalog;
