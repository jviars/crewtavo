/**
 * Writing guides in Spanish (features/kb: the editor's lines, the quiz, sharing, versions, the starter
 * text of a new guide), the license page's words, and the helpers behind them. With Spanish off,
 * everything reads exactly as it did in English. What a guide says is the business's own, never translated.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LicenseNotice, TermsText } from "../src/features/legal/License";
import { NotFound } from "../src/features/placeholder/ScreenPlaceholder";
import { QuizEditor } from "../src/features/kb/QuizEditor";
import { addedNote } from "../src/features/kb/shareWords";
import { guideTemplates, templateFor } from "../src/features/kb/templates";
import { VersionCompare } from "../src/features/kb/VersionCompare";
import { t } from "../src/lib/i18n";
import { onSpanishScreen } from "../src/lib/i18n";
import { keyFileText, readKeyFile } from "../src/lib/keyFile";
import { TooManyRows } from "../src/lib/paging";
import { messageParts } from "../src/lib/trackedLinks";
import { ZipError, unzip } from "../src/lib/unzip";

// Comparing versions reads HTML with a browser (DOMPurify, DOMParser): here, paragraphs are read by pattern.
vi.mock("../src/lib/html", async (original) => ({ ...(await original<typeof import("../src/lib/html")>()), sanitizeHtml: (html: string) => html }));
vi.mock("../src/features/kb/diff", async (original) => ({
  ...(await original<typeof import("../src/features/kb/diff")>()),
  blocksOf: (html: string) => [...html.matchAll(/<p>(.*?)<\/p>/g)].map((m) => ({ kind: "text" as const, text: m[1]! })),
}));

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});
const inSpanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const draft = [{ question: "How long must it dry?", options: ["A day", "A week"], answer: 0 }];

describe("the guide editor's lines", () => {
  const editor = ["Guide settings", "Required reading", "Read receipts", "Add a cover photo", "Not on a schedule", "Put it on a schedule to get a reminder to check it's still right."];

  it("read in Spanish for someone using it, with the same words in English otherwise", () => {
    for (const line of editor) expect(t(line)).toBe(line);
    inSpanish();
    expect(t("Guide settings")).toBe("Configuración de la guía");
    expect(t("Required reading")).toBe("Lectura obligatoria");
    expect(t("Read receipts")).toBe("Quién la leyó");
    expect(t("Add a cover photo")).toBe("Agregar una foto de portada");
    expect(t("Not on a schedule")).toBe("Sin calendario");
    expect(t("Review", { context: "guide" })).toBe("Revisión");
    expect(t("Saving makes revision {number}.", { number: 3 })).toBe("Al guardar se crea la versión 3.");
    expect(t.plural(1, { one: "{count} person reads it again", other: "{count} people read it again" })).toBe("1 persona la lee de nuevo");
    expect(t.plural(3, { one: "{count} person reads it again", other: "{count} people read it again" })).toBe("3 personas la leen de nuevo");
  });

  it("says each save error in Spanish, and in English with Spanish off", () => {
    expect(t("Give the guide a title.")).toBe("Give the guide a title.");
    inSpanish();
    expect(t("Give the guide a title.")).toBe("Ponle un título a la guía.");
    expect(t("Quiz: {problem}", { problem: "Pregunta 2" })).toBe("Cuestionario: Pregunta 2");
  });
});

describe("a guide's quiz editor", () => {
  const render = () => text(renderToStaticMarkup(createElement(QuizEditor, { value: draft, onChange: () => {} })));

  it("reads in English with Spanish off", () => {
    const words = render();
    expect(words).toContain("Question 1");
    expect(words).toContain("Add an answer");
    expect(words).toContain("A is the right answer");
    expect(words).toContain("Add a question");
    expect(text(renderToStaticMarkup(createElement(QuizEditor, { value: [{ ...draft[0]!, answer: null }], onChange: () => {} })))).toContain("Pick the right answer by its letter");
  });

  it("reads in Spanish, keeping the question and answers the business typed as they are", () => {
    inSpanish();
    const html = renderToStaticMarkup(createElement(QuizEditor, { value: draft, onChange: () => {} }));
    const words = text(html);
    expect(words).toContain("Pregunta 1");
    expect(words).toContain("Otra respuesta");
    expect(words).toContain("La respuesta correcta es la A");
    expect(text(renderToStaticMarkup(createElement(QuizEditor, { value: [{ ...draft[0]!, answer: null }], onChange: () => {} })))).toContain("Elige la respuesta correcta por su letra");
    expect(words).toContain("Agregar una pregunta");
    expect(html).toContain('value="How long must it dry?"');
    expect(html).toContain('value="A week"');
  });

  it("says there are no questions yet", () => {
    const empty = () => text(renderToStaticMarkup(createElement(QuizEditor, { value: [], onChange: () => {} })));
    expect(empty()).toContain("No questions yet");
    inSpanish();
    expect(empty()).toContain("Todavía no hay preguntas");
  });
});

describe("the starter text of a new guide", () => {
  it("is English with Spanish off, exactly as it was", () => {
    const task = templateFor("task")!;
    expect(task.name).toBe("Step-by-step task");
    expect(task.titleHint).toBe("e.g. Request a certificate of insurance");
    expect(task.html).toBe(
      "<h2>When to use this guide</h2><p>The job or situation this is for.</p>" +
        "<h2>Before you start</h2><ul><li><p>Tools, materials or paperwork you'll need</p></li></ul>" +
        "<h2>Steps</h2><ol><li><p>First step</p></li><li><p>Next step</p></li><li><p>Last step</p></li></ol>" +
        '<h2>Done when</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>What a finished job looks like</p></li></ul>' +
        '<h2>If something goes wrong</h2><div data-callout="warning"><p>Who to call, and what not to do.</p></div>',
    );
    expect(guideTemplates().map((g) => g.name)).toEqual(["Step-by-step task", "Job description", "Safety procedure", "Equipment"]);
    expect(templateFor("safety")!.html.startsWith('<div data-callout="important"><p>Stop and ask if anything here doesn\'t match the job in front of you.</p></div>')).toBe(true);
  });

  it("is written in Spanish for someone starting a guide in Spanish, with the HTML around it unchanged", () => {
    inSpanish();
    const task = templateFor("task")!;
    expect(task.name).toBe("Tarea paso a paso");
    expect(task.html).toContain("<h2>Cuándo usar esta guía</h2><p>El trabajo o la situación para la que sirve.</p>");
    expect(task.html).toContain('<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Cómo se ve un trabajo terminado</p></li></ul>');
    expect(task.html).toContain('<div data-callout="warning"><p>A quién llamar, y qué no hacer.</p></div>');
    expect(templateFor("equipment")!.html).toContain("<li><p>Uso</p></li>");
    for (const template of guideTemplates()) {
      expect(template.html).not.toMatch(/[A-Za-z]'[a-z]/);
      expect(template.titleHint.startsWith("p. ej. ")).toBe(true);
    }
    expect(templateFor("job")!.html).toContain("⌘K");
  });
});

describe("what sharing a guide says after people are added", () => {
  const sent = { added: ["dana@example.com"], emailed: ["dana@example.com"], problem: null };
  it("is English with Spanish off", () => {
    expect(addedNote(sent, 1)).toEqual({ ok: true, text: "Added dana@example.com and emailed them the link." });
  });
  it("is Spanish for the team", () => {
    inSpanish();
    expect(addedNote(sent, 1)).toEqual({ ok: true, text: "Se agregó a dana@example.com y se le envió el enlace por correo." });
    expect(addedNote({ added: ["a@x.co", "b@x.co"], emailed: ["a@x.co", "b@x.co"], problem: null }, 2).text).toBe("Se agregaron 2 personas y a cada una se le envió el enlace por correo.");
    expect(addedNote({ added: ["a@x.co", "b@x.co", "c@x.co"], emailed: ["a@x.co"], problem: null }, 3)).toEqual({ ok: false, text: "Se agregaron 3 personas, y se envió el enlace por correo a 1 de ellas. A las demás no se les envió correo." });
    expect(addedNote({ added: [], emailed: [], problem: null }, 1)).toEqual({ ok: true, text: "Ya está en la lista." });
  });
});

describe("comparing two versions", () => {
  const same = { label: "Versión 1", title: "Riego", html: "<p>Dos veces al día.</p>" };
  const render = () => text(renderToStaticMarkup(createElement(VersionCompare, { before: same, after: { ...same, label: "Versión 2" } })));
  it("says there is nothing to compare in each language", () => {
    expect(render()).toContain("No changes to the words");
    inSpanish();
    expect(render()).toContain("Sin cambios en las palabras");
  });
  it("counts the changes", () => {
    const changed = () => text(renderToStaticMarkup(createElement(VersionCompare, { before: same, after: { label: "v2", title: "Riego", html: "<p>Tres veces al día.</p>" } })));
    expect(changed()).toContain("1 change");
    inSpanish();
    expect(changed()).toContain("1 cambio");
  });
});

describe("the license page's words", () => {
  const notice = () => renderToStaticMarkup(createElement(LicenseNotice));
  it("are English with Spanish off", () => {
    const words = text(notice());
    expect(words).toContain("Source code");
    expect(words).toContain("Read the full license");
    expect(words).not.toContain("Código fuente");
  });
  it("are Spanish around the license, which stays English, with a line saying so", () => {
    inSpanish();
    const html = notice();
    const words = text(html);
    expect(words).toContain("Código fuente");
    expect(words).toContain("Licencias de código abierto");
    expect(words).toContain("Leer la licencia completa");
    expect(words).toContain("El aviso y la licencia de abajo están en inglés");
    // The notice and the license are the binding text.
    expect(words).toContain("Crewtavo is free software under the GNU Affero General Public License, version 3");
    expect(words).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(text(renderToStaticMarkup(createElement(TermsText)))).toContain("Leer los términos completos");
  });
});

describe("a screen that isn't there", () => {
  it("says so in each language", () => {
    const page = () => text(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(NotFound))));
    expect(page()).toContain("Page not found");
    inSpanish();
    expect(page()).toContain("No se encontró la página");
  });
});

describe("the helpers behind the screens", () => {
  it("writes the owner's key file in Spanish, which reads back the same as the English one", () => {
    const file = { email: "ana@example.com", address: "https://crm.example.com", made: new Date("2026-12-01T12:00:00Z"), keys: ["ABCD-EFGH-JKMN"] };
    const english = keyFileText(file);
    expect(english).toContain("Crewtavo key file");
    expect(english).toContain("Account: ana@example.com");
    expect(readKeyFile(english)).toEqual({ email: "ana@example.com", keys: ["ABCD-EFGH-JKMN"] });
    inSpanish();
    const spanish = keyFileText(file);
    expect(spanish).toContain("Cuenta: ana@example.com");
    expect(spanish).toContain("Llaves de repuesto:");
    expect(spanish).toContain("1. ABCD-EFGH-JKMN");
    expect(readKeyFile(spanish)).toEqual({ email: "ana@example.com", keys: ["ABCD-EFGH-JKMN"] });
  });

  it("says too many records in the language it was made in", () => {
    expect(new TooManyRows(10_000).message).toBe("That's more than 10,000 records, too many to read at once. Try a shorter date range.");
    inSpanish();
    expect(new TooManyRows(10_000).message).toBe("Son más de 10,000 registros, demasiados para leerlos de una vez. Prueba con un rango de fechas más corto.");
  });

  it("labels a tracked link in a message in the screen's language", () => {
    const body = "Reseña: https://crm.example.com/api/public/r/abc123";
    expect(messageParts(body)).toEqual([{ text: "Reseña: " }, { label: "Review link", host: "crm.example.com" }]);
    inSpanish();
    expect(messageParts(body)[1]).toMatchObject({ host: "crm.example.com" });
    expect(messageParts("https://crm.example.com/u/abc")[0]).toEqual({ label: "Enlace para cancelar la suscripción", host: "crm.example.com" });
  });

  it("keeps a zip's error as the English that is marked, and translates it where it's shown", async () => {
    const error = await unzip(new Uint8Array(30), () => true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZipError);
    expect((error as Error).message).toBe("That .zip file looks damaged. Download it again.");
    inSpanish();
    expect(t((error as Error).message)).toBe("Ese archivo .zip parece dañado. Descárgalo de nuevo.");
  });
});

describe("which screens are in Spanish", () => {
  it("includes writing, editing and insights in the knowledge base, and the license page", () => {
    for (const path of ["/kb", "/kb/p1", "/kb/new", "/kb/insights", "/kb/p1/edit", "/license"]) expect(onSpanishScreen(path), path).toBe(true);
    expect(onSpanishScreen("/settings", "?tab=license")).toBe(true);
  });
});
