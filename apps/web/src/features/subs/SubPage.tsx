/**
 * One sub (Sub-Page.dc.html): under their name, their trade, contact, phone and how long they've
 * worked with you; Offer a job, with editing, the upload link, turning them off and deleting under
 * More. The main column has four figures (paid this year, owed, the average job against last year,
 * offers taken), what they were paid each month this year, and their jobs this year with each one's
 * state, by chip, to mark paid. Beside it: their paperwork, each paper with a dot, when it runs out,
 * the policy and when it was checked, and Ask for the new one when it's running out or gone; papers
 * that were replaced; their rates, edited in a dialog; their sign-in; and their details.
 */
import { TRASH_DAYS } from "@crewtavo/core/drive";
import { isCorporation, paperworkRequirements, subDocumentLabel, subSettings, taxClassificationLabel, usesIrsForms } from "@crewtavo/core/subs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { confirm, TYPE_DELETE } from "@/components/ui/Confirm";
import { DetailHeader } from "@/components/ui/DetailPage";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { BackLink, useDocumentTitle } from "@/components/ui/PageHeader";
import { Fact, Facts } from "@/components/ui/Section";
import { DetailSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { ErrorState, NoAccess, PageError } from "@/components/ui/States";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase, unwrap, unwrapOne } from "@/lib/api";
import { addressLine, companyCountry, dateIn, formatDate, formatMoney, todayIn } from "@/lib/format";
import { useRememberRecent } from "@/lib/recent";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { storedUndoToast, TRASH_PATH } from "../drive/trash";
import { fileSize } from "../plans/plans";
import { MarkPaidDialog, type ToPay } from "./MarkPaidDialog";
import { OfferJobDialog } from "./OfferJobDialog";
import { money } from "./OwedCard";
import { documentTitle, endsText, inOrder, insuranceWarning, isInsurance, kindsFor, type PaperworkRow } from "./paperwork";
import { formatRate, perUnit, yearPaid } from "./pay";
import { usePayRates, useSubPays, type JobPay, type PayRate } from "./payData";
import { RatesCard } from "./RatesCard";
import { SubAccessCard } from "./SubAccessCard";
import { SubConnectionCard } from "./SubConnectionCard";
import { MonthBars } from "./SubCharts";
import { DocumentDialog, SendLinkDialog, SubDialog } from "./SubDialogs";
import { answerDay, averageJob, dayWords, docTone, jobDay, jobPill, monthYear, nextReminder, offersTaken, offersTakenNote, paidThisYear, paperTone, thisYears, type PaperTone } from "./subFigures";
import { deleteSubDocument, managesSubs, refreshSubs, SUB_FIELDS, useSubAccess, useSubDocuments, useSubPaperwork, type Sub, type SubDocument, type SubDocumentWithLink } from "./subsData";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

type DialogState = null | "edit" | "send" | "offer" | "rates" | { kinds: readonly string[]; replacing?: SubDocument | null } | { doc: SubDocument };

export function SubPage() {
  const session = useSession();
  if (!managesSubs(session)) return <NoAccess title={t("Subcontractors")} />;
  return <SubDetail />;
}

