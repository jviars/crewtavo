/**
 * Applicants (Apps → Crewtavo - Careers): everyone who applied through the website's careers form,
 * or that the office added (a walk-in, a call, a job board), newest first, with where each stands.
 */
import { APPLICANT_STATUSES, FILE_ACCEPT, fileSize, OPEN_STATUSES } from "@crewtavo/core/careers";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { featureOn } from "@/components/shell/nav";
import { Button, cx } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, RowAge, shortAge } from "@/components/ui/InboxList";
import { Menu } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { InboxPageSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { FilterTabs, SearchField, Toolbar } from "@/components/ui/Toolbar";
import { supabase, textFilter, unwrap } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useStatusCounts } from "@/lib/listing";
import { can, hasRole, useSession } from "@/lib/session";
import { msg, t } from "@/lib/i18n";
import { formatPhoneTyping } from "@/lib/validate";
import { filesJson, isWaiting, refreshApplicants, seesApplicants, uploadApplicantFile, WAITING_DAYS, type Applicant } from "./applicants";
import styles from "./Applicants.module.css";

const FILTERS = [
  { key: "open", label: msg("Open", "applicant"), statuses: OPEN_STATUSES },
  { key: "new", label: msg("New", "applicant"), statuses: ["new"] },
  { key: "interview", label: msg("Interviews", "applicant"), statuses: ["interview", "offer"] },
  { key: "hired", label: msg("Hired", "applicant"), statuses: ["hired"] },
  { key: "not_hired", label: msg("Not hired", "applicant"), statuses: ["not_hired"] },
  { key: "all", label: msg("All", "applicant"), statuses: null },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];
/** Filters whose count is worth showing: the ones still being decided. */
const COUNTED: readonly FilterKey[] = ["open", "new", "interview"];

type Row = Pick<Applicant, "id" | "status" | "name" | "email" | "phone" | "position" | "availability" | "files" | "interview_at" | "created_at" | "status_changed_at" | "website_form_id">;

/** The list by where each application stands, in the order they move through: new first. Empty statuses are left out. */
export function groupApplicants<T extends Pick<Row, "status">>(rows: readonly T[]) {
  return APPLICANT_STATUSES.map((s) => ({ key: s.key, label: s.label, rows: rows.filter((r) => r.status === s.key) })).filter((g) => g.rows.length > 0);
}

export function ApplicantsPage() {
  const session = useSession();
  if (!seesApplicants(session)) return <NoAccess title={t("Applicants")} />;
  return <ApplicantList />;
}

