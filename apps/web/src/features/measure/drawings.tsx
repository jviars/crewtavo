/**
 * Map drawings on quotes and invoices. A saved measurement can be attached to a quote, an invoice,
 * or both, and shown to the client on each (show_on_quote, show_on_invoice): the Client Hub and its
 * PDF then show the picture saved with it and the sizes. Moving it to another quote or invoice hides
 * it there until someone shows it (a database trigger). Plain edits, so they go straight to Supabase.
 */
import { translateError } from "@crewtavo/core/i18n/patterns";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { EmptyState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { signedUrls } from "@/lib/files";
import { formatDate, formatNumber } from "@/lib/format";
import { toast } from "@/lib/toast";
import { getLocale, t } from "@/lib/i18n";
import { localizedMeasurementTitle } from "./measurementTitle";

export interface DrawingRow {
  id: string;
  title: string;
  quote_id: string | null;
  invoice_id: string | null;
  property_id: string | null;
  show_on_quote: boolean;
  show_on_invoice: boolean;
  snapshot_path: string | null;
  total_area_sqft: number;
  total_length_ft: number;
  roofing_squares: number | null;
  created_at: string;
}
export const DRAWING_FIELDS = "id, title, quote_id, invoice_id, property_id, show_on_quote, show_on_invoice, snapshot_path, total_area_sqft, total_length_ft, roofing_squares, created_at";
type Patch = Partial<Pick<DrawingRow, "quote_id" | "invoice_id" | "show_on_quote" | "show_on_invoice">>;
const shownOn = (patch: Patch) => patch.show_on_quote ?? patch.show_on_invoice;
/** What the client will see changed somewhere else (the Client Hub, the PDF), so it gets a toast in the record's color. */
function toastFor(patch: Patch) {
  const shown = shownOn(patch);
  const where = patch.show_on_quote !== undefined ? "quote" : "invoice";
  if (shown !== undefined) toast.success(shown ? (where === "quote" ? t("Drawing shown on the quote") : t("Drawing shown on the invoice")) : t("Drawing hidden from the client"), { tone: where });
  else if (patch.quote_id || patch.invoice_id) {
    const on = patch.quote_id ? "quote" : "invoice";
    toast.success(on === "quote" ? t("Drawing added to the quote") : t("Drawing added to the invoice"), { description: t("Turn on \"Client sees it\" to show it there."), tone: on });
  }
}

/** Short-lived links to the saved pictures, for thumbnails. */
export function usePictures(paths: Array<string | null | undefined>) {
  const list = [...new Set(paths.filter(Boolean) as string[])].sort();
  return useQuery({
    queryKey: ["drawing-pictures", list],
    queryFn: () => signedUrls(list, 3600),
    enabled: list.length > 0,
    staleTime: 50 * 60_000,
    meta: { silent: true },
  });
}

export function sizes(m: Pick<DrawingRow, "total_area_sqft" | "total_length_ft" | "roofing_squares">) {
  return [
    Number(m.total_area_sqft) > 0 && t("{amount} sq ft", { amount: formatNumber(Number(m.total_area_sqft)) }),
    Number(m.total_length_ft) > 0 && t("{amount} ft", { amount: formatNumber(Number(m.total_length_ft)) }),
    m.roofing_squares ? t("{amount} squares", { amount: m.roofing_squares }) : null,
  ].filter(Boolean).join(" · ") || t("No sizes yet");
}

export function DrawingThumb({ url, title, size = 64 }: { url?: string; title: string; size?: number }) {
  return url ? (
    <img className="drawing-thumb" src={url} alt={t("Map drawing: {title}", { title })} width={size} height={size} loading="lazy" />
  ) : (
    <span className="drawing-thumb drawing-thumb-empty" style={{ width: size, height: size }} aria-hidden="true"><Icon name="area" size={20} /></span>
  );
}

async function patchDrawing(id: string, patch: Patch) {
  unwrap(await supabase().from("measurements").update(patch).eq("id", id).select("id").single());
}

// ---------------------------------------------------------------------------------------------
// After saving on the Measure page: put it on a quote or invoice
// ---------------------------------------------------------------------------------------------

export function ShareDrawing({
  drawing, clientId, hasPicture, onChange,
}: {
  drawing: Pick<DrawingRow, "id" | "quote_id" | "invoice_id" | "show_on_quote" | "show_on_invoice">;
  clientId: string | null;
  hasPicture: boolean;
  onChange: (patch: Patch) => void;
}) {
  const queryClient = useQueryClient();
  const options = useQuery({
    queryKey: ["drawing-targets", clientId],
    queryFn: async () => {
      const db = supabase();
      let quotes = db.from("quotes").select("id, number, title, status, client:clients(display_name)").not("status", "in", "(lost,archived)").eq("is_template", false).order("created_at", { ascending: false }).limit(40);
      let invoices = db.from("invoices").select("id, number, subject, status, client:clients(display_name)").neq("status", "void").order("created_at", { ascending: false }).limit(40);
      if (clientId) {
        quotes = quotes.eq("client_id", clientId);
        invoices = invoices.eq("client_id", clientId);
      }
      const [q, i] = await Promise.all([quotes, invoices]);
      return { quotes: unwrap(q), invoices: unwrap(i) };
    },
  });
  const update = useMutation({
    meta: { inline: true },
    mutationFn: async (patch: Patch) => {
      await patchDrawing(drawing.id, patch);
      return patch;
    },
    onSuccess: (patch) => {
      // Moving it to another quote or invoice hides it there (the database does the same).
      onChange({ ...patch, ...("quote_id" in patch ? { show_on_quote: false } : {}), ...("invoice_id" in patch ? { show_on_invoice: false } : {}) });
      queryClient.invalidateQueries({ queryKey: ["measurements"] });
      toastFor(patch);
    },
    onError: (error) => toast.error(error instanceof Error ? translateError(getLocale(), error.message) : t("Couldn't change that")),
  });
  const name = (row: { client: unknown }) => (row.client as { display_name: string } | null)?.display_name;
  const quotes = options.data?.quotes ?? [];
  const invoices = options.data?.invoices ?? [];
  const quote = quotes.find((q) => q.id === drawing.quote_id);
  const invoice = invoices.find((i) => i.id === drawing.invoice_id);

  if (options.isPending) return <p className="drawing-note">{t("Loading quotes and invoices…")}</p>;
  if (options.error) return <p className="field-error">{t("Couldn't load quotes and invoices.")} <button type="button" className="link-btn" onClick={() => options.refetch()}>{t("Try again")}</button></p>;
  return (
    <div className="drawing-share">
      {drawing.quote_id ? (
        <Placement
          icon="quote"
          title={quote ? t("On quote #{number}", { number: quote.number }) : t("On a quote")}
          detail={quote?.title}
          to={`/quotes/${drawing.quote_id}`}
          shown={drawing.show_on_quote}
          disabled={update.isPending}
          where="quote"
          onShown={(on) => update.mutate({ show_on_quote: on })}
          more={[
            { label: t("Move it to another quote"), icon: "quote", items: quotes.filter((q) => q.id !== drawing.quote_id).map((q) => ({ label: `#${q.number} ${q.title ?? ""}`.trim(), end: clientId ? undefined : name(q), onSelect: () => update.mutate({ quote_id: q.id }) })) },
            { separator: true },
            { label: t("Take it off this quote"), icon: "x", onSelect: () => update.mutate({ quote_id: null }) },
          ]}
        />
      ) : (
        <AddTo where="quote" items={quotes.map((q) => ({ label: `#${q.number} ${q.title ?? ""}`.trim(), end: clientId ? undefined : name(q), onSelect: () => update.mutate({ quote_id: q.id }) }))} />
      )}
      {drawing.invoice_id ? (
        <Placement
          icon="invoice"
          title={invoice ? t("On invoice #{number}", { number: invoice.number }) : t("On an invoice")}
          detail={invoice?.subject}
          to={`/invoices/${drawing.invoice_id}`}
          shown={drawing.show_on_invoice}
          disabled={update.isPending}
          where="invoice"
          onShown={(on) => update.mutate({ show_on_invoice: on })}
          more={[
            { label: t("Move it to another invoice"), icon: "invoice", items: invoices.filter((i) => i.id !== drawing.invoice_id).map((i) => ({ label: `#${i.number}${i.subject ? ` ${i.subject}` : ""}`, end: clientId ? undefined : name(i), onSelect: () => update.mutate({ invoice_id: i.id }) })) },
            { separator: true },
            { label: t("Take it off this invoice"), icon: "x", onSelect: () => update.mutate({ invoice_id: null }) },
          ]}
        />
      ) : (
        <AddTo where="invoice" items={invoices.map((i) => ({ label: `#${i.number}${i.subject ? ` ${i.subject}` : ""}`, end: clientId ? undefined : name(i), onSelect: () => update.mutate({ invoice_id: i.id }) }))} />
      )}
      {!hasPicture && (drawing.show_on_quote || drawing.show_on_invoice) && <p className="drawing-note" data-tone="warning">{t("No map picture was saved with this drawing, so the client would see the sizes only. Save again to add one.")}</p>}
    </div>
  );
}

/** Where the drawing is (a quote, an invoice): a link to it, whether the client sees it there, and a menu to move it or take it off. */
function Placement({ icon, title, detail, to, shown, disabled, where, onShown, more }: {
  icon: "quote" | "invoice";
  title: string;
  detail?: string | null;
  to: string;
  shown: boolean;
  disabled: boolean;
  where: "quote" | "invoice";
  onShown: (on: boolean) => void;
  more: MenuEntry[];
}) {
  return (
    <div className="drawing-place">
      <Icon name={icon} size={17} />
      <div className="drawing-place-text">
        <Link to={to}>{title}</Link>
        {detail && <span>{detail}</span>}
      </div>
      <ClientSees checked={shown} disabled={disabled} where={where} onChange={onShown} />
      <Menu items={more} label={where === "quote" ? t("More for the quote") : t("More for the invoice")} triggerClassName="btn btn-sm btn-ghost btn-icon" />
    </div>
  );
}

/** Not on one yet: a quiet link that lists the open ones to put it on. */
function AddTo({ where, items }: { where: "quote" | "invoice"; items: MenuEntry[] }) {
  if (!items.length) return null;
  return (
    <Menu
      items={items}
      label={where === "quote" ? t("Add to a quote") : t("Add to an invoice")}
      title={where === "quote" ? t("Add to a quote") : t("Add to an invoice")}
      align="start"
      triggerClassName="link-btn drawing-add"
      trigger={<><Icon name="plus" size={14} />{where === "quote" ? t("Add to a quote") : t("Add to an invoice")}</>}
    />
  );
}

function ClientSees({ checked, disabled, where, onChange }: { checked: boolean; disabled: boolean; where: "quote" | "invoice"; onChange: (on: boolean) => void }) {
  return (
    <label className="switch-row drawing-switch" title={where === "quote" ? t("Whether the client sees the drawing on this quote, in the Client Hub and its PDF") : t("Whether the client sees the drawing on this invoice, in the Client Hub and its PDF")}>
      <span>{t("Client sees it")}</span>
      <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={where === "quote" ? t("Client sees it on this quote") : t("Client sees it on this invoice")} />
    </label>
  );
}

// ---------------------------------------------------------------------------------------------
// On a quote or invoice: the drawings on it, and others for the same property or client
// ---------------------------------------------------------------------------------------------

export function DrawingsCard({
  kind, parentId, candidates, measureUrl, editable, rowExtra, children,
}: {
  kind: "quote" | "invoice";
  parentId: string;
  /** PostgREST `or` filter for drawings that could go on this one (same property, client's properties). */
  candidates: string | null;
  measureUrl: string;
  editable: boolean;
  rowExtra?: (m: DrawingRow) => ReactNode;
  children?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const column = kind === "quote" ? "quote_id" : "invoice_id";
  const shownKey = kind === "quote" ? "show_on_quote" : "show_on_invoice";
  const drawings = useQuery({
    queryKey: ["measurements", kind, parentId, candidates],
    queryFn: async () => {
      const filter = [`${column}.eq.${parentId}`, candidates].filter(Boolean).join(",");
      return unwrap(await supabase().from("measurements").select(DRAWING_FIELDS).or(filter).order("created_at", { ascending: false }).limit(12)) as DrawingRow[];
    },
  });
  const pictures = usePictures((drawings.data ?? []).map((m) => m.snapshot_path));
  const update = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Patch }) => patchDrawing(id, patch),
    onSuccess: (_, { patch }) => {
      queryClient.invalidateQueries({ queryKey: ["measurements"] });
      toastFor(patch);
    },
    onError: (error) => toast.error(error instanceof Error ? translateError(getLocale(), error.message) : t("Couldn't change that")),
  });
  const rows = drawings.data ?? [];
  const on = rows.filter((m) => m[column] === parentId);
  const others = rows.filter((m) => m[column] !== parentId);

  const row = (m: DrawingRow, attached: boolean) => {
    const open = `/measure?measurement=${m.id}&${kind}=${parentId}`;
    const title = localizedMeasurementTitle(m.title);
    return (
      <div key={m.id} className="drawing-row">
        {/* The saved map picture leads the row; a drawing with none (from a report) is its words alone, with no empty tile. */}
        {m.snapshot_path && <Link to={open} className="drawing-row-thumb" aria-label={t("Open {title}", { title })}><DrawingThumb url={pictures.data?.[m.snapshot_path]} title={title} size={48} /></Link>}
        <div className="drawing-row-body">
          <Link to={open} className="drawing-row-title">{title}</Link>
          <span className="drawing-row-meta">{sizes(m)} · {formatDate(m.created_at)}</span>
          {attached && editable && (
            <label className="switch-row drawing-switch">
              <input type="checkbox" className="switch" checked={m[shownKey]} disabled={update.isPending} onChange={(e) => update.mutate({ id: m.id, patch: { [shownKey]: e.target.checked } })} />
              {t("Client sees it")}
            </label>
          )}
          {attached && !editable && m[shownKey] && <StatusPill label={t("Client sees it")} tone="good" />}
          {attached && m[shownKey] && !m.snapshot_path && <span className="drawing-row-meta" data-tone="warning">{t("No picture saved; the client sees the sizes only.")}</span>}
          {rowExtra?.(m)}
        </div>
        {editable && (attached ? (
          <Menu
            triggerClassName="btn btn-sm btn-ghost btn-icon"
            label={t("Drawing actions")}
            title={title}
            items={[
              { label: t("Open the drawing"), icon: "area", onSelect: () => navigate(open) },
              { separator: true },
              { label: kind === "quote" ? t("Take off this quote") : t("Take off this invoice"), icon: "x", onSelect: () => update.mutate({ id: m.id, patch: { [column]: null } }) },
            ]}
          />
        ) : (
          <Button size="sm" onClick={() => update.mutate({ id: m.id, patch: { [column]: parentId } })} loading={update.isPending && update.variables?.id === m.id}>{kind === "quote" ? t("Add to quote") : t("Add to invoice")}</Button>
        ))}
      </div>
    );
  };

  return (
    <Section title={t("Drawings")} count={on.length || undefined} className="drawings" action={<Link to={measureUrl}><Icon name="area" size={14} />{t("Measure")}</Link>}>
      {drawings.isPending && <span className="drawing-note">{t("Loading…")}</span>}
      {drawings.error && <span className="field-error">{t("Couldn't load drawings.")} <button type="button" className="link-btn" onClick={() => drawings.refetch()}>{t("Try again")}</button></span>}
      {/* One quiet line: "Measure" above is the way to make one. */}
      {drawings.data && !rows.length && <EmptyState inline title={t("No drawings yet")} />}
      {on.length > 0 && <div className="drawing-list">{on.map((m) => row(m, true))}</div>}
      {editable && others.length > 0 && (
        <>
          <span className="drawing-group-label">{on.length ? t("More for this client") : kind === "quote" ? t("Drawings for this client you can add to the quote") : t("Drawings for this client you can add to the invoice")}</span>
          <div className="drawing-list">{others.map((m) => row(m, false))}</div>
        </>
      )}
      {/* What works with a drawing (the quote's depth for its formulas) waits until there is one. */}
      {rows.length > 0 && children}
    </Section>
  );
}