function SubDetail() {
  const { id = "" } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<DialogState>(null);
  const tz = session.company.timezone;
  const today = todayIn(tz);
  const irs = usesIrsForms(companyCountry());

  const item = useQuery({
    queryKey: ["subs", session.company.id, "item", id],
    queryFn: async () => unwrapOne(await supabase().from("subcontractors").select(SUB_FIELDS).eq("company_id", session.company.id).eq("id", id).maybeSingle(), t("This sub")) as unknown as Sub,
  });
  const paperwork = useSubPaperwork(session.company.id, id);
  const documents = useSubDocuments(session.company.id, id);
  const pays = useSubPays(session.company.id, id);

  const s = item.data;
  useDocumentTitle(s?.name ?? t("Subcontractor"));
  useRememberRecent(session.company.id, s ? { kind: "sub", id: s.id, title: s.name, subtitle: s.trade ?? "Subcontractor", path: `/subs/${s.id}` } : null);

  const setActive = useMutation({
    meta: { success: (_: unknown, active: boolean) => (active ? t("Turned back on") : t("Turned off")) },
    mutationFn: async (active: boolean) => unwrap(await supabase().from("subcontractors").update({ active }).eq("id", id)),
    onSuccess: () => refreshSubs(queryClient),
  });
  const access = useSubAccess(session.company.id, id);
  const remove = useMutation({
    // Through the server, so their sign-in goes too: every phone it's on is signed out. Their
    // documents go with them, and the database moves the documents' files to the Trash.
    mutationFn: async () => {
      await api.delete(`/subs/${id}`);
      return (documents.data ?? []).length > 0;
    },
    onSuccess: (hadPaperwork) => {
      toast.success(t("Sub deleted"), hadPaperwork ? { description: t("Their paperwork is in the Trash for {days} days.", { days: TRASH_DAYS }), action: { label: t("Open the Trash"), onClick: () => navigate(TRASH_PATH) } } : undefined);
      refreshSubs(queryClient);
      navigate("/subs", { replace: true });
    },
  });
  const verify = useMutation({
    meta: { success: (_: unknown, v: { on: boolean }) => (v.on ? t("Verified") : t("Marked as not verified")) },
    mutationFn: async ({ docId, on }: { docId: string; on: boolean }) =>
      // The database stamps who checked it and when; any value turns it on.
      unwrap(await supabase().from("sub_documents").update({ verified_at: on ? new Date().toISOString() : null }).eq("id", docId)),
    onSuccess: () => refreshSubs(queryClient),
  });
  const removeDoc = useMutation({
    mutationFn: deleteSubDocument,
    onSuccess: (_, doc) => {
      refreshSubs(queryClient);
      storedUndoToast(t("Document deleted"), session.company.id, doc.path, () => refreshSubs(queryClient));
    },
  });

  if (item.isPending) return <DetailSkeleton />;
  if (item.error || !s) return <PageError error={item.error} onRetry={() => item.refetch()} back={<BackLink to="/subs">{t("Subcontractors")}</BackLink>} />;

  const docs = documents.data ?? [];
  const current = docs.filter((d) => !d.superseded_at);
  const history = docs.filter((d) => d.superseded_at);
  // Outside the US a W-9 isn't asked for: one kept from before shows with the other papers.
  const others = current.filter((d) => d.kind === "license" || d.kind === "other" || (d.kind === "w9" && !irs));
  // Turned-off subs have no rows in sub_paperwork; their documents still show.
  const statuses = inOrder(paperwork.data ?? []);
  const warning = s.active && paperwork.data ? insuranceWarning(statuses) : null;

  const askDelete = async (d: SubDocument) => {
    const body = d.superseded_at
      ? t("Its file goes to the Trash for {days} days.", { days: TRASH_DAYS })
      : t("Its file goes to the Trash for {days} days. If it replaced an older one, the older one counts again.", { days: TRASH_DAYS });
    if (await confirm({ title: d.kind === "w9" ? t("Delete this W-9?") : t("Delete this document?"), body, confirmLabel: t("Delete"), danger: true })) removeDoc.mutate(d);
  };
  const docMenu = (d: SubDocumentWithLink, replace?: () => void): MenuEntry[] => [
    { label: t("Open the file"), icon: "external", hidden: !d.url, onSelect: () => window.open(d.url!, "_blank", "noreferrer") },
    { label: t("Replace it"), icon: "upload", hidden: !replace, onSelect: () => replace?.() },
    { label: t("Edit dates and details"), icon: "edit", onSelect: () => setDialog({ doc: d }) },
    { label: t("Mark as not verified"), icon: "undo", hidden: !d.verified_at, onSelect: () => verify.mutate({ docId: d.id, on: false }) },
    { separator: true },
    { label: t("Delete"), icon: "trash", danger: true, onSelect: () => askDelete(d) },
  ];
  const askTurnOff = async () => (await confirm({ title: t("Turn off {name}?", { name: s.name }), body: t("They leave the list, stop getting reminders and can't sign in. Their paperwork stays, and you can turn them back on any time."), confirmLabel: t("Turn off") })) && setActive.mutate(false);
  const askRemove = async () => {
    const signIn = access.data && access.data.state !== "none" ? t(" Their sign-in is removed too, and they're signed out.") : "";
    const body = (docs.length ? t("Their paperwork is deleted too (its files stay in the Trash for {days} days). To keep it for your records, turn them off instead.", { days: TRASH_DAYS }) : t("This can't be undone.")) + signIn;
    if (await confirm({ title: t("Delete {name}?", { name: s.name }), body, confirmLabel: t("Delete"), danger: true, typeToConfirm: docs.length ? TYPE_DELETE : undefined })) remove.mutate();
  };
  const address = addressLine({ ...s.address, line1: [s.address.line1, s.address.line2].filter(Boolean).join(", ") }) || null;
  const remindSubs = subSettings(session.company.settings).remind_subs && Boolean(s.email || s.phone);
  const verifying = (d: SubDocument) => verify.isPending && verify.variables?.docId === d.id;

  return (
    <>
      <DetailHeader
        crumb={{ to: "/subs", label: t("Subcontractors") }}
        title={s.name}
        status={!s.active ? <StatusPill label={t("Turned off")} tone="muted" /> : null}
        meta={[
          s.trade,
          s.contact_name,
          s.phone && <a key="tel" className={styles.metaLink} href={`tel:${s.phone}`}>{s.phone}</a>,
          t("Working with you since {when}", { when: monthYear(s.created_at, tz) }),
        ]}
        actions={s.active && <Button variant="primary" icon="send" onClick={() => setDialog("offer")}>{t("Offer a job")}</Button>}
        more={[
          { label: t("Edit details"), icon: "edit", kbd: "E", onSelect: () => setDialog("edit") },
          { label: t("Add a document"), icon: "upload", kbd: "D", onSelect: () => setDialog({ kinds: [] }) },
          { label: t("Send upload link"), icon: "link", hidden: !s.active, onSelect: () => setDialog("send") },
          { separator: true },
          { label: t("Turn off"), icon: "archive", hidden: !s.active, onSelect: () => void askTurnOff() },
          { label: t("Turn back on"), icon: "restore", hidden: s.active, onSelect: () => setActive.mutate(true) },
          { separator: true },
          { label: t("Delete"), icon: "trash", danger: true, onSelect: () => void askRemove() },
        ]}
      />

      {!s.active && (
        <div className="callout">
          <Icon name="archive" size={16} />
          <div className="grow">{t("Turned off. They're not on the list, don't get reminders and can't sign in.")}</div>
          <button type="button" className="link-btn" disabled={setActive.isPending} onClick={() => setActive.mutate(true)}>{t("Turn back on")}</button>
        </div>
      )}
      {warning && (
        <div className="callout callout-warning">
          <Icon name="alert" size={16} />
          <div className="grow">{warning}</div>
          <button type="button" className="link-btn" onClick={() => setDialog("send")}>{t("Ask for it")}</button>
        </div>
      )}

      <div className={styles.cols}>
        <div className={styles.main}>
          <PayFigures sub={s} pays={pays} irs={irs} />
        </div>

        <aside className={styles.side}>
          <section className={styles.section} aria-labelledby="sub-papers">
            <div className={styles.head}>
              <h2 className={styles.h2} id="sub-papers">{t("Paperwork")}</h2>
              <button type="button" className={cx(styles.headAction, styles.headLink)} onClick={() => setDialog({ kinds: [] })}>{t("Add a document")}</button>
            </div>
            {paperwork.error && !paperwork.data && s.active && <ErrorState compact title={t("Couldn't load their paperwork's status")} error={paperwork.error} onRetry={() => paperwork.refetch()} />}
            {documents.isPending ? (
              <Skeleton width="70%" />
            ) : (
              <ul className={styles.docs} role="list">
                {paperworkRequirements(companyCountry()).map((req) => {
                  const status = statuses.find((p) => p.requirement === req.key)!;
                  const mine = current.filter((d) => (req.kinds as readonly string[]).includes(d.kind));
                  const counting = mine.find((d) => d.id === status.document_id) ?? mine[0] ?? null;
                  const extra = mine.filter((d) => d !== counting);
                  const tone: PaperTone | null = s.active && paperwork.data ? paperTone(status) : null;
                  const replace = () => setDialog({ kinds: kindsFor(req.key), replacing: counting });
                  return (
                    <PaperRow
                      key={req.key}
                      name={req.key === "w9" ? "W-9" : t(req.label)}
                      tone={tone ?? (counting ? docTone(counting, today) : "bad")}
                      doc={counting}
                      status={s.active && paperwork.data ? status : null}
                      today={today}
                      notes={[
                        req.key === "w9" && taxClassificationLabel(s.tax_classification) ? t("{classification}: {note}", { classification: t(taxClassificationLabel(s.tax_classification)!), note: isCorporation(s.tax_classification) ? t("no 1099 for a corporation") : t("gets a 1099") }) : null,
                        ...(counting ? docNotes(counting, today, tz) : []),
                        counting?.kind === "wc_exemption" ? t("Exempt: no workers’ comp needed") : null,
                        tone === "soon" && remindSubs && counting?.expires_on && nextReminder(counting.expires_on, today) ? t("Next reminder to them goes {when}", { when: dayWords(nextReminder(counting.expires_on, today)!, today) }) : null,
                      ]}
                      menu={counting ? docMenu(counting, replace) : []}
                      verifying={counting ? verifying(counting) : false}
                      onVerify={counting ? () => verify.mutate({ docId: counting.id, on: true }) : undefined}
                      ask={s.active && (tone === "bad" || tone === "soon") ? () => setDialog("send") : undefined}
                      upload={!counting ? replace : undefined}
                      extra={extra.map((d) => (
                        <div key={d.id} className={styles.docExtra}>
                          <span>{d.file_name || t(subDocumentLabel(d.kind))}</span>
                          <Menu triggerClassName="btn btn-sm btn-ghost btn-icon" label={t("{title} actions", { title: documentTitle(d) })} title={documentTitle(d)} items={docMenu(d)} />
                        </div>
                      ))}
                    />
                  );
                })}
                {others.map((d) => {
                  return (
                    <PaperRow
                      key={d.id}
                      name={documentTitle(d)}
                      tone={docTone(d, today)}
                      doc={d}
                      status={null}
                      today={today}
                      notes={docNotes(d, today, tz)}
                      menu={docMenu(d)}
                      verifying={verifying(d)}
                      onVerify={() => verify.mutate({ docId: d.id, on: true })}
                    />
                  );
                })}
              </ul>
            )}
            {history.length > 0 && <Replaced docs={history} today={today} onDelete={askDelete} />}
          </section>

          <Rates subId={s.id} onEdit={() => setDialog("rates")} />

          <SubAccessCard sub={s} />

          <SubConnectionCard sub={s} />

          <section className={styles.section} aria-labelledby="sub-details">
            <div className={styles.head}>
              <h2 className={styles.h2} id="sub-details">{t("Details")}</h2>
              <button type="button" className={cx(styles.headAction, styles.headLink)} onClick={() => setDialog("edit")}>{t("Edit")}</button>
            </div>
            {s.contact_name || s.phone || s.email || s.trade || address || s.tax_classification || s.notes ? (
              <Facts className={styles.detailFacts}>
                <Fact label={t("Contact")}>{s.contact_name}</Fact>
                <Fact label={t("Phone")}>{s.phone && <a href={`tel:${s.phone}`}>{s.phone}</a>}</Fact>
                <Fact label={t("Email")}>{s.email && <a href={`mailto:${s.email}`}>{s.email}</a>}</Fact>
                <Fact label={t("Trade")}>{s.trade}</Fact>
                <Fact label={t("Address")}>{address}</Fact>
                <Fact label={t("Tax classification")}>{taxClassificationLabel(s.tax_classification) ? t(taxClassificationLabel(s.tax_classification)!) : null}</Fact>
                <Fact label={t("Notes")} wide>{s.notes && <span className="pre-wrap">{s.notes}</span>}</Fact>
              </Facts>
            ) : (
              <p className={styles.none}>{t("Add their phone and email so you can send them their link.")}</p>
            )}
          </section>
        </aside>
      </div>

      {dialog === "edit" && <SubDialog sub={s} onClose={() => setDialog(null)} onSaved={() => undefined} />}
      {dialog === "send" && <SendLinkDialog sub={s} paperwork={statuses} onClose={() => setDialog(null)} />}
      {dialog === "offer" && <OfferJobDialog sub={s} pays={pays.data ?? []} paperwork={statuses} onClose={() => setDialog(null)} />}
      {dialog === "rates" && (
        <Dialog open onClose={() => setDialog(null)} title={t("{name}'s rates", { name: s.name })} description={t("What you pay them per square, per job or per day. Pay on a job is filled in from these, and you can still change it there.")} size="md" focusField={false}>
          <div className="dialog-body">
            <RatesCard payee={{ subcontractor_id: s.id }} bare />
            <div className="form-actions"><Button variant="primary" onClick={() => setDialog(null)}>{t("Done")}</Button></div>
          </div>
        </Dialog>
      )}
      {dialog && typeof dialog === "object" && "kinds" in dialog && <DocumentDialog sub={s} kinds={dialog.kinds} replacing={dialog.replacing} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "doc" in dialog && <DocumentDialog sub={s} doc={dialog.doc} onClose={() => setDialog(null)} />}
    </>
  );
}

