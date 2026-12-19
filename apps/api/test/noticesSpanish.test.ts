/**
 * The notifications the server writes in English for the database to keep (lib/notify.ts noteSending, services/googleReviews.ts
 * and services/social.ts through note_review_access and note_meta_access) are read in each owner's and admin's own language,
 * by their shape (es/notices.ts). Each is written as the server really writes it, then read in Spanish; a change of wording on
 * the server, or a new shape, fails here until es/notices.ts follows.
 */
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateNotice } from "@crewtavo/core/i18n/patterns";
import type { Env } from "../src/env";
import { noteSending, resendProblem } from "../src/lib/notify";
import { APPROVAL_MESSAGE, LOCATION_PROBLEMS, NOT_ENABLED_MESSAGE, OWN_APP_APPROVAL_MESSAGE, SIGNIN_MESSAGE } from "@crewtavo/core/reviews";
import { problemMessage } from "../src/services/googleReviews";

installSpanish();
afterEach(() => {
  setLanguageChoice(false);
  vi.unstubAllGlobals();
});

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
};

/** What noteSending tells the database for one failure, as it writes it. */
async function warning(channel: "email" | "sms", result: { reason: string; status?: number; code?: number }, own: boolean | "quo" = false) {
  const told: Array<Record<string, string>> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes("/rpc/note_sending")) told.push(JSON.parse(String(init?.body)));
    return Response.json(null);
  });
  await noteSending(env, crypto.randomUUID(), channel, { sent: false, ...result }, own);
  expect(told).toHaveLength(1);
  return { kind: channel === "email" ? "email_failing" : "texts_failing", title: told[0]!.p_title!, body: told[0]!.p_body! };
}