/** The Drawings card on an invoice: drawings on it, and any for the client's properties or the job's quote. */
export function InvoiceDrawings({ invoiceId, clientId, jobId, editable }: { invoiceId: string; clientId: string; jobId: string | null; editable: boolean }) {
  const scope = useQuery({
    queryKey: ["drawing-scope", clientId, jobId],
    queryFn: async () => {
      const db = supabase();
      const [properties, job] = await Promise.all([
        db.from("properties").select("id").eq("client_id", clientId).limit(50),
        jobId ? db.from("jobs").select("quote_id, property_id").eq("id", jobId).maybeSingle() : null,
      ]);
      return { properties: unwrap(properties).map((p) => p.id), job: job ? unwrap(job) : null };
    },
  });
  if (!scope.data) return null;
  const { properties, job } = scope.data;
  const candidates = [properties.length ? `property_id.in.(${properties.join(",")})` : null, job?.quote_id ? `quote_id.eq.${job.quote_id}` : null].filter(Boolean).join(",") || null;
  const property = job?.property_id ?? (properties.length === 1 ? properties[0] : null);
  return <DrawingsCard kind="invoice" parentId={invoiceId} candidates={candidates} measureUrl={`/measure?invoice=${invoiceId}${property ? `&property=${property}` : ""}`} editable={editable} />;
}