/** Under a paper's name: the policy and carrier, who sent it, and when it was checked. */
function docNotes(d: SubDocument, today: string, tz: string): string[] {
  const policy = isInsurance(d.kind) || d.kind === "license" || d.kind === "other" ? [d.carrier, d.policy_number && t("Policy {number}", { number: d.policy_number })] : [];
  const checked = d.verified_at ? t("checked {when}", { when: dayWords(dateIn(d.verified_at, tz), today) }) : null;
  const sent = d.uploaded_via === "office" ? null : t("sent by them {when}", { when: dayWords(dateIn(d.created_at, tz), today) });
  const line = [...policy, sent, checked].filter(Boolean).join(" · ");
  return line ? [line.charAt(0).toUpperCase() + line.slice(1)] : [];
}

/** When a paper runs out, in words: "Runs out Mar 14", "Ran out Dec 2", "Signed Mar 2", "Missing". */
function paperWhen(doc: SubDocument | null, status: PaperworkRow | null, today: string, tz: string): string {
  if (!doc) return t("Missing");
  if (status?.waiting || (doc.verified_at === null && status)) return t("Not checked yet");
  if (doc.kind === "w9") return doc.starts_on ? t("Signed {when}", { when: dayWords(doc.starts_on, today) }) : t("Received {when}", { when: dayWords(dateIn(doc.created_at, tz), today) });
  if (!doc.expires_on) return t("No end date");
  return doc.expires_on < today ? t("Ran out {when}", { when: dayWords(doc.expires_on, today) }) : t("Runs out {when}", { when: dayWords(doc.expires_on, today) });
}

