/**
 * Timesheets → Pay (Timesheets-Pay.dc.html): the period (chips for the usual ones, or any dates), its
 * figures, a warning while someone's time still needs approving (with a link to their week), then a
 * table of each person: approved hours with the hours over 40 in a week marked (counted for the
 * payroll service; breaks aren't paid), and what their pay is made of, hourly, piece pay (per square,
 * per job or per day, from work done on jobs in it), commission (with each person's statement, and
 * the rates: Commissions.tsx) and the mileage paid back with it (business trips in their own cars,
 * where the business pays mileage back: Settings → Company → Time clock), each drawn only where it
 * comes to something. Then marking them paid once the business has paid them through its own payroll
 * or bank, and the periods paid before. Crewtavo moves no money. The same work as AI assistants' pay
 * tools (apps/api/src/services/pay.ts).
 */
import { breakPay, SHORT_BREAK_MINUTES, type BreakPay } from "@crewtavo/core/breaks";
import { businessCountry } from "@crewtavo/core/countries";
import { distanceUnit } from "@crewtavo/core/mileage";
import { mondayOf, STATE_OVERTIME_NOTE } from "@crewtavo/core/pay";
import { ROLE_LABELS, type Role } from "@crewtavo/core/roles";
import { localDate, zonedTimeToUtc } from "@crewtavo/core/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState, type FormEvent, type ReactNode } from "react";
import { Face } from "@/components/ui/Avatar";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Loading, SectionSkeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { downloadCsv, toCsv } from "@/lib/csv";
import { addDaysIso, dateLocale, formatMoney, formatMoneyCents, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { memberName } from "../subs/memberName";
import { distanceLabel } from "./mileageData";
import { owedFor, PAY_COLUMNS, payParts, payRows, pieceJobs, totalOf, waitingFor, type PayPart, type PayPerson } from "./payCsv";
import type { TeamMember } from "./weekData";
import { inEnglish, msg, t } from "@/lib/i18n";
import styles from "./Timesheets.module.css";
import { Select } from "@/components/ui/Select";
import { CommissionRates, CommissionStatement } from "./Commissions";

type PersonPay = PayPerson;
interface Summary { from: string; to: string; period_id: string | null; status: string; people: PersonPay[]; hours: number; hourly_amount: number; piece_amount: number; commission_amount?: number; amount: number; mileage_distance?: number; mileage_amount?: number; mileage_rate?: number | null; mileage_carried?: number; total?: number; overtime_hours: number; overtime_note: string | null; unapproved_hours: number; running_clocks: number }
interface Period { id: string; starts_on: string; ends_on: string; status: string; paid_at?: string | null; paid_total: number; lines: Array<{ user_id: string; name: string; paid_at?: string | null }> }

/** How the company pays breaks (Settings → Company), as the note under a period says it. */
const breakRuleWords = (kind: BreakPay) =>
  kind === "short_paid"
    ? t("Breaks of {minutes} minutes or less are paid; longer ones aren't.", { minutes: SHORT_BREAK_MINUTES })
    : kind === "paid"
      ? t("Breaks are paid.")
      : t("Breaks aren't paid.");

const METHODS = [
  ["direct_deposit", msg("Direct deposit")],
  ["payroll_service", msg("Payroll service")],
  ["check", msg("Check")],
  ["cash", msg("Cash")],
  ["other", msg("Other")],
] as const;
const methodLabel = (m: string | null) => { const hit = METHODS.find(([k]) => k === m); return hit ? t(hit[1]) : m ?? ""; };
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone: "UTC" });

/** Each part of pay: its color (Timesheets.module.css), its name in the key and in a person's words, and how its money reads. */
const PARTS: Record<PayPart, { color: string; key: string; words: string; money: (n: number) => string }> = {
  hourly: { color: "var(--ts-hourly)", key: msg("Hourly"), words: msg("hourly"), money: formatMoney },
  piece: { color: "var(--ts-piece)", key: msg("Piece pay"), words: msg("piece pay"), money: formatMoney },
  commission: { color: "var(--ts-commission)", key: msg("Commission"), words: msg("commission"), money: formatMoney },
  mileage: { color: "var(--ts-miles)", key: msg("Mileage"), words: msg("mileage"), money: formatMoney },
};
const signedMoney = (n: number) => (n < 0 ? `−${formatMoney(-n)}` : formatMoney(n));

