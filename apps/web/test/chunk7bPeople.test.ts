/**
 * Milestone 7b's people settings in Spanish: the team list, roles, crews and sales areas. The
 * access-level and permission words translate where they're shown, the admin-access security
 * notices and activity lines read in Spanish with people's own names passing through as written,
 * the server errors the team screens can meet have their Spanish, and English stays as it was.
 */
import { setLanguageChoice, setLocale, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { activityText, translateError, translateNotice } from "@crewtavo/core/i18n/patterns";
import { LEVEL_SUMMARY, PERMISSIONS, ROLE_LABELS } from "@crewtavo/core/roles";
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

describe("the access levels and areas in Spanish", () => {
  it("translates the built-in role labels, English unchanged", () => {
    const en = translator("en");
    expect(en(ROLE_LABELS.owner)).toBe("Owner");
    expect(en(ROLE_LABELS.crew_lead)).toBe("Crew lead");
    spanish();
    const t = translator("es");
    expect(t(ROLE_LABELS.owner)).toBe("Dueño");
    expect(t(ROLE_LABELS.crew_lead)).toBe("Jefe de cuadrilla");
    expect(t(ROLE_LABELS.field_crew)).toBe("Cuadrilla de campo");
  });

  it("translates the level summaries and the permission areas", () => {
    spanish();
    const t = translator("es");
    expect(t(LEVEL_SUMMARY.admin)).toBe("Todo");
    expect(t(LEVEL_SUMMARY.field_crew)).toBe("Solo sus propias visitas y horas. Sin precios");
    const sales = PERMISSIONS.find((p) => p.key === "sales")!;
    expect(t(sales.label)).toBe("Cotizaciones y ventas");
    expect(t(sales.group)).toBe("Ventas y dinero");
    const team = PERMISSIONS.find((p) => p.key === "team")!;
    expect(t(team.hint)).toBe("Invitar personas, cambiar sus roles y su pago, y restablecer sus contraseñas");
    setLocale("en");
    const en = translator("en");
    expect(en(LEVEL_SUMMARY.estimator)).toBe("Clients, requests, quotes and the schedule. No invoices");
    expect(en(sales.hint)).toBe("Requests, quotes and the prices on them");
  });

  it("pluralizes people as the team list and role pages count them", () => {
    spanish();
    const t = translator("es");
    expect(t.plural(1, { one: "{count} person hasn't joined yet.", other: "{count} people haven't joined yet." })).toBe("1 persona no se ha unido todavía.");
    expect(t.plural(4, { one: "{count} person hasn't joined yet.", other: "{count} people haven't joined yet." })).toBe("4 personas no se han unido todavía.");
    expect(t.plural(1, { one: "{count} person has this role.", other: "{count} people have this role." })).toBe("1 persona tiene este rol.");
    expect(t.plural(2, { one: "{count} person", other: "{count} people" })).toBe("2 personas");
    setLocale("en");
    const en = translator("en");
    expect(en.plural(1, { one: "{count} person hasn't joined yet.", other: "{count} people haven't joined yet." })).toBe("1 person hasn't joined yet.");
    expect(en.plural(3, { one: "{count} person hasn't joined yet.", other: "{count} people haven't joined yet." })).toBe("3 people haven't joined yet.");
  });

  it("words possessive and per-person lines whole, English unchanged", () => {
    const en = translator("en");
    expect(en("Remove {name}'s access?", { name: "Bo" })).toBe("Remove Bo's access?");
    spanish();
    const t = translator("es");
    expect(t("Remove {name}'s access?", { name: "Bo" })).toBe("¿Quitar el acceso de Bo?");
    expect(t("Piece rates for {name}", { name: "Dana" })).toBe("Tarifas por pieza de Dana");
    expect(t("Storage: {size} (role)", { size: "2 GB" })).toBe("Almacenamiento: 2 GB (rol)");
    expect(t("More for {name}", { name: "Bo" })).toBe("Más acciones para Bo");
  });
});

describe("the admin-access security notes in Spanish", () => {
  it("translates the bell notice, names and custom roles as written", () => {
    const note = translateNotice("es", {
      kind: "security",
      title: "Someone was given admin access",
      body: "Dana Rojas made Bo Lee Admin. If this wasn't you, sign in, check Settings → People, and change your password.",
    });
    expect(note.title).toBe("Alguien recibió acceso de administrador");
    expect(note.body).toBe("Dana Rojas hizo a Bo Lee Administrador. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña.");
    const custom = translateNotice("es", {
      kind: "security",
      title: "Someone was given admin access",
      body: "Dana made the Night shift role, with admin access. If this wasn't you, sign in, check Settings → People, and change your password.",
    });
    expect(custom.body).toBe("Dana creó el rol Night shift, con acceso de administrador. Si no fuiste tú, inicia sesión, revisa Configuración → Personas y cambia tu contraseña.");
  });

  it("translates the activity line by its verb, built-in levels by the word list", () => {
    expect(activityText("es", { verb: "team.admin_access", summary: "Dana Rojas invited bo@x.com as Crew lead" })).toBe("Dana Rojas invitó a bo@x.com como Jefe de cuadrilla");
    expect(activityText("es", { verb: "team.admin_access", summary: "Dana made Bo Lee Admin" })).toBe("Dana hizo a Bo Lee Administrador");
    expect(activityText("es", { verb: "team.admin_access", summary: "Dana gave Bo their access back, as Office" })).toBe("Dana le devolvió el acceso a Bo, como Oficina");
    // A custom role's name is the business's own and passes through as written.
    expect(activityText("es", { verb: "team.admin_access", summary: "Dana made Bo Lee Night manager" })).toBe("Dana hizo a Bo Lee Night manager");
    // English untouched.
    expect(activityText("en", { verb: "team.admin_access", summary: "Dana made Bo Lee Admin" })).toBe("Dana made Bo Lee Admin");
  });

  it("leaves other security notices as they are", () => {
    const other = translateNotice("es", { kind: "security", title: "Stripe was disconnected", body: "Dana disconnected Stripe (acct_123). If this wasn't you, sign in and check your apps." });
    expect(other.title).toBe("Stripe was disconnected");
  });
});

describe("the team screens' server errors in Spanish", () => {
  it("translates the fixed errors the routes throw", () => {
    expect(translateError("es", "That person isn't on your team.")).toBe("Esa persona no está en tu equipo.");
    expect(translateError("es", "Only an owner can make someone an owner.")).toBe("Solo un dueño puede hacer a alguien dueño.");
    expect(translateError("es", "Too many reset links. Wait a while and try again.")).toBe("Demasiados enlaces de restablecimiento. Espera un rato e intenta de nuevo.");
    expect(translateError("es", "Enter your password to give someone admin access.")).toBe("Ingresa tu contraseña para dar acceso de administrador a alguien.");
  });

  it("leaves English exactly as it was", () => {
    expect(translateError("en", "That person isn't on your team.")).toBe("That person isn't on your team.");
  });
});
