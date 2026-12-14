import { describe, expect, it } from "vitest";
import { guessMapping } from "../src/features/clients/importClients";

/** Each English header on its own, and the field it fills: pinned so a new alias can't take one over. */
const ENGLISH: Array<[string, string[]]> = [
  ["display_name", ["Name", "Display Name", "Full name", "Client", "Client Name", "Customer", "Customer name", "Contact name"]],
  ["first_name", ["First name", "firstname", "Client First Name"]],
  ["last_name", ["Last name", "Surname", "Client last name"]],
  ["company_name", ["Company", "Company name", "Business", "Business name", "Organization"]],
  ["client_ref", ["J-ID", "Client ID", "Customer ID", "Client number", "Account ID", "Account Number"]],
  ["status", ["Status", "Client status", "Customer Status", "Active"]],
  ["email", ["Email", "E-mail", "Emails", "E-mails", "Email address", "Primary email"]],
  ["phone", ["Phone", "Mobile", "Cell", "Main Phone #s", "Phone number", "Primary phone"]],
  ["label", ["Property", "Property name", "Service property name"]],
  ["line1", ["Street", "Street 1", "Address", "Address 1", "Address line 1", "Service street 1", "Property address", "Job site address"]],
  ["line2", ["Street 2", "Address 2", "Unit", "Apt", "Suite", "Service address line 2"]],
  ["city", ["City", "Town", "Service city"]],
  ["region", ["State", "Province", "Region", "Service state"]],
  ["postal_code", ["Zip", "Zip code", "Postal code", "Postcode", "Service Zip code"]],
  ["billing_line1", ["Billing street 1", "Billing address"]],
  ["billing_city", ["Billing city"]],
  ["billing_region", ["Billing state", "Billing province"]],
  ["billing_postal_code", ["Billing zip", "Billing postal code"]],
  ["tags", ["Tags", "Tag"]],
  ["locale", ["Language", "Preferred language", "Idioma"]],
  ["lead_source", ["Lead source", "Source", "Referred by"]],
  ["notes", ["Notes", "Note", "Client notes"]],
];

describe("client import headers, in English", () => {
  for (const [key, headers] of ENGLISH) {
    for (const header of headers) {
      it(`${header} fills ${key}`, () => {
        expect(guessMapping([header])).toEqual({ [key]: 0 });
      });
    }
  }

  it("maps a whole sheet as it always has", () => {
    const headers = ["J-ID", "Display Name", "First Name", "Last Name", "Company Name", "Main Phone #s", "E-mails", "Billing Street 1", "Billing City", "Billing State", "Billing Zip code", "Service Property Name", "Service Street 1", "Service City", "Service State", "Service Zip code", "Tags", "Lead Source"];
    expect(guessMapping(headers)).toEqual({
      client_ref: 0, display_name: 1, first_name: 2, last_name: 3, company_name: 4, phone: 5, email: 6,
      billing_line1: 7, billing_city: 8, billing_region: 9, billing_postal_code: 10, label: 11, line1: 12, city: 13, region: 14, postal_code: 15, tags: 16, lead_source: 17,
    });
    expect(guessMapping(["Name", "Email", "Phone", "Address", "City", "State", "Zip", "Notes", "Anything else"])).toEqual({ display_name: 0, email: 1, phone: 2, line1: 3, city: 4, region: 5, postal_code: 6, notes: 7 });
    expect(guessMapping(["First Name", "Last Name", "Email"])).toEqual({ first_name: 0, last_name: 1, email: 2 });
  });

  it("uses a column once, and the first of two that match", () => {
    expect(guessMapping(["Email", "Email address"])).toEqual({ email: 0 });
    expect(guessMapping(["Name", "Customer"])).toEqual({ display_name: 0 });
  });

  it("leaves headers it doesn't know", () => {
    expect(guessMapping(["Gate code", "Mowing day", ""])).toEqual({});
  });
});

describe("client import headers, in Spanish", () => {
  it("maps a Spanish sheet, with or without accents and capitals", () => {
    const headers = ["Nombre", "Apellido", "Empresa", "Correo electrónico", "Teléfono", "Dirección", "Ciudad", "Estado", "Código postal", "Notas", "Idioma"];
    expect(guessMapping(headers)).toEqual({ first_name: 0, last_name: 1, company_name: 2, email: 3, phone: 4, line1: 5, city: 6, region: 7, postal_code: 8, notes: 9, locale: 10 });
    expect(guessMapping(["NOMBRE", "APELLIDOS", "CORREO", "CELULAR", "DIRECCION", "CODIGO POSTAL"])).toEqual({ first_name: 0, last_name: 1, email: 2, phone: 3, line1: 4, postal_code: 5 });
    expect(guessMapping([" teléfono ", "Telefono"])).toEqual({ phone: 0 });
  });

  it("reads a lone Nombre as the whole name", () => {
    expect(guessMapping(["Nombre", "Correo", "Celular"])).toEqual({ display_name: 0, email: 1, phone: 2 });
    expect(guessMapping(["Nombre completo", "Cliente"])).toEqual({ display_name: 0 });
  });

  it("knows billing, status and the rest", () => {
    expect(guessMapping(["Dirección de facturación", "Ciudad de facturación", "Estado de facturación", "Código postal de facturación", "Estatus", "Etiquetas", "Fuente", "Apto"])).toEqual({
      billing_line1: 0, billing_city: 1, billing_region: 2, billing_postal_code: 3, status: 4, tags: 5, lead_source: 6, line2: 7,
    });
  });

  it("keeps English headers where they were in a mixed sheet", () => {
    expect(guessMapping(["Name", "Nombre", "Phone", "Teléfono"])).toEqual({ display_name: 0, phone: 2 });
    expect(guessMapping(["State", "Estado"])).toEqual({ region: 0 });
  });
});