/** One paper in the side column: its dot, name, when it runs out, the notes under it, and what to do. */
function PaperRow({ name, tone, doc, status, today, notes, menu, verifying, onVerify, ask, upload, extra }: {
  name: string;
  tone: PaperTone;
  doc: SubDocumentWithLink | null;
  status: PaperworkRow | null;
  today: string;
  notes: ReadonlyArray<string | null | false | undefined>;
  menu: MenuEntry[];
  verifying: boolean;
  onVerify?: () => void;
  ask?: () => void;
  upload?: () => void;
  extra?: ReactNode;
}) {
  const tz = useSession().company.timezone;
  const lines = notes.filter(Boolean) as string[];
  return (
    <li className={styles.docRow} data-tone={tone}>
      <i aria-hidden="true" />
      <div className={styles.docBody}>
        <div className={styles.docHead}>
          <b>{doc?.url ? <a href={doc.url} target="_blank" rel="noreferrer">{name}</a> : name}</b>
          <span className={styles.docWhen}>{paperWhen(doc, status, today, tz)}</span>
          {menu.length > 0 && <Menu triggerClassName={cx("btn btn-sm btn-ghost btn-icon", styles.docMenu)} label={t("{name} actions", { name })} title={name} items={menu} />}
        </div>
        {doc && (
          <small className={styles.docFile}>
            <Icon name={doc.content_type?.startsWith("image/") ? "image" : "file"} size={12} />
            {doc.file_name || t(subDocumentLabel(doc.kind))}
            {doc.size_bytes ? ` · ${fileSize(doc.size_bytes)}` : ""}
          </small>
        )}
        {lines.map((l) => <small key={l}>{l}</small>)}
        {extra}
        {doc && !doc.verified_at && onVerify && (
          <div className={styles.verify}>
            <span>{t("Check that it's the right document and the dates match.")}</span>
            <Button size="sm" icon="check" loading={verifying} onClick={onVerify}>{t("Verify")}</Button>
          </div>
        )}
        {(ask || upload) && (
          <div className={styles.docActions}>
            {ask && <Button size="sm" icon="send" onClick={ask}>{doc ? t("Ask for the new one") : t("Ask for it")}</Button>}
            {upload && <Button size="sm" variant="ghost" icon="upload" onClick={upload}>{t("Upload")}</Button>}
          </div>
        )}
      </div>
    </li>
  );
}

