/**
 * A new business's starter roles and team chat words (core starterWords.ts) read in Spanish while
 * still as the database wrote them, and as written once the business renames them. The names are read
 * from the newest install_default_roles and chat_install, so a new or reworded starter fails here
 * until starterWords.ts and es/core.ts follow.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sqlFunction } from "../../../scripts/i18n.mjs";
import { setLanguageChoice, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { starterWords } from "../src/starterWords";

const quoted = (sql: string, re: RegExp) => [...sql.matchAll(re)].map((m) => m[1]!);

describe("a new business's starter roles and chat words", () => {
  beforeAll(() => installSpanish());
  afterEach(() => setLanguageChoice(false));

  it("knows every role and chat word the database starts a business with", () => {
    setLanguageChoice(true);
    const es = translator("es");
    const roles = quoted(sqlFunction("private.install_default_roles"), /\(p_company, '([^']+)', '[^']*', '\w+',/g);
    expect(roles).toEqual(["General manager", "Office manager", "Operations manager", "Foreman", "Employee"]);
    const chat = sqlFunction("private.chat_install");
    const words = [
      ...quoted(chat, /'announcement', '([^']+)', '([^']+)'/g),
      ...quoted(chat, /'announcement', '[^']+', '([^']+)'/g),
      ...quoted(chat, /'(Company|Crews|Office)'/g),
      ...quoted(chat, /'([A-Z][^']*\.)'/g),
    ];
    expect(words).toContain("Announcements");
    expect(words).toContain("Scheduling, quotes and billing.");
    for (const word of [...roles, ...words]) expect(starterWords(word, es), word).not.toBe(word);
  });

  it("reads them in Spanish, with a crew's own name as it is", () => {
    setLanguageChoice(true);
    const es = translator("es");
    expect(starterWords("Foreman", es)).toBe("Capataz");
    expect(starterWords("Crew lead", es)).toBe("Jefe de cuadrilla");
    expect(starterWords("Owner", es)).toBe("Dueño");
    expect(starterWords("Announcements", es)).toBe("Anuncios");
    expect(starterWords("Crews", es)).toBe("Cuadrillas");
    expect(starterWords("Everything for North crew.", es)).toBe("Todo lo de North crew.");
  });

  it("leaves what the business typed as typed", () => {
    setLanguageChoice(true);
    const es = translator("es");
    expect(starterWords("Lead mower", es)).toBe("Lead mower");
    expect(starterWords("foreman", es)).toBe("foreman");
    expect(starterWords("Everything for the north side", es)).toBe("Everything for the north side");
  });

  it("changes nothing in English, or with language choice off", () => {
    const en = translator("en");
    for (const word of ["General manager", "Foreman", "Owner", "Announcements", "Everything for North crew."]) {
      expect(starterWords(word, en)).toBe(word);
      expect(starterWords(word, translator("es"))).toBe(word);
    }
  });
});
