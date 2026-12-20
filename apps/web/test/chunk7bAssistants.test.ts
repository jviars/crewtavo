/**
 * Milestone 7b's AI assistants settings in Spanish: the connections and what each may change, the
 * company's limits, models and budgets, a person's own ChatGPT plan. The access summaries compose in
 * Spanish with the areas' own names, the activity's tool labels read as the assistant's past tense,
 * the plan sign-in's refusals have their Spanish, and English stays exactly as it was.
 */
import { describeAssistantAccess } from "@crewtavo/core/assistants";
import { setLanguageChoice, setLocale, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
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

describe("assistant access in Spanish", () => {
  it("sums up what a connection may change, English unchanged", () => {
    expect(describeAssistantAccess({ level: "full", areas: [] })).toBe("Full access");
    expect(describeAssistantAccess({ level: "full_no_money", areas: [] })).toBe("Full access, no money");
    expect(describeAssistantAccess({ level: "areas", areas: ["prices", "crews"] })).toBe("Can change: Price list and job prices, Crews");
    expect(describeAssistantAccess({ level: "read", areas: [] })).toBe("Read only");
    spanish();
    expect(describeAssistantAccess({ level: "full", areas: [] })).toBe("Acceso completo");
    expect(describeAssistantAccess({ level: "full_no_money", areas: [] })).toBe("Acceso completo, sin dinero");
    expect(describeAssistantAccess({ level: "areas", areas: ["prices", "crews"] })).toBe("Puede cambiar: Lista de precios y precios de trabajos, Cuadrillas");
    expect(describeAssistantAccess({ level: "read", areas: [] })).toBe("Solo lectura");
  });

  it("composes the saved message with the areas' translated names, lowercased in mid-sentence", () => {
    spanish();
    const t = translator("es");
    expect(t("{name} can change {areas} now", { name: "Claude", areas: "clientes y propiedades, cuadrillas" })).toBe("Claude puede cambiar clientes y propiedades, cuadrillas ahora");
    expect(t("{name} can only read now", { name: "ChatGPT" })).toBe("ChatGPT solo puede leer ahora");
    expect(t("{name} has full access, without money, now", { name: "Claude" })).toBe("Claude tiene acceso completo, sin dinero, ahora");
    setLocale("en");
    const en = translator("en");
    expect(en("{name} can change {areas} now", { name: "Claude", areas: "clients and properties" })).toBe("Claude can change clients and properties now");
  });

  it("disconnects from your own account or someone else's with different sentences", () => {
    spanish();
    const t = translator("es");
    expect(t("Disconnect {name} from your sign-in?", { name: "Claude" })).toBe("¿Desconectar Claude de tu cuenta?");
    expect(t("Disconnect {name} from {person}'s sign-in?", { name: "Claude", person: "Ana" })).toBe("¿Desconectar Claude de la cuenta de Ana?");
    expect(t("It stops working with Crewtavo for you. You can connect it again, and it starts out only reading.")).toBe("Deja de funcionar con Crewtavo para ti. Lo puedes volver a conectar, y empieza solo leyendo.");
    expect(t("It stops working with Crewtavo for {person}. They can connect it again, and it starts out only reading.", { person: "Ana" })).toBe("Deja de funcionar con Crewtavo para Ana. Lo puede volver a conectar, y empieza solo leyendo.");
  });

  it("reads the activity's tool labels as what the assistant did", () => {
    spanish();
    const t = translator("es");
    expect(t("Searched clients")).toBe("Buscó clientes");
    expect(t("Scheduled a visit")).toBe("Agendó una visita");
    expect(t("Wrote off an invoice")).toBe("Dio de baja una factura");
    expect(t("Clocked someone in")).toBe("Marcó la entrada de alguien");
    expect(t("Changed weather rules")).toBe("Cambió las reglas del clima");
    setLocale("en");
    const en = translator("en");
    expect(en("Searched clients")).toBe("Searched clients");
  });
});

describe("the company's AI setup in Spanish", () => {
  it("counts models and the chosen ones with their plurals", () => {
    spanish();
    const t = translator("es");
    expect(t.plural(1, { one: "{count} model", other: "{count} models" })).toBe("1 modelo");
    expect(t.plural(4, { one: "{count} model", other: "{count} models" })).toBe("4 modelos");
    expect(t.plural(1, { one: "{count} name", other: "{count} names" })).toBe("1 nombre");
    expect(t.plural(3, { one: "{count} name", other: "{count} names" })).toBe("3 nombres");
    // English writes "1 chosen" the same as several; Spanish doesn't.
    expect(t.plural(1, { one: "{count} chosen", other: "{count} chosen" })).toBe("1 elegido");
    expect(t.plural(2, { one: "{count} chosen", other: "{count} chosen" })).toBe("2 elegidos");
    setLocale("en");
    const en = translator("en");
    expect(en.plural(1, { one: "{count} chosen", other: "{count} chosen" })).toBe("1 chosen");
  });

  it("reads the limits and the budgets in Spanish", () => {
    spanish();
    const t = translator("es");
    expect(t("Ask first")).toBe("Preguntar primero");
    expect(t("Make changes")).toBe("Hacer cambios");
    expect(t("{used} of {budget}", { used: "$4.15", budget: "$20" })).toBe("$4.15 de $20");
    expect(t("{amount}, never limited", { amount: "$31" })).toBe("$31, nunca limitado");
    expect(t("Used up this month")).toBe("Se acabó este mes");
  });
});

describe("the ChatGPT plan in Spanish", () => {
  it("translates the sign-in's refusals as the server composes them", () => {
    spanish();
    expect(translateError("es", "ChatGPT didn't finish the sign-in. Press Continue with ChatGPT and try again.")).toBe("ChatGPT no terminó el inicio de sesión. Presiona Continuar con ChatGPT e intenta de nuevo.");
    expect(translateError("es", "That sign-in code was used already or has run out. Press Continue with ChatGPT and try again.")).toBe("Ese código de acceso ya se usó o venció. Presiona Continuar con ChatGPT e intenta de nuevo.");
    expect(translateError("es", "This server is set to use gpt-5.2 (OPENAI_MODEL), so the model can't be changed here.")).toBe("Este servidor está puesto para usar gpt-5.2 (OPENAI_MODEL), así que el modelo no se puede cambiar aquí.");
    expect(translateError("es", "Connect your ChatGPT plan first.")).toBe("Primero conecta tu plan de ChatGPT.");
    expect(translateError("en", "Connect your ChatGPT plan first.")).toBe("Connect your ChatGPT plan first.");
  });

  it("keeps the words OpenAI asks for, in Spanish where people read them", () => {
    spanish();
    const t = translator("es");
    expect(t("Manage usage")).toBe("Administrar uso");
    expect(t("Complete eligible AI requests in this app with usage included in your ChatGPT plan or credits balance.")).toBe("Completa las solicitudes de IA elegibles en esta app con el uso incluido en tu plan de ChatGPT o tu saldo de créditos.");
  });
});
