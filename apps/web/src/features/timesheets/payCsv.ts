/**
 * Timesheets → Pay's download: one row per person with hours, hourly pay, piece pay (job pay done in
 * the period, per square, per job or per day), commission and all of it together, the mileage paid
 * back with it (business trips in their own cars, where the business pays mileage back), and how they
 * were paid. Also what each person's pay is made of, as the People table draws it (payParts). Kept
 * apart from the screen so it's tested on its own (test/jobPay.test.ts).
 */
import type { CommissionEntry } from "@crewtavo/core/commissions";
import { msg, t } from "@/lib/i18n";

export interface PayPerson {
  user_id: string;
  name: string;
  hours: number;
  break_hours: number;
  overtime_hours: number;
  hourly_amount: number;
  piece_amount: number;
  /** Commission earned in the period, minus what was taken back (commissions.ts). */
  commission_amount: number;
  amount: number;
  /** Business trips in their own car the period pays back, and what that comes to (not wages). */
  mileage_distance?: number;
  mileage_amount?: number;
  /** Pay and mileage together: what marking them paid records. */
  total?: number;
  unapproved_hours: number;
  running: boolean;
  /** Hours in these dates they were paid for with another period: not in hours or amount, and not owed. */
  already_paid_hours?: number;
  piece: Array<{ id: string; job_id: string; job_number: number | null; job_title: string; total: number; status: string; earned_on: string | null }>;
  /** The commission entries the period pays: the person's statement. */
  commission?: CommissionEntry[];
  paid: { paid_amount: number | null; piece_amount?: number | null; method: string | null; reference: string | null; paid_at: string | null } | null;
}

export const PAY_COLUMNS = [
  { key: "person", label: msg("Person") },
  { key: "hours", label: msg("Approved hours") },
  { key: "overtime", label: msg("Hours over 40 a week") },
  { key: "breaks", label: msg("Breaks (unpaid)") },
  { key: "hourly", label: msg("Hourly pay at their rate") },
  { key: "piece", label: msg("Piece pay") },
  { key: "commission", label: msg("Commission") },
  { key: "amount", label: msg("Total pay") },
  { key: "mileage_distance", label: msg("Business distance paid back") },
  { key: "mileage", label: msg("Mileage paid back") },
  { key: "total", label: msg("Pay and mileage") },
  { key: "paid", label: msg("Paid") },
  { key: "method", label: msg("How") },
  { key: "reference", label: msg("Reference") },
  { key: "not_approved", label: msg("Hours not approved") },
  { key: "already_paid", label: msg("Hours paid with another period") },
] as const;

export function payRows(people: readonly PayPerson[], methodLabel: (m: string | null) => string) {
  return people.map((p) => ({
    person: p.name,
    hours: p.hours.toFixed(2),
    overtime: p.overtime_hours.toFixed(2),
    breaks: p.break_hours.toFixed(2),
    hourly: p.hourly_amount.toFixed(2),
    piece: p.piece_amount.toFixed(2),
    commission: (p.commission_amount ?? 0).toFixed(2),
    amount: p.amount.toFixed(2),
    mileage_distance: (p.mileage_distance ?? 0).toFixed(1),
    mileage: (p.mileage_amount ?? 0).toFixed(2),
    total: totalOf(p).toFixed(2),
    paid: p.paid?.paid_amount?.toFixed(2) ?? "",
    method: methodLabel(p.paid?.method ?? null),
    reference: p.paid?.reference ?? "",
    not_approved: p.unapproved_hours.toFixed(2),
    already_paid: (p.already_paid_hours ?? 0).toFixed(2),
  }));
}

/** Their pay and the mileage paid back with it. */
export const totalOf = (p: Pick<PayPerson, "amount" | "total">) => p.total ?? p.amount;

/** Someone with hours, piece pay, commission or mileage still owed in the period: what marking it paid covers. */
export const owedFor = (p: Pick<PayPerson, "hours" | "piece_amount" | "mileage_amount"> & { commission_amount?: number }) =>
  p.hours > 0 || p.piece_amount > 0 || (p.commission_amount ?? 0) !== 0 || (p.mileage_amount ?? 0) > 0;

/**
 * Of the people being marked paid, who still has time that isn't approved or a clock running (the
 * server refuses the lot until it is), including someone owed only piece pay so far.
 */
export const waitingFor = <T extends Pick<PayPerson, "unapproved_hours" | "running">>(people: readonly T[]) => people.filter((p) => p.unapproved_hours > 0 || p.running);

/** "Job #12 Smith roof, $234.80" for each job someone's piece pay is from. */
export const pieceJobs = (p: Pick<PayPerson, "piece">, money: (n: number) => string) =>
  p.piece.map((x) => `${x.job_number ? `${t("Job #{number}", { number: x.job_number })} ` : ""}${x.job_title}, ${money(x.total)}`).join(" · ");

/** The parts of someone's pay the People table draws, in its order: only the ones that come to something. */
export type PayPart = "hourly" | "piece" | "commission" | "mileage";
export function payParts(p: Pick<PayPerson, "hourly_amount" | "piece_amount" | "commission_amount" | "mileage_amount">): Array<{ key: PayPart; value: number }> {
  const parts: Array<{ key: PayPart; value: number }> = [
    { key: "hourly", value: p.hourly_amount },
    { key: "piece", value: p.piece_amount },
    { key: "commission", value: p.commission_amount ?? 0 },
    { key: "mileage", value: p.mileage_amount ?? 0 },
  ];
  return parts.filter((x) => x.value > 0);
}
