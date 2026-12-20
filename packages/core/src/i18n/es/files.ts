/**
 * The file viewer: opening, zooming and paging through PDFs, pictures and Word documents, editing
 * and saving versions (features/files). Everyone reads these with tú.
 */
import type { Catalog } from "../index";

export default {
  // The viewer's body (FileViewerBody.tsx)
  "Close without saving?": "¿Cerrar sin guardar?",
  "The changes you made to {title} aren't saved yet. They'll be lost.": "Los cambios que hiciste en {title} aún no se guardan. Se van a perder.",
  "Close without saving": "Cerrar sin guardar",
  "Keep editing": "Seguir editando",
  "The changes you made to {title} aren't saved.": "Los cambios que hiciste en {title} no se guardaron.",
  "Saved as version {number}": "Guardado como versión {number}",
  "Saved as a new version": "Guardado como versión nueva",
  "The version you opened is kept in the file's history.": "La versión que abriste se queda en el historial del archivo.",
  "Your changes are still here. You can also download a copy of them.": "Tus cambios siguen aquí. También puedes descargar una copia.",
  "Download a copy": "Descargar una copia",
  "This file is too big to show here": "Este archivo es muy grande para mostrarse aquí",
  "Download it to open it on your device.": "Descárgalo para abrirlo en tu dispositivo.",
  "This kind of file can't be shown here": "Este tipo de archivo no se puede mostrar aquí",
  "Download it to open it with an app on your device.": "Descárgalo para abrirlo con una app en tu dispositivo.",
  "Editing. Saving adds a new version; the one you opened stays in the file's history.": "Editando. Guardar agrega una versión nueva; la que abriste se queda en el historial del archivo.",
  "Older version": "Versión anterior",
  "Saving {percent}%": "Guardando {percent}%",
  "Save as new version": "Guardar como versión nueva",
  "Your changes to {title} will be lost.": "Tus cambios en {title} se van a perder.",
  "This file isn't here anymore. Someone may have moved it to the Trash.": "Este archivo ya no está aquí. Alguien pudo haberlo movido a la Papelera.",
  "Someone added a newer version of this file while you were editing it.": "Alguien agregó una versión más nueva de este archivo mientras lo editabas.",
  "Version {number} of {total}": "Versión {number} de {total}",

  // PDFs (PdfView.tsx)
  "Highlight": "Resaltar",
  "The PDF is still opening. Try again in a moment.": "El PDF sigue abriendo. Intenta de nuevo en un momento.",
  "Couldn't save the changes into this PDF. It may be protected or damaged.": "No se pudieron guardar los cambios en este PDF. Puede estar protegido o dañado.",
  "This PDF can't be marked up here.": "Este PDF no se puede anotar aquí.",
  "Pages": "Páginas",
  "Previous page": "Página anterior",
  "Page number": "Número de página",
  "of {pages}": "de {pages}",
  "Next page": "Página siguiente",
  "Markup tools": "Herramientas de anotación",
  "Undo and redo": "Deshacer y rehacer",
  "{title}, PDF": "{title}, PDF",
  "This PDF has a password": "Este PDF tiene contraseña",
  "It can't be opened here. Download it, then open it with its password on your device.": "No se puede abrir aquí. Descárgalo y ábrelo con su contraseña en tu dispositivo.",
  "This PDF is damaged, or it isn't really a PDF. Download it to try another app.": "Este PDF está dañado, o no es realmente un PDF. Descárgalo para probar con otra app.",
  "This file couldn't be loaded. Its link may have expired. Try again.": "Este archivo no se pudo cargar. Su enlace pudo haber vencido. Intenta de nuevo.",
  "Couldn't open this PDF. Try again.": "No se pudo abrir este PDF. Intenta de nuevo.",

  // Zoom and loading (ViewerParts.tsx)
  "Zoom": "Zoom",
  "Fit to screen": "Ajustar a la pantalla",
  "Opening the file": "Abriendo el archivo",
  "Couldn't open this file": "No se pudo abrir este archivo",

  // Pictures (ImageView.tsx)
  "This picture can't be shown here": "Esta imagen no se puede mostrar aquí",
  "This browser can't open this kind of picture. Download it to see it on your device.": "Este navegador no puede abrir este tipo de imagen. Descárgala para verla en tu dispositivo.",
  "{title}. Drag to move around; use the zoom buttons or the plus and minus keys to zoom.": "{title}. Arrastra para moverte; usa los botones de zoom o las teclas de más y menos para acercar.",

  // Word documents (DocxView.tsx, DocxEdit.tsx)
  "This Word document couldn't be shown. It may be damaged, or saved in an older format. Download it to open it.": "Este documento de Word no se pudo mostrar. Puede estar dañado, o guardado en un formato viejo. Descárgalo para abrirlo.",
  "Document preview": "Vista previa del documento",
  "The document is still opening. Try again in a moment.": "El documento sigue abriendo. Intenta de nuevo en un momento.",

  // Opening any file (files.ts)
  "This file wasn't found. It may have been moved to the Trash.": "Este archivo no se encontró. Pudo haber sido movido a la Papelera.",
  "Couldn't open this file. Try again.": "No se pudo abrir este archivo. Intenta de nuevo.",
} satisfies Catalog;
