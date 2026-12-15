import { msg, t } from "@/lib/i18n";

const KIND_TAGS: Record<string, string> = { deposit: msg("Deposit"), progress: msg("Progress"), retainage: msg("Retainage"), visits: msg("Visits") };

export const invoiceKindText = (kind: string | null | undefined): string | null => {
  const tag = kind ? KIND_TAGS[kind] : undefined;
  return tag ? t(tag) : null;
};