/** Papers that were replaced, kept for records and audits: folded until opened. */
function Replaced({ docs, today, onDelete }: { docs: readonly SubDocumentWithLink[]; today: string; onDelete: (d: SubDocument) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.replaced}>
      <button type="button" className={styles.fold} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={15} />
        {t.plural(docs.length, { one: "Replaced, {count} kept for your records", other: "Replaced, {count} kept for your records" }, { count: docs.length })}
      </button>
      {open && (
        <ul className={styles.replacedList} role="list">
          {docs.map((d) => (
            <li key={d.id}>
              <span>
                {d.url ? <a href={d.url} target="_blank" rel="noreferrer">{documentTitle(d)}</a> : documentTitle(d)}
                <small>
                  {[
                    d.starts_on && (d.expires_on
                      ? t("{from} to {to}", { from: formatDate(d.starts_on), to: formatDate(d.expires_on) })
                      : t("{from} to no end date", { from: formatDate(d.starts_on) })),
                    !d.starts_on && d.expires_on && endsText(d.expires_on, today),
                    d.carrier,
                    d.uploaded_via !== "office" && t("Sent by them {when}", { when: formatDate(d.created_at) }),
                    t("Replaced {when}", { when: formatDate(d.superseded_at) }),
                  ].filter(Boolean).join(" · ")}
                </small>
              </span>
              <Menu triggerClassName="btn btn-sm btn-ghost btn-icon" label={t("{title} actions", { title: documentTitle(d) })} title={documentTitle(d)} items={[{ label: t("Delete"), icon: "trash", danger: true, onSelect: () => onDelete(d) }]} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Line striping, 4-inch  $0.28 per lf": what each rate's for, the rate and what it's per. */
const rateName = (r: PayRate) => r.description || (r.basis === "per_job" ? t("Per job") : r.basis === "per_day" ? t("Day rate") : r.service?.name ?? t("A service that's been deleted"));
const ratePer = (r: PayRate) => (r.basis === "per_job" ? t("a job", { context: "rate unit" }) : r.basis === "per_day" ? t("a day", { context: "rate unit" }) : perUnit(r.unit ?? r.service?.unit));

function Rates({ subId, onEdit }: { subId: string; onEdit: () => void }) {
  const session = useSession();
  const rates = usePayRates(session.company.id, { subcontractor_id: subId });
  const list = (rates.data ?? []).filter((r) => r.active);
  const off = (rates.data ?? []).length - list.length;
  return (
    <section className={styles.section} aria-labelledby="sub-rates">
      <div className={styles.head}>
        <h2 className={styles.h2} id="sub-rates">{t("Their rates")}</h2>
        <button type="button" className={cx(styles.headAction, styles.headLink)} onClick={onEdit}>{rates.data?.length ? t("Edit") : t("Add a rate")}</button>
      </div>
      {rates.isPending ? (
        <Skeleton width="60%" />
      ) : rates.error ? (
        <ErrorState compact error={rates.error} onRetry={() => rates.refetch()} />
      ) : !list.length ? (
        <p className={styles.none}>{off ? t.plural(off, { one: "{count} turned off.", other: "{count} turned off." }, { count: off }) : t("No rates yet.")} {t("What you pay them per square, per job or per day; pay on a job is filled in from these.")}</p>
      ) : (
        <>
          <ul className={styles.rates} role="list">
            {list.map((r) => (
              <li key={r.id}>
                <span>{rateName(r)}</span>
                <b>{formatRate(r.rate)}</b>
                <small>{ratePer(r)}</small>
              </li>
            ))}
          </ul>
          {off > 0 && <p className={styles.note}>{t.plural(off, { one: "{count} more turned off.", other: "{count} more turned off." }, { count: off })}</p>}
        </>
      )}
    </section>
  );
}

type JobChip = "all" | "offered" | "agreed" | "done" | "paid";

/** The main column: the four figures, paid by month, and their jobs this year. */
function PayFigures({ sub, pays, irs }: { sub: Sub; pays: ReturnType<typeof useSubPays>; irs: boolean }) {
  const session = useSession();
  const tz = session.company.timezone;
  const today = todayIn(tz);
  const year = Number(today.slice(0, 4));
  const thisMonth = Number(today.slice(5, 7)) - 1;
  const now = new Date();
  const [chip, setChip] = useState<JobChip>("all");
  const [all, setAll] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const [paying, setPaying] = useState<ToPay[] | null>(null);
  const rows = useMemo(() => pays.data ?? [], [pays.data]);
  const fig = useMemo(() => paidThisYear(rows, year, tz), [rows, year, tz]);
  const totals = yearPaid(rows, year, tz);
  const avg = averageJob(rows, year, tz);
  const offers = offersTaken(rows, year, tz);
  const owed = rows.filter((p) => p.status === "done");
  const toPay = (p: JobPay): ToPay => ({ id: p.id, total: p.total, label: `${sub.name}, ${p.job?.number ? `job #${p.job.number}` : p.job?.title ?? "a job"}` });

  const sorted = [...rows].sort((a, b) => jobDay(b, tz).localeCompare(jobDay(a, tz)) || b.created_at.localeCompare(a.created_at));
  const mine = sorted.filter((p) => thisYears(p, year, tz));
  const before = sorted.filter((p) => !thisYears(p, year, tz));
  const kindOf = (p: JobPay): JobChip | null => (p.status === "offered" ? "offered" : p.status === "accepted" ? "agreed" : p.status === "done" ? "done" : p.status === "paid" ? "paid" : null);
  const chips: ReadonlyArray<{ key: JobChip; label: string; count: number }> = [
    { key: "all" as const, label: t("All"), count: mine.length },
    { key: "offered" as const, label: t("Offered"), count: mine.filter((p) => kindOf(p) === "offered").length },
    { key: "agreed" as const, label: t("Agreed"), count: mine.filter((p) => kindOf(p) === "agreed").length },
    { key: "done" as const, label: t("Done, not paid"), count: mine.filter((p) => kindOf(p) === "done").length },
    { key: "paid" as const, label: t("Paid"), count: mine.filter((p) => kindOf(p) === "paid").length },
  ].filter((c) => c.key === "all" || c.count > 0);
  const picked = chip === "all" || chips.some((c) => c.key === chip) ? chip : "all";
  const listed = picked === "all" ? mine : mine.filter((p) => kindOf(p) === picked);
  const shown = all ? listed : listed.slice(0, 8);

  if (pays.isPending) return <Skeleton height={90} />;
  if (pays.error) return <ErrorState compact title={t("Couldn't load their pay")} error={pays.error} onRetry={() => pays.refetch()} />;

  return (
    <>
      <StatStrip label={t("{name} in {year}", { name: sub.name, year })}>
        <Stat
          label={t("Paid this year")}
          value={formatMoney(fig.amount)}
          note={fig.jobs
            ? irs && totals.for1099 !== totals.paid
              ? t("{jobs} · {amount} toward their 1099", { jobs: t.plural(fig.jobs, { one: "{count} job", other: "{count} jobs" }), amount: formatMoney(totals.for1099) })
              : t.plural(fig.jobs, { one: "{count} job", other: "{count} jobs" })
            : t("nothing yet")}
          to={irs ? `/subs/1099?year=${year}` : undefined}
          title={irs ? t("Year-end totals") : undefined}
        />
        <Stat label={t("Owed")} value={money(totals.owed)} note={owed.length ? t.plural(owed.length, { one: "{count} job done, not paid", other: "{count} jobs done, not paid" }, { count: owed.length }) : t("nothing owed")} onClick={owed.length ? () => setChip("done") : undefined} title={owed.length ? t("Show what's owed") : undefined} />
        <Stat label={t("Average job")} value={avg.now != null ? formatMoney(avg.now) : "—"} note={avg.before != null ? t("{amount} in {year}", { amount: formatMoney(avg.before), year: year - 1 }) : t("none paid in {year}", { year: year - 1 })} />
        {offers.answered > 0 && <Stat label={t("Offers taken")} value={t("{taken} of {answered}", { taken: offers.taken, answered: offers.answered })} note={offersTakenNote(offers)} />}
      </StatStrip>

      <section className={styles.section} aria-labelledby="sub-months">
        <div className={styles.head}>
          <h2 className={styles.h2} id="sub-months">{t("Paid by month")}</h2>
          <span className={styles.headNote}>{year}</span>
        </div>
        {fig.jobs ? (
          <MonthBars tall jobs months={fig.months.map((m, i) => (i > thisMonth ? { amount: 0, jobs: 0 } : m))} now={thisMonth} label={t("Paid to {name} each month of {year}", { name: sub.name, year })} />
        ) : (
          <p className={styles.none}>{t("Nothing paid to them yet this year.")}</p>
        )}
      </section>

      <section className={styles.section} aria-labelledby="sub-jobs">
        <div className={styles.head}>
          <h2 className={styles.h2} id="sub-jobs">{t("Jobs this year")}</h2>
          <span className={styles.count}>{mine.length}</span>
          {mine.length > 0 && (
            <div className={cx(styles.chips, styles.headAction)} role="group" aria-label={t("Show")}>
              {chips.map((c) => (
                <button key={c.key} type="button" className={styles.chip} data-size="sm" aria-pressed={picked === c.key} onClick={() => { setChip(c.key); setAll(false); }}>
                  {c.label}{c.key !== "all" && <span>{c.count}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
        {owed.length > 1 && (
          <div className={styles.owedBar}>
            <span>{t.plural(owed.length, { one: "{count} job done, not paid: {owed}", other: "{count} jobs done, not paid: {owed}" }, { count: owed.length, owed: money(totals.owed) })}</span>
            <Button size="sm" icon="check" onClick={() => setPaying(owed.map(toPay))}>{t("Mark all {count} paid", { count: owed.length })}</Button>
          </div>
        )}
        {!rows.length ? (
          <p className={styles.none}>{sub.active ? t("No jobs with them yet. Offer them one with Offer a job, or add their pay on a job's page.") : t("No jobs with them.")}</p>
        ) : !mine.length ? (
          <p className={styles.none}>{t("No jobs with them this year.")}</p>
        ) : (
          <JobTable rows={shown} sub={sub} today={today} now={now} onPay={(p) => setPaying([toPay(p)])} />
        )}
        <div className={styles.jobFoot}>
          {listed.length > 8 && (
            <button type="button" className={styles.fold} aria-expanded={all} onClick={() => setAll(!all)}>
              <Icon name={all ? "chevronUp" : "chevronRight"} size={15} />
              {all ? t("Show fewer") : picked === "all" ? t("All {count} jobs this year", { count: listed.length }) : t("All {count}", { count: listed.length })}
            </button>
          )}
          {before.length > 0 && (
            <button type="button" className={styles.fold} aria-expanded={earlier} onClick={() => setEarlier(!earlier)}>
              <Icon name={earlier ? "chevronUp" : "chevronRight"} size={15} />
              {earlier ? t("Hide earlier years") : t.plural(before.length, { one: "Earlier years, {count} job", other: "Earlier years, {count} jobs" }, { count: before.length })}
            </button>
          )}
        </div>
        {earlier && before.length > 0 && <JobTable rows={before} sub={sub} today={today} now={now} onPay={(p) => setPaying([toPay(p)])} label={t("Earlier years")} />}
      </section>
      {paying && <MarkPaidDialog pays={paying} onClose={() => setPaying(null)} />}
    </>
  );
}

/** Their jobs: the job, its day, its state (with when an offer's to be answered by) and the pay. */
function JobTable({ rows, sub, today, now, onPay, label }: { rows: readonly JobPay[]; sub: Sub; today: string; now: Date; onPay: (p: JobPay) => void; label?: string }) {
  const session = useSession();
  const tz = session.company.timezone;
  return (
    <table className={cx(styles.table, styles.jobTable)} aria-label={label ?? t("{name}'s jobs", { name: sub.name })}>
      <thead>
        <tr>
          <th scope="col">{t("Job")}</th>
          <th scope="col" className={styles.dayCol}>{t("Day")}</th>
          <th scope="col">{t("Status")}</th>
          <th scope="col" className={styles.num}>{t("Pay")}</th>
          <th scope="col" className={styles.num}><span className="sr-only">{t("Action")}</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => {
          const pill = jobPill(p, now);
          const waiting = p.status === "offered" && pill.label !== "No answer" && pill.label !== "Agreed";
          const inline = waiting ? (p.respond_by ? t("Answer by {when}", { when: answerDay(p.respond_by, tz, today) }) : t("No deadline")) : p.status === "declined" && p.decline_reason ? `“${p.decline_reason}”` : null;
          return (
            <tr key={p.id} className={styles.row}>
              <td>
                {p.job ? (
                  <Link to={`/jobs/${p.job.id}`} className={styles.rowLink}>
                    {p.job.number ? <b>#{p.job.number} </b> : null}{p.job.title}
                  </Link>
                ) : (
                  t("A job")
                )}
              </td>
              <td className={cx(styles.quiet, styles.dayCol)}>{dayWords(jobDay(p, tz), today)}</td>
              <td>
                <span className={styles.jobState}>
                  <span className={styles.pill} data-tone={pill.tone}>{pill.label}</span>
                  {inline && <small>{inline}</small>}
                </span>
              </td>
              <td className={styles.num}><b>{money(Number(p.status === "paid" ? p.paid_amount : p.total))}</b></td>
              <td className={styles.num}>{p.status === "done" && <Button size="sm" className={styles.rowButton} onClick={() => onPay(p)}>{t("Mark paid")}</Button>}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
