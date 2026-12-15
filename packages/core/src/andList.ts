import { intlLocaleOf, type Translate } from "./i18n";

/** "a", "a and b", "a, b and c" in English as it has always read; Spanish joins its own way ("a, b y c"). */
export function andList(items: readonly string[], t: Translate): string {
  return t.locale === "en"
    ? items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : new Intl.ListFormat(intlLocaleOf(t.locale), { type: "conjunction" }).format(items);
}
/** "a", "a or b", "a, b or c" in English as it has always read; Spanish joins its own way ("a, b o c"). */
export function orList(items: readonly string[], t: Translate): string {
  return t.locale === "en"
    ? items.length <= 2 ? items.join(" or ") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`
    : new Intl.ListFormat(intlLocaleOf(t.locale), { type: "disjunction" }).format(items);
}