describe("the warning that email or texts stopped going out", () => {
  it("is read in Spanish by an owner, whichever way it was worded", async () => {
    setLanguageChoice(true);
    const provider = await warning("email", { reason: resendProblem(500, "") });
    expect(translateNotice("es", provider)).toEqual({
      kind: "email_failing",
      title: "Los correos no están saliendo",
      body: "Los últimos correos no salieron. Resend tiene problemas en este momento. Intenta de nuevo en unos minutos. Las cotizaciones, facturas y recordatorios no le llegarán a nadie por correo hasta que se arregle, en Configuración → Correo.",
    });
  });

  it("reads a refused sign-in, which has no first sentence, and a reason nobody has put into Spanish", async () => {
    setLanguageChoice(true);
    const refused = await warning("email", { reason: resendProblem(401, "API key is invalid"), status: 401 });
    expect(refused.body).toMatch(/^Resend didn't accept this API key\./);
    const out = translateNotice("es", refused);
    expect(out.body).toMatch(/^Resend no aceptó esta clave de API\./);
    expect(out.body).toMatch(/Las cotizaciones, facturas y recordatorios/);
    // A reason that nobody has put into Spanish stays as it was, in a notice that is otherwise Spanish.
    const odd = await warning("email", { reason: "Something nobody has a line for." });
    expect(translateNotice("es", odd).body).toBe(`Los últimos correos no salieron. Something nobody has a line for. Las cotizaciones, facturas y recordatorios no le llegarán a nadie por correo hasta que se arregle, en Configuración → Correo.`);
  });

  it("reads each of the three ways texts can be fixed, and the first sentence's absence", async () => {
    setLanguageChoice(true);
    const server = translateNotice("es", await warning("sms", { reason: "Couldn't reach the text provider. Try again." }));
    expect(server.title).toBe("Los textos no están saliendo");
    expect(server.body).toBe("Los últimos textos no salieron. No se pudo conectar con el proveedor de textos. Intenta de nuevo. Los recordatorios y otros textos no le llegarán a nadie hasta que se arregle. Revisa la cuenta de Twilio y las claves de Twilio con las que se configuró este Crewtavo.");
    const twilio = translateNotice("es", await warning("sms", { reason: "There's nothing to text." }, true));
    expect(twilio.body).toMatch(/^Los últimos textos no salieron\. No hay nada que enviar por texto\. .*Revisa tu cuenta de Twilio .* en Aplicaciones → Twilio\.$/);
    const quo = translateNotice("es", await warning("sms", { reason: "Your Quo subscription has expired.", status: 401 }, "quo"));
    expect(quo.body).toMatch(/Tu suscripción a Quo venció\. .*Revisa tu espacio de trabajo de Quo .* en Aplicaciones → Quo si cambió su clave\.$/);
  });
});

describe("Google reviews needing the office", () => {
  const read = (title: string, body: string) => translateNotice("es", { kind: "review_access", title, body });

  it("reads every reason the server gives, in the words the Reviews screens use", () => {
    setLanguageChoice(true);
    for (const problem of [SIGNIN_MESSAGE, APPROVAL_MESSAGE, OWN_APP_APPROVAL_MESSAGE, NOT_ENABLED_MESSAGE, ...Object.values(LOCATION_PROBLEMS), problemMessage("pick", null), problemMessage("pick", "none")]) {
      const out = read("Google sign-in expired for your reviews", problem);
      expect(out.title).toBe("Venció el inicio de sesión de Google para tus reseñas");
      expect(out.body, problem).not.toBe(problem);
    }
  });

  it("reads the first sync, the sign-in, the location and the account", () => {
    setLanguageChoice(true);
    expect(read("Your Google reviews are in: 1,204 reviews, 4.8 average", "See them, and reply, in Marketing → Reviews.")).toMatchObject({
      title: "Tus reseñas de Google ya están: 1,204 reseñas, 4.8 de promedio",
      body: "Míralas y respóndelas en Marketing → Reseñas.",
    });
    expect(read("Your Google reviews are in: 1 review", "No reviews on Google yet. New ones show in Marketing → Reviews.").title).toBe("Tus reseñas de Google ya están: 1 reseña");
    expect(read("Your Google reviews are connected", "No reviews on Google yet. New ones show in Marketing → Reviews.").title).toBe("Tus reseñas de Google ya están conectadas");
    expect(read("Pick the location for your Google reviews", "Google lets Crewtavo in now. Pick the location whose reviews come in, in Apps → Google Business Profile.").body).toMatch(/^Google ya deja entrar a Crewtavo/);
    const none = read("Google reviews need another Google account", `${problemMessage("pick", "none")} Sign in with the one that does in Apps → Google Business Profile.`);
    expect(none.title).toBe("Las reseñas de Google necesitan otra cuenta de Google");
    expect(none.body).toMatch(/ Inicia sesión con la que sí lo hace en Aplicaciones → Google Business Profile\.$/);
    expect(none.body).not.toMatch(/Sign in with/);
  });

  it("still says what the server writes today (a change of its words fails here, not for a reader)", () => {
    const source = fs.readFileSync(new URL("../src/services/googleReviews.ts", import.meta.url), "utf8");
    for (const words of ["Google reviews need another Google account", "Pick the location for your Google reviews", "Google sign-in expired for your reviews", "Google reviews can't reach your location", "Your Google reviews are connected", "See them, and reply, in Marketing → Reviews.", "No reviews on Google yet. New ones show in Marketing → Reviews.", "Google lets Crewtavo in now. Pick the location whose reviews come in, in Apps → Google Business Profile.", " Sign in with the one that does in Apps → Google Business Profile."]) {
      expect(source, words).toContain(words);
    }
  });
});

describe("Facebook & Instagram needing the office", () => {
  it("is read in Spanish, with the day the access runs out as a date", () => {
    setLanguageChoice(true);
    const source = fs.readFileSync(new URL("../src/services/social.ts", import.meta.url), "utf8");
    for (const words of ["Facebook & Instagram needs signing in again", "Posts to your Page and Instagram stop until someone reconnects it in Apps.", "Reconnect Facebook & Instagram by ${by} so posts keep going", "Meta asks for a new sign-in every few months. Reconnect it in Apps."]) expect(source, words).toContain(words);
    expect(translateNotice("es", { kind: "social_failed", title: "Facebook & Instagram needs signing in again", body: "Posts to your Page and Instagram stop until someone reconnects it in Apps." })).toMatchObject({
      title: "Facebook e Instagram necesitan que vuelvas a iniciar sesión",
      body: "Las publicaciones en tu Página y en Instagram se detienen hasta que alguien lo vuelva a conectar en Aplicaciones.",
    });
    expect(translateNotice("es", { kind: "social_failed", title: "Reconnect Facebook & Instagram by Dec 19 so posts keep going", body: "Meta asks for a new sign-in every few months. Reconnect it in Apps." })).toMatchObject({
      title: "Vuelve a conectar Facebook e Instagram antes del 19 de dic para que las publicaciones sigan saliendo",
    });
  });
});