function ApplicantList() {
  const session = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<FilterKey>(() => (FILTERS.find((x) => x.key === params.get("status"))?.key as FilterKey | undefined) ?? "open");
  const [position, setPosition] = useState("");
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim());
  const adding = params.get("new") === "1";
  const setAdding = (on: boolean) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (on) next.set("new", "1");
      else next.delete("new");
      return next;
    }, { replace: true });
  const statuses = FILTERS.find((f) => f.key === filter)!.statuses;
  const counts = useStatusCounts("job_applicants", session.company.id, Object.fromEntries(FILTERS.map((f) => [f.key, f.statuses])));
  const installed = featureOn(session.company.settings, "careers");
  const setsUpApps = hasRole(session, "admin") && can(session, "apps");
  const tz = session.company.timezone;

  // Every position people have applied for, for the filter.
  const positions = useQuery({
    queryKey: ["applicants", session.company.id, "positions"],
    meta: { silent: true },
    queryFn: async () => {
      const rows = unwrap(await supabase().from("job_applicants").select("position").eq("company_id", session.company.id).not("position", "is", null).order("created_at", { ascending: false }).limit(1000));
      return [...new Set(rows.map((r) => r.position!.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    },
  });
  const applicants = useQuery({
    queryKey: ["applicants", session.company.id, filter, term, position],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase()
        .from("job_applicants")
        .select("id, status, name, email, phone, position, availability, files, interview_at, created_at, status_changed_at, website_form_id")
        .eq("company_id", session.company.id)
        .order("created_at", { ascending: false })
        .limit(300);
      if (statuses) q = q.in("status", [...statuses]);
      if (position) q = q.eq("position", position);
      const match = textFilter(term, ["name", "email", "phone", "position"]);
      if (match) q = q.or(match);
      return unwrap(await q) as unknown as Row[];
    },
  });

  if (applicants.isPending) return <InboxPageSkeleton tabs={6} groups={2} />;
  const rows = applicants.data ?? [];

  return (
    <>
      <PageHeader
        title={t("Applicants")}
        actions={
          <>
            {setsUpApps && <Link to="/apps/careers" className="btn"><Icon name="settings" size={16} />{t("Careers form")}</Link>}
            <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>{t("Add applicant")}</Button>
          </>
        }
      />
      <Toolbar
        filters={
          <FilterTabs
            label={t("Filter applicants")}
            value={filter}
            onChange={setFilter}
            options={FILTERS.map((f) => ({ value: f.key, label: t(f.label), count: counts.data && (COUNTED.includes(f.key) || f.key === filter) ? counts.data[f.key] : undefined }))}
          />
        }
        search={<SearchField value={search} onChange={setSearch} placeholder={t("Name, email, phone or position")} label={t("Search applicants")} />}
        tools={
          (positions.data?.length ?? 0) > 1 && (
            <Menu
              align="end"
              label={position ? t("Position: {position}", { position }) : t("Every position")}
              title={t("Position")}
              triggerClassName={cx("btn btn-sm btn-ghost toolbar-btn", position && "is-on")}
              trigger={<><Icon name="filter" size={15} /><span className="toolbar-btn-text">{position || t("Every position")}</span></>}
              items={[
                { label: t("Every position"), checked: !position, onSelect: () => setPosition("") },
                { separator: true },
                ...positions.data!.map((p) => ({ label: p, checked: position === p, onSelect: () => setPosition(p) })),
              ]}
            />
          )
        }
      />
      {applicants.error && !applicants.data ? (
        <ErrorState error={applicants.error} onRetry={() => applicants.refetch()} />
      ) : rows.length === 0 ? (
        term || position ? (
          <EmptyState icon="search" title={t("No applicants match")} action={<Button onClick={() => { setSearch(""); setPosition(""); }}>{t("Clear search")}</Button>} />
        ) : !installed && counts.data?.all === 0 ? (
          <EmptyState icon="user" title={t("Take applications from your website")} action={setsUpApps && <Link to="/apps/careers" className="btn">{t("Set up Careers")}</Link>}>
            {setsUpApps
              ? t("Install Careers in Apps and point the Apply form on your website at it. Each application lands here, résumé and all.")
              : t("An admin can install Careers in Apps so applications from your website land here, résumé and all.")}
          </EmptyState>
        ) : (
          <EmptyState icon="user" title={filter === "open" ? t("No open applications") : t("Nobody here")} action={filter === "open" && <Button icon="plus" onClick={() => setAdding(true)}>{t("Add applicant")}</Button>}>
            {filter === "open" ? t("Applications from your website's careers form land here as they arrive. Add people who apply in person or on a job board too.") : t("No applicants have this status.")}
          </EmptyState>
        )
      ) : (
        <InboxList label={t("Applicants")} stale={applicants.isPlaceholderData} foot={<ListFoot>{filter === "open"
            ? t.plural(rows.length, { one: "{count} open application", other: "{count} open applications" }, { count: rows.length })
            : t.plural(rows.length, { one: "{count} application", other: "{count} applications" }, { count: rows.length })}</ListFoot>}>
          {groupApplicants(rows).map((g) => (
            <InboxGroup key={g.key} label={t(g.label)} count={g.rows.length}>
              {g.rows.map((a) => {
                const waiting = isWaiting(a);
                const interview = a.status === "interview" && a.interview_at;
                const contact = [a.email, a.phone].filter(Boolean).join(" · ");
                const files = a.files.length === 0 ? t("No résumé") : a.files.length === 1 ? t("Résumé attached") : t.plural(a.files.length, { one: "{count} file", other: "{count} files" }, { count: a.files.length });
                // A phone's second line is what they applied for and whether a résumé came with it (Mobile-Team, Applicants).
                const applied = a.position ? [a.position, a.files.length ? files.toLowerCase() : null].filter(Boolean).join(" · ") : a.files.length ? files : contact;
                return (
                  <InboxRow
                    key={a.id}
                    to={`/applicants/${a.id}`}
                    title={a.name}
                    badge={a.position ? <span className={cx("tag", styles.desk)}>{a.position}</span> : undefined}
                    unread={a.status === "new" ? t("New", { context: "applicant" }) : undefined}
                    subject={
                      contact || applied ? (
                        <>
                          {contact && <span className={styles.desk}>{contact}</span>}
                          {applied && <span className={styles.phone}>{applied}</span>}
                        </>
                      ) : undefined
                    }
                    meta={[
                      <span key="files" className={styles.desk}><Icon name="file" size={13} />{files}</span>,
                      a.availability,
                      interview && <span key="at" className={cx(styles.interview, "meta-break")}><Icon name="calendar" size={13} />{t("Interview {when}", { when: formatDateTime(a.interview_at!, tz) })}</span>,
                    ]}
                    aside={
                      <>
                        {a.status === "offer" ? <span className="il-age" title={formatDateTime(a.status_changed_at, tz)}>{shortAge(a.status_changed_at)}</span> : <RowAge at={a.created_at} tone={waiting ? "warning" : undefined} timeZone={tz} />}
                        {waiting ? (
                          <span className={cx("il-sub", styles.wait)} data-tone="warning">{t("Waiting over {count} days", { count: WAITING_DAYS })}</span>
                        ) : a.status === "offer" ? (
                          <span className="il-sub">{t("Waiting on their answer")}</span>
                        ) : a.status === "new" && a.website_form_id ? (
                          <span className="il-sub">{t("From your website")}</span>
                        ) : null}
                      </>
                    }
                  />
                );
              })}
            </InboxGroup>
          ))}
        </InboxList>
      )}
      {adding && <AddApplicantDialog onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); navigate(`/applicants/${id}`); }} />}
    </>
  );
}

