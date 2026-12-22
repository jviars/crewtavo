/** A measurement's made-up label in the reader's language (core measuredLabels.ts, which an assistant's card says too). */
import { localizedMeasuredLabel as measuredLabel } from "@crewtavo/core/measuredLabels";
import { t } from "@/lib/i18n";

export const localizedMeasuredLabel = (label: string): string => measuredLabel(label, t);
