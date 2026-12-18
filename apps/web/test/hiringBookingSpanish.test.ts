/**
 * Milestone 6a's own Spanish: hiring (careers), the office's side of online booking, the automations
 * and the website form machinery read in Spanish, the office's emails speak with tú and the public
 * form's errors with usted, and English stays exactly as it was.
 */
import { setLanguageChoice, setLocale, translator, t } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { applicantStatusLabel, applicationEmail, fileLabel } from "@crewtavo/core/careers";
import { bookingProblem, repeatWords } from "@crewtavo/core/bookOnline";
import { botCheckLines, messageEmail, promoLine } from "@crewtavo/core/websiteForms";
import { describeRuleSentence, validateRule } from "@crewtavo/core/automations";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

describe("hiring in Spanish", () => {
  it("names an applicant's status in Spanish, with English unchanged", () => {
    expect(t(applicantStatusLabel("new"))).toBe("New");
    expect(t(applicantStatusLabel("interview"))).toBe("Interview");
    spanish();
    expect(t(applicantStatusLabel("new"))).toBe("Nuevo");
    expect(t(applicantStatusLabel("interview"))).toBe("Entrevista");
    expect(t(applicantStatusLabel("offer"))).toBe("Oferta hecha");
    expect(t(applicantStatusLabel("hired"))).toBe("Contratado");
    expect(t(applicantStatusLabel("not_hired"))).toBe("No contratado");
  });

  it("names an application's files in Spanish", () => {
    expect(fileLabel("resume")).toBe("Résumé");
    spanish();
    expect(fileLabel("resume")).toBe("Currículum");
    expect(fileLabel("cover_letter")).toBe("Carta de presentación");
  });

  it("writes the office's email for an application with tú, fields as the visitor typed them", () => {
    const input = {
      formName: "Apply",
      application: { name: "Juan", email: "j@x.com", phone: null, fields: [["Name", "Juan"] as [string, string]], details: { position: "Crew member" }, subject: null },
      files: [{ name: "cv.pdf", field: "resume", size: 1000 }],
      link: null,
    };
    const en = applicationEmail(input as never);
    expect(en.subject).toBe("New application from Juan for Crew member");
    expect(en.text).toContain("It's in Applicants in Crewtavo.");
    spanish();
    const es = applicationEmail(input as never);
    expect(es.subject).toBe("Nueva solicitud de Juan para Crew member");
    expect(es.text).toContain("Nueva solicitud de empleo del formulario Apply de tu sitio web.");
    expect(es.text).toContain("Está en Crewtavo, en Solicitantes de empleo.");
    expect(es.text).toContain("Responde a este correo para contestarle a Juan.");
    // The file's kind is Crewtavo's word; its name and the visitor's own fields stay as they are.
    expect(es.text).toContain("Currículum: cv.pdf");
    expect(es.text).toContain("Name: Juan");
  });
});

describe("the website form machinery in Spanish", () => {
  it("writes the office's email for a message with tú", () => {
    const input = { formName: "Contact us", submission: { name: "Juan", email: null, phone: null, fields: [["Name", "Juan"] as [string, string]], subject: null }, link: null };
    const en = messageEmail(input as never);
    expect(en.subject).toBe("New message from Juan");
    expect(en.text).toContain("It's in Requests in Crewtavo.");
    spanish();
    const es = messageEmail(input as never);
    expect(es.subject).toBe("Nuevo mensaje de Juan");
    expect(es.text).toContain("Está en Crewtavo, en Solicitudes.");
  });

  it("says where a bot check's lines go in Spanish, keeping the HTML and the machine place as they are", () => {
    const en = botCheckLines("https://crm.example.com/f/abc", "turnstile", "0x4AAAAAAAB1cDeFgHiJkLmN");
    expect(en[0]!.where).toBe("Inside the form, above its Send button");
    spanish();
    const es = botCheckLines("https://crm.example.com/f/abc", "turnstile", "0x4AAAAAAAB1cDeFgHiJkLmN");
    expect(es[0]!.where).toBe("Dentro del formulario, arriba de su botón de envío");
    expect(es[0]!.place).toBe("inside");
    expect(es[1]!.place).toBe("page");
    expect(es[0]!.line).toBe(en[0]!.line);
  });

  it("reads a promo code's outcome in Spanish", () => {
    expect(promoLine({ code: "SPRING15", problem: null })).toBe("Promo code SPRING15, ready to apply on the quote.");
    spanish();
    expect(promoLine({ code: "SPRING15", problem: null })).toBe("Código promocional SPRING15, listo para aplicar en la cotización.");
  });
});

describe("online booking in Spanish", () => {
  it("says the repeat in Spanish, in words a price can follow", () => {
    expect(repeatWords(1)).toBe("Every week");
    expect(repeatWords(3)).toBe("Every 3 weeks");
    spanish();
    expect(repeatWords(1)).toBe("Cada semana");
    expect(repeatWords(3)).toBe("Cada 3 semanas");
  });

  it("tells the client what doesn't go together with usted", () => {
    expect(bookingProblem([])).toBe("Pick what you'd like done.");
    spanish();
    expect(bookingProblem([])).toBe("Elija lo que quiere que hagamos.");
    expect(bookingProblem(Array(13).fill({ every_weeks: 1 }))).toBe("Elija hasta 12 servicios.");
    expect(bookingProblem([{ every_weeks: 1 }, { every_weeks: 2 }] as never)).toBe("Elija servicios que se repiten en el mismo horario. Reserve los demás por separado.");
  });
});

describe("automations in Spanish", () => {
  const rule = { trigger: "quote.approved", delay_minutes: 0, conditions: [], actions: [{ type: "send_email", subject: "Hi", body: "There" }] };

  it("describes a rule in Spanish, in one whole sentence", () => {
    setLanguageChoice(true);
    expect(describeRuleSentence(rule as never)).toBe("When a quote is approved: email the client.");
    expect(describeRuleSentence(rule as never, translator("es"))).toBe("Cuando se aprueba una cotización: enviar un correo al cliente.");
  });

  it("describes the wait in Spanish", () => {
    setLanguageChoice(true);
    const delayed = { ...rule, delay_minutes: 1440 };
    const en = describeRuleSentence(delayed as never);
    const es = describeRuleSentence(delayed as never, translator("es"));
    expect(en).toContain("wait 1 day");
    expect(es).toContain("espera 1 día");
  });

  it("validates a rule in Spanish, with the team's tú", () => {
    const bad = { name: " ", trigger: "", delay_minutes: 0, conditions: [], actions: [] };
    const en = validateRule(bad as never);
    expect(en).toContain("Give the rule a name.");
    expect(en).toContain("Choose what starts the rule.");
    spanish();
    const es = validateRule(bad as never);
    expect(es).toContain("Ponle un nombre a la regla.");
    expect(es).toContain("Elige qué empieza la regla.");
    expect(es).toContain("Agrega al menos una acción.");
  });
});