/** Someone who applied another way: in person, by phone, on a job board. Their résumé can come along. */
function AddApplicantDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [position, setPosition] = useState("");
  const [heardFrom, setHeardFrom] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const add = useMutation({
    meta: { inline: true, success: t("Applicant added") },
    mutationFn: async () => {
      const id = crypto.randomUUID();
      const files = file ? [await uploadApplicantFile(session.company.id, id, file, "resume")] : [];
      // If the database turns the applicant down, the résumé is left with no row and the server tidies it away after a day.
      unwrap(await supabase().from("job_applicants").insert({
        id, company_id: session.company.id, name: name.trim(), email: email.trim().toLowerCase() || null, phone: phone.trim() || null,
        position: position.trim() || null, heard_from: heardFrom.trim() || null, notes: notes.trim() || null, files: filesJson(files), created_by: session.userId,
      }));
      return id;
    },
    onSuccess: (id) => {
      refreshApplicants(queryClient);
      onAdded(id);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) add.mutate();
  };
  return (
    <Dialog open onClose={onClose} title={t("Add applicant")} description={t("Someone who applied in person, by phone or on a job board. Applications from your website come in by themselves.")} size="lg">
      <form onSubmit={submit}>
        <Field label={t("Name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoFocus /></Field>
        <div className="form-grid">
          <Field label={t("Email")} optional><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} /></Field>
          <Field label={t("Phone")} optional><input className="input" type="tel" value={phone} onChange={(e) => setPhone(formatPhoneTyping(e.target.value))} maxLength={30} /></Field>
        </div>
        <div className="form-grid">
          <Field label={t("Position")} optional><input className="input" value={position} onChange={(e) => setPosition(e.target.value)} maxLength={200} placeholder={t("Crew member")} /></Field>
          <Field label={t("Where they applied")} optional><input className="input" value={heardFrom} onChange={(e) => setHeardFrom(e.target.value)} maxLength={200} placeholder={t("Indeed, walked in, a referral")} /></Field>
        </div>
        <Field label={t("Résumé")} optional hint={t("A PDF, a Word document or a photo of it, up to 10 MB.")}>
          {/* The same picker as a sub's documents: a quiet drop area, then the file's name with a way to take it back. */}
          {file ? (
            <div className={styles.picked}>
              <Icon name={file.type.startsWith("image/") ? "image" : "file"} size={16} />
              <span className="grow">{file.name} <span className="muted small">{fileSize(file.size)}</span></span>
              <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label={t("Remove {name}", { name: file.name })} onClick={() => setFile(null)}><Icon name="x" size={14} /></button>
            </div>
          ) : (
            <label className="dropzone" style={{ padding: 16 }}>
              <Icon name="upload" size={20} />
              <span className="strong">{t("Choose their résumé")}</span>
              <input type="file" className="sr-only" accept={FILE_ACCEPT} onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
            </label>
          )}
        </Field>
        <Field label={t("Notes")} optional><textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={10000} rows={3} /></Field>
        <FormError error={add.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={add.isPending} slowHint={false}>{t("Add applicant")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
