import { intlLocaleOf, type Translate } from "./i18n";

/** "a", "a and b", "a, b and c" in English as it has always read; Spanish joins its own way ("a, b y c"). */
export function andList(items: readonly string[], t: Translate): string {
  return t.locale === "en"
    ? items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : new Intl.ListFormat(intlLocaleOf(t.locale), { type: "conjunction" }).format(items);
}