export function PayPeriods({ header, team, onOpenWeek }: { header: (actions: ReactNode) => ReactNode; team: TeamMember[]; onOpenWeek: (userId: string, monday: string) => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const tz = session.company.timezone;
  const today = todayIn(tz);
  const lastMonday = addDaysIso(mondayOf(today), -7);
  const presets = [
    { label: t("Last week"), from: lastMonday, to: addDaysIso(lastMonday, 6) },
    { label: t("This week"), from: mondayOf(today), to: addDaysIso(mondayOf(today), 6) },
    { label: t("Last 2 weeks"), from: addDaysIso(lastMonday, -7), to: addDaysIso(lastMonday, 6) },
    { label: t("This month"), from: `${today.slice(0, 7)}-01`, to: addDaysIso(`${addDaysIso(`${today.slice(0, 7)}-01`, 32).slice(0, 7)}-01`, -1) },
    { label: t("Last month"), from: `${addDaysIso(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`, to: addDaysIso(`${today.slice(0, 7)}-01`, -1) },
  ];
  const [range, setRange] = useState({ from: presets[0].from, to: presets[0].to });
  const [marking, setMarking] = useState(false);
  const [statementOf, setStatementOf] = useState<PersonPay | null>(null);
  const [rates, setRates] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const key = ["pay", session.company.id, range.from, range.to];
  const summary = useQuery({ queryKey: key, queryFn: () => api.get<Summary>(`/pay/summary?from=${range.from}&to=${range.to}`) });
  const history = useQuery({ queryKey: ["pay-periods", session.company.id], queryFn: () => api.get<Period[]>("/pay/periods") });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["pay", session.company.id] });
    queryClient.invalidateQueries({ queryKey: ["pay-periods", session.company.id] });
  };
  const unmark = useMutation({
    meta: { success: t("Paid mark taken back. Their time can be changed again.") },
    mutationFn: () => api.post("/pay/unmark-paid", range),
    onSuccess: refresh,
  });

  const d = summary.data;
  // Your own pay is an owner's to mark paid, as your pay rate is (the server and the database hold to it).
  const mine = (p: PersonPay) => p.user_id === session.userId && session.role !== "owner";
  // Everyone still owed, your own pay included: what the period still has to pay.
  const owed = d ? d.people.filter((p) => owedFor(p) && !p.paid) : [];
  // Those you can mark paid yourself.
  const unpaid = owed.filter((p) => !mine(p));
  const ownLeft = owed.some(mine);
  // Marking paid is refused while anyone it marks has time not approved (piece pay alone included).
  const waiting = waitingFor(unpaid);
  const piece = (d?.piece_amount ?? 0) > 0;
  const commission = Boolean(d?.people.some((p) => (p.commission_amount ?? 0) !== 0 || (p.commission?.length ?? 0) > 0));
  const anyPaid = Boolean(d?.people.some((p) => p.paid));
  const stillOwed = owed.reduce((s, p) => s + totalOf(p), 0);
  // Mileage paid back with pay: shown once the business pays it back, or a period paid some.
  const unit = distanceUnit(businessCountry(session.company));
  const mileage = (d?.mileage_amount ?? 0) > 0 || d?.mileage_rate != null;
  const perUnit = (rate: number) => (rate < 1 ? `${Math.round(rate * 1000) / 10}¢` : formatMoneyCents(rate));
  const exportCsv = () => d && downloadCsv(`pay-${d.from}-to-${d.to}.csv`, inEnglish(() => toCsv(payRows(d.people, methodLabel), [...PAY_COLUMNS])));
  const takeBack = async () => (await confirm({ title: t("Take back the paid mark?"), body: t("Everyone in this period goes back to not paid, and their time can be changed again. Nothing is paid or refunded."), confirmLabel: t("Take it back") })) && unmark.mutate();
  const preset = presets.find((p) => p.from === range.from && p.to === range.to)?.label ?? "";
  const member = (id: string) => team.find((m) => m.user_id === id);
  const face = (id: string, name: string) => (
    <span className={cx("avatar", styles.face)} style={{ background: member(id)?.profile?.color ?? "var(--avatar)" }} aria-hidden="true"><Face name={memberName(member(id), name)} photo={member(id)?.profile?.avatar_url} /></span>
  );
  /** Under a name: "Crew lead · $28 an hour". */
  const roleLine = (id: string) => {
    const m = member(id);
    if (!m) return null;
    const role = m.role && m.role in ROLE_LABELS && !m.sub ? t(ROLE_LABELS[m.role as Role]) : null;
    return [role, m.labor_rate ? t("{rate} an hour", { rate: formatMoneyCents(Number(m.labor_rate)).replace(/\.00$/, "") }) : null].filter(Boolean).join(" · ") || null;
  };
  // Their week with the time still to approve: the week of the first entry in the period not yet approved.
  const openWeek = async (userId: string) => {
    setOpening(userId);
    try {
      const start = zonedTimeToUtc(range.from, "00:00", tz).toISOString();
      const end = zonedTimeToUtc(addDaysIso(range.to, 1), "00:00", tz).toISOString();
      const first = unwrap(await supabase().from("time_entries").select("started_at").eq("company_id", session.company.id).eq("user_id", userId).is("approved_at", null).gte("started_at", start).lt("started_at", end).order("started_at").limit(1));
      onOpenWeek(userId, mondayOf(first[0] ? localDate(new Date(first[0].started_at), tz) : range.from));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Couldn't open their week."));
    } finally {
      setOpening(null);
    }
  };

  const actions = (
    <>
      <Menu
        title={t("Pay")}
        items={[
          { label: t("Download as spreadsheet"), icon: "download", hidden: !d?.people.length, onSelect: exportCsv },
          { label: t("Commission rates"), icon: "percent", onSelect: () => setRates(true) },
          { separator: true, hidden: !anyPaid },
          { label: t("Take back paid"), icon: "undo", hidden: !anyPaid, disabled: unmark.isPending, onSelect: () => void takeBack() },
        ]}
      />
      {d && unpaid.length > 0 && <Button variant="primary" icon="check" disabled={waiting.length > 0} title={waiting.length ? t("Approve everyone's time first") : undefined} onClick={() => setMarking(true)}>{t("Mark paid")}</Button>}
    </>
  );

  const people = d?.people ?? [];
  const widestHours = Math.max(0, ...people.map((p) => p.hours + p.unapproved_hours));
  const widestPay = Math.max(0, ...people.map((p) => totalOf(p)));
  const shownParts = (Object.keys(PARTS) as PayPart[]).filter((k) => people.some((p) => payParts(p).some((x) => x.key === k)));
  const anyOver = people.some((p) => p.overtime_hours > 0);
  const anyWaiting = people.some((p) => p.unapproved_hours > 0);
  const totalHours = people.reduce((s, p) => s + p.hours, 0);
  const totalPay = people.reduce((s, p) => s + totalOf(p), 0);
  const pct = (n: number, of: number) => `${of > 0 ? ((n / of) * 100).toFixed(1) : 0}%`;
  const openButton = (p: PersonPay, label: ReactNode) => (
    <button type="button" className={styles.linkButton} disabled={opening === p.user_id} onClick={() => void openWeek(p.user_id)}>{label}</button>
  );

  return (
    <>
      {header(actions)}
      <div className={cx(styles.page, "m-grouped")}>
        <div className={styles.periodBar}>
          <div className={styles.periodChips} role="group" aria-label={t("Period")}>
            {presets.map((p) => (
              <button key={p.label} type="button" className={styles.periodChip} aria-pressed={preset === p.label} onClick={() => setRange({ from: p.from, to: p.to })}>{p.label}</button>
            ))}
          </div>
          <div className={styles.dates}>
            <input className="input" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} aria-label={t("From")} />
            <span className="muted">{t("to")}</span>
            <input className="input" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} aria-label={t("To")} />
          </div>
        </div>

        {summary.isPending && <Loading className={styles.page}><StatsSkeleton count={4} /><SectionSkeleton rows={4} /></Loading>}
        {summary.error && <ErrorState error={summary.error} onRetry={() => summary.refetch()} />}
        {d && !d.people.length && <div className={styles.empty}><EmptyState icon="clock" title={mileage ? t("No time, piece pay, commission or mileage in this period") : t("No time, piece pay or commission in this period")} /></div>}
        {d && d.people.length > 0 && (
          <>
            <StatStrip label={t("Pay for {from} – {to}", { from: dayLabel(d.from), to: dayLabel(d.to) })}>
              <Stat label={t("Approved hours")} value={`${d.hours.toFixed(2)} h`} note={d.overtime_hours > 0 ? t("{hours} h over 40, for your payroll service", { hours: d.overtime_hours.toFixed(1) }) : `${dayLabel(d.from)} – ${dayLabel(d.to)}`} />
              <Stat
                label={t("Pay")}
                value={formatMoney(d.amount)}
                note={piece || commission ? [piece && t("{amount} piece pay", { amount: formatMoney(d.piece_amount) }), commission && t("{amount} commission", { amount: formatMoneyCents(d.commission_amount ?? 0) })].filter(Boolean).join(" · ") : t("At each person's rate")}
              />
              {mileage && <Stat label={t("Mileage paid back")} value={formatMoneyCents(d.mileage_amount ?? 0)} note={d.mileage_rate != null ? t("{distance} at {rate}", { distance: distanceLabel(d.mileage_distance ?? 0, unit), rate: perUnit(d.mileage_rate) }) : distanceLabel(d.mileage_distance ?? 0, unit)} />}
              <Stat label={t("Still to pay")} value={formatMoney(stillOwed)} note={owed.length ? t.plural(owed.length, { one: "{count} person", other: "{count} people" }, { count: owed.length }) : t("Everyone's paid")} />
            </StatStrip>
            {ownLeft && (
              <div className="callout callout-info">
                <Icon name="info" size={16} />
                <div className="grow">{t("An owner marks your own pay paid.")}</div>
              </div>
            )}
            {waiting.length > 0 && (
              <div className={styles.warn} role="status">
                <Icon name="alert" size={18} />
                <span className={styles.warnText}>
                  {t("Approve everyone's time before marking the period paid.")}{" "}
                  {waiting.map((p, i) => (
                    <Fragment key={p.user_id}>
                      {i > 0 && (i === waiting.length - 1 ? t(" and ") : ", ")}
                      {waiting.length > 1 ? openButton(p, <b>{p.name}</b>) : <b>{p.name}</b>} {p.running ? t("has a clock running") : t("has {hours} h not approved", { hours: p.unapproved_hours.toFixed(2) })}
                    </Fragment>
                  ))}
                  .
                </span>
                {waiting.length === 1 && openButton(waiting[0]!, t("Open their week"))}
              </div>
            )}

            <section aria-labelledby="pay-people">
              <div className={styles.sectionHead}>
                <h2 id="pay-people">{t("People")} <span className={styles.count}>{people.length}</span></h2>
                {commission && <span>{t("choose Statement to see someone's commission")}</span>}
              </div>
              <table className={styles.payTable}>
                <caption className="sr-only">{t("Pay for {from} – {to}", { from: dayLabel(d.from), to: dayLabel(d.to) })}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("Person")}</th>
                    <th scope="col">{t("Approved hours")}</th>
                    <th scope="col">{t("Made up of")}</th>
                    <th scope="col">{t("Status")}</th>
                    <th scope="col" className={styles.num}>{t("Pay")}</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => {
                    const parts = payParts(p);
                    const regular = Math.max(0, p.hours - p.overtime_hours);
                    const words = [
                      // Someone paid only commission (an owner selling, say) has no hourly pay to show.
                      ...(p.hours > 0 || p.hourly_amount !== 0 ? [t("{amount} hourly", { amount: PARTS.hourly.money(p.hourly_amount) })] : []),
                      ...(piece ? [p.piece_amount > 0 ? t("{amount} piece pay", { amount: formatMoney(p.piece_amount) }) : t("no piece pay")] : []),
                      ...((p.commission_amount ?? 0) !== 0 ? [t("{amount} commission", { amount: signedMoney(p.commission_amount) })] : []),
                      ...((p.mileage_amount ?? 0) > 0 ? [t("{amount} mileage", { amount: formatMoney(p.mileage_amount!) })] : []),
                    ];
                    const quiet = [
                      (p.already_paid_hours ?? 0) > 0 && t("{hours} h already paid", { hours: p.already_paid_hours!.toFixed(2) }),
                      p.break_hours > 0 && t("{hours} h unpaid breaks", { hours: p.break_hours.toFixed(1) }),
                    ].filter(Boolean).join(" · ");
                    return (
                      <tr key={p.user_id}>
                        <th scope="row">
                          <span className={styles.payWho}>
                            {face(p.user_id, p.name)}
                            <span className={styles.whoText}>
                              <span className={styles.whoName}>{p.name}</span>
                              {roleLine(p.user_id) && <small>{roleLine(p.user_id)}</small>}
                            </span>
                          </span>
                        </th>
                        <td className={styles.payHoursCell}>
                          <span className={styles.payHours}>
                            <span><b>{p.hours.toFixed(2)} h</b>{p.overtime_hours > 0 ? t(" · {hours} over 40", { hours: p.overtime_hours.toFixed(1) }) : ""}</span>
                            <span
                              className={styles.hoursBar}
                              role="img"
                              aria-label={[t("{hours} h at their rate", { hours: regular.toFixed(2) }), p.overtime_hours > 0 && t("{hours} h over 40", { hours: p.overtime_hours.toFixed(2) }), p.unapproved_hours > 0 && t("{hours} h not approved", { hours: p.unapproved_hours.toFixed(2) })].filter(Boolean).join(", ")}
                            >
                              {regular > 0 && <i style={{ width: pct(regular, widestHours), background: "var(--ts-hourly)" }} />}
                              {p.overtime_hours > 0 && <i style={{ width: pct(p.overtime_hours, widestHours), background: "var(--ts-over)" }} />}
                              {p.unapproved_hours > 0 && <i data-waiting="" style={{ width: pct(p.unapproved_hours, widestHours) }} />}
                            </span>
                            {quiet && <small>{quiet}</small>}
                          </span>
                        </td>
                        <td className={styles.madeCell}>
                          <span className={styles.made}>
                            {parts.length > 0 && (
                              <span className={styles.madeBar} aria-hidden="true" style={{ width: pct(totalOf(p), widestPay) }}>
                                {parts.map((x) => <i key={x.key} style={{ flexGrow: x.value, background: PARTS[x.key].color }} />)}
                              </span>
                            )}
                            <span>
                              {words.join(" · ") || t("Nothing yet")}
                              {(p.commission?.length ?? 0) > 0 && <> · <button type="button" className={styles.linkButton} onClick={() => setStatementOf(p)}>{t("Statement")}</button></>}
                            </span>
                            {p.piece.length > 0 && <small className={styles.pieceJobs} title={pieceJobs(p, formatMoneyCents)}>{pieceJobs(p, formatMoneyCents)}</small>}
                          </span>
                        </td>
                        <td className={styles.payStatus}>
                          {p.paid ? (
                            <span className={styles.chip} data-tone="good" title={[methodLabel(p.paid.method), p.paid.reference].filter(Boolean).join(" · ")}>{t("Paid {amount}", { amount: formatMoney(p.paid.paid_amount) })}</span>
                          ) : p.unapproved_hours > 0 || p.running ? (
                            <span className={styles.chip} data-tone="amber">{p.running ? t("Clock running") : t("{hours} h to approve", { hours: p.unapproved_hours.toFixed(2) })}</span>
                          ) : owedFor(p) ? (
                            <span className={styles.chip}>{t("Not paid yet")}</span>
                          ) : (p.already_paid_hours ?? 0) > 0 ? (
                            <span className={styles.chip} data-tone="good">{t("Already paid")}</span>
                          ) : null}
                        </td>
                        <td className={cx(styles.num, styles.payAmount)}>{formatMoneyCents(totalOf(p))}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td>{t.plural(people.length, { one: "{count} person", other: "{count} people" }, { count: people.length })}</td>
                    <td>{totalHours.toFixed(2)} h</td>
                    <td />
                    <td />
                    <td className={styles.num}>{formatMoneyCents(totalPay)}</td>
                  </tr>
                </tfoot>
              </table>
              <div className={styles.key}>
                {shownParts.map((k) => <span key={k}><i style={{ background: PARTS[k].color }} />{t(PARTS[k].key)}</span>)}
                {anyOver && <span><i className={styles.keyLine} style={{ background: "var(--ts-over)" }} />{t("Hours over 40")}</span>}
                {anyWaiting && <span><i data-waiting="" />{t("Not approved")}</span>}
              </div>
              <p className={styles.note}>
                {piece && commission
                  ? t("Approved time at each person's pay rate, plus piece pay for work done on jobs in this period, plus commission earned in it.")
                  : piece
                    ? t("Approved time at each person's pay rate, plus piece pay for work done on jobs in this period.")
                    : commission
                      ? t("Approved time at each person's pay rate, plus commission earned in it.")
                      : t("Approved time at each person's pay rate.")}{" "}{breakRuleWords(breakPay(session.company.settings))}{" "}
                {t(d.overtime_note ?? msg("Hours over 40 in a week are shown for your payroll service; the amounts here are at straight time."))}{" "}
                {t(STATE_OVERTIME_NOTE)}
                {d.people.some((p) => (p.already_paid_hours ?? 0) > 0) && t(" Hours already paid with another period aren't counted again.")}
                {d.mileage_rate != null && (unit === "mi" ? t(" Business trips in their own cars are paid back on top, at {rate} a mile; trips in a company truck aren't.", { rate: perUnit(d.mileage_rate) }) : t(" Business trips in their own cars are paid back on top, at {rate} a kilometre; trips in a company truck aren't.", { rate: perUnit(d.mileage_rate) }))}
                {(d.mileage_carried ?? 0) > 0 && ` ${t("{distance} of the mileage is from trips logged for days that had already been paid, so this period pays them back.", { distance: distanceLabel(d.mileage_carried!, unit) })}`}
                {" "}{t("Crewtavo moves no money: mark the period paid once you've paid everyone.")}
              </p>
            </section>
          </>
        )}

        {Boolean(history.data?.length) && (
          <section aria-labelledby="pay-paid">
            <div className={styles.sectionHead}>
              <h2 id="pay-paid">{t("Paid periods")} <span className={styles.count}>{history.data!.length}</span></h2>
            </div>
            <div className={styles.paidList}>
              {history.data!.map((p) => {
                const at = p.paid_at ?? p.lines.map((l) => l.paid_at).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null;
                return (
                  <button key={p.id} type="button" className={styles.paidRow} aria-current={p.starts_on === range.from && p.ends_on === range.to ? "true" : undefined} onClick={() => setRange({ from: p.starts_on, to: p.ends_on })}>
                    <b>{dayLabel(p.starts_on)} – {dayLabel(p.ends_on)}</b>
                    <span className={styles.quiet}>{at ? t("Marked paid {date}", { date: dayLabel(localDate(new Date(at), tz)) }) : ""}{p.status === "paid" ? "" : `${at ? " · " : ""}${t("Partly paid")}`}</span>
                    <span className={styles.quiet}>{t.plural(p.lines.length, { one: "{count} person", other: "{count} people" }, { count: p.lines.length })}</span>
                    <b className={styles.num}>{formatMoneyCents(p.paid_total)}</b>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {marking && d && <MarkPaidDialog summary={d} people={unpaid} onClose={() => setMarking(false)} onSaved={refresh} />}
      {statementOf && d && (
        <CommissionStatement name={statementOf.name} from={d.from} to={d.to} range={t("{from} – {to}", { from: dayLabel(d.from), to: dayLabel(d.to) })} entries={statementOf.commission ?? []} onClose={() => setStatementOf(null)} />
      )}
      {rates && <CommissionRates onClose={() => setRates(false)} />}
    </>
  );
}

function MarkPaidDialog({ summary, people, onClose, onSaved }: { summary: Summary; people: PersonPay[]; onClose: () => void; onSaved: () => void }) {
  const session = useSession();
  const [method, setMethod] = useState<(typeof METHODS)[number][0]>("direct_deposit");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(todayIn(session.company.timezone));
  const total = people.reduce((s, p) => s + totalOf(p), 0);
  const trips = people.some((p) => (p.mileage_amount ?? 0) > 0);
  const save = useMutation({
    meta: { inline: true, success: t.plural(people.length, { one: "Marked {count} person paid", other: "Marked {count} people paid" }, { count: people.length }) },
    mutationFn: () => api.post("/pay/mark-paid", { from: summary.from, to: summary.to, user_ids: people.map((p) => p.user_id), method, reference: reference.trim() || null, paid_on: paidOn }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Mark paid")} description={[
            t.plural(people.length, { one: "{count} person, {total}.", other: "{count} people, {total}." }, { count: people.length, total: formatMoney(total) }),
            t("Record this after you've paid them: Crewtavo doesn't send money."),
            trips
              ? t("Their time, piece pay, commission and trips in this period are then locked.")
              : t("Their time, piece pay and commission in this period are then locked."),
          ].join(" ")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("How they were paid")}>
          <Select className="select" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {METHODS.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
          </Select>
        </Field>
        <Field label={t("Reference")} optional hint={t("A check number or your payroll run's ID.")}><input className="input" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} /></Field>
        <Field label={t("Paid on")}><input className="input" type="date" value={paidOn} onChange={(e) => e.target.value && setPaidOn(e.target.value)} /></Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Mark paid")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
